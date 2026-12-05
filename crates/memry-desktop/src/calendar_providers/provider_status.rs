//! A provider's connection state as the settings UI reads it (`calendar/provider/status.ts`),
//! over the live source rows (`VaultCalendar::sources`, archived rows already dropped). Every
//! provider mutation answers with it.

use std::collections::HashSet;

use memry_core::api::calendar_records::CalendarSourceRecord;
use serde::Serialize;
use serde_json::Value;

use super::capabilities::Capabilities;
use crate::calendar::views::{CalendarSourceKind, CalendarSourceSyncStatus, CalendarSourceView};

/// `CalendarProviderAccountConnectionStatus` (`disconnected` is never built, as in Electron).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum AccountConnection {
    Connected,
    ReconnectRequired,
    Error,
}

/// Why a `reconnect_required` account needs attention on this device: no credential here, or the
/// server refused it (the sync pass's auth-failure mark).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum ReconnectReason {
    Missing,
    Rejected,
}

/// A provider's `accountReconnectReason` for one account: `None` while this device can use it.
pub type Reconnect<'a> = dyn Fn(&str) -> Option<ReconnectReason> + 'a;

/// `CalendarProviderAccountStatus`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountStatus {
    pub account_id: String,
    pub email: String,
    pub status: AccountConnection,
    pub last_synced_at: Option<String>,
    pub last_error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub reconnect_reason: Option<ReconnectReason>,
    /// Basic-auth accounts only: what a reconnect form prefills. Never a password.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub server_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub username: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub preset: Option<Option<String>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct StatusAccount {
    pub id: String,
    pub title: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CalendarCounts {
    pub total: u32,
    pub selected: u32,
    pub memry_managed: u32,
}

/// `CalendarProviderStatus`. Only `get-provider-status` attaches `capabilities`, on request.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ProviderStatus {
    pub provider: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub capabilities: Option<Capabilities>,
    pub connected: bool,
    pub has_local_auth: bool,
    pub account: Option<StatusAccount>,
    pub accounts: Vec<AccountStatus>,
    pub calendars: CalendarCounts,
    pub last_synced_at: Option<String>,
}

/// The status Electron shows on a selected Google calendar whose account has no token on this
/// device, while another Google account here has one. Electron's pass (`syncGoogleCalendarNow`,
/// `sync-service.ts:658-726`) runs then and tries every selected, non-Memry calendar; that one
/// fails at `refreshAccessTokenInner` (`client.ts:342-352`) and `recordSyncError` (`:454-466`)
/// writes `error` with the text onto the synced row. Here only this device's listing shows it: the
/// row keeps what its own device wrote, so the other devices still read their real status.
pub fn flag_google_without_local_auth(sources: &mut [CalendarSourceView], local: &HashSet<String>) {
    if local.is_empty() {
        return;
    }
    for source in sources {
        let Some(account) = source.account_id.as_deref() else {
            continue;
        };
        if source.provider != "google"
            || source.kind != CalendarSourceKind::Calendar
            || !source.is_selected
            || source.is_memry_managed
            || source.archived_at.is_some()
            || local.contains(account)
        {
            continue;
        }
        // `refreshAccessTokenInner`'s text, cut to 200 characters by `recordSyncError`.
        let text = format!("Google Calendar is not connected for account {account}");
        source.last_error = Some(text.chars().take(200).collect());
        source.sync_status = CalendarSourceSyncStatus::Error;
    }
}

fn text(metadata: &Value, key: &str) -> Option<String> {
    metadata.get(key).and_then(Value::as_str).map(str::to_owned)
}

fn count(n: usize) -> u32 {
    u32::try_from(n).unwrap_or(u32::MAX)
}

/// `buildProviderStatus`. `reconnect` is the provider's `hasAccountLocalAuth` and
/// `accountReconnectReason` in one: `None` while this device can use the account. A `None`
/// closure is a provider this build does not run, whose accounts all read `reconnect_required`.
pub fn build(
    provider: &str,
    sources: &[CalendarSourceRecord],
    reconnect: Option<&Reconnect<'_>>,
) -> ProviderStatus {
    let own = || sources.iter().filter(|s| s.provider == provider);
    let accounts = own().filter(|s| s.kind == "account").collect::<Vec<_>>();
    let calendars = own().filter(|s| s.kind == "calendar").collect::<Vec<_>>();
    let mut has_local_auth = false;
    let mut statuses = Vec::new();
    for source in &accounts {
        let Some(account_id) = source.account_id.clone() else {
            continue;
        };
        let reconnect_reason = reconnect.and_then(|reason| reason(&account_id));
        let local = reconnect.is_some() && reconnect_reason.is_none();
        has_local_auth |= local;
        let metadata = source
            .metadata_json
            .as_deref()
            .and_then(|json| serde_json::from_str::<Value>(json).ok())
            .unwrap_or(Value::Null);
        let basic = text(&metadata, "serverUrl")
            .filter(|s| !s.is_empty())
            .zip(text(&metadata, "username").filter(|s| !s.is_empty()));
        statuses.push(AccountStatus {
            email: text(&metadata, "email").unwrap_or_else(|| source.title.clone()),
            status: if !local {
                AccountConnection::ReconnectRequired
            } else if source.sync_status == "error" {
                AccountConnection::Error
            } else {
                AccountConnection::Connected
            },
            last_synced_at: source.last_synced_at.clone(),
            last_error: source
                .last_error
                .clone()
                .or_else(|| text(&metadata, "lastError")),
            reconnect_reason,
            preset: basic.as_ref().map(|_| text(&metadata, "preset")),
            server_url: basic.as_ref().map(|(url, _)| url.clone()),
            username: basic.map(|(_, user)| user),
            account_id,
        });
    }
    let last_synced_at = accounts
        .iter()
        .chain(&calendars)
        .filter_map(|s| s.last_synced_at.as_deref())
        .filter(|at| !at.is_empty())
        .max()
        .map(str::to_owned);
    ProviderStatus {
        provider: provider.to_owned(),
        capabilities: None,
        connected: !accounts.is_empty(),
        has_local_auth,
        account: accounts.first().map(|s| StatusAccount {
            id: s.id.clone(),
            title: s.title.clone(),
        }),
        accounts: statuses,
        calendars: CalendarCounts {
            total: count(calendars.len()),
            selected: count(calendars.iter().filter(|s| s.is_selected).count()),
            memry_managed: count(calendars.iter().filter(|s| s.is_memry_managed).count()),
        },
        last_synced_at,
    }
}

//! One macOS Calendar pass (`eventkit-sync.ts`): the permission, the calendar list, then the
//! selected calendars' events over the mirror window. Local and cheap, so every change
//! notification runs one. Every write is device-local; nothing is enqueued.

use std::collections::HashMap;
use std::sync::Arc;

use chrono::{DateTime, Utc};
use memry_core::api::calendar::VaultCalendar;
use memry_core::api::errors::StorageError;
use memry_core::domain::calendar_items::device_sources::AccountState;

use super::mirror::{self, ACCOUNT_SOURCE_ID, PROVIDER};
use super::{AccessError, AuthorizationStatus, Bridge, BridgeError};
use crate::calendar_providers::calendar_change::{CalendarChange, OnCalendarChanged};

const SCOPE: &str = "calendar_eventkit";

/// Why a pass stopped.
#[derive(Debug, thiserror::Error)]
pub enum PassError {
    #[error(transparent)]
    Bridge(#[from] BridgeError),
    #[error(transparent)]
    Storage(#[from] StorageError),
    #[error("{0}")]
    Task(String),
}

impl PassError {
    /// `passErrorCode`: the code the settings panel localizes.
    pub fn code(&self) -> &'static str {
        match self {
            Self::Bridge(error) => AccessError::of(error).as_str(),
            Self::Storage(_) | Self::Task(_) => AccessError::Failed.as_str(),
        }
    }
}

/// `AppleSyncOutcome`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    Ok {
        changed: usize,
    },
    Failed {
        permission: Option<AuthorizationStatus>,
        code: String,
    },
}

/// The core's calls are blocking.
pub(super) async fn blocking<T: Send + 'static>(
    calendar: &Arc<VaultCalendar>,
    work: impl FnOnce(&VaultCalendar) -> Result<T, StorageError> + Send + 'static,
) -> Result<T, PassError> {
    let calendar = calendar.clone();
    tokio::task::spawn_blocking(move || work(&calendar))
        .await
        .map_err(|error| PassError::Task(error.to_string()))?
        .map_err(PassError::Storage)
}

/// `recordAppleAccountState`; a write sends a change.
pub(super) async fn record_account(
    calendar: &Arc<VaultCalendar>,
    state: AccountState,
    on_changed: &OnCalendarChanged,
) -> Result<(), PassError> {
    let written = blocking(calendar, move |c| {
        c.device_source_record_account_state(ACCOUNT_SOURCE_ID.to_owned(), state)
    })
    .await?;
    if matches!(written, Some((_, true))) {
        on_changed(CalendarChange::Source(ACCOUNT_SOURCE_ID.to_owned()));
    }
    Ok(())
}

pub(super) fn state(permission: Option<AuthorizationStatus>) -> AccountState {
    AccountState {
        permission: permission.map(|p| mirror::status_name(p).to_owned()),
        ..AccountState::default()
    }
}

/// `applyApplePermissionLoss`: access went away. The mirror is purged locally; the calendar rows
/// and the user's choices stay, so a re-grant picks up where it left off.
pub(super) async fn permission_loss(
    calendar: &Arc<VaultCalendar>,
    permission: AuthorizationStatus,
    on_changed: &OnCalendarChanged,
) -> Result<(), PassError> {
    blocking(calendar, |c| {
        let ids = c.device_sources(PROVIDER.to_owned())?;
        c.device_events_purge(ids.into_iter().map(|row| row.id).collect())
    })
    .await?;
    record_account(calendar, state(Some(permission)), on_changed).await
}

/// `syncAppleCalendarEvents`: the selected calendars' events (only `only`'s, when given) over
/// the window. Hidden calendars lose their events either way.
pub(super) async fn sync_events(
    calendar: &Arc<VaultCalendar>,
    bridge: &Bridge,
    only: Option<&[String]>,
    now: DateTime<Utc>,
    on_changed: &OnCalendarChanged,
) -> Result<usize, PassError> {
    let (start, end) = mirror::window(now);
    let sources = blocking(calendar, |c| c.device_sources(PROVIDER.to_owned())).await?;
    let calendars = sources.into_iter().filter(|row| row.kind == "calendar");
    let (wanted, hidden): (Vec<_>, Vec<_>) = calendars.partition(|row| row.is_selected);
    let hidden: Vec<String> = hidden.into_iter().map(|row| row.id).collect();
    if !hidden.is_empty() {
        blocking(calendar, move |c| c.device_events_purge(hidden)).await?;
    }
    let wanted: Vec<_> = wanted
        .into_iter()
        .filter(|row| only.is_none_or(|ids| ids.contains(&row.id)))
        .collect();
    if wanted.is_empty() {
        return Ok(0);
    }
    let remote_ids: Vec<String> = wanted.iter().map(|row| row.remote_id.clone()).collect();
    let mut by_calendar: HashMap<String, Vec<_>> = HashMap::new();
    for event in bridge.list_events(&remote_ids, &start, &end).await? {
        if let Some(row) = mirror::device_event(&event) {
            by_calendar.entry(event.calendar_id).or_default().push(row);
        }
    }
    let at = mirror::iso(now);
    let mut changed = 0;
    for row in wanted {
        let events = by_calendar.remove(&row.remote_id).unwrap_or_default();
        let (id, start, at) = (row.id.clone(), start.clone(), at.clone());
        changed += blocking(calendar, move |c| {
            let applied = c.device_events_apply(id.clone(), events, start)?;
            c.device_source_record_read(id, Ok(at))?;
            Ok(applied.unwrap_or(0))
        })
        .await?;
        on_changed(CalendarChange::Source(row.id));
    }
    Ok(changed)
}

/// `runAppleCalendarPass`: the permission, the calendar list, then the window.
pub(super) async fn run_pass(
    calendar: &Arc<VaultCalendar>,
    bridge: &Bridge,
    on_changed: &OnCalendarChanged,
) -> Outcome {
    let mut permission = None;
    let pass = async {
        let status = bridge.authorization_status().await?;
        permission = Some(status);
        if status != AuthorizationStatus::FullAccess {
            permission_loss(calendar, status, on_changed).await?;
            return Ok(Err(
                mirror::permission_error_code(status).unwrap_or_default()
            ));
        }
        let calendars = bridge.list_calendars().await?;
        let now = Utc::now();
        let reconciled = blocking(calendar, move |c| {
            let identities = mirror::directly_connected(&c.sources()?);
            mirror::reconcile(c, &calendars, &identities, now.timestamp_millis())
        })
        .await?;
        for id in [reconciled.added, reconciled.changed, reconciled.removed].concat() {
            on_changed(CalendarChange::Source(id));
        }
        let changed = sync_events(calendar, bridge, None, now, on_changed).await?;
        let synced = AccountState {
            synced_at: Some(mirror::iso(Utc::now())),
            ..state(Some(status))
        };
        record_account(calendar, synced, on_changed).await?;
        Ok::<_, PassError>(Ok(changed))
    };
    let result = pass.await;
    match result {
        Ok(Ok(changed)) => Outcome::Ok { changed },
        Ok(Err(code)) => Outcome::Failed { permission, code },
        Err(error) => {
            tracing::warn!(scope = SCOPE, code = error.code(), %error, "macOS Calendar pass failed");
            let failed = AccountState {
                error: Some(Some(error.code().to_owned())),
                ..state(permission)
            };
            if let Err(error) = record_account(calendar, failed, on_changed).await {
                tracing::warn!(scope = SCOPE, %error, "could not record a failed macOS Calendar pass");
            }
            Outcome::Failed {
                permission,
                code: error.code().to_owned(),
            }
        }
    }
}

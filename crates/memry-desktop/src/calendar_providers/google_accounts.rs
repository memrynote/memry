//! The Google connect flow (`calendar/google/google-provider.ts` `connectGoogle`,
//! `disconnectGoogle`, `buildProviderStatus`): OAuth in the browser, the account's calendar list,
//! then the core's synced rows (`VaultCalendar::google_connect`). The tokens
//! live in this device's keychain only ([`super::google::auth`]). Every core call runs on a
//! blocking thread.
//!
//! The pull and the runner after connect live in [`super::google_sync`].

use std::collections::HashSet;
use std::sync::Arc;

use memry_core::api::auth::ensure_device_identity;
use memry_core::api::calendar::VaultCalendar;
use memry_core::api::calendar_provider_sync::CalendarGoogleCalendar;
use memry_core::api::errors::{AuthError, StorageError};
use memry_core::domain::calendar_items::providers::google_memry;
use memry_core::seams::secure_store::SecureStore;

use super::google::auth::{GoogleAuth, PROVIDER};
use super::google::client::{CalendarDescriptor, GoogleCalendarClient};
use super::google::errors::GoogleError;
use super::google::oauth::{GoogleOAuth, OpenBrowser};
use super::provider_status::{self, ProviderStatus, ReconnectReason};
use crate::calendar::views::CalendarSourceView;
use crate::error::{CoreError, FailureKind};
use crate::session::{OpenVault, Session};

const SCOPE: &str = "calendar_google";

#[derive(Debug, thiserror::Error)]
pub enum GoogleAccountError {
    /// OAuth or the Calendar API refused; Electron's handler answers `success: false` with it.
    #[error(transparent)]
    Google(#[from] GoogleError),
    #[error(transparent)]
    Storage(#[from] StorageError),
    #[error(transparent)]
    Auth(#[from] AuthError),
    #[error("a calendar task failed: {0}")]
    Task(String),
    /// The vault the connect started on closed while the consent was open.
    #[error("the vault closed")]
    Closed,
    /// A Retry on a calendar no longer here (`syncGoogleCalendarSourceInner`'s text).
    #[error("Calendar source not found: {0}")]
    SourceNotFound(String),
}

impl CoreError for GoogleAccountError {
    fn kind_and_code(&self) -> (FailureKind, &'static str) {
        match self {
            Self::Google(_) => (FailureKind::Invalid, "google_calendar_failed"),
            Self::Storage(error) => error.kind_and_code(),
            Self::Auth(error) => error.kind_and_code(),
            Self::Task(_) => (FailureKind::Internal, "task_failed"),
            Self::Closed => (FailureKind::Invalid, "no_vault_open"),
            Self::SourceNotFound(_) => (FailureKind::NotFound, "calendar_source_not_found"),
        }
    }
}

pub struct GoogleAccounts {
    auth: Arc<GoogleAuth>,
    /// One consent at a time: a newer connect ends the older one.
    oauth: GoogleOAuth,
    /// The device identity: the rows' clock entries are this device's.
    store: Arc<dyn SecureStore>,
    /// Serialises the row writes of connect, discovery and the Memry calendar.
    writes: tokio::sync::Mutex<()>,
}

impl GoogleAccounts {
    pub fn new(auth: Arc<GoogleAuth>, store: Arc<dyn SecureStore>) -> Self {
        Self {
            oauth: GoogleOAuth::new(auth.clone()),
            auth,
            store,
            writes: tokio::sync::Mutex::new(()),
        }
    }

    /// `connectGoogle`: the consent, then the account's calendars (a failure there leaves the
    /// primary connected, as `discoverGoogleCalendarSources` does), then the rows. Returns the
    /// account id (the email).
    pub async fn connect(
        &self,
        session: &Session,
        open: &OpenVault,
        browser: &OpenBrowser,
    ) -> Result<String, GoogleAccountError> {
        let connected = self.oauth.connect(browser).await?;
        let calendars = match GoogleCalendarClient::new(self.auth.clone(), &connected.account_id)?
            .list_calendars()
            .await
        {
            Ok(calendars) => calendars,
            Err(error) => {
                tracing::warn!(
                    scope = SCOPE,
                    "Calendar discovery failed after connect: {error}"
                );
                Vec::new()
            }
        };
        if !still_open(session, open) {
            // Forget only a token this consent added: tokens are per device, so another vault
            // may use one this device held before.
            if !connected.had_token
                && let Err(error) = self.auth.clear(&connected.account_id).await
            {
                tracing::warn!(
                    scope = SCOPE,
                    "could not forget a Google token after the vault closed: {error}"
                );
            }
            return Err(GoogleAccountError::Closed);
        }
        let _writes = self.writes.lock().await;
        let calendar = self.calendar(open).await?;
        let primary = connected.primary_calendar;
        let primary = CalendarGoogleCalendar {
            id: primary.remote_id,
            title: primary.title,
            timezone: primary.timezone,
            color: primary.color,
            is_primary: primary.is_primary,
            // The account's own calendar: the calendar list of the first pass records `owner`.
            access_role: None,
        };
        let calendars: Vec<CalendarGoogleCalendar> = calendars.into_iter().map(listed).collect();
        let count = calendars.len();
        let (email, name) = (connected.account_id.clone(), connected.account.title);
        let zone = device_zone();
        super::google_push::drop_disconnected(&calendar).await?;
        blocking(move || calendar.google_connect(email, Some(name), primary, calendars, zone))
            .await??;
        tracing::info!(
            scope = SCOPE,
            calendars = count,
            "connected a Google account"
        );
        Ok(connected.account_id)
    }

    /// `discoverGoogleCalendarSources` (`sync-service.ts:148-191`): the account's calendar list
    /// onto its rows, serialised with connect's write. Returns the rows written and the list.
    pub(super) async fn discover(
        &self,
        open: &OpenVault,
        account_id: &str,
    ) -> Result<(Vec<String>, Vec<CalendarDescriptor>), GoogleAccountError> {
        let calendars = GoogleCalendarClient::new(self.auth.clone(), account_id)?
            .list_calendars()
            .await?;
        let _writes = self.writes.lock().await;
        let calendar = self.calendar(open).await?;
        let rows = calendars.iter().cloned().map(listed).collect();
        let email = account_id.to_owned();
        let written =
            blocking(move || calendar.google_discover(email, rows, device_zone())).await??;
        Ok((written, calendars))
    }

    /// `ensureMemryCalendarSource` (`sync-service.ts:90-133`): an account with a live
    /// Memry-managed row keeps it, whether or not Google still lists the calendar. Otherwise the
    /// calendar named `memrynote` in the account's list (this pass's discovery, `calendars`) gets
    /// the row, so a second device or a reconnect never creates another; only when there is none
    /// is one created. Returns the row written.
    pub(super) async fn ensure_memry(
        &self,
        open: &OpenVault,
        account_id: &str,
        calendars: Vec<CalendarDescriptor>,
    ) -> Result<Option<String>, GoogleAccountError> {
        let calendar = self.calendar(open).await?;
        let reader = calendar.clone();
        let sources = blocking(move || reader.sources()).await??;
        if sources.iter().any(|s| {
            s.provider == PROVIDER
                && s.kind == "calendar"
                && s.is_memry_managed
                && s.account_id.as_deref() == Some(account_id)
        }) {
            return Ok(None);
        }
        let remote = match calendars
            .into_iter()
            .find(|c| c.title == google_memry::TITLE)
        {
            Some(found) => found,
            None => {
                tracing::info!(scope = SCOPE, "creating the memrynote Google calendar");
                GoogleCalendarClient::new(self.auth.clone(), account_id)?
                    .create_calendar(google_memry::TITLE, &device_zone())
                    .await?
            }
        };
        let _writes = self.writes.lock().await;
        let email = account_id.to_owned();
        let row = listed(remote);
        Ok(blocking(move || calendar.google_memry_provision(email, row, device_zone())).await??)
    }

    /// `disconnectGoogle`, and sign-out (`session-teardown.ts` logout) with `None`: one account,
    /// or every live one (`listGoogleAccountIds`), has both its tokens forgotten on this device,
    /// whatever its refresh token reads as. A failure is logged. Returns how many it went through.
    ///
    /// Only this device lets go (#7458). The grant is never revoked at Google: linked devices
    /// share one refresh token, so a revoke would end every other device's Google auth and leave
    /// its push channel unstoppable. The synced rows and mirrors stay, so another device keeps
    /// the account connected; here it reads reconnect-required and no pass touches it. The
    /// caller stops this device's channels first ([`super::google_sync`]). Called with no
    /// runner (`commands::calendar_google::disconnect`), there are no channels to stop: they
    /// live on the runner's [`super::google_sync::GoogleSync`].
    pub async fn disconnect(
        &self,
        open: &OpenVault,
        account_id: Option<&str>,
    ) -> Result<usize, GoogleAccountError> {
        let ids = self.disconnect_ids(open, account_id).await?;
        Ok(self.forget_accounts(&ids).await)
    }

    pub(super) async fn disconnect_ids(
        &self,
        open: &OpenVault,
        account_id: Option<&str>,
    ) -> Result<Vec<String>, GoogleAccountError> {
        let calendar = self.calendar(open).await?;
        match account_id {
            Some(id) => Ok(vec![id.to_owned()]),
            None => self.account_ids(&calendar).await,
        }
    }

    pub(super) async fn forget_accounts(&self, ids: &[String]) -> usize {
        for id in ids {
            if let Err(error) = self.auth.clear(id).await {
                tracing::warn!(scope = SCOPE, "Google Calendar disconnect failed: {error}");
            }
        }
        ids.len()
    }

    /// `buildProviderStatus(db, 'google')`: an account is connected while this device holds its
    /// refresh token.
    pub async fn status(&self, open: &OpenVault) -> Result<ProviderStatus, GoogleAccountError> {
        let calendar = self.calendar(open).await?;
        let reader = calendar.clone();
        let sources = blocking(move || reader.sources()).await??;
        let local = local_auth(&self.auth, live_accounts(&sources)).await;
        let no_token =
            |account: &str| (!local.contains(account)).then_some(ReconnectReason::Missing);
        Ok(provider_status::build(PROVIDER, &sources, Some(&no_token)))
    }

    /// The calendar list of the default account (`resolveDefaultGoogleAccountId`, the first live
    /// account), live from Google; `None` with no account.
    pub async fn default_account_calendars(
        &self,
        open: &OpenVault,
    ) -> Result<Option<Vec<CalendarDescriptor>>, GoogleAccountError> {
        let calendar = self.calendar(open).await?;
        let Some(account) = self.account_ids(&calendar).await?.into_iter().next() else {
            return Ok(None);
        };
        let client = GoogleCalendarClient::new(self.auth.clone(), &account)?;
        Ok(Some(client.list_calendars().await?))
    }

    /// `hasAnyGoogleCalendarLocalAuth`'s set: each live account this device holds a token for.
    pub async fn local_accounts(
        &self,
        open: &OpenVault,
    ) -> Result<HashSet<String>, GoogleAccountError> {
        self.local_accounts_except(open, &HashSet::new()).await
    }

    pub(super) async fn local_accounts_except(
        &self,
        open: &OpenVault,
        excluded: &HashSet<String>,
    ) -> Result<HashSet<String>, GoogleAccountError> {
        let mut ids = self.live_account_ids(open).await?;
        ids.retain(|id| !excluded.contains(id));
        Ok(local_auth(&self.auth, ids).await)
    }

    /// The source listing as this device shows it: [`provider_status::flag_google_without_local_auth`].
    /// Writes nothing, the keychain included: the account rows are read under the identity the
    /// listing already has, never minted here. Electron's `listSources` never fails on Google, so
    /// a failed read is logged and the listing stays unflagged.
    pub async fn flag_without_local_auth(
        &self,
        open: &OpenVault,
        sources: &mut [CalendarSourceView],
    ) {
        if !sources.iter().any(|s| s.provider == PROVIDER) {
            return;
        }
        let (vault, store) = (open.vault.clone(), self.store.clone());
        let rows = blocking(move || -> Result<_, GoogleAccountError> {
            Ok(vault.calendar(store)?.sources()?)
        })
        .await
        .and_then(|rows| rows);
        match rows {
            Ok(rows) => {
                let local = local_auth(&self.auth, live_accounts(&rows)).await;
                provider_status::flag_google_without_local_auth(sources, &local);
            }
            Err(error) => tracing::warn!(
                scope = SCOPE,
                "could not read the Google accounts for the source listing; listed unflagged: {error}"
            ),
        }
    }

    /// `listGoogleAccountIds` of the open vault: each live Google account row's id.
    pub(super) async fn live_account_ids(
        &self,
        open: &OpenVault,
    ) -> Result<Vec<String>, GoogleAccountError> {
        let calendar = self.calendar(open).await?;
        self.account_ids(&calendar).await
    }

    /// The device identity the push's local journal is read with.
    pub(super) fn store(&self) -> Arc<dyn SecureStore> {
        self.store.clone()
    }

    /// The one auth, so the pull shares its single-flight refresh.
    pub fn auth(&self) -> Arc<GoogleAuth> {
        self.auth.clone()
    }

    async fn account_ids(
        &self,
        calendar: &Arc<VaultCalendar>,
    ) -> Result<Vec<String>, GoogleAccountError> {
        let reader = calendar.clone();
        let sources = blocking(move || reader.sources()).await??;
        Ok(live_accounts(&sources))
    }

    /// The calendar under this device's identity, minted on a device that never signed in.
    pub(super) async fn calendar(
        &self,
        open: &OpenVault,
    ) -> Result<Arc<VaultCalendar>, GoogleAccountError> {
        let store = self.store.clone();
        blocking(move || ensure_device_identity(store)).await??;
        Ok(open.vault.calendar(self.store.clone())?)
    }
}

/// The live accounts whose refresh token is on this device; an unreadable one is logged.
async fn local_auth(auth: &GoogleAuth, ids: Vec<String>) -> HashSet<String> {
    let mut local = HashSet::new();
    for id in ids {
        match auth.has_local_auth(&id).await {
            Ok(true) => {
                local.insert(id);
            }
            Ok(false) => {}
            Err(error) => {
                tracing::warn!(scope = SCOPE, "could not read a Google token: {error}");
            }
        }
    }
    local
}

/// `listGoogleAccountIds`: each live Google account row's id, once.
fn live_accounts(
    sources: &[memry_core::api::calendar_records::CalendarSourceRecord],
) -> Vec<String> {
    let mut ids: Vec<String> = Vec::new();
    for id in sources
        .iter()
        .filter(|s| s.provider == PROVIDER && s.kind == "account")
        .filter_map(|s| s.account_id.as_deref())
    {
        if !ids.iter().any(|known| known == id) {
            ids.push(id.to_owned());
        }
    }
    ids
}

fn listed(c: CalendarDescriptor) -> CalendarGoogleCalendar {
    CalendarGoogleCalendar {
        id: c.id,
        title: c.title,
        timezone: c.timezone,
        color: c.color,
        is_primary: c.is_primary,
        access_role: c.access_role,
    }
}

/// `LOCAL_TIMEZONE`, for a calendar Google lists with no zone.
fn device_zone() -> String {
    jiff::tz::TimeZone::system()
        .iana_name()
        .unwrap_or("UTC")
        .to_owned()
}

/// `ownsDatabase()`: the vault the connect started on is still the open one.
fn still_open(session: &Session, open: &OpenVault) -> bool {
    session
        .current()
        .is_some_and(|current| Arc::ptr_eq(&current.vault, &open.vault))
}

pub(super) async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, GoogleAccountError> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|error| GoogleAccountError::Task(error.to_string()))
}

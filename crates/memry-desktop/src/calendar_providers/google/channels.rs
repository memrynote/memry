//! Google push channels (`google/google-channel-manager.ts`, `google/push-runtime.ts`): each
//! calendar the pull lists gets an `events.watch` web hook on the sync server, so a Google edit
//! reaches the device as a `calendar_changes_available` frame instead of waiting for the poll.
//!
//! A channel is registered on the server first (`POST /calendar/channels`, the plaintext token
//! goes there over TLS and the server keeps only its HMAC), then watched at Google, then the
//! server learns Google's resource id. A calendar Google refuses push for
//! (`pushNotSupportedForRequestedResource`, such as a holiday calendar) is marked in this
//! device's `calendar.google.pushUnsupportedSources` and never asked again; the poll covers it.
//!
//! The Google pass starts a check after it ends (`GoogleSync::sync_now`): a calendar without a
//! channel gets one, a channel within [`ROTATION_MARGIN`] of its end is replaced, a channel whose
//! calendar left the pass is stopped, and a failed calendar waits [`RETRY_AFTER`]. A runner stop
//! stops them all (`stopGoogleCalendarSyncRunner`); a sign-out and a disconnect wait for their
//! channels to stop before the tokens go.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use memry_core::api::calendar_records::CalendarSourceRecord;
use memry_core::api::errors::TransportError;
use memry_core::seams::transport::HttpRequest;
use serde_json::{Value, json};
use tokio::runtime::Handle;
use tokio::sync::Notify;

use super::client::GoogleCalendarClient;
use super::errors::GoogleError;
use crate::account::AccountService;
use crate::calendar_providers::google_accounts::{GoogleAccountError, GoogleAccounts, blocking};
use crate::calendar_providers::google_sync::GoogleSync;
use crate::config::{MemryEnv, RuntimeConfig};
use crate::launch_env::LaunchEnv;
use crate::seams::transport::SyncTransport;
use crate::session::OpenVault;
use crate::settings::read_local;

/// `WEBHOOK_PATH`.
pub const WEBHOOK_PATH: &str = "/webhooks/google-calendar";
/// `TTL_SECONDS`.
pub const TTL: Duration = Duration::from_secs(7 * 24 * 60 * 60);
/// `ROTATION_MARGIN_SECONDS`.
pub const ROTATION_MARGIN: Duration = Duration::from_secs(60 * 60);
/// `PUSH_UNSUPPORTED_SETTING_KEY`: this device only, a JSON array of source ids.
pub const PUSH_UNSUPPORTED_KEY: &str = "calendar.google.pushUnsupportedSources";
/// How long a calendar whose registration failed waits before the next try.
pub const RETRY_AFTER: Duration = Duration::from_secs(60 * 60);
/// `PUSH_NOT_SUPPORTED_REASON`.
const PUSH_NOT_SUPPORTED: &str = "pushNotSupportedForRequestedResource";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const SCOPE: &str = "calendar_google_push";

/// `resolvePushWebhookUrl`: the sync server's webhook, and only over `https` (Google delivers
/// nowhere else). `CALENDAR_PUSH_ENABLED=0` turns push off. `MEMRY_CALENDAR_WEBHOOK_URL` replaces
/// the URL outside production, as every launch switch that points the app elsewhere.
pub fn webhook_url(config: &RuntimeConfig, env: &LaunchEnv) -> Option<String> {
    if env.get("CALENDAR_PUSH_ENABLED").map(str::trim) == Some("0") {
        return None;
    }
    let url = match env.get("MEMRY_CALENDAR_WEBHOOK_URL").map(str::trim) {
        Some(url) if !url.is_empty() && config.env != MemryEnv::Production => url.to_owned(),
        _ => config.server_url(WEBHOOK_PATH),
    };
    url.starts_with("https://").then_some(url)
}

/// The Memry session the server calls carry; `None` signed out (`getValidAccessToken`).
#[async_trait::async_trait]
pub trait MemrySession: Send + Sync {
    async fn access_token(&self) -> Option<String>;
}

#[async_trait::async_trait]
impl MemrySession for AccountService {
    async fn access_token(&self) -> Option<String> {
        self.access_token_if_signed_in().await
    }
}

#[derive(Debug, thiserror::Error)]
pub enum ChannelError {
    #[error("not signed in to Memry")]
    SignedOut,
    #[error("the sync server answered {0}")]
    Server(u16),
    #[error("the sync server is unreachable: {0}")]
    Network(TransportError),
    #[error(transparent)]
    Google(#[from] GoogleError),
}

/// The sync server's `/calendar/channels`, through the pinned transport.
pub struct ChannelServer {
    transport: SyncTransport,
    base_url: String,
    session: Arc<dyn MemrySession>,
}

impl ChannelServer {
    pub fn new(transport: SyncTransport, base_url: &str, session: Arc<dyn MemrySession>) -> Self {
        Self {
            transport,
            base_url: base_url.trim_end_matches('/').to_owned(),
            session,
        }
    }

    async fn send(
        &self,
        method: &str,
        path: &str,
        body: Option<Value>,
    ) -> Result<(), ChannelError> {
        let token = self
            .session
            .access_token()
            .await
            .ok_or(ChannelError::SignedOut)?;
        let mut headers = HashMap::from([("authorization".to_owned(), format!("Bearer {token}"))]);
        if body.is_some() {
            headers.insert("content-type".to_owned(), "application/json".to_owned());
        }
        let response = self
            .transport
            .send(HttpRequest {
                method: method.to_owned(),
                url: format!("{}/calendar/channels{path}", self.base_url),
                headers,
                body: body.map(|body| body.to_string().into_bytes()),
                timeout_ms: u64::try_from(REQUEST_TIMEOUT.as_millis()).unwrap_or(u64::MAX),
            })
            .await
            .map_err(ChannelError::Network)?;
        match response.status {
            status if (200..300).contains(&status) => Ok(()),
            status => Err(ChannelError::Server(status)),
        }
    }

    /// `registerOnServer`.
    async fn register(
        &self,
        channel_id: &str,
        source_id: &str,
        token: &str,
        expires_at: i64,
    ) -> Result<(), ChannelError> {
        let body = json!({"channelId": channel_id, "sourceId": source_id, "token": token, "expiresAt": expires_at});
        self.send("POST", "", Some(body)).await
    }

    /// `attachResourceId`.
    async fn attach(&self, channel_id: &str, resource_id: &str) -> Result<(), ChannelError> {
        let path = format!("/{channel_id}");
        self.send("PATCH", &path, Some(json!({"resourceId": resource_id})))
            .await
    }

    /// `deleteOnServer`: best effort, the server's cron reaps what stays.
    async fn delete(&self, channel_id: &str) {
        let path = format!("/{channel_id}");
        if let Err(error) = self.send("DELETE", &path, None).await
            && !matches!(error, ChannelError::SignedOut)
        {
            tracing::warn!(
                scope = SCOPE,
                "the channel was not deleted on the server (its cron reaps it): {error}"
            );
        }
    }
}

struct Channel {
    account_id: String,
    /// A v4 UUID of ours, so it goes into a URL path as it is.
    channel_id: String,
    resource_id: String,
    /// Milliseconds since the epoch.
    rotate_at: i64,
}

/// The live channels by source id, and what each stop invalidates.
#[derive(Default)]
struct Live {
    /// Bumped by every stop: a check that began before it stops what it registers.
    epoch: u64,
    channels: HashMap<String, Channel>,
    /// When a source whose registration failed may try again.
    retry_at: HashMap<String, i64>,
}

/// `GoogleChannelManager`.
pub struct GoogleChannels {
    server: ChannelServer,
    webhook_url: String,
    ttl: Duration,
    margin: Duration,
    live: Mutex<Live>,
    /// One check at a time; a stop waits for the one under way.
    ensuring: tokio::sync::Mutex<()>,
    /// Checks spawned and not yet ended, and their end.
    pending: AtomicUsize,
    settled: Notify,
}

impl GoogleChannels {
    pub fn new(server: ChannelServer, webhook_url: String) -> Self {
        Self::with_ttl(server, webhook_url, TTL, ROTATION_MARGIN)
    }

    /// [`Self::new`] with another lifetime and rotation margin, for tests.
    #[doc(hidden)]
    pub fn with_ttl(
        server: ChannelServer,
        webhook_url: String,
        ttl: Duration,
        margin: Duration,
    ) -> Self {
        Self {
            server,
            webhook_url,
            ttl,
            margin,
            live: Mutex::new(Live::default()),
            ensuring: tokio::sync::Mutex::new(()),
            pending: AtomicUsize::new(0),
            settled: Notify::new(),
        }
    }

    fn live(&self) -> MutexGuard<'_, Live> {
        self.live.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The calendars of `sources` hold a channel each, renewed before it ends; channels of
    /// calendars no longer among them stop. Signed out, nothing new registers. A calendar whose
    /// registration failed waits [`RETRY_AFTER`]. A stop after `epoch` ends the check, and a
    /// channel it registered meanwhile is stopped rather than kept.
    async fn ensure(
        &self,
        epoch: u64,
        open: &OpenVault,
        accounts: &GoogleAccounts,
        sources: &[CalendarSourceRecord],
    ) {
        let _one = self.ensuring.lock().await;
        let wanted: HashSet<&str> = sources.iter().map(|s| s.id.as_str()).collect();
        let gone = {
            let mut live = self.live();
            if live.epoch != epoch {
                return;
            }
            live.channels
                .extract_if(|id, _| !wanted.contains(id.as_str()))
                .map(|(_, channel)| channel)
                .collect::<Vec<_>>()
        };
        for channel in gone {
            self.stop(accounts, channel).await;
        }
        if sources.is_empty() || self.server.session.access_token().await.is_none() {
            return;
        }
        let unsupported = match unsupported(open, accounts).await {
            Ok(unsupported) => unsupported,
            Err(error) => {
                tracing::warn!(scope = SCOPE, "push channels wait: {error}");
                return;
            }
        };
        for source in sources {
            if unsupported.contains(&source.id) {
                continue;
            }
            let now = now_ms();
            let old = {
                let mut live = self.live();
                if live.epoch != epoch {
                    return;
                }
                if live.retry_at.get(&source.id).is_some_and(|at| now < *at) {
                    continue;
                }
                match live.channels.get(&source.id) {
                    Some(channel) if now < channel.rotate_at => continue,
                    Some(_) => live.channels.remove(&source.id),
                    None => None,
                }
            };
            if let Some(old) = old {
                tracing::info!(scope = SCOPE, "Rotating Google push channel");
                self.stop(accounts, old).await;
            }
            match self.register(open, accounts, source).await {
                Ok(Some(channel)) => {
                    let late = {
                        let mut live = self.live();
                        live.retry_at.remove(&source.id);
                        if live.epoch == epoch {
                            live.channels.insert(source.id.clone(), channel);
                            None
                        } else {
                            Some(channel)
                        }
                    };
                    if let Some(channel) = late {
                        self.stop(accounts, channel).await;
                        return;
                    }
                }
                Ok(None) => {}
                Err(error) => {
                    let retry = now_ms().saturating_add(duration_ms(RETRY_AFTER));
                    self.live().retry_at.insert(source.id.clone(), retry);
                    tracing::warn!(
                        scope = SCOPE,
                        "no push channel for an hour; polling covers it: {error}"
                    );
                }
            }
        }
    }

    /// `stopAll` with `None`, else the channels of one account. Waits for a check under way, so
    /// nothing it registers outlives the stop.
    async fn stop_where(&self, accounts: &GoogleAccounts, account: Option<&str>) {
        let channels = {
            let mut live = self.live();
            live.epoch += 1;
            if account.is_none() {
                live.retry_at.clear();
            }
            live.channels
                .extract_if(|_, c| account.is_none_or(|a| c.account_id == a))
                .map(|(_, channel)| channel)
                .collect::<Vec<_>>()
        };
        for channel in channels {
            self.stop(accounts, channel).await;
        }
        drop(self.ensuring.lock().await);
    }

    /// `registerFresh`: `None` when Google refuses push for the calendar.
    async fn register(
        &self,
        open: &OpenVault,
        accounts: &GoogleAccounts,
        source: &CalendarSourceRecord,
    ) -> Result<Option<Channel>, ChannelError> {
        let Some(account_id) = source.account_id.clone() else {
            return Ok(None);
        };
        let client = GoogleCalendarClient::new(accounts.auth(), &account_id)?;
        let channel_id = uuid::Uuid::new_v4().to_string();
        let token = hex::encode(memry_core::crypto::sodium::random_bytes(32));
        let ttl = i64::try_from(self.ttl.as_secs()).unwrap_or(i64::MAX);
        let now = now_ms();
        let expires_at = (now / 1000).saturating_add(ttl);
        self.server
            .register(&channel_id, &source.id, &token, expires_at)
            .await?;
        let watched = client
            .watch_calendar(
                &source.remote_id,
                &channel_id,
                &token,
                &self.webhook_url,
                ttl,
            )
            .await;
        let watched = match watched {
            Ok(watched) => watched,
            Err(GoogleError::Api {
                api_reason: Some(reason),
                ..
            }) if reason == PUSH_NOT_SUPPORTED => {
                tracing::info!(
                    scope = SCOPE,
                    "Google calendar does not support push; polling covers it"
                );
                if let Err(error) = mark_unsupported(open, accounts, &source.id).await {
                    tracing::warn!(scope = SCOPE, "the push refusal was not kept: {error}");
                }
                self.server.delete(&channel_id).await;
                return Ok(None);
            }
            Err(error) => return Err(error.into()),
        };
        let channel = Channel {
            account_id,
            channel_id,
            resource_id: watched.resource_id,
            rotate_at: now.saturating_add(rotation_delay_ms(self.ttl, self.margin)),
        };
        // The next pass registers again, so a channel the server cannot route is stopped now
        // rather than left firing at Google until it ends.
        if let Err(error) = self
            .server
            .attach(&channel.channel_id, &channel.resource_id)
            .await
        {
            self.stop(accounts, channel).await;
            return Err(error);
        }
        Ok(Some(channel))
    }

    /// `stopForSource`: Google first, then the server; both best effort.
    async fn stop(&self, accounts: &GoogleAccounts, channel: Channel) {
        match GoogleCalendarClient::new(accounts.auth(), &channel.account_id) {
            Ok(client) => {
                if let Err(error) = client
                    .stop_channel(&channel.channel_id, &channel.resource_id)
                    .await
                {
                    tracing::warn!(
                        scope = SCOPE,
                        "stopChannel on Google failed (ignoring): {error}"
                    );
                }
            }
            Err(error) => tracing::warn!(
                scope = SCOPE,
                "stopChannel on Google failed (ignoring): {error}"
            ),
        }
        self.server.delete(&channel.channel_id).await;
    }
}

/// `Math.max(1, (ttlSeconds - rotationMarginSeconds) * 1000)`.
fn rotation_delay_ms(ttl: Duration, margin: Duration) -> i64 {
    duration_ms(ttl.saturating_sub(margin)).max(1)
}

fn duration_ms(duration: Duration) -> i64 {
    i64::try_from(duration.as_millis()).unwrap_or(i64::MAX)
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

/// `readPushUnsupportedSources`: anything but an array of strings reads as none.
async fn unsupported(
    open: &OpenVault,
    accounts: &GoogleAccounts,
) -> Result<Vec<String>, GoogleAccountError> {
    let settings = open.vault.app_settings(accounts.store())?;
    let value = blocking(move || read_local(&settings, PUSH_UNSUPPORTED_KEY)).await??;
    Ok(match value {
        Some(Value::Array(ids)) => ids
            .into_iter()
            .filter_map(|id| id.as_str().map(str::to_owned))
            .collect(),
        _ => Vec::new(),
    })
}

/// `markPushUnsupported`.
async fn mark_unsupported(
    open: &OpenVault,
    accounts: &GoogleAccounts,
    source_id: &str,
) -> Result<(), GoogleAccountError> {
    let mut sources = unsupported(open, accounts).await?;
    if sources.iter().any(|id| id == source_id) {
        return Ok(());
    }
    sources.push(source_id.to_owned());
    let settings = open.vault.app_settings(accounts.store())?;
    blocking(move || settings.set_local(PUSH_UNSUPPORTED_KEY, &json!(sources))).await??;
    Ok(())
}

impl GoogleSync {
    /// Turns push channels on for every later pass (`getOrInitGooglePushRuntime`); the first call
    /// wins.
    pub fn enable_push(&self, channels: GoogleChannels) {
        if self.push.set(Arc::new(channels)).is_err() {
            tracing::warn!(scope = SCOPE, "Google push channels were already on");
        }
    }

    /// After a pass, off its path (`void ensureForSelectedSources`): the channels of the
    /// calendars it pulled. A stop from now on ends the check.
    pub(in crate::calendar_providers) fn watch_pulled(
        &self,
        open: &OpenVault,
        sources: Vec<CalendarSourceRecord>,
    ) {
        let Some(push) = self.push.get().cloned() else {
            return;
        };
        let (open, accounts, epoch) = (open.clone(), self.accounts().clone(), push.live().epoch);
        push.pending.fetch_add(1, Ordering::SeqCst);
        tokio::spawn(async move {
            push.ensure(epoch, &open, &accounts, &sources).await;
            if push.pending.fetch_sub(1, Ordering::SeqCst) == 1 {
                push.settled.notify_waiters();
            }
        });
    }

    /// Stops every channel (`account` `None`) or one account's, and waits for them.
    pub(in crate::calendar_providers) async fn stop_push(&self, account: Option<&str>) {
        if let Some(push) = self.push.get() {
            push.stop_where(self.accounts(), account).await;
        }
    }

    /// [`Self::stop_push`] of every channel on `runtime`, not waited for (`void stopAll()`).
    pub(in crate::calendar_providers) fn stop_push_soon(&self, runtime: &Handle) {
        if let Some(push) = self.push.get().cloned() {
            let accounts = self.accounts().clone();
            runtime.spawn(async move { push.stop_where(&accounts, None).await });
        }
    }

    /// Waits until no channel check a pass started is under way.
    #[doc(hidden)]
    pub async fn push_settled(&self) {
        let Some(push) = self.push.get() else {
            return;
        };
        loop {
            let settled = push.settled.notified();
            tokio::pin!(settled);
            settled.as_mut().enable();
            if push.pending.load(Ordering::SeqCst) == 0 {
                return;
            }
            settled.await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(env: MemryEnv, server: &str) -> RuntimeConfig {
        RuntimeConfig {
            env,
            sync_server_url: server.to_owned(),
            telemetry_endpoint_override: None,
            google_calendar_client_id: None,
            google_calendar_client_secret: None,
            onenote_client_id: None,
            unsplash_access_key: None,
        }
    }

    #[test]
    fn the_webhook_is_the_sync_servers_over_https_unless_overridden_or_off() {
        let (dev, prod) = (MemryEnv::Development, MemryEnv::Production);
        let env = LaunchEnv::default();
        assert_eq!(
            webhook_url(&config(prod, "https://sync.example"), &env).as_deref(),
            Some("https://sync.example/webhooks/google-calendar")
        );
        assert_eq!(
            webhook_url(&config(dev, "http://localhost:8787"), &env),
            None
        );
        let mut tunnel = LaunchEnv::default();
        tunnel.set(
            "MEMRY_CALENDAR_WEBHOOK_URL",
            " https://tunnel.example/hook ",
        );
        assert_eq!(
            webhook_url(&config(dev, "http://localhost:8787"), &tunnel).as_deref(),
            Some("https://tunnel.example/hook")
        );
        assert_eq!(
            webhook_url(&config(prod, "https://sync.example"), &tunnel).as_deref(),
            Some("https://sync.example/webhooks/google-calendar")
        );
        tunnel.set("CALENDAR_PUSH_ENABLED", "0");
        assert_eq!(
            webhook_url(&config(dev, "https://sync.example"), &tunnel),
            None
        );
    }

    #[test]
    fn a_channel_rotates_an_hour_before_its_week_ends_and_never_at_once() {
        assert_eq!(
            rotation_delay_ms(TTL, ROTATION_MARGIN),
            (7 * 24 - 1) * 3_600_000
        );
        assert_eq!(rotation_delay_ms(ROTATION_MARGIN, TTL), 1);
    }
}

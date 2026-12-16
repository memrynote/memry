//! The "This Mac" provider (`eventkit-provider.ts`) and its runner (`eventkit-runner.ts`):
//! connect, refresh, disconnect, a calendar's retry and show, and the task that keeps the
//! mirror current while a vault is open. macOS only: off macOS connect answers
//! `unsupported_platform` and nothing starts or spawns.
//!
//! The runner re-checks the permission every [`TICK`], so a revoke in System Settings purges the
//! mirror, re-reads the window every [`FULL_READ`] as a safety net, and re-reads after each
//! `EKEventStoreChanged`, debounced by [`CHANGE_DEBOUNCE`]. Nothing runs, and the helper is never
//! spawned, until the user connects.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use chrono::Utc;
use memry_core::api::auth::ensure_device_identity;
use memry_core::api::calendar::VaultCalendar;
use memry_core::domain::calendar_items::device_sources::{AccountState, DeviceSource};
use memry_core::seams::secure_store::SecureStore;
use tokio::runtime::Handle;
use tokio::sync::broadcast::error::RecvError;
use tokio_util::sync::CancellationToken;

use super::mirror::{self, ACCOUNT_ID, ACCOUNT_SOURCE_ID, PROVIDER};
use super::sync::{self, Outcome, PassError, blocking};
use super::{AuthorizationStatus, Bridge, EventKit, Load};
use crate::calendar_providers::calendar_change::{CalendarChange, OnCalendarChanged};
use crate::calendar_providers::provider_status::{self, ProviderStatus, ReconnectReason};
use crate::session::{OpenStage, OpenVault, Session};

const SCOPE: &str = "calendar_eventkit";
/// `TICK_MS`.
pub const TICK: Duration = Duration::from_secs(60);
/// `FULL_READ_MS`.
pub const FULL_READ: Duration = Duration::from_secs(15 * 60);
/// `CHANGE_DEBOUNCE_MS`.
pub const CHANGE_DEBOUNCE: Duration = Duration::from_millis(1500);
const UNAVAILABLE: &str = "unavailable";

#[derive(Default)]
struct Watch {
    /// The bridge whose change notifications the runner follows, while reads succeed.
    bridge: Option<Arc<Bridge>>,
    last_full_read: Option<Instant>,
    running: Option<CancellationToken>,
}

pub struct AppleCalendar {
    eventkit: Arc<EventKit>,
    store: Arc<dyn SecureStore>,
    on_changed: OnCalendarChanged,
    /// The session hooks run off the runtime; the runner and the helper's stop run on it.
    runtime: Handle,
    /// Passes never overlap: a request during one runs after it.
    pass: tokio::sync::Mutex<()>,
    /// Bumped on disconnect: a pass from an older generation stops and never re-watches.
    generation: AtomicU64,
    watch: Mutex<Watch>,
}

impl AppleCalendar {
    pub fn new(
        eventkit: Arc<EventKit>,
        store: Arc<dyn SecureStore>,
        on_changed: OnCalendarChanged,
        runtime: Handle,
    ) -> Arc<Self> {
        Arc::new(Self {
            eventkit,
            store,
            on_changed,
            runtime,
            pass: tokio::sync::Mutex::new(()),
            generation: AtomicU64::new(0),
            watch: Mutex::new(Watch::default()),
        })
    }

    fn watch(&self) -> std::sync::MutexGuard<'_, Watch> {
        self.watch.lock().unwrap_or_else(PoisonError::into_inner)
    }

    async fn calendar(&self, open: &OpenVault) -> Result<Arc<VaultCalendar>, PassError> {
        let store = self.store.clone();
        let task = tokio::task::spawn_blocking(move || ensure_device_identity(store));
        let auth = |error: memry_core::api::errors::AuthError| PassError::Task(error.to_string());
        task.await
            .map_err(|error| PassError::Task(error.to_string()))?
            .map_err(auth)?;
        open.vault.calendar(self.store.clone()).map_err(auth)
    }

    async fn account(calendar: &Arc<VaultCalendar>) -> Result<Option<DeviceSource>, PassError> {
        let rows = blocking(calendar, |c| c.device_sources(PROVIDER.to_owned())).await?;
        Ok(rows.into_iter().find(|row| row.id == ACCOUNT_SOURCE_ID))
    }

    /// `buildProviderStatus` for `apple-eventkit`, answered from the saved permission so opening
    /// Settings never spawns the helper (`hasAccountLocalAuth`, `accountReconnectReason`).
    pub async fn status(&self, open: &OpenVault) -> Result<ProviderStatus, PassError> {
        let calendar = self.calendar(open).await?;
        let sources = blocking(&calendar, VaultCalendar::sources).await?;
        let permission = Self::account(&calendar)
            .await?
            .and_then(|row| mirror::account_permission(&row));
        let reason = |account: &str| match permission.as_deref() {
            Some("full_access") if account == ACCOUNT_ID => None,
            Some("denied" | "restricted" | "write_only") => Some(ReconnectReason::Rejected),
            _ => Some(ReconnectReason::Missing),
        };
        Ok(provider_status::build(PROVIDER, &sources, Some(&reason)))
    }

    /// `connectApple`: the only place the macOS dialog can appear, and only when the user has
    /// never answered. Denied, restricted and write-only save nothing on a first connect and
    /// answer why. `Ok(None)` is connected; `Ok(Some(code))` the code the panel localizes.
    pub async fn connect(&self, open: &OpenVault) -> Result<Option<String>, PassError> {
        let bridge = match self.eventkit.load().await {
            Load::Available(bridge) => bridge,
            Load::UnsupportedPlatform => return Ok(Some("unsupported_platform".to_owned())),
            Load::Unavailable => return Ok(Some(UNAVAILABLE.to_owned())),
        };
        let asked = async {
            let status = bridge.authorization_status().await?;
            if status == AuthorizationStatus::NotDetermined {
                return bridge.request_full_access().await;
            }
            Ok(status)
        };
        let permission = match asked.await {
            Ok(permission) => permission,
            Err(error) => {
                let code = PassError::Bridge(error).code();
                tracing::warn!(scope = SCOPE, code, "macOS Calendar access check failed");
                return Ok(Some(code.to_owned()));
            }
        };
        let calendar = self.calendar(open).await?;
        if let Some(denied) = mirror::permission_error_code(permission) {
            // An existing connection learns the new state and drops its mirror, as a revoke the
            // runner sees does (Electron only records it, so the events stayed until the next
            // pass); a first connect saves nothing.
            if Self::account(&calendar).await?.is_some() {
                sync::permission_loss(&calendar, permission, &self.on_changed).await?;
            }
            return Ok(Some(denied));
        }
        let create = AccountState {
            create: Some(mirror::account_seed(Utc::now().timestamp_millis())),
            ..sync::state(Some(permission))
        };
        sync::record_account(&calendar, create, &self.on_changed).await?;
        match self.request_pass(open).await? {
            Some(Outcome::Failed { code, .. }) => Ok(Some(code)),
            _ => {
                tracing::info!(scope = SCOPE, "macOS Calendar connected");
                Ok(None)
            }
        }
    }

    /// `refreshApple`: a pass now; nothing to do without a connection.
    pub async fn refresh(&self, open: &OpenVault) -> Result<Option<String>, PassError> {
        let calendar = self.calendar(open).await?;
        if Self::account(&calendar).await?.is_none() {
            return Ok(None);
        }
        Ok(match self.request_pass(open).await? {
            Some(Outcome::Ok { .. }) => None,
            Some(Outcome::Failed { code, .. }) => Some(code),
            None => Some(super::AccessError::Failed.as_str().to_owned()),
        })
    }

    /// Disconnect: stop watching and stop the helper, wait for a pass in flight, then every row
    /// this provider wrote leaves this device. Nothing is enqueued.
    pub async fn disconnect(&self, open: &OpenVault) -> Result<(), PassError> {
        self.release().await;
        let calendar = self.calendar(open).await?;
        let ids = blocking(&calendar, |c| {
            let ids: Vec<String> = c
                .device_sources(PROVIDER.to_owned())?
                .into_iter()
                .map(|row| row.id)
                .collect();
            c.device_source_remove(ids.clone())?;
            Ok(ids)
        })
        .await?;
        for id in ids {
            (self.on_changed)(CalendarChange::Source(id));
        }
        Ok(())
    }

    /// `releaseAppleCalendarBridge`: resolves once any pass in flight has ended.
    async fn release(&self) {
        self.generation.fetch_add(1, Ordering::SeqCst);
        {
            let mut watch = self.watch();
            watch.bridge = None;
            watch.last_full_read = None;
        }
        self.eventkit.dispose().await;
        drop(self.pass.lock().await);
    }

    /// `syncOneSource`: one calendar's read now (its Retry, or a hidden calendar shown again).
    /// `None` on success, else the panel's code; the outcome is on the row too.
    pub async fn sync_source(&self, open: &OpenVault, source_id: &str) -> Option<String> {
        let Load::Available(bridge) = self.eventkit.load().await else {
            return Some(UNAVAILABLE.to_owned());
        };
        let only = [source_id.to_owned()];
        let read = async {
            let calendar = self.calendar(open).await?;
            let _pass = self.pass.lock().await;
            sync::sync_events(
                &calendar,
                &bridge,
                Some(&only),
                Utc::now(),
                &self.on_changed,
            )
            .await
        };
        read.await.err().map(|error| {
            tracing::warn!(scope = SCOPE, code = error.code(), %error, "reading a macOS calendar failed");
            error.code().to_owned()
        })
    }

    /// `requestAppleCalendarPass`: a full pass, after any pass in flight. `None` when there is
    /// no connection, or a disconnect came first.
    pub async fn request_pass(&self, open: &OpenVault) -> Result<Option<Outcome>, PassError> {
        let generation = self.generation.load(Ordering::SeqCst);
        let calendar = self.calendar(open).await?;
        let _pass = self.pass.lock().await;
        if generation != self.generation.load(Ordering::SeqCst)
            || Self::account(&calendar).await?.is_none()
        {
            return Ok(None);
        }
        let bridge = match self.eventkit.load().await {
            Load::Available(bridge) => bridge,
            Load::UnsupportedPlatform | Load::Unavailable => {
                self.record_unavailable(&calendar).await;
                return Ok(Some(Outcome::Failed {
                    permission: None,
                    code: UNAVAILABLE.to_owned(),
                }));
            }
        };
        let outcome = sync::run_pass(&calendar, &bridge, &self.on_changed).await;
        if generation != self.generation.load(Ordering::SeqCst) {
            return Ok(Some(outcome));
        }
        let mut watch = self.watch();
        watch.last_full_read = Some(Instant::now());
        match &outcome {
            Outcome::Ok { .. } => watch.bridge = Some(bridge),
            Outcome::Failed {
                permission: Some(p),
                ..
            } if *p != AuthorizationStatus::FullAccess => watch.bridge = None,
            Outcome::Failed { .. } => {}
        }
        Ok(Some(outcome))
    }

    async fn record_unavailable(&self, calendar: &Arc<VaultCalendar>) {
        let state = AccountState {
            error: Some(Some(UNAVAILABLE.to_owned())),
            ..AccountState::default()
        };
        if let Err(error) = sync::record_account(calendar, state, &self.on_changed).await {
            tracing::warn!(scope = SCOPE, %error, "could not record macOS Calendar as unavailable");
        }
    }

    /// `tickAppleCalendarRunner`: re-checks the permission; a loss purges the mirror, a grant or
    /// a stale read runs a pass.
    pub async fn tick(&self, open: &OpenVault) -> Result<(), PassError> {
        let generation = self.generation.load(Ordering::SeqCst);
        let calendar = self.calendar(open).await?;
        let Some(account) = Self::account(&calendar).await? else {
            self.watch().bridge = None;
            return Ok(());
        };
        let Load::Available(bridge) = self.eventkit.load().await else {
            self.record_unavailable(&calendar).await;
            return Ok(());
        };
        // A disconnect since the account check: spawning the helper now would outlive it.
        if generation != self.generation.load(Ordering::SeqCst) {
            return Ok(());
        }
        let permission = bridge.authorization_status().await;
        // Disconnected while this check waited: leave the new state alone.
        if generation != self.generation.load(Ordering::SeqCst) {
            return Ok(());
        }
        let Ok(permission) = permission else {
            self.record_unavailable(&calendar).await;
            return Ok(());
        };
        let previous = mirror::account_permission(&account);
        if permission != AuthorizationStatus::FullAccess {
            self.watch().bridge = None;
            if previous.as_deref() != Some(mirror::status_name(permission)) {
                sync::permission_loss(&calendar, permission, &self.on_changed).await?;
            }
            return Ok(());
        }
        let stale = {
            let mut watch = self.watch();
            watch.bridge = Some(bridge);
            watch
                .last_full_read
                .is_none_or(|at| at.elapsed() >= FULL_READ)
        };
        if previous.as_deref() != Some("full_access") || stale {
            self.request_pass(open).await?;
        }
        Ok(())
    }

    /// `startAppleCalendarRunner` on macOS: the runner starts with every open and stops with
    /// every close.
    pub fn register(self: &Arc<Self>, session: &Session) {
        if !self.eventkit.supported() {
            return;
        }
        let apple = self.clone();
        session.on_open(
            "calendar-eventkit",
            OpenStage::SyncStart,
            Arc::new(move |open| {
                apple.start(open);
                Ok(())
            }),
        );
        let apple = self.clone();
        session.on_close("calendar-eventkit", Arc::new(move |_| apple.stop()));
    }

    /// Stops the runner and the helper (app shutdown or a vault close).
    pub fn stop(&self) {
        let running = self.watch().running.take();
        if let Some(token) = running {
            token.cancel();
        }
        self.generation.fetch_add(1, Ordering::SeqCst);
        {
            // `releaseAppleCalendarBridge`: the next vault starts unwatched and reads at once.
            let mut watch = self.watch();
            watch.bridge = None;
            watch.last_full_read = None;
        }
        // Taken now, so a reopen's first check loads a new bridge instead of this one. A load in
        // progress holds the lock: dispose whatever it loads once it lets go.
        match self.eventkit.bridge.try_lock() {
            Ok(mut loaded) => {
                if let Some(bridge) = loaded.take() {
                    self.runtime.spawn(async move { bridge.dispose().await });
                }
            }
            Err(_) => {
                let eventkit = self.eventkit.clone();
                self.runtime.spawn(async move { eventkit.dispose().await });
            }
        }
    }

    fn start(self: &Arc<Self>, open: &OpenVault) {
        let token = CancellationToken::new();
        if let Some(previous) = self.watch().running.replace(token.clone()) {
            previous.cancel();
        }
        let (apple, open) = (self.clone(), open.clone());
        self.runtime.spawn(async move {
            tokio::select! {
                () = token.cancelled() => {}
                () = apple.run(&open) => {}
            }
        });
    }

    async fn run(&self, open: &OpenVault) {
        let mut changes: Option<(Arc<Bridge>, tokio::sync::broadcast::Receiver<()>)> = None;
        let mut next_tick = tokio::time::Instant::now();
        loop {
            if tokio::time::Instant::now() >= next_tick {
                if let Err(error) = self.tick(open).await {
                    tracing::warn!(scope = SCOPE, %error, "macOS Calendar check failed");
                }
                next_tick = tokio::time::Instant::now() + TICK;
            }
            let watched = self.watch().bridge.clone();
            changes = match (watched, changes) {
                (Some(bridge), Some((current, rx))) if Arc::ptr_eq(&bridge, &current) => {
                    Some((current, rx))
                }
                (Some(bridge), _) => {
                    let rx = bridge.subscribe_changed().await;
                    Some((bridge, rx))
                }
                (None, _) => None,
            };
            let changed = async {
                match changes.as_mut() {
                    Some((_, rx)) => rx.recv().await,
                    None => std::future::pending().await,
                }
            };
            tokio::select! {
                () = tokio::time::sleep_until(next_tick) => continue,
                received = changed => {
                    if matches!(received, Err(RecvError::Closed)) {
                        changes = None;
                        continue;
                    }
                }
            }
            // Debounced: a burst of notifications runs one pass.
            if let Some((_, rx)) = changes.as_mut() {
                loop {
                    match tokio::time::timeout(CHANGE_DEBOUNCE, rx.recv()).await {
                        Err(_) | Ok(Err(RecvError::Closed)) => break,
                        Ok(_) => {}
                    }
                }
            }
            if let Err(error) = self.request_pass(open).await {
                tracing::warn!(scope = SCOPE, %error, "macOS Calendar pass after a change failed");
            }
        }
    }
}

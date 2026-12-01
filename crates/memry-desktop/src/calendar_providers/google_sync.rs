//! The Google pull (`google/sync-service.ts` `syncGoogleCalendarNow`, `syncGoogleCalendarSource`)
//! and its runner (`google/google-sync-runner.ts`): every selected Google calendar of an account
//! this device holds a token for is listed (a sync token, else 90 days back and 365 ahead) and
//! the core applies the answer (`VaultCalendar::google_pull`). A refused or missing sync
//! token pulls the calendar in full; a token refused before it ever worked suspends incremental
//! requests for a week (`incremental-sync-state.ts`). One calendar failing marks its row and the
//! pass goes on.
//! Each pass first reads every such account's calendar list onto its rows
//! (`discoverGoogleCalendarSources`) and, unless the one-way mode is on, makes sure the account
//! has its Memry-managed `memrynote` calendar (`ensureMemryCalendarSource`), the push target of
//! an item nothing else routes.
//!
//! The runner is owned by the session like [`super::runner::CalendarRunner`]: the open hook and a
//! connect start it, a close, a disconnect of every account and the `stop-schedulers` step stop
//! it, so no pull outlives its vault. A wake and a focus of the main window ask the polling task
//! for a pass now (`triggerGoogleCalendarSyncNow`), within Electron's cooldowns. A local change
//! asks it for the push alone (`scheduleGoogleCalendarSourceSync`), with no cooldown.

use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, TryRecvError};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use memry_core::api::calendar_records::CalendarSourceRecord;
use tokio::runtime::Handle;
use tokio::sync::{Notify, broadcast};
use tokio_util::sync::CancellationToken;

use super::google::auth::PROVIDER;
use super::google_accounts::{GoogleAccountError, GoogleAccounts, blocking};
use super::runner::STOP_WAIT;
use crate::session::{OpenStage, OpenVault, Session};
use crate::shell::power::PowerEvent;
use crate::shell::shutdown::StepFn;

/// `RUN_INTERVAL_MS`.
pub const TICK: Duration = Duration::from_secs(5 * 60);
pub(super) const SCOPE: &str = "calendar_google_sync";

/// What a pass changed (`emitCalendarChanged`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CalendarChange {
    /// A calendar row whose answer listed events, that a failure was written to, or that the
    /// calendar list added or changed (`entityType: 'calendar_source'`). Listed events need not have changed: Electron sends one
    /// after every successful pass.
    Source(String),
    /// A Memry event a Google edit was written onto (`entityType: 'calendar_event'`,
    /// `write-engine.ts` `applyGoogleCalendarWriteback`), or that a provider's remote delete
    /// removed (`applyProviderDelete`).
    Event(String),
}

pub type OnCalendarChanged = Arc<dyn Fn(CalendarChange) + Send + Sync>;

pub struct GoogleSync {
    accounts: Arc<GoogleAccounts>,
    /// `runExclusive(GOOGLE_SYNC_KEY)` (`sync-service.ts:663-666`): a pass while one runs is
    /// skipped. A push alone does not hold it (`local-sync-effects.ts:21-24` takes no key), so a
    /// manual pass asked during a push runs after it.
    running: tokio::sync::Mutex<()>,
    /// One pass or push sends at a time, so no queued item is written to Google twice.
    sending: tokio::sync::Mutex<()>,
    on_changed: OnCalendarChanged,
}

impl GoogleSync {
    pub fn new(accounts: Arc<GoogleAccounts>, on_changed: OnCalendarChanged) -> Arc<Self> {
        Arc::new(Self {
            accounts,
            running: tokio::sync::Mutex::new(()),
            sending: tokio::sync::Mutex::new(()),
            on_changed,
        })
    }

    pub(super) fn accounts(&self) -> &Arc<GoogleAccounts> {
        &self.accounts
    }

    pub(super) fn changed(&self, change: CalendarChange) {
        (self.on_changed)(change);
    }

    /// `hasGoogleCalendarConnection`.
    pub async fn connected(&self, open: &OpenVault) -> Result<bool, GoogleAccountError> {
        Ok(!self.accounts.local_accounts(open).await?.is_empty())
    }

    /// `scheduleGoogleCalendarSourceSync` (`local-sync-effects.ts`): only the push of what local
    /// changes queued, with no calendar list and no pull, so a change that queued nothing for
    /// Google sends no request. An item whose target calendar is not made yet waits for a pass.
    pub async fn push_now(&self, open: &OpenVault) -> Result<(), GoogleAccountError> {
        let _sending = self.sending.lock().await;
        let local = self.accounts.local_accounts(open).await?;
        if local.is_empty() {
            return Ok(());
        }
        let calendar = self.accounts.calendar(open).await?;
        let reader = calendar.clone();
        let sources = blocking(move || reader.sources()).await??;
        self.drain(open, &calendar, &sources, &local)
            .await
            .map(drop)
    }

    /// `syncGoogleCalendarNow`: the first calendar's failure is returned after the pass.
    pub async fn sync_now(&self, open: &OpenVault) -> Result<(), GoogleAccountError> {
        let Ok(_running) = self.running.try_lock() else {
            return Ok(());
        };
        let _sending = self.sending.lock().await;
        let local = self.accounts.local_accounts(open).await?;
        if local.is_empty() {
            return Ok(());
        }
        // `syncGoogleCalendarNow` :671-683: the calendar list every pass, before the sources are
        // read, so a calendar created in Google shows up without a reconnect. A failure is logged
        // and the pass goes on. Then (:689-697) each account's Memry-managed calendar, the push
        // target of an item nothing else routes, unless the one-way mode is on: creating it is a
        // write to Google.
        let calendar = self.accounts.calendar(open).await?;
        let push = super::google_push::push_enabled(&calendar).await?;
        let mut accounts: Vec<&String> = local.iter().collect();
        accounts.sort();
        for account in accounts {
            let listed = match self.accounts.discover(open, account).await {
                Ok((written, listed)) => {
                    for id in written {
                        (self.on_changed)(CalendarChange::Source(id));
                    }
                    listed
                }
                // Without the list no calendar is looked for or created this pass: the name is
                // looked up in it before one is created.
                Err(error) => {
                    tracing::warn!(scope = SCOPE, "Calendar discovery failed: {error}");
                    continue;
                }
            };
            if !push {
                continue;
            }
            match self.accounts.ensure_memry(open, account, listed).await {
                Ok(Some(id)) => (self.on_changed)(CalendarChange::Source(id)),
                Ok(None) => {}
                // Items with no other target wait in the queue for a later pass.
                Err(error) => {
                    tracing::warn!(
                        scope = SCOPE,
                        "The memrynote calendar is not ready: {error}"
                    );
                }
            }
        }
        let reader = calendar.clone();
        let sources = blocking(move || reader.sources()).await??;
        // The push goes first, so a pass sends the local edits before it lists Google's.
        if let Err(error) = self.drain(open, &calendar, &sources, &local).await {
            tracing::warn!(scope = SCOPE, "Google Calendar push failed: {error}");
        }
        let mut first = None;
        for source in sources.iter().filter(|s| pulled(s, &local)) {
            match self.sync_source(&calendar, source).await {
                Ok(pulled) => {
                    for id in pulled.events {
                        (self.on_changed)(CalendarChange::Event(id));
                    }
                    if pulled.listed > 0 {
                        (self.on_changed)(CalendarChange::Source(source.id.clone()));
                    }
                }
                Err(error) => {
                    tracing::warn!(
                        scope = SCOPE,
                        source = %source.id,
                        "Google calendar sync failed; continuing with the other calendars: {error}"
                    );
                    let (writer, id, text) =
                        (calendar.clone(), source.id.clone(), error.to_string());
                    blocking(move || writer.provider_source_failed(id, &text)).await??;
                    (self.on_changed)(CalendarChange::Source(source.id.clone()));
                    first.get_or_insert(error);
                }
            }
        }
        first.map_or(Ok(()), Err)
    }
}

/// A selected, live, non-Memry calendar of an account connected here.
fn pulled(source: &CalendarSourceRecord, local: &HashSet<String>) -> bool {
    source.provider == PROVIDER
        && source.kind == "calendar"
        && source.archived_at.is_none()
        && source.is_selected
        && !source.is_memry_managed
        && source
            .account_id
            .as_deref()
            .is_some_and(|account| local.contains(account))
}

/// Why a pass is asked for now (`triggerGoogleCalendarSyncNow(reason)`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Trigger {
    /// `powerMonitor` `resume` (`system-resume`).
    Resume,
    /// The main window gained focus (`WINDOW_FOCUS_REASON`).
    Focus,
}

impl Trigger {
    /// `TRIGGER_COOLDOWN_MS`, and `FOCUS_TRIGGER_COOLDOWN_MS` for a focus: since the last trigger
    /// of any reason that got past its cooldown.
    fn cooldown(self) -> Duration {
        match self {
            Self::Resume => Duration::from_secs(10),
            Self::Focus => Duration::from_secs(2 * 60),
        }
    }
}

/// What a [`GoogleRunner::trigger`] did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Triggered {
    /// The polling task runs a pass now.
    Pass,
    /// No task polls: no vault open, no account connected here, signed out or shut down.
    NotPolling,
    Cooldown,
    /// A pass runs now; the trigger coalesces into it (`runExclusive` skips).
    Busy,
}

struct Running {
    vault: OpenVault,
    cancel: CancellationToken,
    /// Disconnected once the task has ended.
    ended: mpsc::Receiver<()>,
    /// Wakes the task from its wait between passes.
    wake: Arc<Notify>,
    /// The task waits between passes, ready for `wake`.
    idle: Arc<AtomicBool>,
    /// A local change waits for its push: the task pushes before it waits again.
    owed: Arc<AtomicBool>,
    /// A trigger asked for a whole pass, not the push alone.
    whole: Arc<AtomicBool>,
}

impl Running {
    fn alive(&self) -> bool {
        matches!(self.ended.try_recv(), Err(TryRecvError::Empty))
    }
}

#[derive(Default)]
struct State {
    halted: bool,
    running: Option<Running>,
    /// `lastTriggerAt`.
    last_trigger: Option<Instant>,
}

/// `startGoogleCalendarSyncRunner` / `stopGoogleCalendarSyncRunner`.
pub struct GoogleRunner {
    sync: Arc<GoogleSync>,
    /// A start polls only the vault open now.
    session: Session,
    runtime: Handle,
    tick: Duration,
    state: Mutex<State>,
}

impl GoogleRunner {
    /// `tick` is [`TICK`] in the app.
    pub fn new(
        sync: Arc<GoogleSync>,
        session: Session,
        runtime: Handle,
        tick: Duration,
    ) -> Arc<Self> {
        Arc::new(Self {
            sync,
            session,
            runtime,
            tick,
            state: Mutex::new(State::default()),
        })
    }

    pub fn sync(&self) -> &Arc<GoogleSync> {
        &self.sync
    }

    /// Starts with every open and stops with every close; a socket calendar hint asks for a pass.
    pub fn register(self: &Arc<Self>) {
        let runner = self.clone();
        self.session.on_calendar_hint(Arc::new(move |_| {
            runner.pull_soon();
        }));
        let runner = self.clone();
        self.session.on_open(
            "calendar-google-runner",
            OpenStage::SyncStart,
            Arc::new(move |open| {
                runner.start(open);
                Ok(())
            }),
        );
        let runner = self.clone();
        self.session.on_close(
            "calendar-google",
            Arc::new(move |_| {
                runner.stop(STOP_WAIT);
            }),
        );
    }

    /// The `stop-schedulers` step: stops the task and keeps any later start from running.
    pub fn shutdown_step(self: &Arc<Self>) -> StepFn {
        let runner = self.clone();
        Arc::new(move |_, deadline| {
            let runner = runner.clone();
            Box::pin(async move {
                lock(&runner.state).halted = true;
                let wait = deadline.cap(STOP_WAIT);
                let stopped = tokio::task::spawn_blocking(move || runner.stop(wait))
                    .await
                    .map_err(|error| error.to_string())?;
                if stopped {
                    Ok(())
                } else {
                    Err("the Google Calendar runner did not stop in time".to_owned())
                }
            })
        })
    }

    /// A no-op while it already polls `open`, and when `open` is no longer the open vault (a
    /// caller that awaited meanwhile must not replace the runner the new vault started).
    /// Otherwise the first pass runs at once, then one every tick; with no account connected
    /// here the task ends at once, as Electron's start returns before arming its interval.
    pub fn start(&self, open: &OpenVault) {
        let mut state = lock(&self.state);
        if state.halted {
            return;
        }
        // Under the state lock: a switch's close hook stops after this start, and its open hook
        // starts after `current` names the new vault.
        if !self
            .session
            .current()
            .is_some_and(|current| Arc::ptr_eq(&current.vault, &open.vault))
        {
            return;
        }
        if let Some(running) = &state.running
            && running.alive()
            && Arc::ptr_eq(&running.vault.vault, &open.vault)
        {
            return;
        }
        if let Some(previous) = state.running.take() {
            previous.cancel.cancel();
        }
        let cancel = CancellationToken::new();
        let (ended_tx, ended) = mpsc::channel::<()>();
        let (wake, idle) = (Arc::new(Notify::new()), Arc::new(AtomicBool::new(false)));
        let (owed, whole) = (
            Arc::new(AtomicBool::new(false)),
            Arc::new(AtomicBool::new(false)),
        );
        let (sync, vault, token, tick) =
            (self.sync.clone(), open.clone(), cancel.clone(), self.tick);
        let (waker, waiting) = (wake.clone(), idle.clone());
        let (owing, asked) = (owed.clone(), whole.clone());
        self.runtime.spawn(async move {
            let _ended = ended_tx;
            match sync.connected(&vault).await {
                Ok(true) => {}
                Ok(false) => return,
                Err(error) => {
                    tracing::warn!(
                        scope = SCOPE,
                        "Google Calendar runner did not start: {error}"
                    );
                    return;
                }
            }
            let mut push_only = false;
            // `setInterval(runPeriodicSync)` (`google-sync-runner.ts:164`) fires whatever local
            // pushes do, so only a whole pass moves the next one: steady inbox writes cannot
            // hold back the pull.
            let mut next_whole = tokio::time::Instant::now();
            loop {
                let pass = async {
                    if push_only {
                        sync.push_now(&vault).await
                    } else {
                        sync.sync_now(&vault).await
                    }
                };
                tokio::select! {
                    () = token.cancelled() => break,
                    outcome = pass => if let Err(error) = outcome {
                        tracing::warn!(scope = SCOPE, "Google Calendar sync pass failed: {error}");
                    },
                }
                if !push_only {
                    next_whole = tokio::time::Instant::now() + tick;
                }
                // Registered before `idle` reads true, so no trigger that sees it is lost.
                let woken = waker.notified();
                tokio::pin!(woken);
                woken.as_mut().enable();
                waiting.store(true, Ordering::SeqCst);
                // Read after `idle` is set: a change or a hint that found the task busy runs now.
                if !owing.load(Ordering::SeqCst) && !asked.load(Ordering::SeqCst) {
                    tokio::select! {
                        () = token.cancelled() => break,
                        () = tokio::time::sleep_until(next_whole) => {}
                        () = &mut woken => {}
                    }
                }
                waiting.store(false, Ordering::SeqCst);
                // The tick, a wake and a focus run the whole pass, which pushes first.
                let whole = asked.swap(false, Ordering::SeqCst)
                    || tokio::time::Instant::now() >= next_whole;
                push_only = owing.swap(false, Ordering::SeqCst) && !whole;
            }
        });
        state.running = Some(Running {
            vault: open.clone(),
            cancel,
            ended,
            wake,
            idle,
            owed,
            whole,
        });
    }

    /// `triggerGoogleCalendarSyncNow(reason)`: a pass now from the polling task, unless none
    /// polls, the reason's cooldown has not passed, or a pass runs (it coalesces into that one).
    pub fn trigger(&self, reason: Trigger) -> Triggered {
        self.trigger_at(reason, Instant::now())
    }

    /// [`Self::trigger`] at `now`.
    pub fn trigger_at(&self, reason: Trigger, now: Instant) -> Triggered {
        let mut state = lock(&self.state);
        let Some((wake, idle, whole)) = state
            .running
            .as_ref()
            .filter(|running| running.alive())
            .map(|running| {
                let (wake, idle) = (running.wake.clone(), running.idle.clone());
                (wake, idle, running.whole.clone())
            })
        else {
            return Triggered::NotPolling;
        };
        if state
            .last_trigger
            .is_some_and(|last| now.saturating_duration_since(last) < reason.cooldown())
        {
            return Triggered::Cooldown;
        }
        state.last_trigger = Some(now);
        if !idle.load(Ordering::SeqCst) {
            return Triggered::Busy;
        }
        whole.store(true, Ordering::SeqCst);
        wake.notify_waiters();
        Triggered::Pass
    }

    /// `scheduleGoogleCalendarSourceSync` after a local change: the polling task pushes what the
    /// change queued now, or right after the pass it runs, which coalesces a burst of changes into
    /// one push. No cooldown, and none moved; the next periodic pass stays where it was. With no
    /// task polling (no account connected here) nothing is scheduled; the change stays queued for
    /// the next pass.
    pub fn push_soon(&self) -> Triggered {
        self.soon(|running| &running.owed)
    }

    /// A `calendar_changes_available` frame (`engine.ts:1122`): a whole pass now, or right after
    /// the one that runs (it may have listed the calendar before the change); a burst coalesces
    /// into one. No cooldown; with no task polling (no account here) nothing is scheduled.
    pub fn pull_soon(&self) -> Triggered {
        self.soon(|running| &running.whole)
    }

    fn soon(&self, flag: fn(&Running) -> &AtomicBool) -> Triggered {
        let state = lock(&self.state);
        let Some(running) = state.running.as_ref().filter(|running| running.alive()) else {
            return Triggered::NotPolling;
        };
        // Set before `idle` is read; the task reads it after setting `idle`, so one side sees it.
        flag(running).store(true, Ordering::SeqCst);
        if !running.idle.load(Ordering::SeqCst) {
            return Triggered::Busy;
        }
        running.wake.notify_waiters();
        Triggered::Pass
    }

    /// Triggers a pass at every wake (`powerMonitor.on('resume')`); a lagged receiver may have
    /// missed one. Ends with the power channel.
    pub fn listen(self: &Arc<Self>, mut power: broadcast::Receiver<PowerEvent>) {
        let runner = self.clone();
        self.runtime.spawn(async move {
            loop {
                match power.recv().await {
                    Ok(PowerEvent::Resume) | Err(broadcast::error::RecvError::Lagged(_)) => {
                        runner.trigger(Trigger::Resume);
                    }
                    Ok(_) => {}
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
        });
    }

    /// Cancels the task and waits at most `wait` for it to end. `true` when none runs any more.
    pub fn stop(&self, wait: Duration) -> bool {
        let Some(running) = lock(&self.state).running.take() else {
            return true;
        };
        running.cancel.cancel();
        match running.ended.recv_timeout(wait) {
            Ok(()) | Err(RecvTimeoutError::Disconnected) => true,
            Err(RecvTimeoutError::Timeout) => {
                tracing::warn!(
                    scope = SCOPE,
                    ?wait,
                    "the Google Calendar runner overran its stop"
                );
                false
            }
        }
    }

    /// Sign-out (`session-teardown.ts:61-75`): the runner stops, every Google account of the open
    /// vault is revoked and forgotten (its rows stay), then the runner starts again, which ends
    /// at once with no token left. Nothing to forget with no vault open.
    pub async fn sign_out(self: &Arc<Self>) {
        let runner = self.clone();
        if let Err(error) = tokio::task::spawn_blocking(move || runner.stop(STOP_WAIT)).await {
            tracing::warn!(
                scope = SCOPE,
                "the Google Calendar runner did not stop: {error}"
            );
        }
        let Some(open) = self.session.current() else {
            return;
        };
        if let Err(error) = self.sync.accounts.forget_local(&open).await {
            tracing::warn!(scope = SCOPE, "Google Calendar sign-out failed: {error}");
        }
        self.start(&open);
    }

    /// `disconnectGoogle`: with every account going the runner stops first
    /// (`stopGoogleCalendarSyncRunner`), so no pass reads a token being forgotten; one account's
    /// calendars drop out of the next pass with its token, and the core refuses a pass's answer
    /// for a disconnected calendar.
    pub async fn disconnect(
        self: &Arc<Self>,
        open: &OpenVault,
        account_id: Option<&str>,
    ) -> Result<usize, GoogleAccountError> {
        if account_id.is_none() {
            let runner = self.clone();
            blocking(move || runner.stop(STOP_WAIT)).await?;
        }
        self.sync.accounts.disconnect(open, account_id).await
    }

    /// A task is polling (it has not ended on its own).
    pub fn is_running(&self) -> bool {
        lock(&self.state)
            .running
            .as_ref()
            .is_some_and(Running::alive)
    }

    /// A task polls and waits between passes.
    pub fn is_idle(&self) -> bool {
        lock(&self.state)
            .running
            .as_ref()
            .is_some_and(|r| r.alive() && r.idle.load(Ordering::SeqCst))
    }
}

fn lock(state: &Mutex<State>) -> std::sync::MutexGuard<'_, State> {
    state.lock().unwrap_or_else(PoisonError::into_inner)
}

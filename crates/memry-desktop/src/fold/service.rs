//! `FoldService` (Electron's `fold-service.ts` and `note-fold/index.ts`): folds the open vault's
//! notes and journal days, and has a model write the Key, Takeaway and Topic lines of the
//! chunks it has not written yet. It binds to every vault open (`note-fold-start`) and lets go
//! of the vault when it closes (`note-fold-stop`), as Electron builds a service per open.
//!
//! The Brief is picked again on every run and never cached; `note_fold_chunks` holds only what
//! a model wrote, keyed by chunk hash, language and model, and rows older than 90 days go at
//! every open. A note the renderer opened regenerates its changed chunks 30 s after its last
//! change. Sustained failures, quota/auth errors, or rolling window budget exhaustion pause
//! unattended dispatching and persist that pause in device-local vault settings across restarts.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use memry_core::domain::fold_chunks::ChunkKey;
use memry_core::seams::secure_store::SecureStore;
use tokio::runtime::Handle;
use tokio::sync::broadcast::Receiver;
use tokio::sync::broadcast::error::RecvError;

use super::engine::prepare;
use super::guard::{FoldLimits, load_pause};
use super::invalid_chunks::load_invalid_chunks;
use super::lookup::{Folded, blocking, fold, source};
use super::queue::{
    FoldBackend, FoldLastRun, FoldWriter, NoteIds, PersistFlags, Queue, StartNext, execute, job_key,
};
use super::sections::ParsedChunk;
use super::state::{QueueDecision, State, system_now_ms};
use super::tokens::Zone;
use super::{FoldLayers, FoldLevel, FoldStatus};
use crate::ai::features;
use crate::notes::error::NotesError;
use crate::notes::service::NotesService;
use crate::session::{OpenStage, OpenVault, Session, lock};
use crate::settings::SettingsService;
use crate::vault::consumer::Applied;

const SCOPE: &str = "NoteFold";

/// How long a note rests after a change before its changed chunks regenerate (`FOLD_IDLE_MS`).
pub const FOLD_IDLE: Duration = Duration::from_secs(30);
/// Cached chunks older than this go at every open (`CHUNK_RETENTION_MS`).
pub const CHUNK_RETENTION: Duration = Duration::from_secs(90 * 24 * 60 * 60);

/// Tells the windows a note's fold changed (`note-fold:updated`); they fetch it again.
pub type OnUpdated = Arc<dyn Fn(&str) + Send + Sync>;
/// Epoch-millisecond clock; production uses [`system_now_ms`], tests inject a deterministic one.
pub type Clock = Arc<dyn Fn() -> i64 + Send + Sync>;

pub struct FoldService {
    notes: Arc<NotesService>,
    store: Arc<dyn SecureStore>,
    settings: SettingsService,
    backend: Arc<dyn FoldBackend>,
    runtime: Handle,
    on_updated: OnUpdated,
    idle: Duration,
    clock: Clock,
    /// Serializes device-local pause writes so out-of-order tasks never resurrect cleared state.
    persist_lock: Arc<Mutex<()>>,
    state: Mutex<State>,
}

impl FoldService {
    pub fn new(
        notes: Arc<NotesService>,
        store: Arc<dyn SecureStore>,
        settings: SettingsService,
        backend: Arc<dyn FoldBackend>,
        runtime: Handle,
        on_updated: OnUpdated,
    ) -> Arc<Self> {
        Self::with_idle(
            notes, store, settings, backend, runtime, on_updated, FOLD_IDLE,
        )
    }

    /// [`Self::new`] with another idle window, for tests.
    pub fn with_idle(
        notes: Arc<NotesService>,
        store: Arc<dyn SecureStore>,
        settings: SettingsService,
        backend: Arc<dyn FoldBackend>,
        runtime: Handle,
        on_updated: OnUpdated,
        idle: Duration,
    ) -> Arc<Self> {
        Self::with_config(
            notes,
            store,
            settings,
            backend,
            runtime,
            on_updated,
            idle,
            FoldLimits::default(),
            Arc::new(system_now_ms),
        )
    }

    /// [`Self::new`] with custom idle window, circuit-breaker/budget limits, and clock.
    #[allow(clippy::too_many_arguments)]
    pub fn with_config(
        notes: Arc<NotesService>,
        store: Arc<dyn SecureStore>,
        settings: SettingsService,
        backend: Arc<dyn FoldBackend>,
        runtime: Handle,
        on_updated: OnUpdated,
        idle: Duration,
        limits: FoldLimits,
        clock: Clock,
    ) -> Arc<Self> {
        Arc::new(Self {
            notes,
            store,
            settings,
            backend,
            runtime,
            on_updated,
            idle,
            clock,
            persist_lock: Arc::new(Mutex::new(())),
            state: Mutex::new(State {
                queue: Queue::with_limits(limits),
                ..State::default()
            }),
        })
    }

    fn now_ms(&self) -> i64 {
        (self.clock)()
    }

    /// Starts with every open, after the watcher; stops with every close.
    pub fn register(self: &Arc<Self>, session: &Session) {
        let service = self.clone();
        session.on_open(
            "note-fold-start",
            OpenStage::Defaults,
            Arc::new(move |vault| {
                service.start(vault);
                Ok(())
            }),
        );
        let service = self.clone();
        session.on_close("note-fold-stop", Arc::new(move |vault| service.stop(vault)));
    }

    /// `startNoteFold`: binds the service to `vault`, forgets the agent detection, restores any
    /// persisted pause state so restarts never immediately re-run a failing workload, and drops
    /// cached chunks older than [`CHUNK_RETENTION`].
    pub fn start(&self, vault: &OpenVault) {
        let cutoff = self.now_ms() - CHUNK_RETENTION.as_millis() as i64;
        let persisted = load_pause(&self.settings, vault);
        let invalid = load_invalid_chunks(&self.settings, vault, cutoff);
        lock(&self.state).reset(Some(vault.clone()), persisted, invalid);
        self.backend.forget();
        match vault.search.prune_fold_chunks(cutoff) {
            Ok(removed) => tracing::debug!(scope = SCOPE, removed, "pruned old fold chunks"),
            Err(error) => tracing::warn!(scope = SCOPE, "pruning fold chunks failed: {error}"),
        }
    }

    /// `stopNoteFold`: lets go of the vault, so its databases close with it.
    fn stop(&self, closing: &OpenVault) {
        // The hook can outlive its deadline. Detach only this open before waiting on a writer.
        let snapshot = {
            let mut state = lock(&self.state);
            if state
                .open
                .as_ref()
                .is_none_or(|open| !Arc::ptr_eq(&open.vault, &closing.vault))
            {
                return;
            }
            let generation = state.generation;
            let snapshot = state.take_pending(generation);
            state.reset(None, None, Default::default());
            snapshot
        };
        let _persist = lock(&self.persist_lock);
        if let Some(snapshot) = snapshot {
            snapshot.write(&self.settings);
        }
    }

    /// Clears persisted pause state and failure memory (called on explicit AI settings changes).
    pub fn clear_pause(&self) {
        let cleared = lock(&self.state).clear_pause();
        if let Some(generation) = cleared {
            self.persist_current_sync(generation);
        }
    }

    fn persist_current_sync(&self, generation: u64) {
        let _persist = lock(&self.persist_lock);
        let snapshot = lock(&self.state).take_pending(generation);
        if let Some(snapshot) = snapshot {
            snapshot.write(&self.settings);
        }
    }

    async fn persist_current(self: &Arc<Self>, generation: u64, changed: bool) {
        if !changed {
            return;
        }
        let this = self.clone();
        let _ = tokio::task::spawn_blocking(move || this.persist_current_sync(generation)).await;
    }

    /// `note-fold:get` for a reader who asked for `level`, which only goes into the failure log.
    pub async fn run(
        self: &Arc<Self>,
        note_id: &str,
        level: FoldLevel,
    ) -> Result<FoldLayers, NotesError> {
        let outcome = self.get(note_id).await;
        if let Err(error) = &outcome {
            tracing::warn!(scope = SCOPE, note_id, ?level, "fold failed: {error}");
        }
        outcome
    }

    /// `get`: the snapshot, with the local fallback where no model wrote yet, and the missing
    /// chunks queued. A note or day that does not exist (yet) reads as empty, so it does not fold.
    pub async fn get(self: &Arc<Self>, note_id: &str) -> Result<FoldLayers, NotesError> {
        loop {
            if let Some(layers) = self.get_once(note_id).await? {
                return Ok(layers);
            }
        }
    }

    async fn get_once(self: &Arc<Self>, note_id: &str) -> Result<Option<FoldLayers>, NotesError> {
        let (vault, generation) = {
            let mut state = lock(&self.state);
            let open = state.open.clone().ok_or(NotesError::Closed)?;
            state.seen.insert(note_id.to_owned());
            (open, state.generation)
        };
        let this = self.clone();
        let id = note_id.to_owned();
        let (fetched, ai, prepared) = blocking(move || {
            let fetched = source(&this.notes, &this.store, &vault, &id)?;
            let ai = features::read(&this.settings, Some(&vault))
                .map_err(|error| NotesError::SettingsUnreadable(error.to_string()))?;
            let prepared = prepare(fetched.as_deref().unwrap_or_default(), Zone::Local);
            Ok((fetched.is_some(), ai, prepared))
        })
        .await?;
        {
            let mut state = lock(&self.state);
            if state.generation == generation {
                if fetched {
                    state.unindexed.remove(note_id);
                } else {
                    state.unindexed.insert(note_id.to_owned());
                }
            }
        }
        let foldable = !prepared.sections.is_empty();
        let enabled = foldable && ai.enabled && ai.summarize_long_notes;
        let writer = match enabled {
            true => self.backend.writer(ai.summarize_agent).await,
            false => None,
        };
        let open = {
            let state = lock(&self.state);
            match &state.open {
                Some(open) if state.generation == generation => open.clone(),
                _ => return Ok(None),
            }
        };
        let prepared = Arc::new(prepared);
        for attempt in 0.. {
            let written = lock(&self.state).queue.writes;
            let (id, vault, prepared, lookup_writer) = (
                note_id.to_owned(),
                open.clone(),
                prepared.clone(),
                writer.clone(),
            );
            let Folded {
                mut layers,
                missing,
                language,
            } = blocking(move || fold(&id, &vault, &prepared, lookup_writer.as_ref())).await?;
            let (status, pause_reason, pause_detail) = if !foldable {
                (FoldStatus::Short, None, None)
            } else if !enabled {
                (FoldStatus::Off, None, None)
            } else if let Some(writer) = &writer {
                let seen = (attempt < 8).then_some(written);
                match self.queue_missing(note_id, generation, seen, &missing, &language, writer) {
                    Some(decision) => {
                        self.persist_current(generation, decision.persist).await;
                        for id in decision.notify.iter() {
                            (self.on_updated)(id);
                        }
                        (
                            decision.status,
                            decision.pause_reason,
                            decision.pause_detail,
                        )
                    }
                    None => continue,
                }
            } else {
                (FoldStatus::NoAgent, None, None)
            };
            layers.status = status;
            layers.pause_reason = pause_reason;
            layers.pause_detail = pause_detail;
            layers.agent = writer.map(|writer| writer.label);
            return Ok(Some(layers));
        }
        unreachable!("the last attempt queues whatever it read")
    }

    fn queue_missing(
        self: &Arc<Self>,
        note_id: &str,
        generation: u64,
        seen: Option<u64>,
        missing: &[ParsedChunk],
        language: &str,
        writer: &FoldWriter,
    ) -> Option<QueueDecision> {
        let mut state = lock(&self.state);
        let plain = |status, pause_reason, pause_detail| QueueDecision {
            status,
            pause_reason,
            pause_detail,
            persist: false,
            notify: NoteIds::default(),
        };
        if state.generation != generation {
            return Some(plain(FoldStatus::Writing, None, None));
        }
        let keys: Vec<String> = missing
            .iter()
            .map(|chunk| {
                job_key(&ChunkKey {
                    chunk_hash: chunk.hash.clone(),
                    language: language.to_owned(),
                    model_id: writer.model_id.clone(),
                })
            })
            .collect();
        let written_since =
            |key: &String| seen.is_some_and(|seen| state.queue.written_since(key, seen));
        if keys.iter().any(written_since) {
            return None;
        }
        state.opened.insert(note_id.to_owned());
        if missing.is_empty() {
            return Some(plain(FoldStatus::Ready, None, None));
        }
        if let Some(paused) = state.queue.guard.paused_for(&writer.model_id) {
            return Some(plain(
                FoldStatus::Paused,
                Some(paused.reason),
                paused.detail.clone(),
            ));
        }
        let mut persist = PersistFlags::default();
        if state.queue.guard.is_paused() {
            // Active agent changed since the pause was recorded: start fresh on the new one.
            state.queue.guard.clear_pause();
            state.queue.last_failure = None;
            persist.pause = true;
        }
        let Some((search, vault_id)) = state
            .open
            .as_ref()
            .map(|open| (open.search.clone(), open.vault_id.clone()))
        else {
            return Some(plain(FoldStatus::Writing, None, None));
        };
        for chunk in missing {
            state
                .queue
                .enqueue(note_id, chunk, language, writer, &search, &vault_id);
        }
        let (budget_paused, notify) = self.pump(&mut state);
        persist.pause |= budget_paused;
        let in_flight = keys.iter().any(|key| state.queue.jobs.contains_key(key));
        let failed = keys.iter().any(|key| state.queue.failed.contains_key(key));
        let (status, pause_reason, pause_detail) = if in_flight {
            (FoldStatus::Writing, None, None)
        } else if let Some(paused) = state.queue.guard.paused_for(&writer.model_id) {
            (
                FoldStatus::Paused,
                Some(paused.reason),
                paused.detail.clone(),
            )
        } else if failed {
            (FoldStatus::Failed, None, None)
        } else {
            (FoldStatus::Writing, None, None)
        };
        Some(QueueDecision {
            status,
            pause_reason,
            pause_detail,
            persist: state.mark_pending(persist),
            notify,
        })
    }

    fn pump(self: &Arc<Self>, state: &mut State) -> (bool, NoteIds) {
        let generation = state.generation;
        let now = self.now_ms();
        loop {
            match state.queue.start_next(now) {
                StartNext::Idle => return (false, NoteIds::default()),
                StartNext::BudgetPaused { notified } => {
                    state.abort_timers();
                    return (true, notified);
                }
                StartNext::Started(job) => {
                    let this = self.clone();
                    let key = job.key.clone();
                    let task = self.runtime.spawn(async move {
                        let outcome = execute(this.backend.as_ref(), &job, this.now_ms()).await;
                        let current_task = tokio::task::id();
                        let (notified, persist) = {
                            let mut state = lock(&this.state);
                            if state.generation != generation
                                || !state
                                    .queue
                                    .tasks
                                    .get(&job.key)
                                    .is_some_and(|handle| handle.id() == current_task)
                            {
                                return;
                            }
                            let finished = state.queue.finish(&job.key, &outcome, this.now_ms());
                            let mut notified = finished.notified;
                            let mut persist = finished.persist;
                            if finished.tripped {
                                state.abort_timers();
                            } else {
                                let (budget_paused, budget_notified) = this.pump(&mut state);
                                notified.extend_from(&budget_notified);
                                persist.pause |= budget_paused;
                            }
                            (notified, state.mark_pending(persist))
                        };
                        this.persist_current(generation, persist).await;
                        for note_id in notified.iter() {
                            (this.on_updated)(note_id);
                        }
                    });
                    state.queue.tasks.insert(key, task.abort_handle());
                }
            }
        }
    }

    /// `retry`: resumes from a pause and/or re-queues failed chunks of `note_id`.
    pub async fn retry(
        self: &Arc<Self>,
        note_id: Option<String>,
    ) -> Result<Option<FoldLayers>, NotesError> {
        let Some((target, persist, generation, was_paused)) =
            lock(&self.state).begin_retry(note_id)
        else {
            return Ok(None);
        };
        self.persist_current(generation, persist).await;
        match target {
            Some(target) => {
                let layers = self.get(&target).await?;
                let restore = matches!(layers.status, FoldStatus::Off | FoldStatus::NoAgent);
                let changed = lock(&self.state).settle_empty_probe(generation, restore, false);
                self.persist_current(generation, changed).await;
                Ok(Some(layers))
            }
            None => {
                let changed = lock(&self.state).settle_empty_probe(generation, false, true);
                self.persist_current(generation, changed).await;
                if was_paused {
                    self.refresh();
                }
                Ok(None)
            }
        }
    }

    /// `getLastRun`.
    pub fn last_run(&self) -> FoldLastRun {
        lock(&self.state).queue.last_run()
    }

    /// `noteChanged`: a note the renderer fetched before the index knew it is fetched again; a
    /// note it opened regenerates its changed chunks once it rests for the idle window, unless
    /// unattended folding is paused.
    pub fn note_changed(self: &Arc<Self>, note_id: &str) {
        let mut state = lock(&self.state);
        if state.open.is_none() {
            return;
        }
        if state.unindexed.remove(note_id) {
            drop(state);
            (self.on_updated)(note_id);
            return;
        }
        if !state.opened.contains(note_id) || state.queue.guard.is_paused() {
            return;
        }
        let (this, id, generation, idle) = (
            self.clone(),
            note_id.to_owned(),
            state.generation,
            self.idle,
        );
        let timer = self.runtime.spawn(async move {
            tokio::time::sleep(idle).await;
            {
                let mut state = lock(&this.state);
                if state.generation != generation {
                    return;
                }
                state.timer_fired(&id, tokio::task::id());
                if state.queue.guard.is_paused() {
                    return;
                }
            }
            match this.get(&id).await {
                Ok(_) => (this.on_updated)(&id),
                Err(error) => {
                    tracing::warn!(
                        scope = SCOPE,
                        note_id = id,
                        "fold regeneration failed: {error}"
                    );
                }
            }
        });
        if let Some(earlier) = state
            .timers
            .insert(note_id.to_owned(), timer.abort_handle())
        {
            earlier.abort();
        }
    }

    /// `createNoteFoldProjector`: every note the vault tier writes reaches [`Self::note_changed`].
    pub fn watch(self: &Arc<Self>, mut facts: Receiver<Applied>) {
        let service = self.clone();
        std::thread::spawn(move || {
            loop {
                match facts.blocking_recv() {
                    Ok(Applied::Added { note_id, .. } | Applied::Changed { note_id, .. }) => {
                        service.note_changed(&note_id);
                    }
                    Ok(Applied::Renamed { note_id, .. }) => service.note_changed(&note_id),
                    Ok(_) => {}
                    Err(RecvError::Lagged(missed)) => {
                        tracing::warn!(scope = SCOPE, missed, "note changes were dropped");
                    }
                    Err(RecvError::Closed) => return,
                }
            }
        });
    }

    /// `refresh`: the settings or the agent changed, so every note the renderer fetched fetches
    /// its fold again.
    pub fn refresh(&self) {
        let seen: Vec<String> = {
            let state = lock(&self.state);
            if state.open.is_none() {
                return;
            }
            state.seen.iter().cloned().collect()
        };
        for note_id in &seen {
            (self.on_updated)(note_id);
        }
    }
}

//! The model run queue of the fold (`fold-service.ts`: `enqueue`, `pump`, `execute`): at most
//! [`FOLD_CONCURRENCY`] chunks run at once, a chunk asked for by several notes runs once, and a
//! chunk whose run failed is not asked again until a retry. [`super::guard::FoldGuard`] stops
//! unattended dispatching on sustained failure, quota/auth errors, or rolling window budget
//! exhaustion. [`super::service::FoldService`] owns the queue and its vault.

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Arc;

use async_trait::async_trait;
use memry_core::api::search::Search;
use memry_core::domain::fold_chunks::ChunkKey;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::task::AbortHandle;

use super::agent::FoldAgentChoice;
use super::guard::{FoldGuard, FoldLimits, PauseReason};
use super::invalid_chunks::InvalidChunks;
use super::model::{ChunkAi, build_chunk_prompt, model_chunk_ai};
use super::sections::ParsedChunk;

/// Chunks a model writes at once (`FOLD_CONCURRENCY`).
pub const FOLD_CONCURRENCY: usize = 4;

const SCOPE: &str = "NoteFold";

/// The agent a run uses (`FoldAgent`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FoldWriter {
    pub id: FoldAgentChoice,
    /// "Written by <label>".
    pub label: String,
    /// Part of the cache key, so a different model never reads another's chunks.
    pub model_id: String,
    /// The model a run asks for (`None`: the provider's default), the one `model_id` names.
    pub model: Option<String>,
}

/// Who writes the model levels: the agents the fold detects (`agent.ts`), behind a trait so the
/// queue runs without a provider in tests.
#[async_trait]
pub trait FoldBackend: Send + Sync {
    /// `resolveFoldAgent`: `None` is `no_agent`.
    async fn writer(&self, choice: FoldAgentChoice) -> Option<FoldWriter>;
    /// One structured run (`completeStructured`) for the vault `vault_id`, whose agent folder a
    /// CLI runs in: the JSON object of the reply. The error text carries no key.
    async fn run(&self, writer: &FoldWriter, vault_id: &str, prompt: &str)
    -> Result<Value, String>;
    /// `resetFoldAgentDetection`.
    fn forget(&self);
}

/// The last model run, for the settings row (`FoldLastRun`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FoldLastRun {
    pub status: LastRunStatus,
    pub note_id: Option<String>,
    pub pause_reason: Option<PauseReason>,
    pub pause_detail: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum LastRunStatus {
    Idle,
    Writing,
    Failed,
    Paused,
}

/// `jobKey`.
pub fn job_key(key: &ChunkKey) -> String {
    format!("{}|{}|{}", key.chunk_hash, key.language, key.model_id)
}

/// Note ids in the order they asked (a JS `Set`).
#[derive(Debug, Clone, Default)]
pub struct NoteIds(Vec<String>);

impl NoteIds {
    fn of(note_id: &str) -> Self {
        Self(vec![note_id.to_owned()])
    }

    pub fn add(&mut self, note_id: &str) {
        if !self.has(note_id) {
            self.0.push(note_id.to_owned());
        }
    }

    pub fn extend_from(&mut self, other: &Self) {
        for id in other.iter() {
            self.add(id);
        }
    }

    pub fn has(&self, note_id: &str) -> bool {
        self.0.iter().any(|id| id == note_id)
    }

    pub fn last(&self) -> Option<&String> {
        self.0.last()
    }

    pub fn iter(&self) -> impl Iterator<Item = &String> {
        self.0.iter()
    }
}

/// A chunk queued or running.
pub struct Job {
    pub key: String,
    pub cache_key: ChunkKey,
    pub chunk: ParsedChunk,
    pub writer: FoldWriter,
    pub note_ids: NoteIds,
    /// The index of the vault the job was queued for; the result is written there.
    pub search: Arc<Search>,
    /// That vault's id, for the run.
    pub vault_id: String,
}

/// Outcome of [`Queue::start_next`].
pub enum StartNext {
    Started(Box<StartedJob>),
    Idle,
    BudgetPaused { notified: NoteIds },
}

/// Which persisted device-local fold settings changed and must be flushed to disk.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct PersistFlags {
    pub pause: bool,
    pub invalid_chunks: bool,
}

impl PersistFlags {
    pub fn any(self) -> bool {
        self.pause || self.invalid_chunks
    }
}

/// Failure classification of [`execute`]: invalid model output is persisted per unchanged chunk
/// so restarts do not loop on it; backend/process/quota errors stay transient across restarts.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ExecuteError {
    InvalidOutput(String),
    Backend(String),
}

impl ExecuteError {
    pub fn message(&self) -> &str {
        match self {
            Self::InvalidOutput(msg) | Self::Backend(msg) => msg,
        }
    }

    pub fn is_invalid_output(&self) -> bool {
        matches!(self, Self::InvalidOutput(_))
    }
}

/// Outcome of [`Queue::finish`].
pub struct FinishOutcome {
    pub notified: NoteIds,
    /// Which persisted device-local state changed and should be synced to disk.
    pub persist: PersistFlags,
    pub tripped: bool,
}

/// The queue's state, one per open vault (Electron builds a service per vault open).
#[derive(Default)]
pub struct Queue {
    /// Queued or running, by job key.
    pub jobs: HashMap<String, Job>,
    /// Keys of the jobs not started yet, in order.
    pub waiting: VecDeque<String>,
    pub running: usize,
    /// The runs in flight, aborted when the vault closes or the breaker trips.
    pub tasks: HashMap<String, AbortHandle>,
    /// Chunks whose last run failed, and the notes that asked; not run again until a retry.
    pub failed: HashMap<String, NoteIds>,
    /// Unchanged chunk keys whose model output failed validation, persisted across restarts.
    pub invalid_chunks: InvalidChunks,
    pub last_failure: Option<String>,
    pub last_note_id: Option<String>,
    /// Chunks written so far.
    pub writes: u64,
    /// The write count after each chunk's last write, by job key.
    pub written: HashMap<String, u64>,
    /// Circuit breaker and sliding-window unattended budget.
    pub guard: FoldGuard,
}

impl Queue {
    pub fn with_limits(limits: FoldLimits) -> Self {
        Self {
            guard: FoldGuard::new(limits),
            ..Self::default()
        }
    }

    /// Chunk `key` was written after a cache read that saw `seen` writes. A write of another
    /// chunk since does not count.
    pub fn written_since(&self, key: &str, seen: u64) -> bool {
        self.written.get(key).is_some_and(|&at| at > seen)
    }

    /// `enqueue`.
    pub fn enqueue(
        &mut self,
        note_id: &str,
        chunk: &ParsedChunk,
        language: &str,
        writer: &FoldWriter,
        search: &Arc<Search>,
        vault_id: &str,
    ) {
        let cache_key = ChunkKey {
            chunk_hash: chunk.hash.clone(),
            language: language.to_owned(),
            model_id: writer.model_id.clone(),
        };
        let key = job_key(&cache_key);
        if let Some(asked) = self.failed.get_mut(&key) {
            asked.add(note_id);
            return;
        }
        if self.invalid_chunks.contains(&key) {
            self.failed.insert(key, NoteIds::of(note_id));
            self.last_failure = Some(note_id.to_owned());
            return;
        }
        self.last_note_id = Some(note_id.to_owned());
        if let Some(job) = self.jobs.get_mut(&key) {
            job.note_ids.add(note_id);
            return;
        }
        self.jobs.insert(
            key.clone(),
            Job {
                key: key.clone(),
                cache_key,
                chunk: chunk.clone(),
                writer: writer.clone(),
                note_ids: NoteIds::of(note_id),
                search: search.clone(),
                vault_id: vault_id.to_owned(),
            },
        );
        self.waiting.push_back(key);
    }

    /// The next job to start, once a run slot and budget are free (`pump`'s loop condition).
    pub fn start_next(&mut self, now_ms: i64) -> StartNext {
        let concurrency = self.guard.effective_concurrency(FOLD_CONCURRENCY);
        if self.running >= concurrency {
            return StartNext::Idle;
        }
        let Some(key) = self.waiting.pop_front() else {
            return StartNext::Idle;
        };
        let (model_id, note_id) = {
            let job = self.jobs.get(&key).expect("a waiting job is in `jobs`");
            (job.writer.model_id.clone(), job.note_ids.last().cloned())
        };
        if let Err(state) = self.guard.try_consume_budget(now_ms, &model_id, note_id) {
            let mut notified = NoteIds::default();
            if let Some(job) = self.jobs.remove(&key) {
                notified.extend_from(&job.note_ids);
            }
            let dropped = 1 + self.drain_waiting(&mut notified);
            tracing::warn!(
                scope = SCOPE,
                model_id = state.model_id,
                reason = ?state.reason,
                dropped_waiting = dropped,
                "unattended fold paused after reaching window budget"
            );
            return StartNext::BudgetPaused { notified };
        }
        let job = self.jobs.get(&key).expect("a waiting job is in `jobs`");
        self.running += 1;
        StartNext::Started(Box::new(StartedJob {
            key,
            cache_key: job.cache_key.clone(),
            chunk: job.chunk.clone(),
            writer: job.writer.clone(),
            search: job.search.clone(),
            vault_id: job.vault_id.clone(),
        }))
    }

    /// A run ended: the job leaves the queue, and the notes that asked are returned for their
    /// update events. Sustained or quota/auth failures trip the breaker and cancel remaining work.
    pub fn finish(
        &mut self,
        key: &str,
        outcome: &Result<(), ExecuteError>,
        now_ms: i64,
    ) -> FinishOutcome {
        self.tasks.remove(key);
        let Some(job) = self.jobs.remove(key) else {
            return FinishOutcome {
                notified: NoteIds::default(),
                persist: PersistFlags::default(),
                tripped: false,
            };
        };
        self.running = self.running.saturating_sub(1);
        let mut notified = job.note_ids;
        match outcome {
            Ok(()) => {
                self.writes += 1;
                self.written.insert(key.to_owned(), self.writes);
                self.failed.remove(key);
                let invalid_changed = self.invalid_chunks.remove(key);
                if let Some(last) = self.last_failure.clone()
                    && notified.has(&last)
                    && !self.failed.values().any(|ids| ids.has(&last))
                {
                    self.last_failure = None;
                }
                let cleared = self.guard.on_success();
                FinishOutcome {
                    notified,
                    persist: PersistFlags {
                        pause: cleared,
                        invalid_chunks: invalid_changed,
                    },
                    tripped: false,
                }
            }
            Err(error) => {
                self.failed.insert(key.to_owned(), notified.clone());
                self.last_failure = notified.last().cloned();
                let invalid_changed =
                    error.is_invalid_output() && self.invalid_chunks.record(key.to_owned(), now_ms);
                let paused = self.guard.on_failure(
                    error.message(),
                    &job.writer.model_id,
                    notified.last().cloned(),
                    now_ms,
                );
                if let Some(state) = paused {
                    let aborted_running = self.tasks.len();
                    for task in self.tasks.drain().map(|(_, handle)| handle) {
                        task.abort();
                    }
                    let dropped_waiting = self.drain_waiting(&mut notified);
                    for (_, remaining) in self.jobs.drain() {
                        notified.extend_from(&remaining.note_ids);
                    }
                    self.running = 0;
                    tracing::warn!(
                        scope = SCOPE,
                        model_id = state.model_id,
                        reason = ?state.reason,
                        aborted_running,
                        dropped_waiting,
                        "unattended fold paused after repeated or quota failures"
                    );
                    FinishOutcome {
                        notified,
                        persist: PersistFlags {
                            pause: true,
                            invalid_chunks: invalid_changed,
                        },
                        tripped: true,
                    }
                } else {
                    FinishOutcome {
                        notified,
                        persist: PersistFlags {
                            pause: false,
                            invalid_chunks: invalid_changed,
                        },
                        tripped: false,
                    }
                }
            }
        }
    }

    fn drain_waiting(&mut self, notified: &mut NoteIds) -> usize {
        let mut dropped = 0;
        while let Some(key) = self.waiting.pop_front() {
            if let Some(job) = self.jobs.remove(&key) {
                notified.extend_from(&job.note_ids);
                dropped += 1;
            }
        }
        dropped
    }

    /// `getLastRun`.
    pub fn last_run(&self) -> FoldLastRun {
        if self.running > 0 || !self.waiting.is_empty() {
            return FoldLastRun {
                status: LastRunStatus::Writing,
                note_id: self.last_note_id.clone(),
                pause_reason: None,
                pause_detail: None,
            };
        }
        if let Some(paused) = self.guard.pause_state() {
            return FoldLastRun {
                status: LastRunStatus::Paused,
                note_id: paused.note_id.clone().or_else(|| self.last_failure.clone()),
                pause_reason: Some(paused.reason),
                pause_detail: paused.detail.clone(),
            };
        }
        match &self.last_failure {
            Some(note_id) => FoldLastRun {
                status: LastRunStatus::Failed,
                note_id: Some(note_id.clone()),
                pause_reason: None,
                pause_detail: None,
            },
            None => FoldLastRun {
                status: LastRunStatus::Idle,
                note_id: None,
                pause_reason: None,
                pause_detail: None,
            },
        }
    }

    /// The retry of `retry(noteId)`: the chunks `note_id` asked for may run again. Returns
    /// `true` when persisted invalid-chunk entries changed.
    pub fn forget_failures_of(&mut self, note_id: &str) -> bool {
        let mut forgotten = Vec::new();
        self.failed.retain(|key, ids| {
            if ids.has(note_id) {
                forgotten.push(key.clone());
                false
            } else {
                true
            }
        });
        if self.last_failure.as_deref() == Some(note_id) {
            self.last_failure = None;
        }
        self.invalid_chunks
            .remove_keys(forgotten.iter().map(String::as_str))
    }

    /// The vault closed: nothing queued starts, nothing running reports. Configured limits stay.
    pub fn clear(&mut self) -> HashSet<String> {
        for task in self.tasks.values() {
            task.abort();
        }
        let keys = self.jobs.keys().cloned().collect();
        let limits = self.guard.limits();
        *self = Self::with_limits(limits);
        keys
    }
}

/// What a run needs, taken out of the queue so the lock is not held across it.
pub struct StartedJob {
    pub key: String,
    pub cache_key: ChunkKey,
    pub chunk: ParsedChunk,
    pub writer: FoldWriter,
    pub search: Arc<Search>,
    pub vault_id: String,
}

/// `execute`: one model run of a chunk, its reply checked against the chunk and cached. Invalid
/// JSON, a reply of the wrong shape or a failed run leaves the chunk on its local fallback, and
/// the note reports `failed` until the user retries.
pub async fn execute(
    backend: &dyn FoldBackend,
    job: &StartedJob,
    now_ms: i64,
) -> Result<(), ExecuteError> {
    let outcome = write(backend, job, now_ms).await;
    if let Err(error) = &outcome {
        tracing::warn!(
            scope = SCOPE,
            chunk_hash = job.cache_key.chunk_hash,
            model_id = job.cache_key.model_id,
            language = job.cache_key.language,
            "fold chunk failed: {}",
            error.message()
        );
    }
    outcome
}

async fn write(
    backend: &dyn FoldBackend,
    job: &StartedJob,
    now_ms: i64,
) -> Result<(), ExecuteError> {
    let prompt = build_chunk_prompt(&job.chunk, &job.cache_key.language);
    let reply = backend
        .run(&job.writer, &job.vault_id, &prompt)
        .await
        .map_err(ExecuteError::Backend)?;
    let value: ChunkAi = model_chunk_ai(&reply, &job.chunk, &job.cache_key.language)
        .map_err(ExecuteError::InvalidOutput)?;
    let payload =
        serde_json::to_string(&value).map_err(|error| ExecuteError::Backend(error.to_string()))?;
    let (search, key) = (job.search.clone(), job.cache_key.clone());
    tokio::task::spawn_blocking(move || search.put_fold_chunk(&key, &payload, now_ms))
        .await
        .map_err(|error| ExecuteError::Backend(error.to_string()))?
        .map_err(|error| ExecuteError::Backend(error.to_string()))
}

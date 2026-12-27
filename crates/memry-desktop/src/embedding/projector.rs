//! The note embedding projector: the `embedding` lane, a port of Electron's
//! `apps/desktop/src/main/projections/projectors/embedding-projector.ts` over the
//! [`EmbeddingService`] and the core's note vector store ([`Search`]'s `*_note_embeddings`).
//!
//! - **What is owed lives in `index.db`.** Each note's vectors record the hash of the bytes
//!   they were built from and the title they were built with
//!   ([`note_embeddings`](memry_core::domain::note_embeddings)), and the reconcile embeds every
//!   note whose file hash or title moved since.
//! - **Debounced change bursts & chunk reuse.** Rapid `NoteFileChanged` write-backs during active
//!   typing coalesce over [`CHANGE_DEBOUNCE`] (5 s), and an in-memory bounded chunk cache reuses
//!   vectors of unchanged chunks so a small edit to a multi-chunk note embeds only changed text.
//! - **Batched backfill.** `embed_all` batches up to [`BACKFILL_TEXT_BATCH`] texts per worker IPC
//!   call and writes each batch in a single SQLite transaction.

mod batch;
mod cache;
mod debounce;

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::Duration;

use memry_core::api::errors::StorageError;
use memry_core::domain::embedding_input::{
    EmbeddingTask, build_embedding_chunks, build_embedding_input,
};
use memry_core::domain::file_text::FileTextOwner;
use memry_core::domain::note_embeddings::{
    EmbeddableNote, embedded_hash, file_text_opening, with_attachment_text,
};
use memry_core::markdown::frontmatter::split_frontmatter_block;

use self::cache::ChunkCache;
pub use self::debounce::CHANGE_DEBOUNCE;
use self::debounce::ChangeDebouncer;
use super::service::EmbeddingService;
use crate::notes::index::NoteIndex;
use crate::session::projection::{CancelToken, ProjectionEvent, Projector, Rebuilt};
use crate::session::{OpenVault, Session};
use crate::vault::note_file::read_note_lossy;

/// The lane's name (`embedding::PROJECTORS[0]`).
pub const NAME: &str = "embedding";

/// `EMBEDDING_PROGRESS`: `current` of `total` notes, in `phase`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EmbeddingProgress {
    pub current: usize,
    pub total: usize,
    pub phase: Pass,
}

/// The phases a note embedding pass reports.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Pass {
    Embedding,
    Complete,
}

/// Whether local AI is on for the open vault (`isAIEnabled`); `false` when it cannot be read.
pub type AiEnabled = Arc<dyn Fn(&OpenVault) -> bool + Send + Sync>;
/// Whether the open vault's index is building or reindexing (`getStatus().isIndexing`).
pub type Indexing = Arc<dyn Fn() -> bool + Send + Sync>;
pub type ProgressSink = Arc<dyn Fn(EmbeddingProgress) + Send + Sync>;

pub struct NoteEmbeddingProjector {
    this: Weak<Self>,
    session: Session,
    service: Arc<EmbeddingService>,
    ai_enabled: AiEnabled,
    indexing: Indexing,
    progress: ProgressSink,
    /// `revisions`: guards a computation against a newer event on its note. Not a queue: the
    /// stored hashes are.
    revisions: Mutex<HashMap<String, u64>>,
    next_revision: AtomicU64,
    /// A rebuild waits for the lane's turn: a reconcile holding it stops at its next check.
    rebuild_waiting: AtomicBool,
    /// Serializes debounced writes with `reconcile`, `rebuild` and `NoteDeleted`.
    embed_turn: Mutex<()>,
    cache: ChunkCache,
    debouncer: Arc<ChangeDebouncer>,
}

/// One pass's view: the vault it started on, the close token of its runtime, and whether it
/// stops for a rebuild waiting for the turn (a reconcile does).
pub(super) struct Work<'a> {
    pub(super) open: OpenVault,
    pub(super) cancel: &'a CancelToken,
    pub(super) yields: bool,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn text(error: StorageError) -> String {
    error.to_string()
}

impl NoteEmbeddingProjector {
    pub fn new(
        session: &Session,
        service: Arc<EmbeddingService>,
        ai_enabled: AiEnabled,
        indexing: Indexing,
        progress: ProgressSink,
    ) -> Arc<Self> {
        Self::new_with_debounce(
            session,
            service,
            ai_enabled,
            indexing,
            progress,
            CHANGE_DEBOUNCE,
        )
    }

    pub fn new_with_debounce(
        session: &Session,
        service: Arc<EmbeddingService>,
        ai_enabled: AiEnabled,
        indexing: Indexing,
        progress: ProgressSink,
        debounce: Duration,
    ) -> Arc<Self> {
        let debouncer = ChangeDebouncer::new(debounce);
        let closing = Arc::clone(&debouncer);
        session.on_close(
            "embedding-debounce",
            Arc::new(move |_| closing.stop_and_join()),
        );
        Arc::new_cyclic(|this| Self {
            this: this.clone(),
            session: session.clone(),
            service,
            ai_enabled,
            indexing,
            progress,
            revisions: Mutex::default(),
            next_revision: AtomicU64::new(1),
            rebuild_waiting: AtomicBool::new(false),
            embed_turn: Mutex::new(()),
            cache: ChunkCache::default(),
            debouncer,
        })
    }

    /// Flushes any debounced note changes immediately (for tests and explicit flush paths).
    pub fn flush_pending(&self, cancel: &CancelToken) {
        let pending = self.debouncer.take_all();
        if !pending.is_empty() {
            self.flush_debounced(&pending, cancel);
        }
    }

    pub(super) fn flush_debounced(&self, entries: &[(String, Option<u64>)], cancel: &CancelToken) {
        let _turn = lock(&self.embed_turn);
        let Some(work) = self.work(cancel, true) else {
            return;
        };
        if (self.indexing)() || !self.may_embed(&work) {
            return;
        }
        for (note_id, revision) in entries {
            if !self.may_embed(&work) {
                break;
            }
            if self.revision(note_id) != *revision {
                continue;
            }
            if let Err(error) = self.note_changed(&work, note_id) {
                tracing::error!(projector = NAME, note_id, %error, "debounced note projection failed");
            }
        }
    }

    /// The open vault, unless the runtime this call came from has stopped.
    fn work<'a>(&self, cancel: &'a CancelToken, yields: bool) -> Option<Work<'a>> {
        if cancel.is_cancelled() {
            return None;
        }
        Some(Work {
            open: self.session.current()?,
            cancel,
            yields,
        })
    }

    /// `ownsDatabase() && !signal.aborted`: the vault the work started on is still open.
    pub(super) fn live(&self, work: &Work<'_>) -> bool {
        !work.cancel.is_cancelled()
            && self
                .session
                .current()
                .is_some_and(|open| Arc::ptr_eq(&open.vault, &work.open.vault))
    }

    pub(super) fn may_embed(&self, work: &Work<'_>) -> bool {
        self.live(work)
            && (self.ai_enabled)(&work.open)
            && !(work.yields && self.rebuild_waiting.load(Ordering::SeqCst))
    }

    pub(super) fn continue_guard(
        &self,
        work: &Work<'_>,
        expected: Option<(String, Option<u64>)>,
    ) -> Arc<dyn Fn() -> bool + Send + Sync> {
        let this = self.this.clone();
        let vault = Arc::downgrade(&work.open.vault);
        let cancel = work.cancel.clone();
        let yields = work.yields;
        Arc::new(move || {
            let Some(projector) = this.upgrade() else {
                return false;
            };
            if cancel.is_cancelled() || (yields && projector.rebuild_waiting.load(Ordering::SeqCst))
            {
                return false;
            }
            let Some(open) = projector.session.current() else {
                return false;
            };
            if !Weak::ptr_eq(&Arc::downgrade(&open.vault), &vault) || !(projector.ai_enabled)(&open)
            {
                return false;
            }
            if let Some((ref note_id, revision)) = expected
                && projector.revision(note_id) != revision
            {
                return false;
            }
            true
        })
    }

    pub(super) fn revision(&self, note_id: &str) -> Option<u64> {
        lock(&self.revisions).get(note_id).copied()
    }

    /// A new revision for the note: any computation in flight for it stops before it writes.
    fn bump(&self, note_id: &str) -> u64 {
        let revision = self.next_revision.fetch_add(1, Ordering::SeqCst);
        lock(&self.revisions).insert(note_id.to_owned(), revision);
        revision
    }

    fn mark_dirty(&self, work: &Work<'_>, note_id: &str) -> Result<u64, String> {
        let revision = self.bump(note_id);
        work.open
            .search
            .mark_embedding_dirty(note_id)
            .map_err(text)?;
        Ok(revision)
    }

    /// The note's input as Electron reads it (`readEmbeddableContent`, :145-155): a markdown
    /// note's body (`readVaultFile` and `parseNote(..).content`) with its attachments' text, a
    /// file note's text; and the hash its vectors record ([`embedded_hash`]).
    pub(super) fn content(
        &self,
        work: &Work<'_>,
        note: &EmbeddableNote,
    ) -> Result<(String, Option<String>), String> {
        let extracted = work
            .open
            .search
            .extracted_text_for(FileTextOwner::note(&note.note_id))
            .map_err(text)?;
        if !note.markdown {
            return Ok((
                file_text_opening(&extracted),
                embedded_hash(None, &extracted),
            ));
        }
        match read_note_lossy(&work.open.path, &note.path) {
            Ok(Some(file)) => Ok((
                with_attachment_text(
                    split_frontmatter_block(&file.raw).body.to_owned(),
                    &extracted,
                ),
                embedded_hash(Some(&file.hash), &extracted),
            )),
            Ok(None) => Err(format!("Note file is missing: {}", note.path)),
            Err(error) => Err(format!("{}: {error}", note.path)),
        }
    }

    /// `updateEmbedding` (:209-249): `Ok(true)` once the note's vectors match `revision`.
    pub(super) fn update(
        &self,
        work: &Work<'_>,
        note: &EmbeddableNote,
        (content, read_hash): &(String, Option<String>),
        revision: Option<u64>,
    ) -> Result<bool, String> {
        let current = || self.may_embed(work) && self.revision(&note.note_id) == revision;
        if !current() {
            return Ok(false);
        }
        let windows = build_embedding_chunks(Some(&note.title), Some(content));
        if windows.is_empty() || (!note.markdown && content.is_empty()) {
            work.open
                .search
                .delete_note_embedding(&note.note_id)
                .map_err(text)?;
            return Ok(true);
        }
        let similar_input =
            build_embedding_input(Some(&note.title), Some(content), EmbeddingTask::Similarity);
        self.cache.sync_vault(&work.open.vault);
        let allow_cache = self.cache.may_reuse(&note.note_id, read_hash.as_deref());
        let mut resolved: HashMap<String, Option<Vec<f32>>> = HashMap::new();
        let mut misses = Vec::new();
        let mut seen_misses = HashSet::new();
        let mut queue_input = |input: &str| -> String {
            let key = ChunkCache::key(input);
            if !resolved.contains_key(&key) {
                if allow_cache && let Some(cached) = self.cache.get(&key) {
                    resolved.insert(key.clone(), Some(cached));
                } else if seen_misses.insert(key.clone()) {
                    misses.push((key.clone(), input.to_owned()));
                }
            }
            key
        };
        let window_keys: Vec<String> = windows.iter().map(|w| queue_input(w)).collect();
        let similar_key = queue_input(&similar_input);

        if !misses.is_empty()
            && !self.embed_misses(
                work,
                &misses,
                &mut resolved,
                Some((note.note_id.clone(), revision)),
            )
        {
            tracing::warn!(
                note_id = note.note_id,
                "note embedding remains owed after inference failed"
            );
            return Ok(false);
        }
        if !current() {
            return Ok(false);
        }
        let mut vectors = Vec::with_capacity(window_keys.len());
        for key in &window_keys {
            let Some(vector) = resolved.get(key).and_then(Clone::clone) else {
                tracing::warn!(
                    note_id = note.note_id,
                    "note embedding remains owed after inference failed"
                );
                return Ok(false);
            };
            vectors.push(vector);
        }
        let Some(similar) = resolved.get(&similar_key).and_then(Clone::clone) else {
            tracing::warn!(
                note_id = note.note_id,
                "note similarity embedding remains owed after inference failed"
            );
            return Ok(false);
        };
        work.open
            .search
            .store_note_embeddings(note, read_hash.as_deref(), vectors, similar)
            .map_err(text)?;
        self.cache.record_note(&note.note_id, read_hash.as_deref());
        Ok(true)
    }

    pub(super) fn report(&self, current: usize, total: usize, phase: Pass) {
        (self.progress)(EmbeddingProgress {
            current,
            total,
            phase,
        });
    }

    /// The model is loaded, or loads now (`isModelLoaded() || initEmbeddingModel()`).
    fn model_ready(&self) -> bool {
        self.service.status().loaded || self.service.load()
    }

    fn note_changed(&self, work: &Work<'_>, note_id: &str) -> Result<(), String> {
        if (self.indexing)() || !self.may_embed(work) {
            return Ok(());
        }
        let revision = self.revision(note_id);
        let Some(note) = work.open.search.embeddable_note(note_id).map_err(text)? else {
            return work
                .open
                .search
                .delete_note_embedding(note_id)
                .map_err(text);
        };
        let read = self.content(work, &note)?;
        if work
            .open
            .search
            .note_embedding_current(&note, read.1.as_deref())
            .map_err(text)?
        {
            return Ok(());
        }
        self.update(work, &note, &read, revision).map(drop)
    }
}

impl Projector for NoteEmbeddingProjector {
    fn name(&self) -> &str {
        NAME
    }

    fn background(&self) -> bool {
        true
    }

    fn handles(&self, event: &ProjectionEvent) -> bool {
        matches!(
            event,
            ProjectionEvent::NoteDeleted { .. }
                | ProjectionEvent::NoteFileChanged { .. }
                | ProjectionEvent::NoteTextExtracted { .. }
        )
    }

    fn published(&self, event: &ProjectionEvent) {
        if let ProjectionEvent::NoteDeleted { note_id, .. }
        | ProjectionEvent::NoteFileChanged { note_id }
        | ProjectionEvent::NoteTextExtracted { note_id } = event
        {
            self.bump(note_id);
        }
    }

    fn project(&self, event: &ProjectionEvent, cancel: &CancelToken) -> Result<(), String> {
        let Some(work) = self.work(cancel, false) else {
            return Ok(());
        };
        match event {
            ProjectionEvent::NoteDeleted { note_id, .. } => {
                self.debouncer.cancel_note(note_id);
                let _turn = lock(&self.embed_turn);
                work.open
                    .search
                    .delete_note_embedding(note_id)
                    .map_err(text)
            }
            ProjectionEvent::NoteFileChanged { note_id }
            | ProjectionEvent::NoteTextExtracted { note_id } => {
                if self.debouncer.is_enabled() {
                    if (self.indexing)() || !self.may_embed(&work) {
                        return Ok(());
                    }
                    let revision = self.revision(note_id);
                    self.debouncer
                        .schedule(&self.this, note_id.clone(), revision, cancel);
                    Ok(())
                } else {
                    let _turn = lock(&self.embed_turn);
                    self.note_changed(&work, note_id)
                }
            }
            _ => Ok(()),
        }
    }

    fn rebuild(&self, cancel: &CancelToken) -> Result<Rebuilt, String> {
        self.rebuild_waiting.store(true, Ordering::SeqCst);
        self.debouncer.clear();
        let _turn = lock(&self.embed_turn);
        self.rebuild_waiting.store(false, Ordering::SeqCst);
        self.debouncer.clear();
        self.cache.clear();
        let Some(work) = self.work(cancel, false) else {
            return Err("Projector database is no longer current".into());
        };
        if (self.indexing)() {
            return Err("The index is building".into());
        }
        if !(self.ai_enabled)(&work.open) {
            return Err("AI is disabled".into());
        }
        let notes = work.open.search.embeddable_notes().map_err(text)?;
        if notes.is_empty() {
            work.open.search.clear_note_embeddings().map_err(text)?;
            self.report(0, 0, Pass::Complete);
            return Ok(Rebuilt::default());
        }
        let mut listed = Vec::with_capacity(notes.len());
        for note in notes {
            let revision = self.mark_dirty(&work, &note.note_id)?;
            listed.push((note, Some(revision)));
        }
        if !self.model_ready() {
            return Err("Failed to load embedding model".into());
        }
        if !self.may_embed(&work) {
            return Err("Embedding pass stopped".into());
        }
        self.report(0, listed.len(), Pass::Embedding);
        let computed = self.embed_all(&work, &listed);
        if computed != listed.len() || !self.may_embed(&work) {
            return Err("Embedding pass incomplete".into());
        }
        self.report(listed.len(), listed.len(), Pass::Complete);
        Ok(Rebuilt {
            computed: u32::try_from(computed).unwrap_or(u32::MAX),
            skipped: 0,
        })
    }

    fn rebuild_asked(&self) {
        self.rebuild_waiting.store(true, Ordering::SeqCst);
        self.debouncer.clear();
    }

    fn reconcile(&self, cancel: &CancelToken) -> Result<(), String> {
        let _turn = lock(&self.embed_turn);
        let Some(work) = self.work(cancel, true) else {
            return Ok(());
        };
        if (self.indexing)() || !self.may_embed(&work) {
            return Ok(());
        }
        work.open.search.prune_note_embeddings().map_err(text)?;
        let owed = work.open.search.owed_note_embeddings().map_err(text)?;
        if owed.is_empty() {
            return Ok(());
        }
        let listed: Vec<_> = owed
            .into_iter()
            .map(|note| {
                let revision = self.revision(&note.note_id);
                (note, revision)
            })
            .collect();
        if !self.model_ready() {
            tracing::warn!(
                remaining = listed.len(),
                "embedding backfill remains owed after model load failed"
            );
            return Ok(());
        }
        if !self.may_embed(&work) {
            return Ok(());
        }
        self.report(0, listed.len(), Pass::Embedding);
        if self.embed_all(&work, &listed) == listed.len() && self.may_embed(&work) {
            self.report(listed.len(), listed.len(), Pass::Complete);
        }
        Ok(())
    }
}

/// `drainDeferredEmbeddings` (`vault/index.ts:996-1015`): once `index` has stopped indexing,
/// the notes its build or reindex deferred are embedded, in the background, then the images
/// (whose reconcile also waits for the build, see [`super::image_projector`]).
pub fn drain_deferred(session: &Session, index: &NoteIndex) {
    if index.indexing().is_none()
        && let Some(runtime) = session.projections()
        && let Err(error) = runtime.reconcile_named(&[NAME, super::image_projector::NAME])
    {
        tracing::error!(%error, "deferred embedding drain did not start");
    }
}

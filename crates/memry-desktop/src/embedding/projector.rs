//! The note embedding projector: the `embedding` lane, a port of Electron's
//! `apps/desktop/src/main/projections/projectors/embedding-projector.ts` over the
//! [`EmbeddingService`] and the core's note vector store ([`Search`]'s `*_note_embeddings`).
//!
//! - **What is owed lives in `index.db`.** Each note's vectors record the hash of the bytes
//!   they were built from and the title they were built with
//!   ([`note_embeddings`](memry_core::domain::note_embeddings)), and the reconcile embeds every
//!   note whose file hash or title moved since. Events only make the embed
//!   prompt: a note whose embed is skipped (AI off, indexing, a failed load, an event a close
//!   drained or dropped, a fact published before the vault was open) stays owed across
//!   restarts, and the reconcile finds it. Electron marks the note dirty per event instead
//!   (`markDirty`, :188-203), which an event that never arrives cannot do.
//! - **Deferred while indexing** (:376-378, 446-448): an event during the open's build or a
//!   `vault_reindex` embeds nothing: its note stays owed, and [`drain_deferred`] runs the
//!   reconcile once the index stops indexing (`drainDeferredEmbeddings`,
//!   `vault/index.ts:996-1015`, and the build's tail, :586-599).
//! - **Gated before every inference** (`canContinue`, :216-218): the session's cancel token
//!   (set when the vault closes, before its close hooks stop the model), the vault still being
//!   the one the work started on, the AI setting, and no newer event on the note. An event the
//!   close drains therefore embeds nothing and starts no model thread (REVIEW-4548), and the
//!   service reads the token again when it takes each request
//!   ([`EmbeddingService::embed_in_lane`]), so a check that passed just before the close cannot
//!   load the model after the close hook stopped it. The last
//!   check and the store are two steps: an edit published between them gets the older
//!   vector stored, with the hash of the older bytes, so the edit stays owed. Its queued event
//!   replaces that vector, or the next reconcile does.
//! - **Text read out of files** (Step 25, #3542): a markdown note's input is its body then the
//!   opening of its attachments' text (`withAttachmentText`, :128-133, 452), and a filed PDF
//!   or image with text is embedded from that text alone (`readFileTextOpening`,
//!   `embedFileText`, :126, 136-155, 360-370). The recorded hash names that text too, so a new
//!   read leaves the note owed. A file whose text is gone loses its vectors (:363-366).
//! - **A rebuild cuts the backfill short.** Electron's rebuild marks every note dirty before it
//!   embeds (:354), which stops a reconcile in flight at its next revision check. Here the
//!   rebuild waits for the lane's turn, so [`Projector::rebuild_asked`] tells the reconcile
//!   holding it to stop at its next check, leaving its notes owed for the rebuild. Otherwise
//!   the rebuild waits out a whole backfill whose `complete` ends the renderer's pass early,
//!   and its own pass and answer come minutes later (#3540 LIVE-23).

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use memry_core::api::errors::StorageError;
use memry_core::domain::embedding_input::{
    EmbeddingTask, build_embedding_chunks, build_embedding_input,
};
use memry_core::domain::file_text::FileTextOwner;
use memry_core::domain::note_embeddings::{
    EmbeddableNote, embedded_hash, file_text_opening, with_attachment_text,
};
use memry_core::markdown::frontmatter::split_frontmatter_block;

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
}

/// One pass's view: the vault it started on, the close token of its runtime, and whether it
/// stops for a rebuild waiting for the turn (a reconcile does).
struct Work<'a> {
    open: OpenVault,
    cancel: &'a CancelToken,
    yields: bool,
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
        Arc::new(Self {
            session: session.clone(),
            service,
            ai_enabled,
            indexing,
            progress,
            revisions: Mutex::default(),
            next_revision: AtomicU64::new(1),
            rebuild_waiting: AtomicBool::new(false),
        })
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
    fn live(&self, work: &Work<'_>) -> bool {
        !work.cancel.is_cancelled()
            && self
                .session
                .current()
                .is_some_and(|open| Arc::ptr_eq(&open.vault, &work.open.vault))
    }

    fn may_embed(&self, work: &Work<'_>) -> bool {
        self.live(work)
            && (self.ai_enabled)(&work.open)
            && !(work.yields && self.rebuild_waiting.load(Ordering::SeqCst))
    }

    fn revision(&self, note_id: &str) -> Option<u64> {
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
    fn content(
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
    fn update(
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
        // A file's text went between the listing and the read (`embedFileText`, :361-366).
        if windows.is_empty() || (!note.markdown && content.is_empty()) {
            work.open
                .search
                .delete_note_embedding(&note.note_id)
                .map_err(text)?;
            return Ok(true);
        }
        let mut vectors = Vec::with_capacity(windows.len());
        for window in &windows {
            if !current() {
                return Ok(false);
            }
            let Some(vector) = self.service.embed_in_lane(window, work.cancel) else {
                tracing::warn!(
                    note_id = note.note_id,
                    "note embedding remains owed after inference failed"
                );
                return Ok(false);
            };
            vectors.push(vector);
        }
        if !current() {
            return Ok(false);
        }
        let similar_input =
            build_embedding_input(Some(&note.title), Some(content), EmbeddingTask::Similarity);
        let Some(similar) = self.service.embed_in_lane(&similar_input, work.cancel) else {
            tracing::warn!(
                note_id = note.note_id,
                "note similarity embedding remains owed after inference failed"
            );
            return Ok(false);
        };
        if !current() {
            return Ok(false);
        }
        work.open
            .search
            .store_note_embeddings(note, read_hash.as_deref(), vectors, similar)
            .map_err(text)?;
        Ok(true)
    }

    /// `embedNotes` (:251-283): the notes in order, each against the revision it was listed
    /// with; stops when the vault closes or AI turns off. The number embedded.
    fn embed_all(&self, work: &Work<'_>, notes: &[(EmbeddableNote, Option<u64>)]) -> usize {
        let mut computed = 0;
        for (i, (note, revision)) in notes.iter().enumerate() {
            if !self.may_embed(work) {
                break;
            }
            if self.revision(&note.note_id) == *revision {
                let embedded = self
                    .content(work, note)
                    .and_then(|read| self.update(work, note, &read, *revision));
                match embedded {
                    Ok(true) => computed += 1,
                    Ok(false) => {}
                    Err(error) => {
                        tracing::warn!(note_id = note.note_id, %error, "failed to rebuild note embedding");
                    }
                }
            }
            if !self.live(work) {
                break;
            }
            if (i + 1) % 5 == 0 || i + 1 == notes.len() {
                self.report(i + 1, notes.len(), Pass::Embedding);
            }
        }
        computed
    }

    fn report(&self, current: usize, total: usize, phase: Pass) {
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

    /// `note.text-extracted` and the tier's note writes (:400-425, 436-456): embed the note,
    /// against the revision it has now, unless the index is building. A note that is not
    /// embeddable (a file whose text is gone) loses its vectors (`embedFileText`, :363-366).
    /// A note whose vectors were built from the input just read and its title runs no
    /// inference (`keepIfCurrent`, :232-242): sync applies, moves and text extractions republish
    /// notes whose text did not change. The publish already bumped its revision, so an older
    /// computation in flight stores nothing.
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

    /// Nothing reads embeddings back in the same turn, and a project can wait on a model load.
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

    /// The revision bump, before the lane: an embed in flight for the note stops before it
    /// stores a vector the event already made stale.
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
            ProjectionEvent::NoteDeleted { note_id, .. } => work
                .open
                .search
                .delete_note_embedding(note_id)
                .map_err(text),
            ProjectionEvent::NoteFileChanged { note_id }
            | ProjectionEvent::NoteTextExtracted { note_id } => self.note_changed(&work, note_id),
            _ => Ok(()),
        }
    }

    /// `runRebuild` (:285-358): every note owed, embedded again; old vectors stay until each
    /// note's new ones replace them. Refused while the index builds: `note_files` may be
    /// half filled, and the drain reconciles once it is done.
    fn rebuild(&self, cancel: &CancelToken) -> Result<Rebuilt, String> {
        self.rebuild_waiting.store(false, Ordering::SeqCst);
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

    /// `reconcile` (:483-583): drop the vectors of gone notes, then embed the notes with no
    /// vector, an older input version, a dirty mark, or another content hash or title. Left to
    /// [`drain_deferred`] while the index builds, the prune included: `note_files` may be half
    /// filled (Electron prunes after the walk, `vault/index.ts:586-599`). A failed model load
    /// leaves the work owed, as does a rebuild waiting for the turn (it embeds every note).
    fn rebuild_asked(&self) {
        self.rebuild_waiting.store(true, Ordering::SeqCst);
    }

    fn reconcile(&self, cancel: &CancelToken) -> Result<(), String> {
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
/// (whose reconcile also waits for the build, see [`super::image_projector`]). Call it on each
/// [`IndexReport::Indexing`](crate::notes::index::IndexReport::Indexing). Nothing while it
/// still indexes, when no vault is open, or when no embedding lane runs.
pub fn drain_deferred(session: &Session, index: &NoteIndex) {
    if index.indexing().is_none()
        && let Some(runtime) = session.projections()
        && let Err(error) = runtime.reconcile_named(&[NAME, super::image_projector::NAME])
    {
        tracing::error!(%error, "deferred embedding drain did not start");
    }
}

//! `Notes`, read-only: the folder tree, the note list, and one note's body
//! (T164). Reached from [`crate::api::vault::Vault::notes`], which is the only
//! way to build one — a `Notes` with a database handle nobody opened is a
//! `Notes` over the wrong vault.
//!
//! Every method here is a thin hop onto [`crate::domain::reads`], which holds
//! the queries and the rule they all obey: **an empty list means empty, never
//! "could not tell"**. The doc comments that matter are there.

use std::collections::HashMap;

use crate::api::errors::StorageError;
use crate::crdt::blocks::{Block, InlineRun, TableContent};
use crate::crdt::comments::ReviewComment;
use crate::crdt::errors::CrdtError;
use crate::domain::attachments::{self, BlockAttachment, CachedAttachment};
use crate::domain::bookmarks::{self, BookmarkEntry};
use crate::domain::note_bundle::{self, NoteReadBundle};
use crate::domain::note_file::{self, NoteFile};
use crate::domain::note_meta::{self, NoteMetadata};
use crate::domain::note_previews::{self, NoteListDetail};
use crate::domain::notes;
use crate::domain::reads::{
    self, FolderSummary, LinkedTask, NoteDetail, NoteSummary, ReminderSummary, TagSummary,
    TaskCard, TemplateSummary,
};
use crate::domain::wiki_suggest::{self, WikiLinkCandidates};
use crate::domain::wiki_suggest_index;
use crate::portal::{PortalSlice, PortalStatus, resolve_portal};
use crate::storage::Db;

/// The read-only content surface over one opened vault.
///
/// Every method **blocks** (spec-defect 90). Nothing here touches the network,
/// so there is nothing to suspend on; the shell runs them on its serial core
/// queue.
#[derive(uniffi::Object)]
pub struct Notes {
    pub(crate) db: Db,
}

impl Notes {
    /// Not exported: a `Notes` is only ever minted by the `Vault` that opened
    /// the database it reads.
    pub(crate) fn over(db: Db) -> Self {
        Self { db }
    }

    /// Desktop-only (not on UniFFI): every live folder's `iconColor`, keyed by path.
    pub fn folder_icon_colors(&self) -> Result<HashMap<String, String>, StorageError> {
        self.db.read_blocking(|conn| {
            let mut stmt = conn
                .prepare(
                    "SELECT f.path, ic.icon_color
                       FROM folders f
                       JOIN item_icon_colors ic
                         ON ic.item_type = 'folder_config' AND ic.item_id = f.path
                      WHERE f.deleted_at IS NULL",
                )
                .map_err(|err| StorageError::Failed {
                    what: err.to_string(),
                })?;
            let rows = stmt
                .query_map([], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })
                .map_err(|err| StorageError::Failed {
                    what: err.to_string(),
                })?;
            rows.collect::<Result<_, _>>()
                .map_err(|err| StorageError::Failed {
                    what: err.to_string(),
                })
        })
    }
}

#[uniffi::export]
impl Notes {
    /// Every live folder, parent before child.
    pub fn folders(&self) -> Result<Vec<FolderSummary>, StorageError> {
        self.db.read_blocking(reads::folders)
    }

    /// Every live note, newest first. No folder filter — [`reads::notes`] says
    /// why one cannot be given an honest signature.
    pub fn list(&self) -> Result<Vec<NoteSummary>, StorageError> {
        self.db.read_blocking(reads::notes)
    }

    /// Tags and rendered preview runs for the detailed note list.
    pub fn list_details(&self) -> Result<Vec<NoteListDetail>, StorageError> {
        note_previews::list_from_db(&self.db)
    }

    /// The tasks linked to one note (N807).
    ///
    /// Both relationships in one list: a task carries `source_note_id` for the
    /// note it was written in and `linked_note_ids` for the ones it
    /// references. `from_this_note` tells them apart, because "this note made
    /// this task" and "this task mentions this note" are different facts.
    pub fn linked_tasks(&self, note_id: String) -> Result<Vec<LinkedTask>, StorageError> {
        self.db
            .read_blocking(move |conn| reads::tasks_for_note(conn, &note_id))
    }

    /// The card a `taskBlock` draws for its task: tick, priority, project
    /// and due date. `None` when this vault does not hold the task.
    pub fn task(&self, task_id: String) -> Result<Option<TaskCard>, StorageError> {
        self.db
            .read_blocking(move |conn| reads::task_card(conn, &task_id))
    }

    /// Every template a note can be made from (N803).
    pub fn templates(&self) -> Result<Vec<TemplateSummary>, StorageError> {
        self.db.read_blocking(reads::templates)
    }

    /// The reminders pointing at one note (N804).
    ///
    /// **`triggeredAt` is not among them**, and §13.7.12 says why: each
    /// device shows its own notification, so a synced "already fired" would
    /// suppress it on a device that never displayed it. Dismiss and snooze do
    /// sync, and both are here.
    pub fn reminders(&self, note_id: String) -> Result<Vec<ReminderSummary>, StorageError> {
        self.db
            .read_blocking(move |conn| reads::reminders_for(conn, &note_id))
    }

    /// Every tag in this vault, with the number of live notes carrying it
    /// (N600).
    ///
    /// Ordered by count then name — the tags a user actually uses first, with
    /// a stable tie-break so two reads of an unchanged vault agree.
    pub fn tags(&self) -> Result<Vec<TagSummary>, StorageError> {
        self.db.read_blocking(reads::tags)
    }

    /// The sidebar's bookmarks that resolve to something this vault holds,
    /// in the user's order. Written through
    /// [`crate::api::notes_write::NotesWriter::toggle_bookmark`].
    pub fn bookmarks(&self) -> Result<Vec<BookmarkEntry>, StorageError> {
        self.db.read_blocking(bookmarks::list)
    }

    /// Whether a live bookmark names `(item_type, item_id)`: the page menu's
    /// "Add to favorites" / "Remove from favorites".
    pub fn is_bookmarked(&self, item_type: String, item_id: String) -> Result<bool, StorageError> {
        self.db
            .read_blocking(move |conn| bookmarks::is_bookmarked(conn, &item_type, &item_id))
    }

    /// The live notes carrying one tag (N600).
    ///
    /// Matched by the tag fold (`tag_fold`, protocol §13.7.7), so a screen
    /// opened from `#café` finds a note that spelled it `#Café`, and `#iş`
    /// finds `#İş`. That is FR-047's "letter-case behaviour identical to
    /// desktop".
    pub fn notes_tagged(&self, tag: String) -> Result<Vec<NoteSummary>, StorageError> {
        self.db
            .read_blocking(move |conn| reads::notes_tagged(conn, &tag))
    }

    /// The live journal days carrying one tag, each titled by its
    /// `YYYY-MM-DD` date. A tag view block lists them beside the notes, as
    /// desktop does; [`Notes::notes_tagged`] holds notes only.
    pub fn journals_tagged(&self, tag: String) -> Result<Vec<NoteSummary>, StorageError> {
        self.db
            .read_blocking(move |conn| reads::journals_tagged(conn, &tag))
    }

    /// One note's tags, typed properties and aliases.
    ///
    /// `nil` is "no such note", the same answer [`Notes::read`] gives. A note
    /// that exists and carries none of these reads as **empty lists**, which is
    /// a different screen from a note that is gone.
    ///
    /// Property values cross as JSON text against a declared type name rather
    /// than as a closed union: §13.7.1 lets a property hold any JSON, and a
    /// shell that meets a type it does not know shows the raw value instead of
    /// dropping the property.
    pub fn metadata(&self, id: String) -> Result<Option<NoteMetadata>, StorageError> {
        self.db
            .read_blocking(move |conn| note_meta::metadata(conn, &id))
    }

    /// The note's `fullWidth` override, desktop's per-note width: `true` or
    /// `false` wins over the device's editor width, `nil` follows it. A note
    /// this vault does not hold reads as `nil`.
    pub fn full_width(&self, id: String) -> Result<Option<bool>, StorageError> {
        self.db
            .read_blocking(move |conn| notes::full_width(conn, &id))
    }

    /// What a `[[wiki link]]` points at: by vault path when the note half
    /// holds a `/`, then by title, then by alias, with the `#Heading` to
    /// scroll to.
    ///
    /// `nil` is a **broken link, not a failure**: chapter 12 §12.3 carries a
    /// title rather than an id, so a link can name a note that does not exist
    /// and the shell offers to create it. Nothing is created here — a reader
    /// that wrote would turn scrolling past a broken link into an edit.
    pub fn resolve_wiki_target(
        &self,
        target: String,
    ) -> Result<Option<note_meta::NoteLinkTarget>, StorageError> {
        self.db
            .read_blocking(move |conn| note_meta::resolve_wiki_target(conn, &target))
    }

    /// One note and its body, or `nil` when this vault holds no live note by
    /// that id.
    ///
    /// `nil` means "no such note". A note that exists and cannot be read
    /// **throws**, and the two must never be rendered the same way.
    ///
    /// The error is `CrdtError` rather than `StorageError` because a body is a
    /// CRDT document: a log row that will not decode is
    /// `CrdtError::Undecodable`, which is a permanently unreadable body and a
    /// different sentence from a failed disk read — and a failed disk read
    /// still crosses intact, as `CrdtError::Storage`, carrying the
    /// `StorageError` rather than flattening it.
    pub fn read(&self, id: String) -> Result<Option<NoteDetail>, CrdtError> {
        // The closure cannot return `CrdtError`, so the inner result is carried
        // out whole and unwrapped here. Mapping it to `StorageError` on the way
        // through would collapse `Undecodable` into "storage failure".
        let cache_id = self.db.resident_id();
        self.db
            .read_blocking(move |conn| Ok(note_bundle::note(conn, cache_id, &id)))
            .map_err(CrdtError::from)?
    }

    /// One note's complete render bundle — summary, body, file, blocks, tables,
    /// comments, metadata, bound attachments and task cards — read in one
    /// consistent snapshot and at most one CRDT log replay.
    ///
    /// `nil` means "no such note", matching [`Self::read`].
    pub fn open_bundle(&self, id: String) -> Result<Option<NoteReadBundle>, CrdtError> {
        let cache_id = self.db.resident_id();
        self.db
            .read_blocking(move |conn| Ok(note_bundle::open(conn, cache_id, &id)))
            .map_err(CrdtError::from)?
    }

    /// One block's inline runs from a live note or journal body, reusing the
    /// resident decoded document without extracting the rest of the body.
    pub fn block_inline(
        &self,
        id: String,
        block_id: String,
    ) -> Result<Option<Vec<InlineRun>>, CrdtError> {
        let cache_id = self.db.resident_id();
        self.db
            .read_blocking(move |conn| {
                Ok(note_bundle::block_inline(conn, cache_id, &id, &block_id))
            })
            .map_err(CrdtError::from)?
    }

    /// The `[[` menu's note rows for `query` over this vault's live notes, at
    /// most `limit`, matching [`wiki_link_candidates`] without crossing the
    /// whole vault over FFI on every keystroke.
    pub fn wiki_link_candidates(
        &self,
        query: String,
        limit: u32,
    ) -> Result<WikiLinkCandidates, StorageError> {
        wiki_suggest_index::candidates_from_db(&self.db, &query, limit as usize)
    }

    /// One note's body as blocks, for a shell that renders it rather than
    /// previewing it.
    ///
    /// `nil` is "no such note", exactly as in [`Self::read`]. An **empty list**
    /// is a note whose body this device holds and which contains nothing: two
    /// different facts, and a shell that renders them the same way reports an
    /// unpulled note as an empty one.
    ///
    /// Not a second source of truth for the same text — this and `read`'s
    /// `NoteBody.text` are two readings of one document rebuilt from one update
    /// log, and `tests/crdt_blocks.rs` holds them to the same lines.
    pub fn blocks(&self, id: String) -> Result<Option<Vec<Block>>, CrdtError> {
        let cache_id = self.db.resident_id();
        self.db
            .read_blocking(move |conn| Ok(note_bundle::note_blocks(conn, cache_id, &id)))
            .map_err(CrdtError::from)?
    }

    /// What a `memry-portal` fence shows of this (source) note.
    ///
    /// `definition_json` is the fence body. A note this vault does not hold is
    /// `MissingNote`; an unreadable definition is `Invalid`; the rest is
    /// resolved by the core so a shell only renders `blocks`. Chapter 12
    /// §12.6.3 and `portal-resolve.json` pin the rules.
    pub fn portal_slice(
        &self,
        id: String,
        definition_json: String,
    ) -> Result<PortalSlice, CrdtError> {
        Ok(match self.blocks(id)? {
            None => PortalSlice::empty(PortalStatus::MissingNote),
            Some(blocks) => resolve_portal(&definition_json, blocks),
        })
    }

    /// One table's rows, cells and column widths, by the `blockContainer` id
    /// [`Self::blocks`] reported for the `table` block.
    ///
    /// A second call rather than a field on `Block`, because a table is the
    /// one block whose shape a flat list cannot carry: rows and columns are
    /// two dimensions and `depth` is one. A shell asks for it when it meets a
    /// `table` block and not before, so a note full of tables costs nothing to
    /// scroll past.
    ///
    /// `nil` is "there is no such table here" — no such note, or a block id
    /// that holds something else.
    pub fn table(&self, id: String, block_id: String) -> Result<Option<TableContent>, CrdtError> {
        let cache_id = self.db.resident_id();
        self.db
            .read_blocking(move |conn| Ok(note_bundle::note_table(conn, cache_id, &id, &block_id)))
            .map_err(CrdtError::from)?
    }

    /// Every review comment and suggestion on one note (N604).
    ///
    /// **Read only, and normatively so.** §12.5.1 forbids a non-desktop client
    /// writing the `criticMarkupMarks` root; §12.5.0's root table says a drop
    /// deletes every suggestion from the file on desktop's next write-back.
    /// There is no matching write on this API on purpose.
    ///
    /// The offsets are into the note's flattened text and may cross blocks,
    /// so binding one to a block is the shell's job.
    pub fn comments(&self, id: String) -> Result<Vec<ReviewComment>, CrdtError> {
        let cache_id = self.db.resident_id();
        self.db
            .read_blocking(move |conn| Ok(note_bundle::note_comments(conn, cache_id, &id)))
            .map_err(CrdtError::from)?
    }

    /// Every attachment this vault knows one note references (§14.7).
    ///
    /// **An empty list is not "this note has no attachments."** It is also
    /// what a note whose references have never arrived looks like, because an
    /// absent `attachmentReferences` means "this sender does not know"
    /// (chapter 13 §13.4). A shell must not render the two the same way.
    pub fn attachments(&self, id: String) -> Result<Vec<CachedAttachment>, StorageError> {
        self.db
            .read_blocking(move |conn| attachments::for_note(conn, &id))
    }

    /// A binary note's own file (#5668): the PDF, image, audio or video that
    /// is the note's whole content. `None` for a note that names none, which
    /// opens as a body. Fetch the bytes with `VaultSync::fetch_attachment`.
    pub fn file(&self, id: String) -> Result<Option<NoteFile>, StorageError> {
        self.db
            .read_blocking(move |conn| note_file::for_note(conn, &id))
    }

    /// What one body block's `url` points at (Q4).
    ///
    /// A block carries a **vault-relative path**, not an attachment id, so
    /// something has to bind the two. Desktop writes an embedded attachment to
    /// `attachments/<noteId>/<basename(manifest.filename)>` and resolves a
    /// block url against that same path, so the basename is the binding —
    /// `research.md` §Q4 carries the citations.
    ///
    /// Four answers rather than an optional one, because a shell draws each
    /// differently: a remote image is ordinary content rather than a failed
    /// download, and an **ambiguous** basename is refused rather than guessed,
    /// since showing the wrong picture is worse than showing a placeholder.
    pub fn attachment_for_block(
        &self,
        id: String,
        url: String,
    ) -> Result<BlockAttachment, StorageError> {
        self.db
            .read_blocking(move |conn| attachments::resolve_for_block(conn, &id, &url))
    }
}

/// The `[[` menu's note rows for `query` over `notes` (from [`Notes::list`]),
/// at most `limit` (see [`wiki_suggest::rank`]).
#[uniffi::export]
pub fn wiki_link_candidates(
    query: String,
    notes: Vec<NoteSummary>,
    limit: u32,
) -> WikiLinkCandidates {
    wiki_suggest::rank(&query, &notes, limit as usize)
}

/// How many blocks `markdown` pasted into a block writes: the ids
/// [`crate::crdt::body_edit::BlockEdit::PasteMarkdown`] takes, before the
/// moved text's ([`crate::crdt::markdown_seed::plan`]).
#[uniffi::export]
pub fn markdown_paste_block_count(markdown: String) -> u32 {
    let blocks = crate::crdt::markdown_seed::plan(&markdown).blocks;
    u32::try_from(blocks.len()).unwrap_or(u32::MAX)
}

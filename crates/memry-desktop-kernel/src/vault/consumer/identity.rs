//! Which note a vault file belongs to: the decisions that need the note records. The consumer
//! owns `note_files` and calls this trait; Step 13 implements it over the core's note records
//! (`crate::notes::identity`). Agreed on #3529 (issuecomment-6451032104, with Step 13's changes in
//! issuecomment-6452209253).
//!
//! An implementation is called on the consumer's one thread, may block for one core write,
//! reads `note_files` but never writes it, and never calls back into the consumer.
//!
//! An `Err` is logged with the note id and the fact is retried a few times in the session
//! ([`super::MAX_RETRIES`]); a removal or rename that fails waits for the next open. The
//! consumer has no user-facing surface: the implementation knows when it failed and is the one
//! that tells the user (Step 13), a note that keeps failing included.

use std::collections::BTreeSet;
use std::path::Path;
use std::sync::Arc;

use memry_core::api::errors::StorageError;
use memry_core::api::search::Search;
use memry_core::api::vault::Vault;
use memry_core::domain::external_feed::FirstBody;

use crate::vault::file_types::FileType;
use crate::vault::note_file::NoteFile;
use crate::vault::notices::VaultNotices;

/// What every call gets. Valid for one vault session.
pub struct IdentityCtx<'a> {
    pub root: &'a Path,
    pub vault: &'a Vault,
    /// The vault's note index, which measures the files the rows name.
    pub search: &'a Search,
}

/// A file no row names.
#[derive(Clone, Copy)]
pub struct Candidate<'a> {
    /// Vault-relative, `/`-separated.
    pub path: &'a str,
    pub file_type: FileType,
    pub size: u64,
    pub modified_ms: i64,
    /// Markdown only: the text the consumer read, and its hash. The body the consumer seeds is
    /// this text, so the record and the seed describe the same file.
    pub file: Option<&'a NoteFile>,
}

/// A markdown file no row names, its text read, with the id its new note is to get and the body
/// its text gives that note, authored before the note exists.
#[derive(Clone, Copy)]
pub struct NewFile<'a> {
    pub candidate: Candidate<'a>,
    pub id: &'a str,
    pub body: &'a FirstBody,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Adoption {
    /// A record that has no row owns this file (same folder and title, and a body that is empty
    /// or already the file's text). The consumer records the row and seeds the body only if the
    /// record's body is empty: a crash between a create and its seed ends here. A body that
    /// already is the file's text gives the row the file's hash; another is left alone.
    Existing(String),
    /// [`Self::Existing`] whose record was modified strictly after the file and kept the
    /// `aliases` it holds over the file's: the consumer also has the write-back write the
    /// file's `aliases` key alone (`vault::writeback::place`), so the two agree once it ran.
    ExistingNewer(String),
    /// A new record, created without a body. The consumer records the row and seeds the body
    /// from the file.
    Created(String),
    /// Not now. The consumer records nothing and does not retry; the next open's walk asks
    /// again.
    Defer,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Removal {
    /// The record was deleted. The consumer then removes the row.
    Deleted,
    /// Record and row stay (a locked note, or a note or journal day whose row does not say the
    /// file held all of it: no bytes to pair a move on, a document that does not hold them, an
    /// edit the file never got); the row loses its hashes, since it names a file that is gone,
    /// so a file that shows up at that path later is not taken for the note's text. The next
    /// open reports the removal again.
    ///
    /// A kept note's file that shows up at another path is not paired with it: once its
    /// removal settled, the file is new to the watcher, whether the app was open or closed
    /// (a hash kept for pairing would cover only the closed app). It reaches
    /// [`NoteIdentity::adopt_or_create`] as a new file, and an identity that keeps notes must
    /// recognise its kept note there and answer `Existing`, or the file becomes a second
    /// note.
    Kept,
}

/// What a move did to the note's record.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Rename {
    /// The record follows the file, or is owed the move: the row moves.
    Followed,
    /// The move changed what the file is (a note to a day's path, a day out of the journal or
    /// to another date) and the record was deleted, as Electron re-creates such a file: the row
    /// goes, and the file at the new path is a new one ([`NoteIdentity::adopt_or_create`]).
    Crossed,
}

/// A record deleted for an owed move that changed what its file is ([`Rename::Crossed`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Crossed {
    pub note_id: String,
    /// Where the note's row and its file are.
    pub path: String,
}

/// What the open's crossings settled ([`NoteIdentity::settle_crossings`]).
#[derive(Debug, Default)]
pub struct Settled {
    /// The records deleted, whose files are made anew.
    pub crossed: Vec<Crossed>,
    /// The notes owed a move whose file is still theirs: the move keeps what the file is, or
    /// the day is held. Every other note owed a move has a file the crossings did not settle,
    /// which the open's trash pass leaves where it is, its record deleted or not (#4258).
    pub theirs: BTreeSet<String>,
}

#[derive(Debug, thiserror::Error)]
pub enum IdentityError {
    #[error("storage: {0}")]
    Storage(#[from] StorageError),
    #[error("{0}")]
    Other(String),
}

pub trait NoteIdentity: Send + Sync {
    /// Whether this identity names a note for a new file at all. `false` lets the watcher's
    /// rescans and the open walk pass over files no row names without reading them.
    fn adopts(&self) -> bool {
        true
    }

    /// Whether the vault is one this app does not index yet (an Electron vault it did not
    /// import): no file of it gets a new note id while this holds, though one may still be
    /// matched to a note the core already has. Its activity log is left as it is: neither the
    /// walk nor the watcher's unsupported or unreadable files are recorded in it.
    fn leaves_vault(&self, _ctx: &IdentityCtx<'_>) -> bool {
        false
    }

    /// The tier opened the vault, before its consumer starts: for what the identity owes the
    /// vault from an earlier session. Its failures are its own to log.
    fn opened(&self, _ctx: &IdentityCtx<'_>) {}

    /// The vault's watcher hit the Linux inotify watch limit (`WatchFailed { limit: true }`):
    /// for the identity to show it on the vault's notices with the rest of what the user can
    /// act on. Called by the consumer of the open whose watcher hit it, so it names that vault.
    fn watch_limited(&self, _ctx: &IdentityCtx<'_>) {}

    /// A file is at the path of the note's row, which names no text: a note kept when its file
    /// was deleted (`Removal::Kept`) has a file again, so it is not shown as deleted any more.
    fn file_returned(&self, _ctx: &IdentityCtx<'_>, _note_id: &str) {}

    /// The board the vault states the user can act on are shown on, for the tier's open and
    /// the journal's commands, which decide some of them; `None` shows nothing.
    fn notices(&self) -> Option<Arc<VaultNotices>> {
        None
    }

    /// The note of a new file. Never the id of a deleted record. Idempotent: called again for
    /// the same file after a crash, it returns the record it created then.
    fn adopt_or_create(
        &self,
        ctx: &IdentityCtx<'_>,
        file: &Candidate<'_>,
    ) -> Result<Adoption, IdentityError>;

    /// For each of many markdown files no row names, their text read: whether it may become a
    /// new note with no record to match, so the consumer may author its body before the note
    /// exists and hand it to [`Self::adopt_new_files`]. A hint only, which saves authoring a
    /// body for a file that is not a new note (a journal day, a large file); `false` sends
    /// the file to [`Self::adopt_or_create`] alone.
    fn may_be_new(&self, _ctx: &IdentityCtx<'_>, files: &[Candidate<'_>]) -> Vec<bool> {
        vec![false; files.len()]
    }

    /// The notes of many new files at once, the open's first adoptions: for each, `true` when
    /// its note was created with the id and body given, all in one transaction that holds
    /// every such note's record and body; `false` to ask [`Self::adopt_or_create`] about that
    /// file alone. Answers what [`Self::adopt_or_create`] would for each file it creates
    /// ([`Adoption::Created`]) and never names a file another way. An `Err` created nothing.
    fn adopt_new_files(
        &self,
        _ctx: &IdentityCtx<'_>,
        files: &[NewFile<'_>],
    ) -> Result<Vec<bool>, IdentityError> {
        Ok(vec![false; files.len()])
    }

    /// The watcher reported the note's file removed (it passed the rename window and the
    /// mass-removal guard). Delete the record first: the consumer removes the row only after
    /// [`Removal::Deleted`], so a local-only note's flag is still there to read. Idempotent: a
    /// crash before the row is removed asks again at the next open, for a record already
    /// deleted, and the answer is `Deleted`.
    fn on_removed(
        &self,
        ctx: &IdentityCtx<'_>,
        note_id: &str,
        path: &str,
    ) -> Result<Removal, IdentityError>;

    /// The note's file moved or was respelled. Called before the row moves, once `new_path`
    /// is known to be free; the row still names `old_path`. Updates the record (title,
    /// folder), or deletes it when the move changed what the file is ([`Rename::Crossed`]),
    /// never the file. The row moves or goes only after `Ok`: on an `Err` record and row both
    /// stay at the old path, and the next open's rescan reports the move again. A crossing
    /// whose row the consumer did not drop (a crash) is owed, and [`Self::settle_crossings`]
    /// returns it at the next open.
    fn on_renamed(
        &self,
        ctx: &IdentityCtx<'_>,
        note_id: &str,
        old_path: &str,
        new_path: &str,
    ) -> Result<Rename, IdentityError>;

    /// Once the queue went quiet after a batch of facts, with the rows' lane released: the
    /// journal setting follows a journal folder whose days the batch held (`notes::owed_moves::follow_held`). `true` when
    /// it followed, for the consumer to say so ([`super::Applied::JournalFollowed`]).
    fn follow_held(&self, _ctx: &IdentityCtx<'_>) -> bool {
        false
    }

    /// The user turns the held journal day `note_id`, its row at `path`, whose file no longer
    /// names its day, into a note (`journal::cross`): `true` when its record was deleted and the
    /// delete queued, for the caller, holding the rows' lane, to drop the row and have the file
    /// made anew. `false` changed nothing (not such a day any more, or one the core keeps).
    fn cross_renamed_day(
        &self,
        _ctx: &IdentityCtx<'_>,
        _note_id: &str,
        _path: &str,
    ) -> Result<bool, IdentityError> {
        Ok(false)
    }

    /// Before the open walk: deletes the records of the owed moves that changed what their
    /// file is and returns them, whose rows the consumer drops and whose files it asks about
    /// as new ([`Rename::Crossed`]), with the owed notes whose file is still theirs. Its
    /// failures are its own to log.
    fn settle_crossings(&self, _ctx: &IdentityCtx<'_>) -> Settled {
        Settled::default()
    }

    /// An edit outside the app replaced the note's file, and its document took the file's text
    /// (`file`); `previous` is the hash of the file it replaced, which the row named. Gives the
    /// record what the file's frontmatter says of it (#3825). Never called for bytes the app
    /// wrote. Called too when an editor save replaces such a file before the consumer fed it
    /// (`AppEdit`, `Precondition::Save`): the document then takes the save's text. An `Err` retries the fact, and the document answers the same text `Unchanged`,
    /// so an implementation is idempotent.
    fn on_changed(
        &self,
        _ctx: &IdentityCtx<'_>,
        _note_id: &str,
        _previous: &str,
        _file: &NoteFile,
    ) -> Result<(), IdentityError> {
        Ok(())
    }

    /// The note's file, whose row names no text the document holds, was large-file class and is
    /// not any more (`file`, modified at `modified_ms`), before the consumer feeds it: a large
    /// file's note never queued its record nor took its frontmatter, which a new note's file
    /// gives it. `true` when the record kept aliases newer than the file's: the consumer has the
    /// write-back write them to the file, as for [`Adoption::ExistingNewer`]. An `Err` retries
    /// the fact, which asks again, so an implementation is idempotent.
    fn left_large_class(
        &self,
        _ctx: &IdentityCtx<'_>,
        _note_id: &str,
        _file: &NoteFile,
        _modified_ms: i64,
    ) -> Result<bool, IdentityError> {
        Ok(false)
    }

    /// Whether the app's own move of the note's file to `new_path` keeps what the file is, so
    /// its record may follow (Step 13g). `false` when it changes that, or when that is not
    /// known: the record then stays as it was and is owed the move, as for
    /// [`Self::on_renamed`]. An identity that does not say keeps nothing (fails closed): a
    /// record owed a move is settled later, one moved into the wrong kind is not.
    fn keeps_kind(
        &self,
        _ctx: &IdentityCtx<'_>,
        _note_id: &str,
        _new_path: &str,
    ) -> Result<bool, IdentityError> {
        Ok(false)
    }

    /// Batched [`Self::keeps_kind`] for a folder move carrying many notes, each supplied as
    /// `(note_id, new_path, journal_date)` where `journal_date` is the pre-fetched
    /// `journal_entries.date` of `note_id`. Defaults to calling [`Self::keeps_kind`] per entry;
    /// [`crate::notes::identity::NotesIdentity`] reads the vault config once for the whole batch.
    fn keeps_kinds(
        &self,
        ctx: &IdentityCtx<'_>,
        moves: &[(&str, &str, Option<&str>)],
    ) -> Result<Vec<bool>, IdentityError> {
        moves
            .iter()
            .map(|(note_id, new_path, _)| self.keeps_kind(ctx, note_id, new_path))
            .collect()
    }

    /// The watcher saw the folder at `path` ([`crate::vault::watch::VaultEvent::FolderFound`]):
    /// it and the folders below it get a record when they have none (`handleDirAdd`). Called
    /// with the rows' lane held, so an app move or delete of the folder is over or not begun.
    /// Returns `Ok(true)` when the visible folder tree changed and listeners should refresh.
    /// An `Err` retries the fact, so an implementation is idempotent.
    fn folder_found(&self, _ctx: &IdentityCtx<'_>, _path: &str) -> Result<bool, IdentityError> {
        Ok(false)
    }

    /// The path `path`, no note's file, stayed gone
    /// ([`crate::vault::watch::VaultEvent::FolderGone`]): the folder records at it and below it
    /// are deleted, if it was a folder (`handleDirUnlink`). Called with the rows' lane held, after
    /// the removals of the notes it held. Returns `Ok(true)` when the visible folder tree changed
    /// and listeners should refresh. An `Err` retries the fact, so an implementation is idempotent.
    fn folder_gone(&self, _ctx: &IdentityCtx<'_>, _path: &str) -> Result<bool, IdentityError> {
        Ok(false)
    }

    /// Reconciles live `folder_config` records against directories on disk after the startup walk,
    /// tombstoning folders previously observed on disk that are now absent and hold no notes.
    /// Returns the paths tombstoned so listeners can refresh.
    fn reconcile_folders(
        &self,
        _ctx: &IdentityCtx<'_>,
        _removals_withheld: bool,
    ) -> Result<Vec<String>, IdentityError> {
        Ok(Vec::new())
    }

    /// Refreshes the in-memory observed directory snapshot after a post-open rescan without
    /// bypassing `DIR_UNLINK_SETTLE` for tombstoning. Returns any listed folder paths added or
    /// removed since the last snapshot so listeners can refresh.
    fn refresh_observed_folders(
        &self,
        _ctx: &IdentityCtx<'_>,
    ) -> Result<Vec<String>, IdentityError> {
        Ok(Vec::new())
    }
}

/// The identity of a tier nothing set one on ([`super::VaultTier::set_identity`]): adopts
/// nothing and deletes nothing, so a file outside the index stays outside it. The app sets the
/// notes identity (`crate::notes::identity`).
pub struct DeferIdentity;

impl NoteIdentity for DeferIdentity {
    fn adopts(&self) -> bool {
        false
    }

    fn adopt_or_create(
        &self,
        _: &IdentityCtx<'_>,
        _: &Candidate<'_>,
    ) -> Result<Adoption, IdentityError> {
        Ok(Adoption::Defer)
    }

    fn on_removed(&self, _: &IdentityCtx<'_>, _: &str, _: &str) -> Result<Removal, IdentityError> {
        Ok(Removal::Kept)
    }

    fn on_renamed(
        &self,
        _: &IdentityCtx<'_>,
        _: &str,
        _: &str,
        _: &str,
    ) -> Result<Rename, IdentityError> {
        Ok(Rename::Followed)
    }
}

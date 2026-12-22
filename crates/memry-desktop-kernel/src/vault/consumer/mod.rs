//! The vault consumer (Step 12e-2, #3529): the watcher's facts in, `note_files` rows and note
//! bodies out, then [`Applied`] facts for whatever derives from the rows (stats, search, the
//! renderer).
//!
//! - [`identity`]: which note a file belongs to, decided by Step 13's records.
//! - [`rows`]: the one lane that writes `note_files`, for the consumer and the app alike.
//! - `apply`: one fact applied to the rows.
//! - `body`: a file's text fed into its note's body, for `apply`.
//! - `converter`: the converter note bodies are read and written with, the vault's callouts.
//! - `run`: the thread that applies facts in the watcher's order, the open walk and retries.
//! - `walked`: the files the open walk finds, the new markdown files together.
//!
//! Invariants, each with a test in `tests/` here or in `tests/vault_consumer.rs`:
//! - **A row's hash names a file whose text the note's document holds.** The consumer records
//!   a file's hash only after the feed answered `Fed` or `Unchanged` for exactly the text,
//!   and the `writing` frontmatter when it parses, that hash was computed from. Every other
//!   answer (`Owed`, `Refused`, `LargeFile`, `NoNote`, `BodyPresent`, no device key, an error)
//!   records no hash: the row keeps the one it had, and a new row gets none. This holds for
//!   every way a file reaches the consumer: a watcher `Added` or `Changed`, the open walk, and
//!   a retry. The write-back takes "the file's hash equals the row's" for "the file holds
//!   nothing the document lacks" and writes over it, so a hash recorded early loses the file's
//!   text. The write-back records the hash of what it wrote from the document, which holds it
//!   by construction.
//!
//!   A file whose frontmatter does not parse is taken as read once its text is fed (#3750).
//!   Its block holds bytes the document never has, and no pass writes over them: a pass cannot
//!   read the file back, so it fails and the user is told. Left without the hash, the row
//!   would name an older file, and the next read of these same bytes (the open walk) would
//!   take them for a new outside edit and replace every edit made in the app since.
//! - **A row without a hash is never replaced from its file.** Its note's body may be one the
//!   file never had (synced, owed and since pulled, a note kept when its file went), so the
//!   file only fills an empty body; a conflict between the two is the write-back's (12e-3,
//!   Step 17). A note the identity keeps when its file goes loses its row's hash.
//! - **An outside edit replaces the body, and the body it replaces is kept.** A changed file
//!   whose row has a hash is fed; the feed keeps the body it replaces as a version first.
//!   Edits in the app and from sync reach the file through the write-back
//!   ([`crate::vault::writeback`]) once the note is quiet, so an outside edit replaces what
//!   its file showed, except for edits made in the moments before it, which the version holds.
//! - **A locked note's outside change never reaches its note.** Before a changed file is fed or
//!   a removed file's note deleted, the lock answers ([`crate::locks::Locks::restore`]): the
//!   changed text is kept as a version and the locked text written back, and a revert that
//!   could not be written is retried, never fed.
//! - **A file the consumer could not read is read again.** A read that fails or finds no file
//!   is retried, never applied as done and never taken for a removal (#3736): only the
//!   watcher reports a removal, after its rename window. Otherwise a save read in the moment
//!   its name is missing would never reach the note, since the watcher does not report the
//!   same bytes twice.
//! - **One file, one note.** A file is offered to the identity only when no row names its path
//!   under any spelling the volume folds together, read under the lane when the fact is
//!   applied. A row the app reserved before writing its file, or one the open walk recorded,
//!   turns the watcher's later `Added` for that path into a change of that note.
//! - **A note's row goes only after its record, and moves only after it.** A removal deletes
//!   the row once the identity answered [`identity::Removal::Deleted`]; a move moves it once
//!   `on_renamed` answered `Ok`, or removes it when the move changed what the file is
//!   ([`identity::Rename::Crossed`]), and the file is then a new one.
//! - **The cost is the work there is.** An identity that adopts nothing
//!   ([`identity::NoteIdentity::adopts`]) has no file without a row read: not by the open
//!   walk, not by a watcher's rescan. A queue overflow keeps what was queued and costs one
//!   resync per finished pass, spaced out while passes keep overflowing.
//! - **Order.** Facts are applied one at a time in the order the watcher reported them. The
//!   open walk runs after the session's first `Rescanned`, so the removals and moves found
//!   while the app was closed are applied before it; a fact that arrives during or after the
//!   walk, for a path it covered or not, is applied like any other. The walk puts the markdown
//!   files no row names aside and applies them together (`walked`): each ends as it would
//!   alone, and what a fact applied meanwhile did to its path is read under the lane first. An
//!   [`Applied`] fact goes out after its row is written, under the lane.

mod activity;
mod apply;
mod body;
mod converter;
pub mod identity;
mod line;
pub mod rows;
mod run;
#[cfg(any(test, feature = "test-hooks"))]
pub mod test_device;
#[cfg(test)]
pub(crate) mod tests;
mod tier;
mod walked;

pub use body::EMPTIED_SETTLE;
pub(crate) use body::writing_of;
pub use converter::{converter_for, converter_of};
pub use run::{FIRST_RETRY, MAX_RETRIES, QUEUE_CAPACITY};
pub(crate) use tier::BodySink;
#[cfg(test)]
pub(crate) use tier::Hold;
pub use tier::{CanvasGone, NoteDeleted, NoteDeleting, NotePutBack, Taken, VaultTier};

use run::{AfterWalk, Consumer, inbox};

use crate::vault::watch::VaultEvent;

/// Who changed a file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChangeSource {
    /// A change outside the app, which the watcher found while the vault was open.
    Watcher,
    /// What the open walk found changed while the vault was closed. No note event goes out
    /// for it, as Electron's open-time index sends none: the index's progress refreshes the
    /// lists once the walk's notes are in.
    Walk,
    /// The app wrote, created or removed the file.
    App,
    /// The app edited the file's text for the user, outside the editor (`vault::app_edit`: a
    /// template's apply, a tag's template, a property). The renderer takes it as it takes an
    /// outside edit of a note.
    AppEdit,
    /// The app rewrote the file's links for the user (`vault::app_edit`: the links to a renamed
    /// note, a moved note's embeds, a linked mention), as Electron's `landSourceRewrite`, which
    /// sends it as an outside edit of a note and of a journal day both.
    LinkRewrite,
    /// The user's save in the editor (`notes:update`, `vault::app_edit`'s `Save`): its body,
    /// its header tags or its icon. Electron sends it as an `internal` `notes:updated`.
    Save,
    /// The write-back gave the file a change pulled from another device: its place or its
    /// frontmatter (`vault::writeback::place`). Electron's `applyUpsert` sends it as a `sync`
    /// `notes:updated`, on which an open editor does not remount.
    Sync,
    /// Another process wrote the rows of this vault (`memrynote-cli`): a row the lane found
    /// added, moved or gone when it caught up with that process (`rows::cross`). Told as an
    /// outside change, as Electron's watcher tells the files its command line writes.
    OtherProcess,
}

/// What moved a note's file, for the note event it sends.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MoveKind {
    /// The app renamed the note, or its file moved outside the app (`notes:renamed`, as
    /// Electron's watcher sends an outside move).
    Renamed,
    /// The app moved the note to another folder (`notes:moved`).
    Moved,
    /// A journal date format change renamed the day's file. Electron's
    /// `journal-format-migration` sends no note event for it, and nor does this app.
    JournalFormat,
}

/// A change to the rows, published after the row is written.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Applied {
    /// A file got its note. `created` when the note is new.
    Added {
        note_id: String,
        path: String,
        created: bool,
        source: ChangeSource,
    },
    Changed {
        note_id: String,
        path: String,
        content_hash: Option<String>,
        source: ChangeSource,
    },
    Removed {
        note_id: String,
        path: String,
        source: ChangeSource,
    },
    /// The note's file moved, or the app renamed the note in place (`old_path == new_path`, a
    /// title its file name already says).
    Renamed {
        note_id: String,
        old_path: String,
        new_path: String,
        kind: MoveKind,
    },
    /// The open walk offered every file of the vault. `complete` is `false` when the walk hit
    /// its caps, or when the identity adopts nothing (files without a row stay unindexed);
    /// the next open walks again.
    Indexed { complete: bool },
    /// A locked note's file changed or removed outside the app has its locked text back, the
    /// outside text kept as a version (`vault-locks:external-edit-restored`).
    LockRestored { note_id: String, path: String },
    /// A watcher fact that changes no row (`Unsupported`, `Unreadable`, `Unreachable`,
    /// `Reachable`, `Rescanned`, `WatchFailed`), passed on as it came.
    Vault(VaultEvent),
    /// The journal setting followed the journal folder a move outside the app carried, after
    /// the batch that held its days (`NoteIdentity::follow_held`): every window hears the new
    /// setting, as Electron's `followJournalFolder` broadcasts it.
    JournalFollowed,
    /// The write-back wrote the note's body over the outside edit the consumer read last
    /// (`Outcome::Wrote::replaced_outside`): typing won over it (#4030), and a version holds it.
    /// Published after the write's [`Applied::Changed`]; only the pages are told. Also published
    /// for an outside writer's text that landed in a file the app had replaced, once a version
    /// holds it ([`crate::vault::late_writes`]).
    OutsideEditKept { note_id: String, path: String },
    /// The write-back wrote pulled header tags into the note's file (`notes:tags-changed`, as
    /// Electron's `applyUpsert` sends it when the pulled tags differ).
    TagsPulled { note_id: String },
    /// A folder appeared, changed spelling, or disappeared outside the app (or an offline delete
    /// was reconciled at open/rescan), so the sidebar's folder list should refresh.
    FolderChanged { path: String },
}

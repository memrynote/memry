//! A note deleted in the app (`deleteNote`, `vault/notes-crud.ts`). In the note's write order
//! and under the rows' lane:
//! 1. the file, first as in Electron, so a file that cannot go fails the delete and leaves the
//!    note whole. A file whose bytes are the ones the note's document took (the row's content
//!    hash) is removed for good; any other file holds text the note never read (an outside edit
//!    not fed yet, a file too large to take), so it goes to the OS trash instead, as the open
//!    reconcile does with a deleted note's file (`vault::writeback::deleted`). Where the trash
//!    refuses it (a Linux mount with no usable `.Trash-<uid>`), the delete fails with
//!    [`NotesError::TrashUnavailable`] and leaves the note whole; the user is asked, and a
//!    delete the user confirmed as permanent tries the trash again and unlinks that file only
//!    if the trash still refuses (#3813). Either way the
//!    own-write record is told first, so the watcher's report of the removal is the app's.
//!    A kept note's file is gone and its document holds its only text (`notes::kept`): that
//!    text is written to the note's path first and goes to the trash as such a file, so a
//!    delete never takes the last copy of it unless the user confirmed it as permanent, a
//!    journal day's included; a folder that write made goes again after the trash step;
//! 2. the record: a tombstone for every other device, none for a local-only note, which the
//!    core reads off the row that is still there (`domain::notes::local_only`);
//! 3. the row, then the note's slot in the sidebar order.
//!
//! A record that cannot be tombstoned after its file went fails the delete with the row kept,
//! naming a file that is gone. The next open's watcher reports the removal, and the identity
//! decides on the row's evidence (`identity::removed`): a file that was unlinked held the text
//! the row names, so the note is deleted then; a file that went to the trash held text the note
//! never took, so nothing proves only the file went and the note stays, listed with its file
//! missing. Either way a second delete goes through: the file is gone, so only the record and
//! the row are left to go.
//!
//! A locked note, or one in a locked folder, is refused before its file is touched
//! (`assertNoteWritable`, [`Locks::refuse_note`]).
//!
//! A journal day's id goes through the day's own delete ([`NotesService::delete_day`]), as
//! Electron's `journal:deleteEntry` takes a day (`ipc/journal-handlers.ts:139-168`): its record
//! is a `journal` item, so a note tombstone names nothing to delete for it.
//!
//! Not here yet: the date reminders Electron clears (Step 21).

use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};

use memry_core::domain::note_files::NoteFile as Row;

use super::error::{NotesError, SCOPE};
use super::service::NotesService;
use crate::locks::Locks;
use crate::session::OpenVault;
use crate::shell::file_open::Resolution;
use crate::vault::consumer::rows::Lane;
use crate::vault::consumer::{Applied, ChangeSource};
use crate::vault::file_types::FileType;
use crate::vault::note_file::hash_file;
use crate::vault::paths::resolve_vault_file;
use crate::vault::watch::EchoGuard;

impl NotesService {
    /// `permanent`: the user confirmed that a file the trash still refuses is removed for good.
    pub fn delete(
        &self,
        open: &OpenVault,
        note_id: &str,
        permanent: bool,
    ) -> Result<(), NotesError> {
        let writer = self.tier.device().notes_writer(&open.vault)?;
        if let Some(date) = writer.journal_date(note_id)? {
            // Only the live day of that id: a deleted one's date may hold another file.
            let journal = self.tier.device().journal(&open.vault)?;
            let live = journal.stamp(&date)?.is_some_and(|day| day.id == note_id);
            return match live && self.delete_day(open, &date, permanent)? {
                true => Ok(()),
                false => Err(NotesError::NotFound(note_id.to_owned())),
            };
        }
        self.order
            .run(note_id, |_| self.delete_now(open, note_id, permanent))
    }

    fn delete_now(
        &self,
        open: &OpenVault,
        note_id: &str,
        permanent: bool,
    ) -> Result<(), NotesError> {
        let rows = self.tier.rows();
        let session = rows.session_for(&open.vault)?;
        let writer = self.tier.device().notes_writer(&open.vault)?;
        let mut lane = rows.lane_of(session)?;
        let Some(row) = lane.files().by_id(note_id)? else {
            return Err(NotesError::NotFound(note_id.to_owned()));
        };
        Locks::of(open).refuse_note(note_id, &row.path)?;
        // Before the note goes, so a crash before its whiteboards follow is resumed (#6703).
        self.tier.on_note_deleting(open, note_id);
        self.remove_file_of(&lane, open, &row, permanent, permanent)?;
        writer.delete(note_id.to_owned())?;
        lane.remove(note_id)?;
        lane.publish(Applied::Removed {
            note_id: note_id.to_owned(),
            path: row.path.clone(),
            source: ChangeSource::App,
        });
        drop(lane);
        self.tier.on_note_deleted(open, note_id);
        if let Err(error) = open.vault.note_positions().remove(&row.path) {
            tracing::warn!(
                scope = SCOPE,
                note_id,
                "a deleted note kept its slot: {error}"
            );
        }
        Ok(())
    }

    /// Step 1 of a delete, for a note's row or a journal day's: the file for good when its
    /// document took its bytes, to the trash otherwise; a kept row's text to the trash as a file.
    /// `permanent`: the user confirmed the delete as one for good. `unlink_refused`: a file the
    /// trash refuses is unlinked for good (a confirmed note delete; any day delete, as Electron
    /// unlinks a day's file), except a kept row's copy, its only text, without `permanent`.
    pub(crate) fn remove_file_of(
        &self,
        lane: &Lane<'_>,
        open: &OpenVault,
        row: &Row,
        permanent: bool,
        unlink_refused: bool,
    ) -> Result<(), NotesError> {
        let root = open.path.as_path();
        let echo = self.tier.echo();
        let copied = self.copy_kept(lane, open, row, permanent)?;
        let unlink_refused = permanent || (unlink_refused && copied.is_none());
        // A confirmed delete tries the trash again first: a refusal may not last (a sync client
        // or a scanner holding the file, a folder made writable since).
        let trash = |rel: &str| match self.trash_file(&echo, root, rel) {
            Err(NotesError::TrashUnavailable(_)) if unlink_refused => {
                unlink(&echo, root, rel).map_err(NotesError::from)
            }
            trashed => trashed,
        };
        // A copy beside a file at the row's path goes to the trash on its own, first: a refusal
        // of it leaves that file where it was (#4272).
        let mut copy_trashed = false;
        let removed = match &copied {
            Some(copy) if copy.at != row.path => trash(&copy.at).inspect(|()| copy_trashed = true),
            _ => Ok(()),
        };
        let removed = removed.and_then(|()| {
            if holds_unread_text(root, row) {
                trash(&row.path)
            } else {
                unlink(&echo, root, &row.path).map_err(NotesError::from)
            }
        });
        if let Some(copy) = copied {
            // A copy in the trash stays there: it repeats the still kept note's text.
            if removed.is_err() && !copy_trashed {
                copy.take_back(&echo, root, &row.note_id);
            } else {
                copy.remove_made_folders(&echo, root);
            }
        }
        removed.inspect_err(|error| {
            tracing::error!(
                scope = SCOPE,
                note_id = row.note_id,
                "a deleted note's file could not be removed: {error}"
            );
        })
    }

    /// Moves the file at `rel` to the OS trash, told to the own-write record first.
    pub(crate) fn trash_file(
        &self,
        echo: &EchoGuard,
        root: &Path,
        rel: &str,
    ) -> Result<(), NotesError> {
        let Some(path) = removal_target(root, rel)? else {
            return Ok(());
        };
        echo.will_remove(rel);
        (self.trash)(&path).map_err(|error| {
            // Still there: a later removal of it is an outside one.
            echo.cancel_removal(rel);
            NotesError::TrashUnavailable(error)
        })
    }
}

/// Whether the markdown file of `row` holds text its note's document never took: bytes other
/// than the row's content hash names, or a file that cannot be hashed. A missing file holds
/// nothing; a file of another type is the note itself.
fn holds_unread_text(root: &Path, row: &Row) -> bool {
    if row.file_type != FileType::Markdown.as_str() {
        return false;
    }
    match hash_file(root, &row.path) {
        Ok(None) => false,
        Ok(Some(hash)) => row.content_hash.as_deref() != Some(hash.as_str()),
        Err(_) => true,
    }
}

/// Unlinks the vault file at `rel`, told to the own-write record in the same step; one already
/// gone is no error.
pub(super) fn unlink(echo: &EchoGuard, root: &Path, rel: &str) -> io::Result<()> {
    let Some(path) = removal_target(root, rel)? else {
        return Ok(());
    };
    echo.removing(rel, || match std::fs::remove_file(&path) {
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        other => other,
    })
}

/// Where the file at `rel` is, its folder resolved through links and kept inside the vault, or
/// `None` when the folder is gone. The name itself is not resolved, so a file that is a link
/// loses the link and never its target.
fn removal_target(root: &Path, rel: &str) -> io::Result<Option<PathBuf>> {
    let (folder, name) = rel.rsplit_once('/').unwrap_or(("", rel));
    let folder = match folder {
        "" => root.to_path_buf(),
        folder => match resolve_vault_file(root, folder)? {
            Resolution::Inside(real) => real,
            Resolution::Missing => return Ok(None),
            Resolution::Outside => {
                return Err(io::Error::other(
                    "the note's folder resolves outside the vault",
                ));
            }
        },
    };
    Ok(Some(folder.join(name)))
}

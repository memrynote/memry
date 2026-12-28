//! The rows' side of a folder the app moves or deletes (Step 13h): each step under the lane.

use memry_core::api::errors::StorageError;
use memry_core::api::notes_write::NotesWriter;
use memry_core::domain::notes::app_move::{AppMoved, BeginError};

use super::{Lane, RowError};

impl Lane<'_> {
    /// The app moved the folder `from` to `to` with the notes of `moves` (Step 13h): their
    /// records and rows, the folder's records and its manual order follow in one core
    /// transaction ([`NotesWriter::folder_moved_by_app`]); an `Err` leaves all of it where it
    /// was. Publishes no fact, as [`Lane::move_by_app`].
    pub(crate) fn folder_moved_by_app(
        &mut self,
        writer: &NotesWriter,
        from: &str,
        to: &str,
        moves: &[(&str, AppMoved<'_>)],
    ) -> Result<(), RowError> {
        let state = self.state_mut();
        for (note_id, moved) in moves {
            state.index.check(note_id, moved.new_path)?;
        }
        writer.folder_moved_by_app(from, to, moves)?;
        for (note_id, moved) in moves {
            state.index.insert(note_id, moved.new_path);
        }
        self.bump_generation();
        Ok(())
    }

    /// [`Lane::begin_move`] for a folder the app moves and every note in it, all or none
    /// ([`NotesWriter::begin_folder_move`]).
    pub(crate) fn begin_folder_move(
        &mut self,
        writer: &NotesWriter,
        from: &str,
        to: &str,
        moves: &[(&str, AppMoved<'_>)],
    ) -> Result<(), BeginError> {
        writer.begin_folder_move(from, to, moves)
    }

    /// Records the app's delete of the folder at `path` ([`NotesWriter::begin_folder_delete`]).
    /// Writes no row: `&mut self` is only the proof that the lane is held.
    pub(crate) fn begin_folder_delete(
        &mut self,
        writer: &NotesWriter,
        path: &str,
        note_ids: &[&str],
    ) -> Result<(), BeginError> {
        writer.begin_folder_delete(path, note_ids)
    }

    /// Forgets the record of the folder's delete ([`NotesWriter::abandon_folder_delete`]).
    pub(crate) fn forget_folder_delete(
        &mut self,
        writer: &NotesWriter,
        path: &str,
    ) -> Result<bool, StorageError> {
        writer.abandon_folder_delete(path)
    }

    /// The folder at `path` left the disk with the notes `note_ids`: their records, their rows,
    /// the folder's records and its order go in one transaction
    /// ([`NotesWriter::folder_deleted_by_app`]), and the index forgets the notes.
    pub(crate) fn folder_deleted_by_app(
        &mut self,
        writer: &NotesWriter,
        path: &str,
        note_ids: &[&str],
    ) -> Result<(), RowError> {
        writer.folder_deleted_by_app(path, note_ids)?;
        let state = self.state_mut();
        for note_id in note_ids {
            state.index.remove_note(note_id);
        }
        self.bump_generation();
        Ok(())
    }

    /// Forgets the folder's record of an app move ([`NotesWriter::abandon_folder_move`]),
    /// under the lane as [`Lane::forget_move`].
    pub(crate) fn forget_folder_move(
        &mut self,
        writer: &NotesWriter,
        from: &str,
        to: &str,
    ) -> Result<bool, StorageError> {
        writer.abandon_folder_move(from, to)
    }

    /// Every `(note_id, path)` whose pre-folded key equals `folded_root` or sits under
    /// `folded_root/`, read from the lane's in-memory [`crate::vault::path_key::PathIndex`].
    pub(crate) fn paths_folded_within<'a, 'b>(
        &'a self,
        folded_root: &'b str,
    ) -> impl Iterator<Item = (&'a str, &'a str)> + use<'a, 'b> {
        self.state().index.paths_folded_within(folded_root)
    }
}

//! Desktop-only (non-UniFFI) `NotesWriter` helpers for vault file cover sync on outside edits
//! and adoption (#6766). Split from `files.rs` (at the 600-line ceiling).

use super::{NotesWriter, now_ms};
use crate::api::errors::StorageError;
use crate::domain::notes::file_cover;
use crate::storage::repositories::schema::Object;

impl NotesWriter {
    /// An edit outside the app replaced the note's file, whose cover keys read as `after`
    /// (`None` for no cover); `indexed_had_cover` is whether the index's measure of the replaced
    /// file saw a cover ([`file_cover::taken`]). `false` when no live note owns `id` (including
    /// any journal day).
    pub fn file_cover_edited(
        &self,
        id: &str,
        indexed_had_cover: Option<bool>,
        after: Option<Object>,
    ) -> Result<bool, StorageError> {
        let device_id = self.device_id.clone();
        self.db.call_blocking(move |conn| {
            file_cover::taken(conn, id, indexed_had_cover, after, &device_id, now_ms())
        })
    }

    /// Records the cover the file of `id` holds as its baseline, without touching its record
    /// ([`file_cover::written`]).
    pub fn file_cover_seen(&self, id: &str, cover: Option<&Object>) -> Result<(), StorageError> {
        self.db
            .call_blocking(move |conn| file_cover::written(conn, id, cover))
    }
}

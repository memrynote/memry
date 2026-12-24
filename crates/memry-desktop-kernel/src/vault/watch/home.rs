//! Where a note is, as far as the watcher has told anyone: the reported record first, then the
//! row. Removals, rescans and renames all ask here, so none of them reads a row that a report
//! has already made stale (`reported`).

use std::path::Path;

use memry_core::api::errors::StorageError;
use memry_core::domain::note_files::NoteFile;

use super::reconcile::Reconciler;
use super::rename::Pending;
use super::reported::Reported;
use crate::vault::file_types::{FileType, extension, file_type_of_extension};
use crate::vault::path_key::folded_key;

/// A note and where it lives now.
#[derive(Debug, Clone)]
pub(super) struct Home {
    pub note_id: String,
    pub path: String,
    /// The content last reported for it, else the bytes its row last read.
    pub hash: Option<String>,
    /// The row's size and indexed time (a note that moved keeps its old row's).
    pub size: Option<i64>,
    pub indexed_at: i64,
}

impl Home {
    pub fn pending(self) -> Pending {
        // Only markdown pairs (`present::unknown_file`). Another file's hash is the baseline of a
        // whole-second mtime's bytes, and its file is never the note of a new markdown file.
        let markdown = file_type_of_extension(&extension(&self.path)) == Some(FileType::Markdown);
        Pending {
            note_id: self.note_id,
            hash: self.hash.filter(|_| markdown),
            path: self.path,
        }
    }
}

/// `None` when the note was reported removed.
pub(super) fn home_of_row(reported: &Reported, row: &NoteFile) -> Option<Home> {
    if reported.is_removed(row) {
        return None;
    }
    let (path, hash) = match reported.of_note(&row.note_id) {
        Some(seen) => (seen.path.clone(), seen.hash.clone()),
        None => (row.path.clone(), row.file_hash.clone()),
    };
    Some(Home {
        note_id: row.note_id.clone(),
        path,
        hash,
        size: row.file_size,
        indexed_at: row.indexed_at,
    })
}

/// Whether `path`, spelled exactly so, is an entry of its folder. A volume that ignores case or
/// normalization lists only the spelling the file was given.
pub(super) fn spelling_listed(root: &Path, path: &str) -> bool {
    let full = root.join(path);
    let (Some(dir), Some(name)) = (full.parent(), full.file_name()) else {
        return false;
    };
    std::fs::read_dir(dir).is_ok_and(|entries| {
        entries
            .filter_map(Result::ok)
            .any(|entry| entry.file_name() == name)
    })
}

impl Reconciler {
    /// Every row, loaded at most once per batch (a vanished folder or a respelled path needs
    /// them all).
    pub(super) fn rows(&mut self) -> Result<&[NoteFile], StorageError> {
        if self.all_rows.is_none() {
            self.all_rows = Some(self.files.list_missing_candidates()?);
        }
        Ok(self.all_rows.as_deref().unwrap_or_default())
    }

    /// The note living at `rel`: what was reported for it, else its row (exact spelling, then
    /// the same file under another case or normalization). A report names a note only while
    /// its row lives: one the app or a sync deleted since, its folder put back from the trash
    /// before the watcher saw it go (#5565), leaves the report naming no note, and the file
    /// there is new.
    pub(super) fn home_at(&mut self, rel: &str) -> Result<Option<Home>, StorageError> {
        if let Some(seen) = self.reported.get(rel).cloned()
            && let Some(note_id) = seen.note_id
        {
            if self.files.by_id(&note_id)?.is_none() {
                self.reported.remove(rel);
            } else {
                return Ok(Some(Home {
                    note_id,
                    path: seen.path,
                    hash: seen.hash,
                    size: None,
                    indexed_at: 0,
                }));
            }
        }
        let key = folded_key(rel);
        if let Some(row) = self.files.by_path(rel)?
            && let Some(home) = home_of_row(&self.reported, &row)
            && folded_key(&home.path) == key
        {
            return Ok(Some(home));
        }
        if self.folded.is_none() {
            let mut by_key: std::collections::HashMap<String, Vec<usize>> = Default::default();
            for (at, row) in self.rows()?.iter().enumerate() {
                by_key.entry(folded_key(&row.path)).or_default().push(at);
            }
            self.folded = Some(by_key);
        }
        let rows = self.all_rows.as_deref().unwrap_or_default();
        let found = self
            .folded
            .as_ref()
            .and_then(|by_key| by_key.get(&key))
            .into_iter()
            .flatten()
            .filter_map(|at| home_of_row(&self.reported, &rows[*at]))
            .find(|home| folded_key(&home.path) == key);
        Ok(found)
    }

    /// The notes that lived at `rel`, which is gone: its note, or every note below it when it
    /// was a folder. A note found under another spelling whose own file is still listed is not
    /// one of them: on a case-sensitive volume `Note.md` and `note.md` are two files, and the
    /// unlink of one is never the delete of the other (whose copy would then pair as its move).
    pub(super) fn homes_gone_at(&mut self, rel: &str) -> Result<Vec<Home>, StorageError> {
        let Some(home) = self.home_at(rel)? else {
            return self.homes_under(rel);
        };
        if home.path != rel {
            // Both spellings may already be gone. A real respell moves the row's home too.
            if let Some(row) = self.files.by_path(rel)?
                && let Some(exact) = home_of_row(&self.reported, &row)
                && exact.path == rel
            {
                return Ok(vec![exact]);
            }
            if spelling_listed(&self.root, &home.path) {
                return Ok(Vec::new());
            }
        }
        Ok(vec![home])
    }

    /// The notes whose home is below the folder `rel`.
    pub(super) fn homes_under(&mut self, rel: &str) -> Result<Vec<Home>, StorageError> {
        // A name with a supported extension is a file: no folder to look under. Editors' temp
        // files (`a.md.sb-1234`) vanish by the dozen and must not each load the table.
        if crate::vault::file_types::is_supported_path(rel) {
            return Ok(Vec::new());
        }
        self.rows()?;
        let prefix = format!("{rel}/");
        Ok(self
            .all_rows
            .iter()
            .flatten()
            .filter_map(|row| home_of_row(&self.reported, row))
            .filter(|home| home.path.starts_with(&prefix))
            .collect())
    }
}

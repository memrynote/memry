//! Reading the note file a fact names.

use super::{Applier, SCOPE};
use crate::shell::file_open::Resolution;
use crate::vault::activity::failure_key;
use crate::vault::file_types::FileType;
use crate::vault::note_file::{NoteFile, NoteFileError, hash_file, read_note};
use crate::vault::paths::resolve_vault_file;
use crate::vault::watch::reconcile::coarse_mtime;

/// The largest file whose bytes [`Applier::coarse_baseline`] reads under the rows' lane: a
/// document or an image, not a video.
pub(super) const BASELINE_MAX_BYTES: u64 = 16 * 1024 * 1024;

/// Why [`Applier::read`] has no note file.
pub(super) enum Unread {
    /// No file was there when it was read: gone, or missing for a moment mid-save. Retried
    /// either way, and its row's pairing hash stays.
    Missing,
    /// It is there and was not read, and is retried. `file_hash` is its bytes' hash when this
    /// build reads them only as bytes (not UTF-8, past the note size cap), else `None`.
    /// `failure` is the read's error when the read itself failed.
    Failed {
        file_hash: Option<String>,
        failure: Option<String>,
    },
}

impl Applier {
    /// The markdown file at `path`, read once; `Ok(None)` for every other kind that is there,
    /// looked at as Electron's `handleNonMarkdownFileAdd` stats it: the fact may be older than
    /// the disk (a folder the app moved and moved back before the lane was free,
    /// `notes::folder_move`). A file found missing is retried like one that could not be read
    /// (#3736): a save can leave the name missing for a moment (Windows renaming a new file over
    /// it, an editor that deletes and writes again), and the watcher, which already reported the
    /// bytes it puts back, does not report them again. The retry has the watcher look again, keeping what it reported
    /// for the note: a file that is back is reported again, a move pairs on the bytes last
    /// reported, and a file that is gone gets its removal, which waits out the rename window
    /// and finds it absent once more.
    pub(super) fn read(&self, path: &str, file_type: FileType) -> Result<Option<NoteFile>, Unread> {
        if file_type != FileType::Markdown {
            return match resolve_vault_file(&self.root, path) {
                Ok(Resolution::Missing) => Err(Unread::Missing),
                _ => Ok(None),
            };
        }
        match read_note(&self.root, path) {
            Ok(Some(file)) => {
                // A file that read again is reported the next time it does not, inside the
                // hour too.
                self.activity
                    .release(&self.root, &failure_key("read-failed", path));
                Ok(Some(file))
            }
            Ok(None) => Err(Unread::Missing),
            Err(error) => {
                tracing::warn!(scope = SCOPE, "a vault file could not be read: {error}");
                // The hash the watcher pairs a move of such a file on: Electron's, streamed.
                // A read that failed knows no bytes, and is the only one Electron, which reads
                // any file as text, reports as `read-failed`: the open or the read itself.
                let (file_hash, failure) = match error {
                    NoteFileError::NotUtf8 | NoteFileError::TooLarge => {
                        (hash_file(&self.root, path).ok().flatten(), None)
                    }
                    NoteFileError::Open(_) | NoteFileError::Io(_) => {
                        (None, Some(error.to_string()))
                    }
                    _ => (None, None),
                };
                Err(Unread::Failed { file_hash, failure })
            }
        }
    }

    /// The bytes' hash of a file that is not markdown and whose mtime is whole seconds, where
    /// only the bytes tell a same-size edit inside the tick from none (`coarse_mtime`). Its row
    /// keeps it as the baseline the watcher compares with (`watch::home`), so it follows the
    /// note through an app move, which leaves the watcher's report at the old path. Read under
    /// the rows' lane, so only when the size the row names is kept, as the watcher reads only a
    /// kept stat (a copy in progress grows at every fact), and only up to
    /// [`BASELINE_MAX_BYTES`]. `None` otherwise, and for a file that did not hash: the file
    /// then counts as changed whenever its stat looks kept, as it did before it had a baseline.
    pub(super) fn coarse_baseline(
        &self,
        path: &str,
        file_type: FileType,
        (size, modified_ms): (u64, i64),
        row_size: Option<i64>,
    ) -> Option<String> {
        if file_type == FileType::Markdown
            || !coarse_mtime(modified_ms)
            || size > BASELINE_MAX_BYTES
            || row_size != i64::try_from(size).ok()
        {
            return None;
        }
        hash_file(&self.root, path)
            .inspect_err(|error| {
                tracing::warn!(
                    scope = SCOPE,
                    path,
                    "a whole-second file did not hash: {error}"
                );
            })
            .ok()
            .flatten()
    }
}

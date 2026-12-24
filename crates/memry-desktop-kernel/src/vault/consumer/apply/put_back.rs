//! Put-back whiteboard restore when a newly-adopted note arrives on disk (#6668).

use super::Applier;
use crate::vault::hash::content_hash;
use crate::vault::note_file::{NoteFile, write_note_over};

impl Applier {
    /// Brings back stashed whiteboards named in `file` for a newly-created note (put back from
    /// the Trash), rewriting the file on disk under the own-write record so the body seeds with
    /// the restored canvas ids. Returns the updated file and size, or the original if nothing
    /// was restored or the write failed.
    pub(super) fn restore_put_back(
        &self,
        note_id: &str,
        path: &str,
        file: Option<NoteFile>,
        size: u64,
    ) -> (Option<NoteFile>, u64) {
        let Some(read) = file else {
            return (None, size);
        };
        if !read.raw.contains("memry://canvas/") {
            return (Some(read), size);
        }
        let Some(restore) = &self.canvas.note_put_back else {
            return (Some(read), size);
        };
        let old_hash = read.hash.clone();
        let mut write_file = |restored: &str| -> Result<(), String> {
            let new_hash = content_hash(restored);
            self.echo
                .writing(path, &new_hash, || {
                    write_note_over(&self.root, path, restored, &old_hash)
                })
                .map(|_| ())
                .map_err(|error| error.to_string())
        };
        match restore(note_id, &read.raw, &mut write_file) {
            Some(restored_raw) => {
                let new_size = restored_raw.len() as u64;
                let new_hash = content_hash(&restored_raw);
                (
                    Some(NoteFile {
                        raw: restored_raw,
                        hash: new_hash,
                    }),
                    new_size,
                )
            }
            None => (Some(read), size),
        }
    }
}

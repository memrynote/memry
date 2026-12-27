//! Streaming attachment write: copies a source reader into a sibling temp file
//! in fixed-size chunks and commits it through [`super::store`], keeping peak
//! memory independent of attachment size (up to [`super::MAX_FILE_SIZE`]).

use std::io::Read;
use std::path::Path;

use super::{
    AttachmentError, MAX_FILE_SIZE, Name, SavedAttachment, check, create_dir, inside_vault, store,
};
use crate::vault::fs_atomic::{StageError, stage_streamed_create};
use crate::vault::layout::ATTACHMENTS_DIR;

/// Streams bytes from `content` into a new file of the note's attachments
/// folder and returns the ref for a note at `note_path`. Validates `note_id`,
/// file extension, and `declared_size` before creating folders or reading, and
/// caps the streamed copy at [`MAX_FILE_SIZE`] so a growing source file cannot
/// exceed the limit. Any mid-stream error removes the temp file and leaves no
/// partial attachment behind.
pub fn save_from_reader(
    vault: &Path,
    note_id: &str,
    note_path: Option<&str>,
    file_name: &str,
    content: &mut dyn Read,
    declared_size: u64,
) -> Result<SavedAttachment, AttachmentError> {
    let name = Name::Fresh(file_name);
    check(
        note_id,
        name,
        usize::try_from(declared_size).unwrap_or(usize::MAX),
    )?;
    create_dir(&vault.join(ATTACHMENTS_DIR))?;
    inside_vault(vault, ATTACHMENTS_DIR)?;
    let folder_rel = format!("{ATTACHMENTS_DIR}/{note_id}");
    let folder = vault.join(ATTACHMENTS_DIR).join(note_id);
    create_dir(&folder)?;
    inside_vault(vault, &folder_rel)?;

    let mut staged = stage_streamed_create(&folder, content, MAX_FILE_SIZE as u64).map_err(
        |error| match error {
            StageError::TooLarge(size) => AttachmentError::TooLarge {
                size: usize::try_from(size).unwrap_or(usize::MAX),
                limit: MAX_FILE_SIZE,
            },
            StageError::Io(error) => AttachmentError::Io(error),
        },
    )?;
    let written = usize::try_from(staged.written()).unwrap_or(usize::MAX);
    store(
        vault,
        note_id,
        note_path,
        name,
        written,
        &mut |_| {},
        &mut |target, recheck| staged.try_commit(target, recheck),
    )
}

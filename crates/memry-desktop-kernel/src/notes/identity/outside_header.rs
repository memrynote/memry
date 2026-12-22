//! Outside header edits reaching the note or journal record (#6766).
//!
//! Compares the parsed frontmatter hash of the edited file against both the index's
//! `note_frontmatter_hashes` row for the replaced file and the hash this identity last took for
//! the note:
//! - a body-only edit (or raw YAML formatting drift whose parsed frontmatter is identical) skips
//!   record work unless a task-status projection intent still needs to inspect the file hash;
//! - a fast `A -> B -> A` revert before the index catches up differs from the last-seen hash
//!   (`B`) and still updates and pushes the record;
//! - a row with no frontmatter hash yet (older index, or not yet measured) runs the header
//!   handlers, which push only the fields that changed on the right record type (`note` for
//!   notes, `journal` for journal days).

use std::sync::PoisonError;

use memry_core::domain::note_stats::frontmatter_hash_of_block;

use super::{NotesIdentity, SCOPE, aliases, cover, properties, tags};
use crate::vault::consumer::identity::{IdentityCtx, IdentityError};
use crate::vault::note_file::NoteFile;

impl NotesIdentity {
    pub(super) fn forget_frontmatter_hash(&self, note_id: &str) {
        self.last_frontmatter
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(note_id);
    }

    fn last_frontmatter_hash(&self, note_id: &str) -> Option<String> {
        self.last_frontmatter
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(note_id)
            .cloned()
    }

    fn record_frontmatter_hash(&self, note_id: &str, hash: String) {
        self.last_frontmatter
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(note_id.to_owned(), hash);
    }
}

pub(super) fn edited(
    identity: &NotesIdentity,
    ctx: &IdentityCtx<'_>,
    note_id: &str,
    previous: &str,
    file: &NoteFile,
) -> Result<(), IdentityError> {
    let Some(current_hash) = frontmatter_hash_of_block(file.split().block) else {
        tracing::info!(
            scope = SCOPE,
            note_id,
            "an outside edit's frontmatter does not read as a map; the record keeps its header"
        );
        return Ok(());
    };
    let indexed_hash = ctx
        .search
        .note_stats(note_id)?
        .filter(|stored| stored.file_hash.as_deref() == Some(previous) && stored.stats.header_read)
        .and_then(|stored| stored.stats.frontmatter_hash);
    let last = identity.last_frontmatter_hash(note_id);
    let unchanged = indexed_hash.as_deref() == Some(current_hash.as_str())
        && last.as_deref() == Some(current_hash.as_str());
    if unchanged && !ctx.vault.note_files().has_task_status_intent(note_id)? {
        return Ok(());
    }
    let writer = identity.writer(ctx)?;
    tags::edited(&writer, ctx.search, note_id, previous, file)?;
    aliases::edited(&writer, note_id, file)?;
    properties::edited(&writer, ctx, &identity.device, note_id, previous, file)?;
    cover::edited(&writer, ctx.search, note_id, previous, file)?;
    identity.record_frontmatter_hash(note_id, current_hash);
    Ok(())
}

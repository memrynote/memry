//! A binary file (a PDF, an image, a recording) no row names is a file note, as Electron's
//! watcher makes one (`handleNonMarkdownFileAdd`, `apps/desktop/src/main/vault/watcher.ts:1249`):
//! the core creates its record ([`NotesWriter::adopt_binary_file`]), and the consumer records its
//! row with no text. Its bytes upload through the attachment re-drive, which the attachment sync
//! wakes when the row is added (`sync::attachments::AttachmentSync::watch_file_notes`).

use memry_core::domain::notes::binary_files::BinaryFile;

use super::{NotesIdentity, SCOPE, created_ms, electron_db_beside, moving};
use crate::vault::consumer::identity::{Adoption, Candidate, IdentityCtx, IdentityError};
use crate::vault::file_types::{extension, mime_of_extension};

pub(super) fn adopt(
    identity: &NotesIdentity,
    ctx: &IdentityCtx<'_>,
    file: &Candidate<'_>,
) -> Result<Adoption, IdentityError> {
    let writer = identity.writer(ctx)?;
    if moving::is_moving_to(&writer, file.path)? {
        tracing::info!(
            scope = SCOPE,
            "a file at the new path of an unfinished app move waits for the open that finishes it"
        );
        return Ok(Adoption::Defer);
    }
    let (folder_path, name) = match file.path.rsplit_once('/') {
        Some((folder, name)) => (Some(folder), name),
        None => (None, file.path),
    };
    let binary = BinaryFile {
        title: stem(name),
        folder_path,
        file_type: file.file_type.as_str(),
        mime_type: mime_of_extension(&extension(file.path)),
        created_ms: created_ms(&ctx.root.join(file.path)).unwrap_or(file.modified_ms),
        modified_ms: file.modified_ms,
        electron_db_beside: electron_db_beside(ctx.root),
    };
    let adopted = writer
        .adopt_binary_file(binary)
        .map_err(IdentityError::Storage)?;
    Ok(identity.adoption(adopted, ctx.root, file.path))
}

/// Node's `path.basename(name, path.extname(name))`: the name up to its last dot, unless that
/// dot starts the name.
fn stem(name: &str) -> &str {
    match name.rfind('.') {
        Some(dot) if dot > 0 => &name[..dot],
        _ => name,
    }
}

#[cfg(test)]
mod tests {
    use super::stem;

    #[test]
    fn the_title_is_the_name_without_its_extension_as_node_reads_it() {
        for (name, title) in [
            ("photo.png", "photo"),
            ("a.b.pdf", "a.b"),
            (".png", ".png"),
            ("report", "report"),
        ] {
            assert_eq!(stem(name), title, "{name}");
        }
    }
}

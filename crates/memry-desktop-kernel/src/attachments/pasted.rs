//! Attachment refs of blocks pasted from another note or another vault (#7195): port of
//! `vault/pasted-attachment.ts`.
//!
//! A copied image, file, PDF, audio or video block carries its `url` as the source note wrote
//! it, relative to that note (`../attachments/<sourceNoteId>/k3f9x2-photo.png`). Pasted
//! unchanged, it resolves against the receiving note's folder and vault and names nothing.
//!
//! - Same vault: the ref is rewritten relative to the receiving note and keeps naming the source
//!   note's file. Nothing is copied, as [`super::insert_existing`] does.
//! - Another vault: the file is copied into the receiving note's attachments folder, as an
//!   upload is. The note's body then embeds it, which is what queues it for sync.
//!
//! The source comes from the clipboard and is untrusted: only a vault in the registry is read,
//! and [`resolve`] keeps the file inside it, links included.

use std::fs::{self, File};
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::{
    MAX_FILE_SIZE, display_name_for_stored, relative_ref, resolve, save_from_reader, writable_note,
};
use crate::session::OpenVault;

const SCOPE: &str = "attachments";

/// Where the copied blocks' refs were written: `PastedAttachmentSource` of the clipboard's
/// `memry/attachment-source` flavour.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PastedAttachmentSource {
    pub vault_path: String,
    pub note_path: String,
    pub note_id: String,
}

/// Why a pasted block's attachment could not be brought over. `SourceMissing`: the file is gone,
/// or its vault is not a known vault.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "kebab-case")]
pub enum PasteFailure {
    SourceMissing,
    Failed,
}

/// The ref `note_id` of the open vault embeds `reference` with, `reference` being a block's `url`
/// copied from `source`. `known_vaults` are the registry's vault folders.
pub fn adopt_pasted(
    open: &OpenVault,
    known_vaults: &[PathBuf],
    note_id: &str,
    reference: &str,
    source: &PastedAttachmentSource,
) -> Result<String, PasteFailure> {
    let note_path = match writable_note(open, note_id) {
        Ok(Some(path)) => path,
        Ok(None) => {
            tracing::warn!(
                scope = SCOPE,
                note_id,
                "pasted attachment: note not indexed"
            );
            return Err(PasteFailure::Failed);
        }
        Err(error) => {
            tracing::warn!(scope = SCOPE, note_id, "pasted attachment refused: {error}");
            return Err(PasteFailure::Failed);
        }
    };
    let source_vault = Path::new(&source.vault_path);

    if same_folder(source_vault, &open.path) {
        // An absolute `memry-file:` URL into this vault already loads here.
        if reference.starts_with("memry-file:") {
            return Ok(reference.to_owned());
        }
        // Not checked on disk: the file can still be on its way down from sync, and a ref that
        // resolves once it lands beats dropping the block.
        let resolved = resolve(&open.path, &source.note_id, &source.note_path, reference)
            .map_err(|_| PasteFailure::SourceMissing)?;
        return Ok(relative_ref(&note_path, &resolved.rel));
    }

    if !known_vaults
        .iter()
        .any(|known| same_folder(known, source_vault))
    {
        tracing::warn!(
            scope = SCOPE,
            note_id,
            "pasted attachment from an unknown vault"
        );
        return Err(PasteFailure::SourceMissing);
    }
    let resolved = resolve(source_vault, &source.note_id, &source.note_path, reference)
        .map_err(|_| PasteFailure::SourceMissing)?;
    let file = resolved.path.ok_or(PasteFailure::SourceMissing)?;
    let mut source_file = File::open(&file).map_err(|error| {
        if error.kind() == io::ErrorKind::NotFound {
            PasteFailure::SourceMissing
        } else {
            tracing::error!(scope = SCOPE, "opening a pasted attachment failed: {error}");
            PasteFailure::Failed
        }
    })?;
    let meta = source_file
        .metadata()
        .map_err(|_| PasteFailure::SourceMissing)?;
    if !meta.is_file() {
        return Err(PasteFailure::SourceMissing);
    }
    let size = meta.len();
    if size > MAX_FILE_SIZE as u64 {
        return Err(PasteFailure::Failed);
    }
    let stored = resolved.rel.rsplit('/').next().unwrap_or(&resolved.rel);
    save_from_reader(
        &open.path,
        note_id,
        Some(&note_path),
        display_name_for_stored(stored),
        &mut source_file,
        size,
    )
    .map(|saved| saved.path)
    .map_err(|error| {
        tracing::error!(
            scope = SCOPE,
            note_id,
            "copying a pasted attachment failed: {error}"
        );
        PasteFailure::Failed
    })
}

/// Whether `a` and `b` name one folder, through links and `/private/var` style aliases.
fn same_folder(a: &Path, b: &Path) -> bool {
    match (fs::canonicalize(a), fs::canonicalize(b)) {
        (Ok(a), Ok(b)) => a == b,
        _ => a == b,
    }
}

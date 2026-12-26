//! The template's markdown notes, created in the staged vault's core under the ids the plan
//! minted, each with the body its file gives it, as the open walk authors a new file's body
//! (`vault::consumer::walked`). No `note_files` row is written: the first open of the vault
//! claims each note for its file by folder, title and body (`identity::adopt`), which is how a
//! note created before its row is found after a crash, so the consumer stays the one writer of
//! rows.
//!
//! The claim compares the note's body, serialized, with the file's text. The template's files
//! are the serializer's text, but replacing a template id with a longer minted one widens a
//! table cell, and the serializer pads the whole table to it (#3557 40f). So each note file is
//! first rewritten as the serializer writes its body, as Electron's generator wrote it.

use std::fs;
use std::path::Path;
use std::sync::Arc;

use memry_core::api::errors::StorageError;
use memry_core::api::note_files::NoteFiles;
use memry_core::api::vault::Vault;
use memry_core::crdt::registry::DocumentRegistry;
use memry_core::domain::external_feed::{FeedInput, FirstBody};
use memry_core::domain::notes::identity::{FileNote, Origin};
use memry_core::domain::notes::new_files::NewFileNote;
use memry_core::markdown::convert::api::Converter;
use memry_core::markdown::convert::canonical::BODY_FRAGMENT;
use memry_core::markdown::convert::restore::SerializeOptions;
use memry_core::seams::secure_store::SecureStore;
use memry_core::storage::OpenOptions;

use super::plan::NewNote;
use crate::notes::identity::file::place;
use crate::sandbox::SandboxError;
use crate::session::prepare_core_dir;
use crate::vault::consumer::{converter_for, writing_of};
use crate::vault::embeds::Resolved;
use crate::vault::note_file::{NoteFile, large_file_class, read_note};

/// Notes created per transaction, which holds the writer for the batch.
const BATCH: usize = 64;

pub(super) fn create(
    root: &Path,
    store: Arc<dyn SecureStore>,
    notes: &[NewNote],
) -> Result<(), SandboxError> {
    let core_error = |error: &dyn std::fmt::Display| SandboxError::Core(error.to_string());
    let core = prepare_core_dir(root, None).map_err(|error| core_error(&error))?;
    let vault = Vault::open_with(
        core.to_string_lossy().into_owned(),
        OpenOptions {
            verify_integrity: true,
            ..Default::default()
        },
    )
    .map_err(|error: StorageError| core_error(&error))?;
    vault
        .record_origin(Origin::Native)
        .map_err(|error| core_error(&error))?;
    let writer = vault
        .notes_writer(store.clone())
        .map_err(|error| core_error(&error))?;
    let feed = vault
        .external_feed(store)
        .map_err(|error| core_error(&error))?;
    let files = vault.note_files();
    let converter = converter_for(None);
    let not_created = |note: &NewNote| SandboxError::NoteNotCreated(note.path.clone());

    for batch in notes.chunks(BATCH) {
        let mut read: Vec<(&NewNote, NoteFile, FirstBody)> = Vec::with_capacity(batch.len());
        for note in batch {
            let read_file = || {
                read_note(root, &note.path)
                    .map_err(|error| core_error(&error))?
                    .ok_or_else(|| not_created(note))
            };
            let mut file = read_file()?;
            // A large-file note's body is never authored up front; the template has none.
            if large_file_class(&file.raw).is_some() {
                return Err(not_created(note));
            }
            if let Some(canonical) = canonical_text(&converter, root, &files, note, &file) {
                let path = root.join(&note.path);
                fs::write(&path, canonical).map_err(|error| super::io_error(&path, &error))?;
                file = read_file()?;
            }
            let split = file.split();
            let embeds = Resolved::of_markdown(root, &files, split.body, &note.path);
            let input = FeedInput {
                note_id: &note.id,
                markdown: split.body,
                note_path: Some(&note.path),
                writing: writing_of(&file),
                frontmatter: split.block,
                embeds: Some(&embeds),
            };
            let body = feed
                .first_body(&converter, input)
                .ok_or_else(|| not_created(note))?;
            read.push((note, file, body));
        }
        let new: Vec<NewFileNote<'_>> = read
            .iter()
            .map(|(note, file, body)| {
                let (folder_path, title) = place(&note.path);
                NewFileNote {
                    file: FileNote {
                        path: &note.path,
                        title,
                        folder_path,
                        body: file.split().body,
                        created_ms: note.created_ms,
                        modified_ms: note.modified_ms,
                        properties: None,
                        aliases: None,
                        electron_db_beside: false,
                    },
                    id: &note.id,
                    body,
                }
            })
            .collect();
        let created = writer
            .adopt_new_files(&new)
            .map_err(|error| core_error(&error))?;
        if let Some(at) = created.iter().position(|created| !created) {
            return Err(not_created(read[at].0));
        }
    }
    Ok(())
}

/// The file's text with its body as the serializer writes it, when that differs from the file.
/// A body the read would not keep whole is never rewritten, as no write-back writes one
/// (`memry_core::domain::write_back`; Electron: `apps/desktop/src/main/sync/crdt-writeback.ts:702`).
fn canonical_text(
    converter: &Converter,
    root: &Path,
    files: &NoteFiles,
    note: &NewNote,
    file: &NoteFile,
) -> Option<String> {
    let split = file.split();
    let embeds = Resolved::of_markdown(root, files, split.body, &note.path);
    let document = match DocumentRegistry::new("sandbox", Arc::new(|_: &str, _: &[u8]| {}))
        .get_or_open(&note.id)
    {
        Ok(document) => document,
        Err(error) => {
            tracing::warn!(path = %note.path, %error, "sandbox note left as written: no document");
            return None;
        }
    };
    if !converter.seed_body(
        &document,
        split.body,
        Some(&note.path),
        writing_of(file),
        &embeds,
    ) {
        return None;
    }
    let options = SerializeOptions {
        note_path: Some(&note.path),
        embeds: Some(&embeds),
        ..SerializeOptions::default()
    };
    let body = converter.serialize_note_body(&document, BODY_FRAGMENT, &options)?;
    if !body.unrepresentable.is_empty() || !converter.reads_losslessly(&document, BODY_FRAGMENT) {
        tracing::warn!(path = %note.path, "sandbox note left as written: its body reads back lossy");
        return None;
    }
    (body.markdown != split.body)
        .then(|| format!("{}{}", split.block.unwrap_or_default(), body.markdown))
}

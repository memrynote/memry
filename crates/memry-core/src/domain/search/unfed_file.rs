//! The text of a note's file that its document has not taken yet (#7697).
//!
//! The command line writes a note's text to its file alone (memry-desktop
//! `session::headless_writer`, `BodySink::File`) and the app's vault consumer
//! feeds that file into the note's document later: into an empty body only,
//! when the file's row carries no hash (memry-desktop `vault::consumer`).
//! Until then the document holds nothing, and a search reading only the
//! document cannot find text the user wrote. In that state the file owns the
//! body, so the index reads it, through the converter the feed uses and the
//! same `extract_text`. Once the feed lands, the document has a body and the
//! row a hash, and the index reads the document again.
//!
//! The file is read only through the shell's [`VaultFiles`], which owns the
//! vault-root rule (memry-desktop `vault::paths::open_vault_file`): a link out
//! of the vault, a second hard link, a FIFO or a device is not read, so the
//! index never holds text from outside the vault and a pass never blocks on a
//! file. A search with no shell behind it (iOS, a test over a bare database)
//! reads no file, and an unfed note keeps its empty body until the app feeds it.

use std::io::Read;
use std::sync::Arc;

use rusqlite::{Connection, OptionalExtension as _, params};

use crate::api::errors::StorageError;
use crate::crdt::markdown_seed::body_is_empty;
use crate::crdt::registry::{Document, UpdateSink, client_id_from_device_id};
use crate::crdt::text_extract::extract_text;
use crate::markdown::convert::NoEmbeds;
use crate::markdown::convert::api::Converter;
use crate::markdown::frontmatter::split_frontmatter_block;
use crate::markdown::schema::callout_types::CalloutTypes;
use crate::markdown::shared::markdown_class::{MarkdownClassThresholds, classify_markdown_content};
use crate::sync::attachments::queue::VaultFiles;

use super::body_cache::{body_document, crdt_failed};
use super::failed;

/// The device id the scratch document opens under. It writes no update.
const READER_DEVICE_ID: &str = "memry-core-indexer";

/// The text of `id`'s file, read through `files`, when the file fills its
/// body: a markdown row without a hash, whose document body is empty. `None`
/// in every other state.
pub(super) fn unfed_file_text(
    data: &Connection,
    files: &dyn VaultFiles,
    id: &str,
) -> Result<Option<String>, StorageError> {
    let row = data
        .query_row(
            "SELECT path FROM note_files
             WHERE note_id = ?1 AND content_hash IS NULL AND file_type = 'markdown'",
            params![id],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(failed)?;
    let Some(rel) = row else {
        return Ok(None);
    };
    if let Some(document) = body_document(data, id)?
        && !body_is_empty(&document).map_err(|error| crdt_failed(id, error))?
    {
        return Ok(None);
    }
    let thresholds = MarkdownClassThresholds::default();
    // Not written yet, gone, unreadable or refused: the walk or the watcher settles the row,
    // and the consumer, which reads the same file, reports a read it could not make. One such
    // file never fails the pass; its note keeps the empty body.
    let Some(raw) = files
        .open(&rel)
        .ok()
        .and_then(|file| read_at_most(file, thresholds.max_file_bytes as u64))
    else {
        return Ok(None);
    };
    let raw = String::from_utf8_lossy(&raw).into_owned();
    let body = split_frontmatter_block(&raw).body;
    let body = body.strip_prefix('\u{feff}').unwrap_or(body);
    // The feed refuses a large file too, and its note stays without a body.
    if classify_markdown_content(body, thresholds)
        .large_file
        .is_some()
    {
        return Ok(None);
    }
    let sink: UpdateSink = Arc::new(|_, _| {});
    let document = Document::open_unshared(id, client_id_from_device_id(READER_DEVICE_ID), sink)
        .map_err(|error| crdt_failed(id, error))?;
    let converter = Converter::new(CalloutTypes::new(Vec::new()));
    let Some(document) =
        converter.seed_unshared_body(document, body, Some(&rel), None, &NoEmbeds, false)
    else {
        return Ok(None);
    };
    extract_text(&document)
        .map(Some)
        .map_err(|error| crdt_failed(id, error))
}

/// The bytes `reader` holds, or `None` when it fails or holds more than `max`:
/// it never reads past `max + 1`, so an endless file cannot hold the pass.
fn read_at_most(reader: impl Read, max: u64) -> Option<Vec<u8>> {
    let mut bytes = Vec::new();
    reader.take(max + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 <= max).then_some(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_oversize_input_after_reading_only_one_extra_byte() {
        assert_eq!(read_at_most(&b"body"[..], 4), Some(b"body".to_vec()));
        let mut input = std::io::repeat(0).take(100);
        assert_eq!(read_at_most(&mut input, 4), None);
        assert_eq!(input.limit(), 95);
    }
}

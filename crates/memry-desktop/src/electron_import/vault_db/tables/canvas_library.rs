//! `canvas_library_items` into `canvases/library.excalidrawlib`, as Electron's one-way migration
//! moves them (`canvas/reconcile.ts:445-478`): each live row is opened with the vault key
//! (`canvas/encryption.ts:7-60`), and an item whose id the file does not hold yet is appended to
//! it. Electron tombstones the rows once it has run, so the live rows left are the ones it could
//! not open. Library items never sync, so the file is their only store in the core.
//!
//! The stage writes nothing in the vault: it reads the file and plans the whole new text
//! ([`LibraryWrite`]), and the install writes it only over the file the stage read.

use std::io;
use std::path::Path;

use memry_core::crypto::keys::base64_decode;
use memry_core::crypto::sodium;
use memry_core::domain::canvas::file_format::{library_items, library_text};
use rusqlite::types::Value as SqlValue;
use serde_json::Value;

use super::{SourceDb, TableStats};
use crate::canvas::library::library_path;
use crate::canvas::scene_file::{Expect, ReadError, read_canvas_file, write_canvas_file};
use crate::electron_import::vault_db::source::source_error;
use crate::electron_import::vault_db::{ImportError, TableCtx, VaultKey};

/// `LIBRARY_ITEM_PURPOSE_AD` (`canvas/encryption.ts:22`).
const ASSOCIATED_DATA: &[u8] = b"memry/1/canvas_library_item";
const NONCE_LEN: usize = 24;

/// The library file text install writes, and the sha256 of the file the stage read (`None`: there
/// was none).
#[derive(Debug)]
pub struct LibraryWrite {
    text: String,
    read_sha256: Option<String>,
}

impl LibraryWrite {
    /// Writes the planned text. A file created, changed or removed since the stage read it fails
    /// the install: the plan merged into the file as it was.
    pub fn write(&self, vault: &Path) -> Result<(), ImportError> {
        let expect = match &self.read_sha256 {
            Some(sha256) => Expect::Unchanged(sha256),
            None => Expect::New,
        };
        write_canvas_file(vault, &library_path(), &self.text, expect)
            .map(drop)
            .map_err(|error| ImportError::io(vault.join(library_path()), io::Error::other(error)))
    }
}

pub fn canvas_library_items(ctx: &mut TableCtx<'_>) -> Result<TableStats, ImportError> {
    let rows: Vec<(SqlValue, bool)> = {
        let mut stmt = ctx
            .source
            .prepare(
                "SELECT item_ciphertext, deleted_at IS NOT NULL FROM canvas_library_items
                 ORDER BY rowid",
            )
            .map_err(|e| source_error(SourceDb::Data, e))?;
        stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .and_then(Iterator::collect)
            .map_err(|e| source_error(SourceDb::Data, e))?
    };
    let mut deleted = 0;
    let mut without_key = 0;
    let mut unreadable = 0;
    let mut items = Vec::new();
    for (ciphertext, is_deleted) in rows {
        if is_deleted {
            deleted += 1;
            continue;
        }
        let Some(key) = ctx.vault_key else {
            without_key += 1;
            continue;
        };
        match open_item(&ciphertext, key) {
            Some(item) => items.push(item),
            None => unreadable += 1,
        }
    }
    let (written, kept) = plan(ctx, items)?;
    Ok(TableStats {
        written,
        dropped: vec![
            ("libraryRowsDeleted", deleted),
            ("libraryRowsWithoutKey", without_key),
            ("libraryRows", unreadable),
            ("libraryRowsFileKept", kept),
        ]
        .into_iter()
        .filter(|(_, count)| *count > 0)
        .collect(),
        notices: Vec::new(),
    })
}

/// One row's item: `decryptCanvasLibraryItemForVault` then `JSON.parse`, holding an id
/// (`reconcile.ts:466-467`). `None` for a row that is not one.
fn open_item(ciphertext: &SqlValue, key: &VaultKey) -> Option<Value> {
    let SqlValue::Text(envelope) = ciphertext else {
        return None;
    };
    let envelope: Value = serde_json::from_str(envelope).ok()?;
    if envelope.get("version")?.as_f64()? != 1.0 {
        return None;
    }
    let nonce = base64_decode(envelope.get("nonce")?.as_str()?).ok()?;
    let ciphertext = base64_decode(envelope.get("ciphertext")?.as_str()?).ok()?;
    if nonce.len() != NONCE_LEN {
        return None;
    }
    let plaintext =
        sodium::aead_decrypt(&ciphertext, Some(ASSOCIATED_DATA), &nonce, &key[..]).ok()?;
    // `TextDecoder`: invalid UTF-8 becomes U+FFFD, and one leading byte-order mark goes.
    let text = String::from_utf8_lossy(&plaintext);
    let item: Value = serde_json::from_str(text.strip_prefix('\u{FEFF}').unwrap_or(&text)).ok()?;
    truthy(item.get("id")?).then_some(item)
}

/// JavaScript truthiness of an id.
fn truthy(id: &Value) -> bool {
    match id {
        Value::Null | Value::Bool(false) => false,
        Value::String(text) => !text.is_empty(),
        Value::Number(number) => number.as_f64().is_some_and(|n| n != 0.0),
        _ => true,
    }
}

/// Merges `items` into the library file as Electron does: the file's items stay, an item whose
/// id is already there is not added again. Returns the items the file holds afterwards and those
/// dropped because the file is kept as it is: a link out of the vault, which Electron never
/// writes either, or a file that is not JSON, which Electron replaces with the new items
/// (`library-file.ts:46-62`), losing whatever it held.
fn plan(ctx: &mut TableCtx<'_>, items: Vec<Value>) -> Result<(u64, u64), ImportError> {
    let count = items.len() as u64;
    if items.is_empty() {
        return Ok((0, 0));
    }
    let (mut merged, read_sha256) = match read_canvas_file(ctx.vault_dir, &library_path()) {
        Ok(None) => (Vec::new(), None),
        Ok(Some(document)) => match library_items(&document.text) {
            Some(existing) => (existing, Some(document.sha256)),
            None => return Ok((0, count)),
        },
        Err(ReadError::Outside) => return Ok((0, count)),
        Err(ReadError::Unreadable(error)) => {
            return Err(ImportError::io(
                ctx.vault_dir.join(library_path()),
                io::Error::other(error),
            ));
        }
    };
    let before = merged.len();
    for item in items {
        if !merged.iter().any(|held| held.get("id") == item.get("id")) {
            merged.push(item);
        }
    }
    if merged.len() > before {
        *ctx.library = Some(LibraryWrite {
            text: library_text(&merged),
            read_sha256,
        });
    }
    Ok((count, 0))
}

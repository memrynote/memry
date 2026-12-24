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

use memry_core::crypto::keys::{base64_decode, derive_vault_key};
use memry_core::crypto::sodium;
use memry_core::domain::canvas::file_format::{library_items, library_text};
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use rusqlite::types::Value as SqlValue;
use serde_json::Value;
use zeroize::Zeroizing;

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

/// Where the key that opens `canvas_library_items` comes from. It is read only when the vault has
/// live rows (`reconcile.ts:403-406`), so a vault with none never touches the keychain.
pub enum VaultKeySource<'a> {
    /// The key itself.
    Key(VaultKey),
    /// The keychain holding the master key the secrets phase moved from Electron; the vault key
    /// is derived from it (`deriveKey(masterKey, VAULT_KEY)`, `crypto/vault-key-state.ts:111-113`).
    Keychain(&'a dyn SecureStore),
    /// No keychain this run can read.
    Unavailable,
}

impl VaultKeySource<'_> {
    /// `Ok(None)` when the keychain answers that it holds no master key: nothing can ever open the
    /// rows, so they are counted. A keychain that does not answer, or none at all, fails the
    /// stage with [`ImportError::LibraryKeyUnavailable`]: Electron keeps such rows and retries at
    /// its next start (`reconcile.ts:371-377`), and so does a failed import.
    fn resolve(&self) -> Result<Option<VaultKey>, ImportError> {
        let unavailable = |cause: String| {
            tracing::warn!(%cause, "the vault key for the canvas library rows cannot be read");
            ImportError::LibraryKeyUnavailable { cause }
        };
        let keychain = match self {
            Self::Key(key) => return Ok(Some(key.clone())),
            Self::Unavailable => return Err(unavailable("no keychain is open".into())),
            Self::Keychain(keychain) => keychain,
        };
        let master = match keychain.get(SecureStoreKey::MasterKey) {
            Ok(Some(master)) => Zeroizing::new(master),
            Ok(None) => return Ok(None),
            Err(error) => return Err(unavailable(error.to_string())),
        };
        let key = derive_vault_key(&master).map_err(|error| unavailable(error.to_string()))?;
        let key: [u8; 32] = key
            .as_slice()
            .try_into()
            .map_err(|_| unavailable("the derived key is not 32 bytes".into()))?;
        Ok(Some(Zeroizing::new(key)))
    }
}

/// Why a live row reached no item. Logged with the row id, never with its text.
#[derive(Debug, Clone, Copy)]
enum Unopened {
    /// Not the version 1 envelope JSON, bad base64, or a nonce of the wrong length.
    Envelope,
    /// Authentication failed: sealed under another key, or altered.
    Decrypt,
    /// The plaintext is not JSON, or nests past serde_json's 128 levels.
    Json,
    /// The item has no truthy id (`reconcile.ts:466-467`).
    Id,
}

pub fn canvas_library_items(ctx: &mut TableCtx<'_>) -> Result<TableStats, ImportError> {
    let rows: Vec<(SqlValue, SqlValue, bool)> = {
        let mut stmt = ctx
            .source
            .prepare(
                "SELECT id, item_ciphertext, deleted_at IS NOT NULL FROM canvas_library_items
                 ORDER BY rowid",
            )
            .map_err(|e| source_error(SourceDb::Data, e))?;
        stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .and_then(Iterator::collect)
            .map_err(|e| source_error(SourceDb::Data, e))?
    };
    let live = rows.iter().filter(|(_, _, deleted)| !deleted).count() as u64;
    let deleted = rows.len() as u64 - live;
    let key = if live > 0 {
        ctx.vault_key.resolve()?
    } else {
        None
    };
    let mut without_key = 0;
    let mut undecryptable = 0;
    let mut unreadable = 0;
    let mut items = Vec::new();
    if key.is_none() && live > 0 {
        tracing::warn!(
            rows = live,
            "the keychain holds no master key; the canvas library rows stay closed"
        );
        without_key = live;
    }
    for (id, ciphertext, _) in rows.iter().filter(|(_, _, deleted)| !deleted) {
        let Some(key) = &key else { break };
        match open_item(ciphertext, key) {
            Ok(item) => items.push(item),
            Err(step) => {
                tracing::warn!(id = ?id, ?step, "skipping an unreadable canvas library item");
                match step {
                    Unopened::Decrypt => undecryptable += 1,
                    _ => unreadable += 1,
                }
            }
        }
    }
    let (written, kept) = plan(ctx, items)?;
    Ok(TableStats {
        written,
        dropped: vec![
            ("libraryRowsDeleted", deleted),
            ("libraryRowsWithoutKey", without_key),
            ("libraryRowsUndecryptable", undecryptable),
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
/// (`reconcile.ts:455`, `:466-467`).
fn open_item(ciphertext: &SqlValue, key: &VaultKey) -> Result<Value, Unopened> {
    let SqlValue::Text(envelope) = ciphertext else {
        return Err(Unopened::Envelope);
    };
    let envelope: Value = serde_json::from_str(envelope).map_err(|_| Unopened::Envelope)?;
    let field = |name: &str| envelope.get(name).ok_or(Unopened::Envelope);
    if field("version")?.as_f64() != Some(1.0) {
        return Err(Unopened::Envelope);
    }
    let base64 = |name: &str| {
        field(name)?
            .as_str()
            .and_then(|text| base64_decode(text).ok())
            .ok_or(Unopened::Envelope)
    };
    let nonce = base64("nonce")?;
    let ciphertext = base64("ciphertext")?;
    if nonce.len() != NONCE_LEN {
        return Err(Unopened::Envelope);
    }
    let plaintext = sodium::aead_decrypt(&ciphertext, Some(ASSOCIATED_DATA), &nonce, &key[..])
        .map_err(|_| Unopened::Decrypt)?;
    // `TextDecoder`: invalid UTF-8 becomes U+FFFD, and one leading byte-order mark goes.
    let text = String::from_utf8_lossy(&plaintext);
    let item: Value = serde_json::from_str(text.strip_prefix('\u{FEFF}').unwrap_or(&text))
        .map_err(|_| Unopened::Json)?;
    match item.get("id") {
        Some(id) if truthy(id) => Ok(item),
        _ => Err(Unopened::Id),
    }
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
/// (`library-file.ts:46-62`), losing whatever it held. Ids compare as JSON values, so the
/// numbers `1` and `1.0` are two ids where JavaScript's `Map` sees one; Excalidraw ids are
/// strings. Items already in the file all stay, duplicate or id-less ones included, where
/// Electron's `Map` (`reconcile.ts:464`) keeps one per id.
fn plan(ctx: &mut TableCtx<'_>, items: Vec<Value>) -> Result<(u64, u64), ImportError> {
    let count = items.len() as u64;
    if items.is_empty() {
        return Ok((0, 0));
    }
    let (mut merged, read_sha256) = match read_canvas_file(ctx.vault_dir, &library_path()) {
        Ok(None) => (Vec::new(), None),
        Ok(Some(document)) => match library_items(&document.text) {
            Some(existing) => (existing, Some(document.sha256)),
            None => {
                tracing::warn!(
                    items = count,
                    "the canvas library file is not JSON; it is kept and the library rows are not merged into it"
                );
                return Ok((0, count));
            }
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

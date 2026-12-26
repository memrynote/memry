//! The OneNote pages a vault has imported (`onenote-state.ts`), behind the importer's "skip
//! previously imported" option, so a cancelled import resumes where it stopped.
//!
//! The record is `.memry/import/onenote.json` in the vault, so it travels with the vault. Its
//! shape is a contract with Electron builds that open the same vault: version 1,
//! `{"version":1,"importedPageIds":{"<page id>":"<ISO instant>"}}`. A value of another type is
//! kept as it was written. A missing file, or one that is not this JSON, is an empty record, as
//! in Electron. A file that cannot be read fails the load and the save, so a passing read error
//! never overwrites the record (`safeRead` throws on anything but a missing file).

use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use serde_json::{Map, Value, json};

use crate::vault::fs_atomic::atomic_write;

const STATE_VERSION: u64 = 1;
const FILE_NAME: &str = "onenote.json";
const SCOPE: &str = "OneNoteImport";

/// Serializes the read, merge and write of a save: two runs of this app (two windows) would
/// otherwise each write their own snapshot over the other's pages.
static SAVING: Mutex<()> = Mutex::new(());

/// The pages imported so far, with the file they are kept in.
#[derive(Debug)]
pub struct ImportState {
    path: PathBuf,
    imported: Map<String, Value>,
}

impl ImportState {
    /// `loadOneNoteImportState` from the folder `dir` (the vault's `.memry/import`).
    pub fn load(dir: &Path) -> std::io::Result<Self> {
        let path = dir.join(FILE_NAME);
        let imported = read(&path)?;
        Ok(Self { path, imported })
    }

    /// Whether the page was imported by an earlier run: recorded with a value JS reads as true,
    /// as `state.importedPageIds[id]` did.
    pub fn was_imported(&self, page_id: &str) -> bool {
        match self.imported.get(page_id) {
            None | Some(Value::Null) | Some(Value::Bool(false)) => false,
            Some(Value::String(text)) => !text.is_empty(),
            Some(Value::Number(n)) => n.as_f64().is_some_and(|n| n != 0.0),
            Some(_) => true,
        }
    }

    /// `saveOneNoteImportState` after recording `page_id` as imported at `at`: merged with what
    /// the file holds now, written atomically, and kept as the merged view. Nothing is written
    /// when the file cannot be read.
    pub fn record(&mut self, page_id: &str, at: &str) -> std::io::Result<()> {
        self.imported
            .insert(page_id.to_owned(), Value::String(at.to_owned()));
        let _one_at_a_time = SAVING.lock().unwrap_or_else(PoisonError::into_inner);
        let mut merged = read(&self.path)?;
        merged.extend(std::mem::take(&mut self.imported));
        self.imported = merged;
        let body = json!({ "version": STATE_VERSION, "importedPageIds": self.imported });
        atomic_write(&self.path, body.to_string().as_bytes()).map_err(std::io::Error::other)
    }
}

fn read(path: &Path) -> std::io::Result<Map<String, Value>> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Map::new()),
        Err(error) => return Err(error),
    };
    Ok(match serde_json::from_slice::<Value>(&bytes) {
        Ok(Value::Object(mut state)) => match state.remove("importedPageIds") {
            Some(Value::Object(imported)) => imported,
            _ => Map::new(),
        },
        Ok(_) => Map::new(),
        Err(error) => {
            tracing::warn!(scope = SCOPE, %error, "OneNote import state unreadable, starting fresh");
            Map::new()
        }
    })
}

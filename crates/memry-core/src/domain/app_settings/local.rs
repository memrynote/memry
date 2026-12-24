//! Flat device-local keys (`tagSearches`, `calendar.caldav.pendingCreates`): one row each in
//! `local_settings`, never a group and never synced.

use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;

use super::{AppSettings, SettingsChange, failed, groups, invalid};
use crate::api::errors::StorageError;
use crate::api::tasks_write::now_ms;

/// A flat local key as [`AppSettings::get_local`] reads it.
#[derive(Debug, Clone, PartialEq)]
pub struct LocalRead {
    /// `None` when never written, or when the stored text is unreadable.
    pub value: Option<Value>,
    /// The stored text would not parse as JSON. The row stays: the table also holds rows the
    /// Electron import copied verbatim, and the next write replaces it. The core has no logger:
    /// the shell logs it.
    pub unreadable: bool,
}

/// A flat local key's stored text on `conn`, for a caller already inside a
/// write (the review tick's guard).
pub(crate) fn local_text_in(conn: &Connection, key: &str) -> Result<Option<String>, StorageError> {
    require_local_key(key)?;
    conn.query_row(
        "SELECT value FROM local_settings WHERE key = ?1",
        params![key],
        |row| row.get(0),
    )
    .optional()
    .map_err(failed)
}

/// Replaces a flat local key's stored text on `conn` (Electron's `setSetting`).
pub(crate) fn put_local_text_in(
    conn: &Connection,
    key: &str,
    text: &str,
    now: i64,
) -> Result<(), StorageError> {
    require_local_key(key)?;
    conn.execute(
        "INSERT INTO local_settings (key, value, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![key, text, now],
    )
    .map_err(failed)?;
    Ok(())
}

/// Deletes a flat local key on `conn` (Electron's `deleteSetting`).
pub(crate) fn drop_local_in(conn: &Connection, key: &str) -> Result<(), StorageError> {
    require_local_key(key)?;
    conn.execute("DELETE FROM local_settings WHERE key = ?1", params![key])
        .map_err(failed)?;
    Ok(())
}

fn require_local_key(key: &str) -> Result<(), StorageError> {
    if local_key_ok(key) {
        Ok(())
    } else {
        Err(invalid(format!("`{key}` is not a local settings key")))
    }
}

/// A flat device-local key (`tagSearches`, `graphViews`): not a group, never synced.
fn local_key_ok(key: &str) -> bool {
    let bytes = key.as_bytes();
    (1..=64).contains(&bytes.len())
        && bytes[0].is_ascii_alphabetic()
        && bytes
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
        && groups::find(key).is_none()
}

impl AppSettings {
    /// A flat local JSON key's value. A row that will not parse reads as absent, is reported and
    /// is never written to; a key Electron stores as bare text (`ai.summarizeAgent`) reads
    /// through [`Self::get_local_text`] instead.
    pub fn get_local(&self, key: &str) -> Result<LocalRead, StorageError> {
        let raw = self.get_local_text(key)?;
        let value = raw
            .as_deref()
            .and_then(|raw| serde_json::from_str(raw).ok());
        Ok(LocalRead {
            unreadable: raw.is_some() && value.is_none(),
            value,
        })
    }

    /// Replaces a flat local key's value.
    pub fn set_local(&self, key: &str, value: &Value) -> Result<SettingsChange, StorageError> {
        self.set_local_text(key, &value.to_string())
    }

    /// A flat local key's stored text, `None` when never written. Electron's `getSetting` reads
    /// its `ai.*` keys this way: `ai.summarizeAgent` holds the bare choice (`codex_cli`), which
    /// is not JSON.
    pub fn get_local_text(&self, key: &str) -> Result<Option<String>, StorageError> {
        let key = key.to_owned();
        self.db.read_blocking(move |conn| local_text_in(conn, &key))
    }

    /// Replaces a flat local key's stored text (Electron's `setSetting`).
    pub fn set_local_text(&self, key: &str, text: &str) -> Result<SettingsChange, StorageError> {
        let (name, text) = (key.to_owned(), text.to_owned());
        self.db
            .call_blocking(move |conn| put_local_text_in(conn, &name, &text, now_ms()))?;
        Ok(SettingsChange {
            group: key.to_owned(),
            fields: Vec::new(),
        })
    }
}

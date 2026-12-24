//! Reads of a vault's settings that need no device identity and never write: the command line's
//! `settings` and `locale` reads (#3552), which hold no key and must not prompt for one.

use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;

use super::{failed, group_of, read_group, visible};
use crate::api::errors::StorageError;
use crate::storage::Db;

/// One `local_settings` row as stored: a group's local blob or a flat local key.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalRow {
    pub key: String,
    /// The stored text, which is not always JSON (`ai.summarizeAgent` holds a bare word).
    pub text: String,
    /// Epoch milliseconds of the last write.
    pub updated_at: i64,
}

/// A group as [`SettingsReader::group`] reads it.
#[derive(Debug, Clone, PartialEq)]
pub struct GroupPeek {
    pub value: Value,
    /// The stored blob would not parse, so the value is the defaults; the blob stays.
    pub unreadable: bool,
}

#[derive(Clone)]
pub struct SettingsReader {
    db: Db,
}

impl SettingsReader {
    pub(crate) fn over(db: Db) -> Self {
        Self { db }
    }

    /// A group as [`super::AppSettings::get_group`] reads it, without its write: a corrupt blob
    /// reads as the defaults and stays.
    pub fn group(&self, group: &str) -> Result<GroupPeek, StorageError> {
        let spec = group_of(group)?;
        let (map, corrupt) = self.db.read_blocking(|conn| read_group(conn, spec))?;
        Ok(GroupPeek {
            value: visible(spec, map),
            unreadable: corrupt.is_some(),
        })
    }

    /// Every `local_settings` row, by key.
    pub fn local_rows(&self) -> Result<Vec<LocalRow>, StorageError> {
        self.db.read_blocking(|conn| {
            let mut statement = conn
                .prepare("SELECT key, value, updated_at FROM local_settings ORDER BY key")
                .map_err(failed)?;
            let rows = statement.query_map([], row).map_err(failed)?;
            rows.collect::<Result<_, _>>().map_err(failed)
        })
    }

    /// One `local_settings` row, `None` when never written.
    pub fn local_row(&self, key: &str) -> Result<Option<LocalRow>, StorageError> {
        let key = key.to_owned();
        self.db.read_blocking(move |conn: &Connection| {
            conn.query_row(
                "SELECT key, value, updated_at FROM local_settings WHERE key = ?1",
                params![key],
                row,
            )
            .optional()
            .map_err(failed)
        })
    }
}

fn row(row: &rusqlite::Row<'_>) -> rusqlite::Result<LocalRow> {
    Ok(LocalRow {
        key: row.get(0)?,
        text: row.get(1)?,
        updated_at: row.get(2)?,
    })
}

//! Electron's one-time defaults must run before the desktop seeds non-defaults into sync.

use rusqlite::{Connection, OptionalExtension};
use serde_json::Value;

use super::{AppSettings, failed, local_text_in, put_local_text_in};
use crate::api::errors::StorageError;
use crate::api::tasks_write::now_ms;
use crate::domain::settings;
use crate::storage::{import::IMPORT_MARKER_KEY, nested_tx};

const PROMOTED: &str = "features.spatialCanvasPromoted";
const FLIPPED: &str = "general.openPagesInNewTabDefaultFlipped";

fn has_choice(conn: &Connection, path: &str) -> Result<bool, StorageError> {
    Ok(settings::field_clock(conn, path)?.is_some() || settings::read(conn, path)?.is_some())
}

impl AppSettings {
    /// Returns whether to exclude the portable tab value from normal seeding. A clocked
    /// removal reads as the default, so the default comparison alone would resurrect it.
    /// The callback edits only the portable file, never this database.
    pub fn apply_electron_defaults(&self, flip_tabs: impl FnOnce()) -> Result<bool, StorageError> {
        let imported = self.db.read_blocking(|conn| {
            conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM meta WHERE key = ?1)",
                [IMPORT_MARKER_KEY],
                |row| row.get::<_, bool>(0),
            )
            .map_err(failed)
        })?;
        if !imported {
            return Ok(false);
        }
        self.db.call_blocking(|conn| {
            let tx = nested_tx::begin(conn).map_err(failed)?;
            let now = now_ms();
            if local_text_in(&tx, PROMOTED)?.is_none() {
                // Electron's helper checks only its marker. Here a synced choice can already
                // exist before first open; never turn it into a local default.
                if !has_choice(&tx, "features.spatialCanvas")? {
                    clear_legacy_canvas(&tx, now)?;
                }
                put_local_text_in(&tx, PROMOTED, "1", now)?;
            }
            let protected = has_choice(&tx, "general.openPagesInNewTab")?;
            let pending = local_text_in(&tx, FLIPPED)?.is_none();
            if pending {
                if !protected {
                    flip_tabs();
                }
                put_local_text_in(&tx, FLIPPED, "1", now)?;
            }
            tx.commit().map_err(failed)?;
            Ok(protected || pending)
        })
    }
}

fn clear_legacy_canvas(conn: &Connection, now: i64) -> Result<(), StorageError> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT value FROM local_settings WHERE key = 'features'",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(failed)?;
    let Some(Ok(Value::Object(mut features))) = raw.as_deref().map(serde_json::from_str) else {
        return Ok(());
    };
    if features.get("spatialCanvas") == Some(&Value::Bool(false)) {
        // The group default is on. Removing the stranded false leaves nothing to clock.
        features.remove("spatialCanvas");
        conn.execute(
            "UPDATE local_settings SET value = ?1, updated_at = ?2 WHERE key = 'features'",
            (Value::Object(features).to_string(), now),
        )
        .map_err(failed)?;
    }
    Ok(())
}

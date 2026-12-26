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

pub(super) fn imported(conn: &Connection) -> Result<bool, StorageError> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM meta WHERE key = ?1)",
        [IMPORT_MARKER_KEY],
        |row| row.get(0),
    )
    .map_err(failed)
}

#[derive(Default)]
pub struct ElectronDefaults {
    pub skip_tab_seed: bool,
    pub unreadable_features: bool,
}

impl AppSettings {
    /// A failed portable write must leave the tab pass pending, but neither seed the
    /// stale value nor roll back canvas. The callback edits only the portable file.
    pub fn apply_electron_defaults(
        &self,
        flip_tabs: impl FnOnce() -> bool,
    ) -> Result<ElectronDefaults, StorageError> {
        if !self.db.read_blocking(imported)? {
            return Ok(ElectronDefaults::default());
        }
        self.db.call_blocking(|conn| {
            let tx = nested_tx::begin(conn).map_err(failed)?;
            let now = now_ms();
            let mut unreadable_features = false;
            if local_text_in(&tx, PROMOTED)?.is_none() {
                // Electron's helper checks only its marker. Here a synced choice can already
                // exist before first open; never turn it into a local default.
                // Like Electron, warn and finish once even if the local blob is malformed.
                unreadable_features = clear_legacy_canvas(&tx, now)?;
                put_local_text_in(&tx, PROMOTED, "1", now)?;
            }
            let protected = has_choice(&tx, "general.openPagesInNewTab")?;
            let pending = local_text_in(&tx, FLIPPED)?.is_none();
            if pending && (protected || flip_tabs()) {
                put_local_text_in(&tx, FLIPPED, "1", now)?;
            }
            tx.commit().map_err(failed)?;
            Ok(ElectronDefaults {
                // A clocked removal also reads as the default; do not resurrect it.
                skip_tab_seed: protected || pending,
                unreadable_features,
            })
        })
    }
}

/// Reports an unreadable blob to the shell without forwarding its contents.
fn clear_legacy_canvas(conn: &Connection, now: i64) -> Result<bool, StorageError> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT value FROM local_settings WHERE key = 'features'",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(failed)?;
    let Some(raw) = raw else { return Ok(false) };
    let Ok(Value::Object(mut features)) = serde_json::from_str(&raw) else {
        return Ok(true);
    };
    if features.get("spatialCanvas") == Some(&Value::Bool(false))
        && !has_choice(conn, "features.spatialCanvas")?
    {
        // The group default is on. Removing the stranded false leaves nothing to clock.
        features.remove("spatialCanvas");
        conn.execute(
            "UPDATE local_settings SET value = ?1, updated_at = ?2 WHERE key = 'features'",
            (Value::Object(features).to_string(), now),
        )
        .map_err(failed)?;
    }
    Ok(false)
}

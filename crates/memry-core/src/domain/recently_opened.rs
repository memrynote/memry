//! The "recently opened" trail of notes and canvases: desktop's `recents:*`
//! (`apps/desktop/src/main/ipc/recents-handlers.ts`,
//! `main/database/queries/recently-opened.ts`).
//!
//! Device-local UI state in `data.db` (migration 0037): never synced, gone
//! with the vault on sign-out. A row names an item and stores no title, so
//! [`list`] resolves each item when it reads and skips one that is gone.

use std::collections::HashMap;

use rusqlite::{Connection, params};

use crate::api::errors::StorageError;
use crate::domain::canvas;
use crate::domain::inbox::filing::note_path;
use crate::storage::nested_tx;

/// Rows kept per device (`RECENTLY_OPENED_LIMIT`, `recents-api.ts:50`).
pub const LIMIT: u32 = 50;

/// The item types the trail resolves (`RECENTLY_OPENED_ITEM_TYPES`).
pub const ITEM_TYPES: [&str; 2] = ["note", "canvas"];

/// One opened item, resolved (`RecentlyOpenedItem`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Opened {
    pub item_type: String,
    pub item_id: String,
    /// Epoch milliseconds.
    pub opened_at: i64,
    pub title: String,
    /// Vault-relative path.
    pub path: String,
    /// A bare emoji, or an `icon:` or `custom:` reference.
    pub emoji: Option<String>,
    pub icon_color: Option<String>,
    /// The note's file type (`markdown`, `pdf`, ...), or `canvas`.
    pub file_type: String,
}

fn failed(error: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
    }
}

/// Records that the item was opened (`recordRecentlyOpened`): one row per
/// item, bumped to the top on every open, the oldest past [`LIMIT`] dropped.
/// The stamp is kept above every stored one, so two opens in one millisecond
/// still list newest first.
pub fn record(
    conn: &Connection,
    item_type: &str,
    item_id: &str,
    now_ms: i64,
) -> Result<(), StorageError> {
    if !ITEM_TYPES.contains(&item_type) || item_id.is_empty() {
        return Err(StorageError::Invalid {
            what: format!("not a recently opened item: {item_type}"),
        });
    }
    let tx = nested_tx::begin(conn).map_err(failed)?;
    tx.execute(
        "INSERT INTO recently_opened (item_type, item_id, opened_at)
         VALUES (?1, ?2, max(?3, COALESCE((SELECT max(opened_at) + 1 FROM recently_opened), ?3)))
         ON CONFLICT (item_type, item_id) DO UPDATE SET opened_at = excluded.opened_at",
        params![item_type, item_id, now_ms],
    )
    .map_err(failed)?;
    tx.execute(
        "DELETE FROM recently_opened WHERE rowid NOT IN (
           SELECT rowid FROM recently_opened ORDER BY opened_at DESC LIMIT ?1)",
        params![LIMIT],
    )
    .map_err(failed)?;
    tx.commit().map_err(failed)
}

/// The newest opened items that still exist, at most `limit` (capped at
/// [`LIMIT`]): `listRecentlyOpened`. Notes resolve against `notes` and
/// `note_files`, canvases against their record; a deleted one is skipped.
pub fn list(conn: &Connection, limit: u32) -> Result<Vec<Opened>, StorageError> {
    let limit = usize::try_from(limit.min(LIMIT)).unwrap_or(0);
    if limit == 0 {
        return Ok(Vec::new());
    }
    let mut statement = conn
        .prepare_cached(
            "SELECT item_type, item_id, opened_at FROM recently_opened
             ORDER BY opened_at DESC LIMIT ?1",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map(params![LIMIT], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
            ))
        })
        .map_err(failed)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(failed)?;

    let mut note_ids = Vec::new();
    let mut canvas_ids = Vec::new();
    for (item_type, item_id, _) in &rows {
        if item_type == "canvas" {
            canvas_ids.push(item_id.as_str());
        } else {
            note_ids.push(item_id.as_str());
        }
    }
    let notes = resolve_notes(conn, &note_ids)?;
    let canvases = resolve_canvases(conn, &canvas_ids)?;

    let mut items = Vec::with_capacity(limit.min(rows.len()));
    for (item_type, item_id, opened_at) in rows {
        if items.len() >= limit {
            break;
        }
        let resolved = match item_type.as_str() {
            "canvas" => canvases.get(&item_id),
            _ => notes.get(&item_id),
        };
        if let Some((title, path, emoji, icon_color, file_type)) = resolved {
            items.push(Opened {
                item_type,
                item_id,
                opened_at,
                title: title.clone(),
                path: path.clone(),
                emoji: emoji.clone(),
                icon_color: icon_color.clone(),
                file_type: file_type.clone(),
            });
        }
    }
    Ok(items)
}

type Resolution = (String, String, Option<String>, Option<String>, String);

fn ids_json(ids: &[&str]) -> Result<String, StorageError> {
    serde_json::to_string(ids).map_err(|error| StorageError::Failed {
        what: format!("recent ids will not serialise: {error}"),
    })
}

fn resolve_notes(
    conn: &Connection,
    ids: &[&str],
) -> Result<HashMap<String, Resolution>, StorageError> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let mut statement = conn
        .prepare_cached(
            "SELECT n.id, n.title, n.folder_path, n.emoji, ic.icon_color, f.path, COALESCE(f.file_type, n.file_type)
               FROM notes n
               LEFT JOIN item_icon_colors ic ON ic.item_type = 'note' AND ic.item_id = n.id
               LEFT JOIN note_files f ON f.note_id = n.id
              WHERE n.id IN (SELECT value FROM json_each(?1)) AND n.deleted_at IS NULL",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map(params![ids_json(ids)?], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, Option<String>>(5)?,
                row.get::<_, Option<String>>(6)?,
            ))
        })
        .map_err(failed)?;
    let mut out = HashMap::with_capacity(ids.len());
    for row in rows {
        let (id, title, folder, emoji, icon_color, path, file_type) = row.map_err(failed)?;
        // A note this device has not written a file for yet shows where its
        // file will go.
        let path = path.unwrap_or_else(|| note_path(folder.as_deref(), &title));
        out.insert(
            id,
            (
                title,
                path,
                emoji.filter(|emoji| !emoji.is_empty()),
                icon_color.filter(|color| !color.is_empty()),
                file_type.unwrap_or_else(|| "markdown".to_owned()),
            ),
        );
    }
    Ok(out)
}

/// Live canvases' title, icon, icon color, and fallback path
/// `canvases/<folder>/<title>`, read directly from the `canvases` projection
/// without loading or parsing `sync_items.payload` scenes.
fn resolve_canvases(
    conn: &Connection,
    ids: &[&str],
) -> Result<HashMap<String, Resolution>, StorageError> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let mut statement = conn
        .prepare_cached(
            "SELECT c.id, c.title, c.folder, c.icon, ic.icon_color
               FROM canvases c
               LEFT JOIN item_icon_colors ic ON ic.item_type = 'canvas' AND ic.item_id = c.id
               JOIN sync_items s ON s.item_type = ?1 AND s.item_id = c.id
              WHERE c.id IN (SELECT value FROM json_each(?2))
                AND c.deleted_at IS NULL AND s.deleted_at IS NULL",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map(params![canvas::ITEM_TYPE, ids_json(ids)?], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, Option<String>>(4)?,
            ))
        })
        .map_err(failed)?;
    let mut out = HashMap::with_capacity(ids.len());
    for row in rows {
        let (id, title, folder, icon, icon_color) = row.map_err(failed)?;
        let title = title.unwrap_or_default();
        let folder = folder.filter(|value| !value.is_empty());
        let path = ["canvases", folder.as_deref().unwrap_or(""), &title]
            .iter()
            .filter(|segment| !segment.is_empty())
            .copied()
            .collect::<Vec<_>>()
            .join("/");
        out.insert(
            id,
            (
                title,
                path,
                icon.filter(|value| !value.is_empty()),
                icon_color.filter(|color| !color.is_empty()),
                "canvas".to_owned(),
            ),
        );
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::Db;
    use crate::storage::migrations::{DATA_MIGRATIONS, latest_version, run};
    use crate::storage::repositories::sync_items;

    fn with_db(test: impl FnOnce(&Connection) -> Result<(), StorageError>) {
        let db = Db::open_in_memory().expect("open");
        db.call_blocking(|conn| run(conn, DATA_MIGRATIONS))
            .expect("migrate");
        db.call_blocking(|conn| test(conn)).expect("test");
    }

    fn note(conn: &Connection, id: &str) {
        conn.execute(
            "INSERT INTO notes (id, title, folder_path) VALUES (?1, ?2, 'work')",
            params![id, format!("Note {id}")],
        )
        .expect("note");
    }

    fn ids(conn: &Connection, limit: u32) -> Vec<String> {
        list(conn, limit)
            .expect("list")
            .into_iter()
            .map(|item| item.item_id)
            .collect()
    }

    #[test]
    fn reopening_bumps_one_row_and_two_opens_in_one_millisecond_list_newest_first() {
        with_db(|conn| {
            note(conn, "a");
            note(conn, "b");
            record(conn, "note", "a", 5)?;
            record(conn, "note", "b", 5)?;
            assert_eq!(ids(conn, 50), ["b", "a"]);
            record(conn, "note", "a", 6)?;
            assert_eq!(ids(conn, 50), ["a", "b"]);
            let rows: i64 = conn
                .query_row("SELECT count(*) FROM recently_opened", [], |row| row.get(0))
                .map_err(failed)?;
            assert_eq!(rows, 2);
            Ok(())
        });
    }

    #[test]
    fn only_the_fifty_newest_are_kept_and_the_limit_is_capped_at_fifty() {
        with_db(|conn| {
            for index in 0..55 {
                let id = format!("n{index:02}");
                note(conn, &id);
                record(conn, "note", &id, index)?;
            }
            let rows: i64 = conn
                .query_row("SELECT count(*) FROM recently_opened", [], |row| row.get(0))
                .map_err(failed)?;
            assert_eq!(rows, 50);
            assert_eq!(ids(conn, 500).len(), 50);
            assert_eq!(ids(conn, 3), ["n54", "n53", "n52"]);
            Ok(())
        });
    }

    #[test]
    fn a_note_resolves_with_its_file_and_a_deleted_one_is_skipped() {
        with_db(|conn| {
            conn.execute_batch(
                "INSERT INTO notes (id, title, emoji, file_type) VALUES ('p', 'Scan', '📄', 'pdf');
                 INSERT INTO note_files (note_id, path, file_type, indexed_at)
                   VALUES ('p', 'files/Scan.pdf', 'pdf', 1);
                 INSERT INTO notes (id, title, deleted_at) VALUES ('gone', 'Gone', 3);",
            )
            .map_err(failed)?;
            note(conn, "fresh");
            record(conn, "note", "p", 1)?;
            record(conn, "note", "gone", 2)?;
            record(conn, "note", "fresh", 3)?;
            let items = list(conn, 50)?;
            assert_eq!(items.len(), 2);
            assert_eq!(items[0].path, "work/Note fresh.md");
            assert_eq!(items[0].file_type, "markdown");
            assert_eq!(
                items[1],
                Opened {
                    item_type: "note".to_owned(),
                    item_id: "p".to_owned(),
                    opened_at: 1,
                    title: "Scan".to_owned(),
                    path: "files/Scan.pdf".to_owned(),
                    emoji: Some("📄".to_owned()),
                    icon_color: None,
                    file_type: "pdf".to_owned(),
                }
            );
            Ok(())
        });
    }

    #[test]
    fn a_canvas_resolves_from_its_record_and_a_tombstoned_one_is_skipped() {
        with_db(|conn| {
            for (id, deleted) in [("c1", "NULL"), ("c2", "9")] {
                conn.execute(
                    &format!(
                        "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at, deleted_at)
                         VALUES ('canvas', ?1, ?2, 'full', 1, {deleted})"
                    ),
                    params![
                        id,
                        r#"{"title":"Board","folder":"plans","icon":"icon:shapes","scene":""}"#
                    ],
                )
                .map_err(failed)?;
                record(conn, "canvas", id, 1)?;
            }
            // The raw rows bypass the projector; project them as an open does.
            sync_items::heal_projections(conn)?;
            let items = list(conn, 50)?;
            assert_eq!(items.len(), 1);
            assert_eq!(items[0].item_id, "c1");
            assert_eq!(items[0].path, "canvases/plans/Board");
            assert_eq!(items[0].emoji.as_deref(), Some("icon:shapes"));
            assert_eq!(items[0].file_type, "canvas");
            Ok(())
        });
    }

    #[test]
    fn a_canvas_only_resolves_projected_icon_color_when_it_has_an_icon() {
        with_db(|conn| {
            for (id, payload, opened_at) in [
                (
                    "c-orphan-color",
                    r#"{"title":"Plain","icon":null,"iconColor":"orange","scene":""}"#,
                    1,
                ),
                (
                    "c-colored",
                    r#"{"title":"Colored","icon":"🎨","iconColor":"teal","scene":""}"#,
                    2,
                ),
            ] {
                conn.execute(
                    "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at)
                     VALUES ('canvas', ?1, ?2, 'full', 1)",
                    params![id, payload],
                )
                .map_err(failed)?;
                record(conn, "canvas", id, opened_at)?;
            }
            sync_items::heal_projections(conn)?;
            let items = list(conn, 50)?;
            assert_eq!(items.len(), 2);
            assert_eq!(items[0].item_id, "c-colored");
            assert_eq!(items[0].icon_color.as_deref(), Some("teal"));
            assert_eq!(items[1].item_id, "c-orphan-color");
            assert_eq!(items[1].icon_color, None);
            Ok(())
        });
    }

    #[test]
    fn an_unknown_type_or_blank_id_is_refused() {
        with_db(|conn| {
            assert!(record(conn, "journal", "j1", 1).is_err());
            assert!(record(conn, "note", "", 1).is_err());
            Ok(())
        });
    }

    /// 0037 adds the trail to a `data.db` an older build wrote, and it works
    /// on it straight away.
    #[test]
    fn an_older_data_database_gains_an_empty_trail() {
        let db = Db::open_in_memory().expect("open");
        db.call_blocking(|conn| {
            run(conn, &DATA_MIGRATIONS[..35])?;
            note(conn, "a");
            assert_eq!(run(conn, DATA_MIGRATIONS)?, latest_version(DATA_MIGRATIONS));
            assert!(list(conn, 50)?.is_empty());
            record(conn, "note", "a", 1)?;
            assert_eq!(ids(conn, 50), ["a"]);
            Ok(())
        })
        .expect("migrate");
    }
}

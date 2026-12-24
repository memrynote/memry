//! A canvas delete this device raises records the canvas for the deleted-asset
//! release when it holds asset rows (`syncCanvasDelete`,
//! `apps/desktop/src/main/canvas/sync-bridge.ts:99-102`; `recordDeletedItemAssets`,
//! `apps/desktop/src/main/sync/deleted-asset-release.ts:84-97`).

use rusqlite::{Connection, params};

use super::super::{NewCanvas, create, delete, folders, get};
use crate::api::errors::StorageError;
use crate::domain::notes::failed;
use crate::storage::{Db, open_data, test_support::temp_dir};
use crate::sync::attachments::store::releases::{self, DeletedItem, ItemType, RecordedIds};

const VAULT_ID: &str = "vault-1";
const DEVICE: &str = "device-LOCAL";
const NOW: i64 = 1_760_000_000_000;

fn open(label: &str) -> (Db, crate::storage::test_support::TempDir) {
    let dir = temp_dir(label);
    let db = open_data(&dir.path().join("data.db")).expect("open data.db");
    (db, dir)
}

fn canvas(
    conn: &Connection,
    folder: Option<&str>,
    assets: &[&str],
) -> Result<String, StorageError> {
    let new = NewCanvas {
        title: Some("Board"),
        folder,
        ..NewCanvas::default()
    };
    let id = create(conn, &new, VAULT_ID, DEVICE, NOW)?.canvas.id;
    for hash in assets {
        conn.execute(
            "INSERT INTO canvas_assets (vault_id, canvas_id, content_hash, attachment_id,
                 file_id, filename, mime_type, size_bytes, chunk_hashes, created_at)
             VALUES (?1, ?2, ?3, 'att', 'f1', 'a.png', 'image/png', 10, '[]', ?4)",
            params![VAULT_ID, id, hash, NOW],
        )
        .map_err(failed)?;
    }
    Ok(id)
}

fn recorded(conn: &Connection) -> Result<Vec<DeletedItem>, StorageError> {
    releases::due(conn, i64::MAX)
}

fn canvas_record(id: &str, deleted_at: i64) -> DeletedItem {
    DeletedItem {
        item_type: Ok(ItemType::Canvas),
        item_id: id.to_owned(),
        deleted_at,
        attachment_ids: RecordedIds::None,
    }
}

fn asset_rows(conn: &Connection, id: &str) -> Result<i64, StorageError> {
    conn.query_row(
        "SELECT COUNT(*) FROM canvas_assets WHERE canvas_id = ?1",
        params![id],
        |row| row.get(0),
    )
    .map_err(failed)
}

/// One record covers every image of the canvas: its asset rows stay and the
/// release runner reads them when the grace period ends.
#[test]
fn deleting_a_canvas_with_assets_records_it_once_and_keeps_its_rows() {
    let (db, _dir) = open("canvas-release-assets");
    db.call_blocking(|conn| {
        let id = canvas(conn, None, &["h1", "h2"])?;
        assert!(delete(conn, &id, DEVICE, NOW + 1)?);
        assert_eq!(recorded(conn)?, [canvas_record(&id, NOW + 1)]);
        assert_eq!(asset_rows(conn, &id)?, 2);
        assert!(!delete(conn, &id, DEVICE, NOW + 2)?, "already gone");
        assert_eq!(recorded(conn)?, [canvas_record(&id, NOW + 1)]);
        Ok(())
    })
    .expect("delete with assets");
}

#[test]
fn deleting_a_canvas_without_assets_records_nothing() {
    let (db, _dir) = open("canvas-release-none");
    db.call_blocking(|conn| {
        let id = canvas(conn, None, &[])?;
        assert!(delete(conn, &id, DEVICE, NOW + 1)?);
        assert!(recorded(conn)?.is_empty());
        Ok(())
    })
    .expect("delete without assets");
}

#[test]
fn a_failed_delete_records_nothing() {
    let (db, _dir) = open("canvas-release-failed");
    db.call_blocking(|conn| {
        let id = canvas(conn, None, &["h1"])?;
        conn.execute_batch(
            "CREATE TEMP TRIGGER refuse_outbox BEFORE INSERT ON outbox
             BEGIN SELECT RAISE(ABORT, 'forced'); END;",
        )
        .map_err(failed)?;
        assert!(delete(conn, &id, DEVICE, NOW + 1).is_err());
        assert!(get(conn, &id)?.is_some(), "the canvas stays live");
        assert!(recorded(conn)?.is_empty());
        assert!(!delete(conn, "never-was", DEVICE, NOW + 1)?);
        assert!(recorded(conn)?.is_empty());
        Ok(())
    })
    .expect("failed delete");
}

/// Electron's folder delete enqueues each canvas delete without recording it
/// (`apps/desktop/src/main/canvas/folder-store.ts:714-716`), so those images
/// are never freed. Here every canvas delete records.
#[test]
fn a_folder_delete_records_each_canvas_that_holds_assets() {
    let (db, _dir) = open("canvas-release-folder");
    db.call_blocking(|conn| {
        let with = canvas(conn, Some("Work"), &["h1"])?;
        let without = canvas(conn, Some("Work/Sub"), &[])?;
        let outside = canvas(conn, Some("Home"), &["h2"])?;
        let mut deleted = folders::delete(conn, VAULT_ID, "Work", DEVICE, NOW + 1)?;
        deleted.sort();
        let mut expected = vec![with.clone(), without];
        expected.sort();
        assert_eq!(deleted, expected);
        assert_eq!(recorded(conn)?, [canvas_record(&with, NOW + 1)]);
        assert!(get(conn, &outside)?.is_some());
        Ok(())
    })
    .expect("folder delete");
}

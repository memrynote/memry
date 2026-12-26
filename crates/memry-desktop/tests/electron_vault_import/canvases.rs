//! Stage 36f: canvases and their asset rows. Each expected payload is the record Electron's
//! handler pushes for the row (`canvas-handler.ts:410-451`), its scene in the core form; the
//! installed vault is then opened by the canvas service, whose first reconcile must find every
//! imported document settled with its record.

use std::fs;

use memry_core::api::vault::Vault as CoreVault;
use memry_core::domain::canvas::file_format::{FileMeta, strip_file_meta, with_file_meta};
use memry_core::domain::canvas::{CANVAS_SCENE_SYNC_CAP_BYTES, canonical_scene};
use memry_core::storage::import::DATA_FILE;
use memry_desktop::canvas::scene_file::MAX_CANVAS_FILE_BYTES;
use memry_desktop::canvas::service::CanvasService;
use rusqlite::Connection;
use rusqlite::types::Value;
use serde_json::json;
use sha2::{Digest, Sha256};

use super::inbox_calendar::{int, seed};
use super::queue::{queue, text};
use super::{NOW_MS, Vault, device_key, import};

const SYNCED: i64 = 1_700_000_000_000;
const CLOCK: &str = r#"{"dev-A":2}"#;

/// A scene whose image descriptor names `att-old`, which a re-upload replaced since (#3022).
const DRAWN: &str = r##"{"type":"excalidraw","version":2,"source":"memry","elements":[{"id":"e1","type":"image","fileId":"f1"}],"appState":{"viewBackgroundColor":"#fff"},"files":{},"memryAssets":[{"fileId":"f1","attachmentId":"att-old","contentHash":"h1","chunkHashes":["k-old"],"mimeType":"image/png","sizeBytes":3,"filename":"h1.png"}]}"##;

/// [`DRAWN`] as Electron pushes it: the descriptor points at this device's row.
const PUSHED: &str = r##"{"type":"excalidraw","version":2,"source":"memry","elements":[{"id":"e1","type":"image","fileId":"f1"}],"appState":{"viewBackgroundColor":"#fff"},"files":{},"memryAssets":[{"fileId":"f1","attachmentId":"att-new","contentHash":"h1","chunkHashes":["k-new"],"mimeType":"image/png","sizeBytes":3,"filename":"h1.png"}]}"##;

fn canvas(conn: &Connection, id: &str, extra: &[(&str, Value)]) {
    let mut values = vec![
        ("id", text(id)),
        ("vault_id", text("vault-1")),
        ("title", text(id)),
        ("file_path", text(&format!("canvases/{id}.excalidraw"))),
        ("snapshot_ciphertext", text("")),
        ("vector_clock", text("{}")),
        ("created_at", int(SYNCED - 2)),
        ("updated_at", int(SYNCED - 1)),
        ("clock", text(CLOCK)),
        ("last_synced_at", int(SYNCED)),
    ];
    for (column, value) in extra {
        values.retain(|(c, _)| c != column);
        values.push((column, value.clone()));
    }
    seed(conn, "canvases", &values);
}

/// The document as Electron writes it (`withCanvasMeta`).
fn document(vault: &Vault, rel: &str, id: &str, scene: &str) -> String {
    let file = with_file_meta(
        scene,
        &FileMeta {
            id: id.to_owned(),
            created_at: SYNCED - 2,
            updated_at: SYNCED - 1,
        },
    );
    put(vault, rel, &file);
    file
}

fn put(vault: &Vault, rel: &str, text: &str) {
    let path = vault.root.join(rel);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

fn sha256(text: &str) -> String {
    hex::encode(Sha256::digest(text.as_bytes()))
}

fn core(vault: &Vault) -> Connection {
    Connection::open(vault.core().join(DATA_FILE)).unwrap()
}

fn strings(conn: &Connection, sql: &str) -> Vec<String> {
    let mut stmt = conn.prepare(sql).unwrap();
    stmt.query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

fn outbox(vault: &Vault) -> Vec<String> {
    strings(
        &core(vault),
        "SELECT item_type || ':' || item_id || ':' || op FROM outbox ORDER BY 1",
    )
}

/// The installed vault's canvas service, as the app opens it.
fn service(vault: &Vault) -> CanvasService {
    let opened = CoreVault::open(
        "vault-1".into(),
        vault.core().to_string_lossy().into_owned(),
    )
    .unwrap();
    let index = opened.search(None).unwrap().index_handle();
    let canvases = opened.canvases(device_key::with_device_key()).unwrap();
    CanvasService::new(vault.root.clone(), canvases, index, |_| Err("no".into()))
}

/// `nesting` levels of arrays under one key: past serde_json's 128.
fn nested(nesting: usize) -> String {
    format!(
        r#"{{"elements":{}{}}}"#,
        "[".repeat(nesting),
        "]".repeat(nesting)
    )
}

#[test]
fn canvases_import_as_electron_pushes_them_and_the_first_reconcile_finds_them_settled() {
    let vault = Vault::new();
    let conn = vault.data_conn();
    let path = "canvases/Work/Board.excalidraw";
    canvas(
        &conn,
        "c-live",
        &[
            ("title", text("Board")),
            ("file_path", text(path)),
            ("folder", text("Work")),
            ("icon", text("pen")),
        ],
    );
    let file = document(&vault, path, "c-live", DRAWN);
    seed(
        &conn,
        "canvas_folders",
        &[
            ("id", text("cvf_work")),
            ("vault_id", text("vault-1")),
            ("path", text("Work")),
            ("clock", text(CLOCK)),
            ("synced_at", int(SYNCED)),
        ],
    );
    seed(
        &conn,
        "canvas_assets",
        &[
            ("vault_id", text("vault-1")),
            ("canvas_id", text("c-live")),
            ("content_hash", text("h1")),
            ("attachment_id", text("att-new")),
            ("file_id", text("f1")),
            ("filename", text("h1.png")),
            ("mime_type", text("image/png")),
            ("size_bytes", int(3)),
            ("chunk_hashes", text(r#"["k-new"]"#)),
            ("created_at", int(SYNCED - 5)),
        ],
    );
    // Deleted in Electron, its document trashed: the tombstone stays, without a scene.
    canvas(
        &conn,
        "c-del",
        &[
            ("deleted_at", int(SYNCED - 3)),
            ("owner_note_id", text("n-1")),
        ],
    );
    // No document Electron can read: nothing is pushed, nothing imported, nothing deleted.
    canvas(
        &conn,
        "c-legacy",
        &[
            ("file_path", Value::Null),
            ("snapshot_ciphertext", text("sealed")),
        ],
    );
    canvas(&conn, "c-moved", &[]);
    canvas(&conn, "c-huge", &[]);
    fs::create_dir_all(vault.root.join("canvases")).unwrap();
    fs::File::create(vault.root.join("canvases/c-huge.excalidraw"))
        .unwrap()
        .set_len(MAX_CANVAS_FILE_BYTES + 1)
        .unwrap();
    // A path out of the vault is never read.
    canvas(
        &conn,
        "c-escape",
        &[("file_path", text("../outside.excalidraw"))],
    );
    fs::write(
        vault.root.parent().unwrap().join("outside.excalidraw"),
        with_file_meta(
            DRAWN,
            &FileMeta {
                id: "c-escape".into(),
                created_at: 1,
                updated_at: 1,
            },
        ),
    )
    .unwrap();
    canvas(&conn, "c-junk", &[]);
    put(&vault, "canvases/c-junk.excalidraw", "not a drawing");
    canvas(&conn, "c-deep", &[]);
    put(&vault, "canvases/c-deep.excalidraw", &nested(100_000));
    drop(conn);

    let report = import(&vault);
    assert_eq!(report.checks_passed, vec![1, 2, 4, 5, 6]);
    assert_eq!(report.tables["data.db/canvases"].target_count, 2);
    assert_eq!(report.tables["data.db/canvas_assets"].target_count, 1);
    assert_eq!(report.dropped.get("canvasesWithoutDocument"), Some(&2));
    assert_eq!(report.dropped.get("canvasDocumentsUnreadable"), Some(&2));
    assert_eq!(report.dropped.get("canvasesNotADrawing"), Some(&2));

    let core = core(&vault);
    let payloads = strings(
        &core,
        "SELECT payload FROM sync_items WHERE item_type = 'canvas' ORDER BY item_id",
    );
    assert_eq!(
        payloads,
        vec![
            json!({"id": "c-del", "vaultId": "vault-1", "title": "c-del", "folder": null,
                   "icon": null, "iconColor": null, "ownerNoteId": "n-1", "clock": {"dev-A": 2},
                   "deletedAt": SYNCED - 3})
            .to_string(),
            json!({"id": "c-live", "vaultId": "vault-1", "title": "Board", "scene": PUSHED,
                   "folder": "Work", "icon": "pen", "iconColor": null, "ownerNoteId": null,
                   "clock": {"dev-A": 2}, "deletedAt": null})
            .to_string(),
        ]
    );
    assert_eq!(canonical_scene(PUSHED).unwrap(), PUSHED, "the core form");
    assert_eq!(
        strings(
            &core,
            "SELECT id || '|' || coalesce(deleted_at, '-') || '|' || synced_at FROM canvases ORDER BY id"
        ),
        vec![
            format!("c-del|{}|{SYNCED}", SYNCED - 3),
            format!("c-live|-|{SYNCED}")
        ]
    );
    assert_eq!(
        strings(
            &core,
            "SELECT canvas_id || '|' || content_hash || '|' || attachment_id || '|' || chunk_hashes
                    || '|' || created_at FROM canvas_assets"
        ),
        vec![format!(r#"c-live|h1|att-new|["k-new"]|{}"#, SYNCED - 5)]
    );
    assert_eq!(
        strings(
            &core,
            "SELECT f.canvas_id || '|' || f.file_path || '|' || f.scene_sha256 || '|' || m.record_sha256
               FROM canvas_files f JOIN canvas_scene_marks m USING (canvas_id)"
        ),
        vec![format!("c-live|{path}|{}|{}", sha256(&file), sha256(PUSHED))]
    );
    assert_eq!(outbox(&vault), Vec::<String>::new());
    drop(core);

    let service = service(&vault);
    let done = service.reconcile(NOW_MS, &|| false).unwrap();
    assert_eq!(
        (
            done.adopted,
            done.conflict_copies,
            done.missing_files,
            done.removed
        ),
        (0, 0, 0, 0),
        "{done:?}"
    );
    // The file takes the scene with the current asset row, as Electron's next save would.
    assert_eq!(done.settled, 1);
    let live: Vec<String> = service.list().unwrap().into_iter().map(|c| c.id).collect();
    assert_eq!(live, vec!["c-live".to_owned()]);
    let on_disk = fs::read_to_string(vault.root.join(path)).unwrap();
    assert_eq!(canonical_scene(&strip_file_meta(&on_disk)).unwrap(), PUSHED);
    assert_eq!(
        outbox(&vault),
        Vec::<String>::new(),
        "nothing changed to push"
    );
}

/// `canvas/sync-bridge.ts:67-93`: a scene over the cap is saved and never pushed, so neither a
/// queued push nor the seed of a vault that never signed in queues one.
#[test]
fn a_scene_over_the_sync_cap_imports_and_queues_no_push() {
    let big = format!(
        r#"{{"type":"excalidraw","elements":[{{"id":"e1","text":"{}"}}]}}"#,
        "x".repeat(CANVAS_SCENE_SYNC_CAP_BYTES)
    );
    let vault = Vault::new();
    let conn = vault.data_conn();
    for (id, scene) in [("c-big", big.as_str()), ("c-small", DRAWN)] {
        canvas(&conn, id, &[]);
        document(&vault, &format!("canvases/{id}.excalidraw"), id, scene);
        queue(&conn, "canvas", id, "update", "{}", 100);
    }
    drop(conn);
    let report = import(&vault);
    assert_eq!(report.checks_passed, vec![1, 2, 4, 5, 6]);
    assert_eq!(report.notices.get("canvasesOverSyncCap"), Some(&1));
    assert_eq!(report.dropped.get("overSyncCapQueueRows"), Some(&1));
    assert_eq!(outbox(&vault), vec!["canvas:c-small:upsert".to_owned()]);

    let mut vault = Vault::new();
    vault.device_id = None;
    let conn = vault.data_conn();
    for (id, scene) in [("c-big", big.as_str()), ("c-small", DRAWN)] {
        canvas(
            &conn,
            id,
            &[("clock", Value::Null), ("last_synced_at", Value::Null)],
        );
        document(&vault, &format!("canvases/{id}.excalidraw"), id, scene);
    }
    drop(conn);
    let report = import(&vault);
    assert_eq!(report.checks_passed, vec![1, 2, 4, 5, 6]);
    assert_eq!(report.queued.get("neverSyncedRecordsQueued"), Some(&1));
    assert_eq!(outbox(&vault), vec!["canvas:c-small:create".to_owned()]);
    assert_eq!(
        strings(
            &core(&vault),
            "SELECT item_id || '|' || coalesce(clock, '-') FROM sync_items ORDER BY item_id"
        ),
        vec!["c-big|-".to_owned(), r#"c-small|{"_offline":1}"#.to_owned()]
    );
}

/// `canvas-handler.ts:457-480`: Electron seeds a live unclocked canvas after its next pull, which
/// a version another device pushed first wins (#3554). A signed-in vault holding one imports it
/// with no clock and no outbox row, and the core's pass seed queues its create; a deleted one, or
/// one whose scene the cap holds, it holds back. One with no document is dropped, as Electron
/// never pushes it.
#[test]
fn an_unclocked_canvas_of_a_signed_in_vault_is_left_to_the_seed() {
    let unclocked = [("clock", Value::Null), ("last_synced_at", Value::Null)];
    let vault = Vault::new();
    let conn = vault.data_conn();
    canvas(&conn, "c-new", &unclocked);
    document(&vault, "canvases/c-new.excalidraw", "c-new", DRAWN);
    canvas(&conn, "c-gone", &unclocked);
    canvas(
        &conn,
        "c-deleted",
        &[unclocked[0].clone(), ("deleted_at", int(SYNCED))],
    );
    canvas(&conn, "c-big", &unclocked);
    let big = format!(
        r#"{{"elements":["{}"]}}"#,
        "x".repeat(CANVAS_SCENE_SYNC_CAP_BYTES)
    );
    document(&vault, "canvases/c-big.excalidraw", "c-big", &big);
    drop(conn);
    let report = import(&vault);
    assert_eq!(report.checks_passed, vec![1, 2, 4, 5, 6]);
    assert_eq!(report.dropped.get("canvasesWithoutDocument"), Some(&1));
    assert_eq!(outbox(&vault), Vec::<String>::new());

    let seeded = memry_core::domain::unclocked_seed::seed(&core(&vault), "device-core", NOW_MS);
    assert_eq!(seeded.unwrap(), [("canvas".to_owned(), "c-new".to_owned())]);
    assert_eq!(outbox(&vault), ["canvas:c-new:create"]);
}

/// `canvas/reconcile.ts:522-541`: a document moved or renamed under `canvases/` while Electron
/// was closed is still its row's. It imports from where it is now, under the row's id, clock,
/// icon and owner note, and the first reconcile finds it settled instead of adopting it as a new
/// canvas over the server's.
#[test]
fn a_canvas_whose_document_moved_imports_from_where_it_is_now() {
    let vault = Vault::new();
    let conn = vault.data_conn();
    canvas(
        &conn,
        "c-moved",
        &[
            ("file_path", text("canvases/Old.excalidraw")),
            ("icon", text("pen")),
            ("owner_note_id", text("n-1")),
        ],
    );
    seed(
        &conn,
        "canvas_folders",
        &[
            ("id", text("cvf_work")),
            ("vault_id", text("vault-1")),
            ("path", text("Work")),
            ("clock", text(CLOCK)),
            ("synced_at", int(SYNCED)),
        ],
    );
    drop(conn);
    let path = "canvases/Work/Renamed.excalidraw";
    let file = document(&vault, path, "c-moved", DRAWN);

    let report = import(&vault);
    assert_eq!(report.checks_passed, vec![1, 2, 4, 5, 6]);
    assert_eq!(report.notices.get("canvasDocumentsMoved"), Some(&1));
    let scene = canonical_scene(DRAWN).unwrap();
    let core = core(&vault);
    assert_eq!(
        strings(
            &core,
            "SELECT payload FROM sync_items WHERE item_type = 'canvas'"
        ),
        vec![
            json!({"id": "c-moved", "vaultId": "vault-1", "title": "c-moved", "scene": scene,
                   "folder": "Work", "icon": "pen", "iconColor": null, "ownerNoteId": "n-1",
                   "clock": {"dev-A": 2}, "deletedAt": null})
            .to_string()
        ]
    );
    assert_eq!(
        strings(
            &core,
            "SELECT f.file_path || '|' || f.scene_sha256 || '|' || m.record_sha256
               FROM canvas_files f JOIN canvas_scene_marks m USING (canvas_id)"
        ),
        vec![format!("{path}|{}|{}", sha256(&file), sha256(&scene))]
    );
    drop(core);

    let service = service(&vault);
    let done = service.reconcile(NOW_MS, &|| false).unwrap();
    assert_eq!(
        (
            done.adopted,
            done.repointed,
            done.conflict_copies,
            done.missing_files
        ),
        (0, 0, 0, 0),
        "{done:?}"
    );
    let live: Vec<String> = service.list().unwrap().into_iter().map(|c| c.id).collect();
    assert_eq!(live, vec!["c-moved".to_owned()]);
    assert_eq!(outbox(&vault), Vec::<String>::new(), "nothing to push");
}

/// A read error that may pass (here a file this user may not read) fails the import instead of
/// dropping the canvas, which the first reconcile would recreate once the file reads; the next
/// start imports it.
#[cfg(unix)]
#[test]
fn a_canvas_document_that_does_not_read_now_fails_the_import_until_it_does() {
    use std::os::unix::fs::PermissionsExt;

    use memry_desktop::electron_import::ImportError;

    use super::assert_refused;

    let vault = Vault::new();
    let conn = vault.data_conn();
    canvas(&conn, "c-locked", &[]);
    drop(conn);
    let rel = "canvases/c-locked.excalidraw";
    document(&vault, rel, "c-locked", DRAWN);
    let file = vault.root.join(rel);
    fs::set_permissions(&file, fs::Permissions::from_mode(0o000)).unwrap();
    assert_refused(
        &vault,
        |e| matches!(e, ImportError::UnreadableCanvas { path, .. } if path == rel),
    );

    fs::set_permissions(&file, fs::Permissions::from_mode(0o644)).unwrap();
    let report = import(&vault);
    assert_eq!(report.checks_passed, vec![1, 2, 4, 5, 6]);
    assert_eq!(report.tables["data.db/canvases"].target_count, 1);
}

/// Electron reads a document with more than one hard link (`lib/paths.ts:254-306`), so the
/// canvas imports as Electron pushes it, id, clock, icon and owner note kept. The core's
/// reconcile refuses the file while the extra link exists, and once the link is gone it finds
/// the canvas settled instead of adopting the file as a new canvas with those fields cleared.
#[test]
fn a_hard_linked_canvas_imports_and_no_reconcile_recreates_it_once_the_link_goes() {
    let vault = Vault::new();
    let conn = vault.data_conn();
    canvas(
        &conn,
        "c-linked",
        &[("icon", text("pen")), ("owner_note_id", text("n-1"))],
    );
    drop(conn);
    let rel = "canvases/c-linked.excalidraw";
    let file = document(&vault, rel, "c-linked", DRAWN);
    let backup = vault
        .root
        .parent()
        .unwrap()
        .join("c-linked backup.excalidraw");
    fs::hard_link(vault.root.join(rel), &backup).unwrap();

    let report = import(&vault);
    assert_eq!(report.checks_passed, vec![1, 2, 4, 5, 6]);
    assert_eq!(report.dropped.get("canvasDocumentsUnreadable"), None);
    let scene = canonical_scene(DRAWN).unwrap();
    let pushed = vec![
        json!({"id": "c-linked", "vaultId": "vault-1", "title": "c-linked", "scene": scene,
               "folder": null, "icon": "pen", "iconColor": null, "ownerNoteId": "n-1",
               "clock": {"dev-A": 2}, "deletedAt": null})
        .to_string(),
    ];
    let payloads = || {
        strings(
            &core(&vault),
            "SELECT payload FROM sync_items WHERE item_type = 'canvas'",
        )
    };
    assert_eq!(payloads(), pushed);
    assert_eq!(
        strings(
            &core(&vault),
            "SELECT f.file_path || '|' || f.scene_sha256 || '|' || m.record_sha256
               FROM canvas_files f JOIN canvas_scene_marks m USING (canvas_id)"
        ),
        vec![format!("{rel}|{}|{}", sha256(&file), sha256(&scene))]
    );

    let service = service(&vault);
    let linked = service.reconcile(NOW_MS, &|| false).unwrap();
    fs::remove_file(&backup).unwrap();
    let unlinked = service.reconcile(NOW_MS, &|| false).unwrap();
    for done in [linked, unlinked] {
        assert_eq!(
            (
                done.adopted,
                done.repointed,
                done.conflict_copies,
                done.missing_files,
                done.removed
            ),
            (0, 0, 0, 0, 0),
            "{done:?}"
        );
    }
    assert_eq!(payloads(), pushed, "id, clock, icon and owner note kept");
    assert_eq!(outbox(&vault), Vec::<String>::new(), "nothing to push");
}

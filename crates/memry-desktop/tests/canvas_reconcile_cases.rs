//! The cases of Electron's `apps/desktop/src/main/canvas/reconcile.test.ts` that
//! `canvas_reconcile.rs`, `canvas_watch.rs` and `canvas_folders.rs` do not reach, on a real temp
//! vault. Missing documents are deleted at open here (the watcher's missed removals,
//! `canvas_watch.rs`), so Electron's "never tombstones" halves are not ported.
//!
//! | Test                                                               | Electron                    |
//! | ------------------------------------------------------------------ | --------------------------- |
//! | an adopted scene's cards are indexed                               | `reconcile.test.ts:261`     |
//! | every open rebuilds a canvas's arrow edges from its document       | `reconcile.test.ts:283`     |
//! | a vault with no canvases reconciles to nothing                     | `reconcile.test.ts:335`     |
//! | a canvas deleted in the app is not a missing document              | `reconcile.test.ts:357`     |
//! | a deleted canvas restored under another name is a new canvas       | `reconcile.test.ts:408`     |
//! | a folder restored from the trash brings its canvases back          | `reconcile.test.ts:463`     |
//! | an iCloud-evicted leftover keeps a deleted canvas deleted (#7327)  | `reconcile.test.ts:481`     |
//! | live folder rows get their directories back, once, at every level  | `reconcile.test.ts:581,591,614` |
//! | a deleted folder's empty tree is swept deepest first, not revived  | `reconcile.test.ts:668`     |
//! | a directory holding only deleted canvases' documents stays as is   | `reconcile.test.ts:691`     |
//! | a live empty folder is left where it is                            | `reconcile.test.ts:744`     |
//! | a canvas dragged out of a folder or between folders is followed    | `reconcile.test.ts:845,1160` |
//! | a whole folder dragged in Finder keeps its canvases                | `reconcile.test.ts:1190`    |
//! | a move beside a vanished document counts only the vanished one     | `reconcile.test.ts:1229`    |
//! | non-portable directories are adopted under their portable names    | `reconcile.test.ts:940-1003,1211` |
//! | a reserved directory is renamed and re-iconed through both names   | `reconcile.test.ts:1253,1285,1310` |

use std::fs;

use memry_desktop::canvas::reconcile::Reconciled;
use rusqlite::Connection;

use crate::canvas_reconcile::on_disk;
use crate::canvas_service::{NOW, World, refusing_trash, world, world_with};
use crate::on_warning::logged;

/// A note card `r1` on `n1`, a card `r2` on `n2`, and arrow `a1` from the first to the second.
const CONNECTED: &str = r#"{"type":"excalidraw","version":2,"elements":[{"id":"r1","type":"rectangle","customData":{"entityType":"note","entityId":"n1"}},{"id":"r2","type":"rectangle","customData":{"entityType":"note","entityId":"n2"}},{"id":"a1","type":"arrow","startBinding":{"elementId":"r1"},"endBinding":{"elementId":"r2"},"endArrowhead":"arrow"}],"appState":{},"files":{}}"#;

fn with_meta(scene: &str, id: &str) -> String {
    use memry_core::domain::canvas::file_format::{FileMeta, with_file_meta};
    with_file_meta(
        scene,
        &FileMeta {
            id: id.to_owned(),
            created_at: NOW,
            updated_at: NOW + 50,
        },
    )
}

/// Rows of an index table for one canvas, each as its columns after `canvas_id`, `|`-joined.
pub(crate) fn index_rows(w: &World, sql: &'static str, id: &str) -> Vec<String> {
    let id = id.to_owned();
    w.index
        .read_blocking(move |index| {
            let mut statement = index.prepare(sql).unwrap();
            let rows = statement
                .query_map([&id], |row| row.get::<_, String>(0))
                .unwrap()
                .map(Result::unwrap)
                .collect();
            Ok(rows)
        })
        .unwrap()
}

fn edges(w: &World, id: &str) -> Vec<String> {
    index_rows(
        w,
        "SELECT arrow_id || '|' || source_id || '|' || target_id FROM canvas_entity_edges \
         WHERE canvas_id = ?1 ORDER BY arrow_id",
        id,
    )
}

fn data_db(w: &World) -> Connection {
    Connection::open(w.vault.join(".memry").join("core").join("data.db")).unwrap()
}

fn mkdir(w: &World, rel: &str) {
    fs::create_dir_all(w.vault.join("canvases").join(rel)).unwrap();
}

fn is_dir(w: &World, rel: &str) -> bool {
    w.vault.join("canvases").join(rel).is_dir()
}

fn ids(w: &World) -> Vec<String> {
    w.canvases
        .list()
        .unwrap()
        .into_iter()
        .map(|c| c.id)
        .collect()
}

#[test]
fn an_adopted_scenes_cards_are_indexed() {
    let w = world();
    let card = r#"{"type":"excalidraw","elements":[{"id":"r1","type":"rectangle","customData":{"entityType":"note","entityId":"n1"}}]}"#;
    w.put("canvases/Linked.excalidraw", &with_meta(card, "c9"));

    assert_eq!(w.reconcile().adopted, 1);
    let refs = index_rows(
        &w,
        "SELECT entity_type || '|' || entity_id FROM canvas_entity_refs WHERE canvas_id = ?1",
        "c9",
    );
    assert_eq!(refs, ["note|n1"]);
}

#[test]
fn every_open_rebuilds_a_canvass_arrow_edges_from_its_document() {
    let w = world();
    let id = w.create("Old", None, "x").canvas.summary.id;
    assert!(edges(&w, &id).is_empty());
    w.put("canvases/Old.excalidraw", &with_meta(CONNECTED, &id));

    w.reconcile();
    assert_eq!(edges(&w, &id), ["a1|n1|n2"]);

    // An arrow removed outside the app is gone after the next open.
    w.put("canvases/Old.excalidraw", &on_disk(&id, "x"));
    w.reconcile();
    assert!(edges(&w, &id).is_empty());
}

#[test]
fn a_vault_with_no_canvases_reconciles_to_nothing() {
    let w = world();
    let (done, lines) = logged("memry_desktop::canvas::reconcile", || w.reconcile());
    assert_eq!(done, Reconciled::default());
    assert!(!lines.iter().any(|l| l.starts_with("WARN")), "{lines:?}");
}

#[test]
fn a_canvas_deleted_in_the_app_is_not_a_missing_document() {
    let w = world();
    let kept = w.create("Kept", None, "k").canvas.summary.id;
    let dropped = w.create("Dropped", None, "d").canvas.summary.id;
    assert!(w.canvases.delete(&dropped, NOW + 1).unwrap());

    let done = w.reconcile();
    assert_eq!((done.missing_files, done.removed, done.adopted), (0, 0, 0));
    assert_eq!(ids(&w), std::slice::from_ref(&kept));
    assert!(w.canvases.get(&kept).unwrap().unwrap().unreadable.is_none());
}

#[test]
fn a_deleted_canvas_restored_under_another_name_is_a_new_canvas() {
    let w = world();
    let id = w.create("Dropped", None, "d").canvas.summary.id;
    let text = w.file("canvases/Dropped.excalidraw");
    assert!(w.canvases.delete(&id, NOW + 1).unwrap());
    w.put("canvases/Dropped copy.excalidraw", &text);

    assert_eq!(w.reconcile().adopted, 1);
    assert_eq!(w.titles(), [("Dropped copy".to_owned(), None)]);
    assert_ne!(ids(&w), std::slice::from_ref(&id));
    assert!(w.canvases.get(&id).unwrap().is_none());
    let owned: i64 = data_db(&w)
        .query_row(
            "SELECT COUNT(*) FROM canvas_files WHERE canvas_id = ?1",
            [&id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(owned, 0, "the deleted canvas no longer owns a path");
}

/// A trash that answers success and leaves the document where it was.
fn keeping_trash(_: &std::path::Path) -> Result<(), String> {
    Ok(())
}

/// A trash under which iCloud evicts the document: only its `.<name>.icloud` placeholder is left.
fn evicting_trash(path: &std::path::Path) -> Result<(), String> {
    let name = path.file_name().unwrap().to_string_lossy();
    fs::rename(path, path.with_file_name(format!(".{name}.icloud"))).map_err(|e| e.to_string())
}

/// #7327: the open that sees only the placeholder keeps the deleted canvas's path, so the
/// document downloaded back later is not adopted as a new canvas.
#[test]
fn an_icloud_evicted_leftover_keeps_a_deleted_canvas_deleted() {
    let w = world_with(keeping_trash);
    let id = w.create("Dropped", None, "d").canvas.summary.id;
    assert!(w.canvases.delete(&id, NOW + 1).unwrap());
    let abs = w.vault.join("canvases/Dropped.excalidraw");
    let placeholder = w.vault.join("canvases/.Dropped.excalidraw.icloud");
    fs::rename(&abs, &placeholder).unwrap();
    w.reconcile();
    fs::rename(&placeholder, &abs).unwrap();

    assert_eq!(w.reconcile().adopted, 0);
    assert!(w.titles().is_empty());
}

/// #7327, the delete's own release: a document evicted as it is trashed still owns its path.
#[test]
fn a_canvas_evicted_as_it_is_deleted_stays_deleted() {
    let w = world_with(evicting_trash);
    let id = w.create("Dropped", None, "d").canvas.summary.id;
    assert!(w.canvases.delete(&id, NOW + 1).unwrap());
    fs::rename(
        w.vault.join("canvases/.Dropped.excalidraw.icloud"),
        w.vault.join("canvases/Dropped.excalidraw"),
    )
    .unwrap();

    assert_eq!(w.reconcile().adopted, 0);
    assert!(w.titles().is_empty());
}

#[test]
fn a_folder_restored_from_the_trash_brings_its_canvases_back() {
    let w = world();
    w.canvases.create_folder(None, "Work", NOW).unwrap();
    let plan = w.create("Plan", Some("Work"), "ink").canvas.summary.id;
    w.canvases.delete_folder("Work", NOW + 1).unwrap();
    assert!(!is_dir(&w, "Work"));
    fs::rename(w.vault.join(".trash/Work"), w.vault.join("canvases/Work")).unwrap();

    assert_eq!(w.reconcile().adopted, 1);
    assert_eq!(w.titles(), [("Plan".to_owned(), Some("Work".to_owned()))]);
    assert_ne!(ids(&w), [plan]);
    assert_eq!(w.folder_paths(), ["Work"]);
}

#[test]
fn live_folder_rows_get_their_directories_back_once_at_every_level() {
    let w = world();
    w.canvases.create_folder(None, "Work", NOW).unwrap();
    w.canvases.create_folder(Some("Work"), "Q3", NOW).unwrap();
    w.canvases.create_folder(None, "Deleted", NOW).unwrap();
    w.canvases.delete_folder("Deleted", NOW + 1).unwrap();
    fs::remove_dir_all(w.vault.join("canvases/Work")).unwrap();

    assert_eq!(w.reconcile().folders_restored, 2);
    assert!(is_dir(&w, "Work/Q3"));
    assert!(!is_dir(&w, "Deleted"), "a deleted folder gets no directory");
    assert_eq!(w.folder_paths(), ["Work", "Work/Q3"]);

    let again = w.reconcile();
    assert_eq!((again.folders_restored, again.folders_adopted), (0, 0));
}

#[test]
fn a_deleted_folders_empty_tree_is_swept_deepest_first_not_revived() {
    let w = world();
    mkdir(&w, "Work/Q3");
    assert_eq!(w.reconcile().folders_adopted, 2);
    // A peer's delete applied while the directories stayed behind.
    let db = data_db(&w);
    db.execute("UPDATE canvas_folders SET deleted_at = 123", [])
        .unwrap();
    db.execute("DELETE FROM outbox", []).unwrap();

    let done = w.reconcile();
    assert_eq!((done.folders_pruned, done.folders_adopted), (2, 0));
    assert!(!is_dir(&w, "Work"));
    assert!(w.folder_paths().is_empty());
    let queued: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM outbox WHERE item_type = 'canvas_folder'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(queued, 0, "nothing is pushed back to the peer");
}

#[test]
fn a_directory_holding_only_deleted_canvases_documents_stays_as_is() {
    let w = world_with(refusing_trash);
    w.canvases.create_folder(None, "Work", NOW).unwrap();
    w.create("Plan", Some("Work"), "ink");
    w.canvases.delete_folder("Work", NOW + 1).unwrap();
    assert!(w.vault.join("canvases/Work/Plan.excalidraw").exists());

    let done = w.reconcile();
    assert_eq!((done.folders_adopted, done.folders_pruned), (0, 0));
    assert!(w.vault.join("canvases/Work/Plan.excalidraw").exists());
    assert!(w.folder_paths().is_empty());
    assert!(w.titles().is_empty());
}

#[test]
fn a_live_empty_folder_is_left_where_it_is() {
    let w = world();
    mkdir(&w, "Work");
    assert_eq!(w.reconcile().folders_adopted, 1);
    assert_eq!(w.reconcile(), Reconciled::default());
    assert_eq!(w.folder_paths(), ["Work"]);
    assert!(is_dir(&w, "Work"));
}

#[test]
fn a_canvas_dragged_out_of_a_folder_or_between_folders_is_followed() {
    let w = world();
    w.canvases.create_folder(None, "Work", NOW).unwrap();
    let id = w.create("Plan", Some("Work"), "ink").canvas.summary.id;
    let from = w.vault.join("canvases/Work/Plan.excalidraw");

    mkdir(&w, "Personal/Q3");
    fs::rename(&from, w.vault.join("canvases/Personal/Q3/Plan.excalidraw")).unwrap();
    let done = w.reconcile();
    assert_eq!(
        (done.missing_files, done.adopted, done.repointed),
        (0, 0, 1)
    );
    assert_eq!(
        w.placements(),
        [(
            "canvases/Personal/Q3/Plan.excalidraw".to_owned(),
            id.clone(),
            Some("Personal/Q3".to_owned())
        )]
    );

    fs::rename(
        w.vault.join("canvases/Personal/Q3/Plan.excalidraw"),
        w.vault.join("canvases/Plan.excalidraw"),
    )
    .unwrap();
    assert_eq!(w.reconcile().repointed, 1);
    assert_eq!(
        w.placements(),
        [("canvases/Plan.excalidraw".to_owned(), id, None)]
    );
}

#[test]
fn a_whole_folder_dragged_in_finder_keeps_its_canvases() {
    let w = world();
    w.canvases.create_folder(None, "Work", NOW).unwrap();
    let mut before: Vec<String> = ["A", "B", "C"]
        .iter()
        .map(|title| w.create(title, Some("Work"), title).canvas.summary.id)
        .collect();
    fs::rename(
        w.vault.join("canvases/Work"),
        w.vault.join("canvases/Archive"),
    )
    .unwrap();

    let done = w.reconcile();
    assert_eq!((done.missing_files, done.adopted, done.removed), (0, 0, 0));
    let placed = w.placements();
    assert!(
        placed.iter().all(|(rel, _, folder)| {
            rel.starts_with("canvases/Archive/") && folder.as_deref() == Some("Archive")
        }),
        "{placed:?}"
    );
    let mut after: Vec<String> = placed.into_iter().map(|(_, id, _)| id).collect();
    before.sort();
    after.sort();
    assert_eq!(after, before);
}

#[test]
fn a_move_beside_a_vanished_document_counts_only_the_vanished_one() {
    let w = world();
    w.canvases.create_folder(None, "Work", NOW).unwrap();
    let moved = w.create("Moved", None, "m").canvas.summary.id;
    let gone = w.create("Gone", None, "g").canvas.summary.id;
    fs::rename(
        w.vault.join("canvases/Moved.excalidraw"),
        w.vault.join("canvases/Work/Moved.excalidraw"),
    )
    .unwrap();
    fs::remove_file(w.vault.join("canvases/Gone.excalidraw")).unwrap();

    let done = w.reconcile();
    assert_eq!((done.missing_files, done.removed), (1, 1));
    assert_eq!(ids(&w), std::slice::from_ref(&moved));
    assert!(w.canvases.get(&gone).unwrap().is_none());
    assert!(
        w.canvases
            .get(&moved)
            .unwrap()
            .unwrap()
            .unreadable
            .is_none()
    );
}

/// Windows makes a reserved or trailing-space name only through the verbatim form.
#[cfg(not(windows))]
#[test]
fn non_portable_directories_are_adopted_under_their_portable_names() {
    let w = world();
    mkdir(&w, "CON/Q3");
    mkdir(&w, "Trail ");
    mkdir(&w, " ");
    mkdir(&w, "Work");
    mkdir(&w, "Work ");
    w.put("canvases/Work/Kept.excalidraw", &on_disk("kept", "k"));
    w.put("canvases/Trail /Plan.excalidraw", &on_disk("in-trail", "a"));

    let done = w.reconcile();
    assert_eq!(done.missing_files, 0);
    assert_eq!(
        w.folder_paths(),
        ["CON canvas", "CON canvas/Q3", "Trail", "Work", "Work 2"]
    );
    assert!(!is_dir(&w, "CON") || is_dir(&w, "CON canvas"));
    assert!(w.vault.join("canvases/Work/Kept.excalidraw").exists());
    assert!(
        w.placements().contains(&(
            "canvases/Trail/Plan.excalidraw".to_owned(),
            "in-trail".to_owned(),
            Some("Trail".to_owned())
        )),
        "{:?}",
        w.placements()
    );
    let icon = w
        .canvases
        .set_folder_icon("Trail", Some("folder"), NOW + 1)
        .unwrap()
        .unwrap();
    assert_eq!(icon.icon.as_deref(), Some("folder"));

    let again = w.reconcile();
    assert_eq!((again.folders_adopted, again.missing_files), (0, 0));
    assert_eq!(
        w.folder_paths(),
        ["CON canvas", "CON canvas/Q3", "Trail", "Work", "Work 2"]
    );
}

#[cfg(not(windows))]
#[test]
fn a_reserved_directory_is_renamed_and_reiconed_through_both_names() {
    let w = world();
    w.put("canvases/CON/Plan.excalidraw", &on_disk("in-con", "a"));
    mkdir(&w, "CON/Work ");
    w.reconcile();
    assert_eq!(
        w.folder_paths(),
        ["CON canvas", "CON canvas/Work"],
        "every level is addressable"
    );

    let iconed = w.canvases.set_folder_icon("CON", Some("box"), NOW + 1);
    assert_eq!(iconed.unwrap().unwrap().icon.as_deref(), Some("box"));
    let nested = w
        .canvases
        .set_folder_icon("CON/Work ", Some("pkg"), NOW + 1);
    assert_eq!(nested.unwrap().unwrap().icon.as_deref(), Some("pkg"));

    let renamed = w
        .canvases
        .rename_folder("CON", "Archive", NOW + 2)
        .unwrap()
        .unwrap();
    assert_eq!(renamed.path, "Archive");
    assert_eq!(renamed.icon.as_deref(), Some("box"));
    assert_eq!(
        w.placements(),
        [(
            "canvases/Archive/Plan.excalidraw".to_owned(),
            "in-con".to_owned(),
            Some("Archive".to_owned())
        )]
    );
    let done = w.reconcile();
    assert_eq!(
        (done.missing_files, done.adopted, done.folders_adopted),
        (0, 0, 0)
    );
    assert_eq!(w.folder_paths(), ["Archive", "Archive/Work"]);
}

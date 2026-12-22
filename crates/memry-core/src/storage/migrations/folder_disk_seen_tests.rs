use super::*;
use crate::api::vault::Vault;
use crate::domain::{folder_disk_seen, folders};
use crate::storage::{Db, OpenOptions};

fn failed(err: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: err.to_string(),
    }
}

fn exec(db: &Db, sql: &'static str) {
    db.call_blocking(move |conn| conn.execute_batch(sql).map_err(failed))
        .expect(sql);
}

#[test]
fn folder_disk_seen_migration_applies_to_v58_keeps_rows_and_is_idempotent() {
    let db = Db::open_in_memory().expect("open");
    let at = DATA_MIGRATIONS
        .iter()
        .position(|m| m.name == "folder_disk_seen")
        .expect("migration 0059");
    assert_eq!(DATA_MIGRATIONS[at].version, 59);
    db.call_blocking(|conn| run(conn, &DATA_MIGRATIONS[..at]))
        .expect("v58 database");
    exec(
        &db,
        "INSERT INTO meta (key, value) VALUES ('device.id', 'dev-1');
         INSERT INTO note_previews (note_id, runs) VALUES ('n1', '[]');",
    );

    let version = db
        .call_blocking(|conn| run(conn, DATA_MIGRATIONS))
        .expect("step forward");
    assert_eq!(version, latest_version(DATA_MIGRATIONS));

    db.call_blocking(|conn| folder_disk_seen::mark_seen(conn, &["Work/Plans".into()]))
        .expect("mark seen");
    exec(&db, DATA_MIGRATIONS[at].sql);

    let seen = db
        .read_blocking(folder_disk_seen::list_seen)
        .expect("list seen");
    assert_eq!(seen, ["Work", "Work/Plans"]);

    let kept: (String, String) = db
        .read_blocking(|conn| {
            let device = conn
                .query_row("SELECT value FROM meta WHERE key = 'device.id'", [], |r| {
                    r.get(0)
                })
                .map_err(failed)?;
            let preview = conn
                .query_row(
                    "SELECT runs FROM note_previews WHERE note_id = 'n1'",
                    [],
                    |r| r.get(0),
                )
                .map_err(failed)?;
            Ok((device, preview))
        })
        .expect("kept rows");
    assert_eq!(kept, ("dev-1".into(), "[]".into()));
}

#[test]
fn mark_unmark_and_rekey_handle_ancestors_wildcards_and_unseen_paths() {
    let db = Db::open_in_memory().expect("open");
    db.call_blocking(|conn| run(conn, DATA_MIGRATIONS)).unwrap();

    db.call_blocking(|conn| {
        folder_disk_seen::mark_seen(
            conn,
            &[
                "".into(),
                "A/B/C".into(),
                "100%/Sub".into(),
                "1000/Sub".into(),
                "a_b/Sub".into(),
                "axb/Sub".into(),
            ],
        )
    })
    .unwrap();
    assert_eq!(
        db.read_blocking(folder_disk_seen::list_seen).unwrap(),
        [
            "100%", "100%/Sub", "1000", "1000/Sub", "A", "A/B", "A/B/C", "a_b", "a_b/Sub", "axb",
            "axb/Sub",
        ]
    );

    db.call_blocking(|conn| {
        folder_disk_seen::unmark_tree(conn, "100%")?;
        folder_disk_seen::unmark_tree(conn, "a_b")
    })
    .unwrap();
    assert_eq!(
        db.read_blocking(folder_disk_seen::list_seen).unwrap(),
        ["1000", "1000/Sub", "A", "A/B", "A/B/C", "axb", "axb/Sub"]
    );

    db.call_blocking(|conn| folder_disk_seen::rekey_tree(conn, "NeverSeen", "NowHere"))
        .unwrap();
    assert!(
        !db.read_blocking(folder_disk_seen::list_seen)
            .unwrap()
            .iter()
            .any(|p| p == "NowHere")
    );

    db.call_blocking(|conn| folder_disk_seen::rekey_tree(conn, "A/B", "Archive/2026/B"))
        .unwrap();
    assert_eq!(
        db.read_blocking(folder_disk_seen::list_seen).unwrap(),
        [
            "1000",
            "1000/Sub",
            "A",
            "Archive",
            "Archive/2026",
            "Archive/2026/B",
            "Archive/2026/B/C",
            "axb",
            "axb/Sub",
        ]
    );
}

#[test]
fn core_folder_mutations_keep_disk_receipts_atomic() {
    let dir = tempfile::Builder::new()
        .prefix("folder-disk-seen-")
        .tempdir()
        .unwrap();
    let vault = Vault::open_with(
        dir.path().to_string_lossy().into_owned(),
        OpenOptions::default(),
    )
    .unwrap();
    let files = vault.note_files();
    files
        .mark_folders_on_disk(&["Work/Sub".into(), "Keep".into()])
        .unwrap();
    assert_eq!(
        files.list_folders_on_disk().unwrap(),
        ["Keep", "Work", "Work/Sub"]
    );

    vault
        .db_handle()
        .call_blocking(|conn| {
            folders::create(conn, "Work", None, "dev-1", 1)?.acknowledge();
            folders::create(conn, "Work/Sub", None, "dev-1", 2)?.acknowledge();
            folders::create(conn, "Keep", None, "dev-1", 3)?.acknowledge();
            folders::move_to(conn, "Work", Some("Archive"), "dev-1", 4)?;
            Ok(())
        })
        .unwrap();
    assert_eq!(
        files.list_folders_on_disk().unwrap(),
        ["Archive", "Archive/Work", "Archive/Work/Sub", "Keep"]
    );

    vault
        .db_handle()
        .call_blocking(|conn| {
            folders::delete_tree(conn, "Archive/Work", "dev-1", 5)?;
            folders::delete(conn, "Keep", "dev-1", 6)?;
            Ok(())
        })
        .unwrap();
    assert_eq!(files.list_folders_on_disk().unwrap(), ["Archive"]);

    files.unmark_folder_tree_on_disk("Archive").unwrap();
    assert_eq!(files.list_folders_on_disk().unwrap(), Vec::<String>::new());
}

#[cfg(feature = "markdown")]
#[test]
fn rekey_subtree_updates_disk_receipts_atomically() {
    let db = Db::open_in_memory().expect("open");
    db.call_blocking(|conn| run(conn, DATA_MIGRATIONS)).unwrap();
    db.call_blocking(|conn| {
        folders::create(conn, "Old", None, "dev-1", 1)?.acknowledge();
        folders::create(conn, "Old/Child", None, "dev-1", 2)?.acknowledge();
        folder_disk_seen::mark_seen(conn, &["Old/Child".into()])?;
        let tx = crate::storage::nested_tx::begin(conn).map_err(failed)?;
        folders::rekey_subtree(&tx, "Old", "Parent/New", "dev-1", 3)?;
        tx.commit().map_err(failed)
    })
    .unwrap();
    assert_eq!(
        db.read_blocking(folder_disk_seen::list_seen).unwrap(),
        ["Parent", "Parent/New", "Parent/New/Child"]
    );
}

#[test]
fn delete_seen_unless_held_refuses_subtree_with_unseen_child() {
    let db = Db::open_in_memory().expect("open");
    db.call_blocking(|conn| run(conn, DATA_MIGRATIONS)).unwrap();
    db.call_blocking(|conn| {
        folders::create(conn, "Work", None, "dev-1", 1)?.acknowledge();
        folders::create(conn, "Work/Remote", None, "peer-1", 2)?.acknowledge();
        folders::create(conn, "Work/Old", None, "dev-1", 3)?.acknowledge();
        folder_disk_seen::mark_seen(conn, &["Work/Old".into()])?;
        Ok(())
    })
    .unwrap();

    let blocked = db
        .call_blocking(|conn| folders::delete_seen_unless_held(conn, "Work", "dev-1", 4))
        .unwrap();
    assert!(blocked.is_none());

    let sibling = db
        .call_blocking(|conn| folders::delete_seen_unless_held(conn, "Work/Old", "dev-1", 5))
        .unwrap();
    assert_eq!(
        sibling.map(|r| r.folders),
        Some(vec!["Work/Old".to_owned()])
    );

    db.call_blocking(|conn| folder_disk_seen::unmark_paths(conn, &["Work".into()]))
        .unwrap();
    assert_eq!(
        db.read_blocking(folder_disk_seen::list_seen).unwrap(),
        Vec::<String>::new()
    );
}

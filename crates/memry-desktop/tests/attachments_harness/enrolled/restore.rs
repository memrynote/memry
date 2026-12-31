use super::*;
use memry_core::storage::OpenOptions;

pub(super) fn restart(root: &Path) -> Server {
    let file = root.join("data/instance.json");
    let mut state: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    state["identity"]["generation"] = Value::String(uuid::Uuid::new_v4().to_string());
    fs::write(&file, serde_json::to_vec(&state).unwrap()).unwrap();
    Server::launch_with(SCRIPT, &[root.to_str().unwrap(), "0"])
}

pub(super) fn copy_volume(from: &Path, to: &Path) {
    fs::create_dir(to).unwrap();
    fs::set_permissions(to, fs::metadata(from).unwrap().permissions()).unwrap();
    for entry in fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        let dest = to.join(entry.file_name());
        if entry.file_type().unwrap().is_dir() {
            copy_volume(&entry.path(), &dest);
        } else {
            fs::copy(entry.path(), dest).unwrap();
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn restored_private_server_pulls_below_an_old_cursor_before_it_writes() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().to_str().unwrap();
    let mut server = Server::launch_with(SCRIPT, &[path, "0"]);
    let wire = Wire::new(&server);
    let phrase = generate_recovery_phrase();
    let (connection, auth, _) = enroll(&mut server, wire.clone(), root.path(), &phrase, true).await;
    let local = root.path().join("local");
    let vault = create(&local, &auth);
    attach(&vault, &auth).await.unwrap();
    let other = create(&root.path().join("author"), &auth);
    attach(&other, &auth).await.unwrap();
    note(&other, &auth, "remote");
    assert!(other.sync(auth.clone()).sync_now().await.unwrap().pushed > 0);
    // This folder saw a later version of the same record than the restored server has.
    seed(
        &other,
        "UPDATE sync_items SET server_cursor=900 WHERE item_id='remote'",
    );
    note(&vault, &auth, "offline");
    let pending = vault.sync(auth.clone()).pending_changes().unwrap();
    assert!(pending > 0);
    seed(
        &vault,
        "INSERT OR REPLACE INTO sync_cursors(scope,cursor,updated_at) VALUES('record','90',1);
        INSERT OR REPLACE INTO meta(key,value) VALUES('first_sync.completed','1');",
    );
    connection.disconnect().await.unwrap();
    drop((vault, other));
    server.crash();
    // A new activation of this synthetic volume, not a test of the backup command (#8594).
    let mut server = restart(root.path());
    let wire = Wire::new(&server);
    let (_connection, fresh, _) =
        enroll(&mut server, wire.clone(), root.path(), &phrase, false).await;
    let divergent = open(&root.path().join("author"));
    let error = divergent
        .reconcile_restored_server(fresh.clone())
        .await
        .unwrap_err();
    assert!(error.to_string().contains("history is incomplete"));
    assert!(divergent.sync(fresh.clone()).sync_now().await.is_err());
    let vault = open(&local);
    assert_eq!(
        vault.sync_eligibility(fresh.clone()).unwrap(),
        VaultEligibility::ReconciliationRequired
    );
    let sync = vault.sync(fresh.clone());
    wire.clear();
    assert!(sync.sync_now().await.is_err());
    assert!(attach(&vault, &fresh).await.is_err());
    assert!(wire.sent().is_empty());
    wire.cut(|request| request.url.contains("/sync/manifest?"));
    assert!(
        vault
            .reconcile_restored_server(fresh.clone())
            .await
            .is_err()
    );
    assert_eq!(sync.pending_changes().unwrap(), pending);
    drop((vault, sync));
    wire.cut(|_| false);
    let vault = open(&local);
    let sync = vault.sync(fresh.clone());
    assert!(sync.sync_now().await.is_err());
    vault
        .reconcile_restored_server(fresh.clone())
        .await
        .unwrap();
    assert_eq!(
        vault.sync_eligibility(fresh).unwrap(),
        VaultEligibility::Current
    );
    assert!(
        !wire
            .sent()
            .iter()
            .any(|request| request.path == "/sync/push")
    );
    let notes: i64 = vault
        .db_handle()
        .call_blocking(|conn| {
            Ok(conn
                .query_row(
                    "SELECT count(*) FROM notes WHERE id IN ('remote','offline')",
                    [],
                    |row| row.get(0),
                )
                .unwrap())
        })
        .unwrap();
    assert_eq!(notes, 2);
    assert!(sync.sync_now().await.unwrap().pushed > 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn another_activation_restarts_an_interrupted_restore() {
    let root = tempfile::tempdir().unwrap();
    let mut server = Server::launch_with(SCRIPT, &[root.path().to_str().unwrap(), "0"]);
    let wire = Wire::new(&server);
    let phrase = generate_recovery_phrase();
    let (connection, auth, _) = enroll(&mut server, wire, root.path(), &phrase, true).await;
    let path = root.path().join("vault");
    let vault = create(&path, &auth);
    attach(&vault, &auth).await.unwrap();
    note(&vault, &auth, "existing");
    assert!(vault.sync(auth.clone()).sync_now().await.unwrap().pushed > 0);
    note(&vault, &auth, "offline");
    drop(vault);
    connection.disconnect().await.unwrap();
    server.crash();
    for cut in [true, false] {
        let mut server = restart(root.path());
        let wire = Wire::new(&server);
        let (_connection, auth, _) =
            enroll(&mut server, wire.clone(), root.path(), &phrase, false).await;
        let vault = open(&path);
        wire.clear();
        wire.cut(move |r| cut && r.url.contains("/sync/manifest?"));
        let result = vault.reconcile_restored_server(auth.clone()).await;
        assert!(!wire.sent().iter().any(|r| r.path == "/sync/push"));
        assert_eq!(vault.sync(auth.clone()).pending_changes().unwrap(), 2);
        if cut {
            assert!(result.is_err());
            assert!(vault.sync(auth).sync_now().await.is_err());
        } else {
            result.unwrap();
            assert!(vault.sync(auth).sync_now().await.unwrap().pushed > 0);
        }
        server.crash();
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn restoration_uses_the_server_id_after_a_desktop_reopen() {
    let root = tempfile::tempdir().unwrap();
    let mut server = Server::launch_with(SCRIPT, &[root.path().to_str().unwrap(), "0"]);
    let wire = Wire::new(&server);
    let phrase = generate_recovery_phrase();
    let (connection, auth, _) = enroll(&mut server, wire, root.path(), &phrase, true).await;
    let path = root.path().join("vault");
    let vault = create(&path, &auth);
    attach(&vault, &auth).await.unwrap();
    note(&vault, &auth, "offline");
    drop(vault);
    connection.disconnect().await.unwrap();
    server.crash();
    let mut server = restart(root.path());
    let wire = Wire::new(&server);
    let (_connection, auth, _) =
        enroll(&mut server, wire.clone(), root.path(), &phrase, false).await;
    let vault =
        Vault::open_with(path.to_string_lossy().into_owned(), OpenOptions::default()).unwrap();
    assert_ne!(vault.id(), VAULT_ID);
    assert_eq!(
        vault.sync_eligibility(auth.clone()).unwrap(),
        VaultEligibility::ReconciliationRequired
    );
    wire.clear();
    vault.reconcile_restored_server(auth.clone()).await.unwrap();
    assert!(!wire.sent().iter().any(|r| r.path == "/sync/push"));
    assert!(vault.sync(auth).sync_now().await.unwrap().pushed > 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn coherent_restore_finishes_across_discovery_windows_before_pushing() {
    let root = tempfile::tempdir().unwrap();
    let mut server = Server::launch_with(SCRIPT, &[root.path().to_str().unwrap(), "0"]);
    let wire = Wire::new(&server);
    let phrase = generate_recovery_phrase();
    let (connection, auth, _) = enroll(&mut server, wire, root.path(), &phrase, true).await;
    let path = root.path().join("author");
    let vault = create(&path, &auth);
    attach(&vault, &auth).await.unwrap();
    let sync = vault.sync(auth.clone());
    for n in 0..35 {
        note(&vault, &auth, &format!("known-{n}"));
    }
    assert_eq!(sync.sync_now().await.unwrap().pushed, 70);
    assert_eq!(sync.pending_changes().unwrap(), 0);
    note(&vault, &auth, "offline");
    assert_eq!(sync.pending_changes().unwrap(), 2);
    drop((sync, vault));
    connection.disconnect().await.unwrap();
    server.crash();

    let mut server = restart(root.path());
    let mut wire = Wire::new(&server);
    Arc::get_mut(&mut wire).unwrap().discovery_limited = Some(AtomicBool::new(false));
    let (_connection, auth, _) =
        enroll(&mut server, wire.clone(), root.path(), &phrase, false).await;
    let vault = open(&path);
    assert_eq!(
        vault.sync_eligibility(auth.clone()).unwrap(),
        VaultEligibility::ReconciliationRequired
    );
    let sync = vault.sync(auth.clone());
    wire.clear();
    assert!(sync.sync_now().await.is_err());
    let result = vault.reconcile_restored_server(auth.clone()).await;
    assert_eq!(sync.pending_changes().unwrap(), 2);
    assert!(wire.sent().iter().all(|r| r.method == "GET"
        || matches!(
            r.path.as_str(),
            "/sync/pull" | "/sync/crdt/updates/batch" | "/sync/crdt/snapshots/batch"
        )));
    assert!(
        wire.discovery_limited
            .as_ref()
            .unwrap()
            .load(Ordering::SeqCst)
    );
    result.unwrap();
    drop((sync, vault));
    let vault = open(&path);
    assert_eq!(
        vault.sync_eligibility(auth.clone()).unwrap(),
        VaultEligibility::Current
    );
    let sync = vault.sync(auth);
    assert_eq!(sync.pending_changes().unwrap(), 2);
    assert_eq!(sync.sync_now().await.unwrap().pushed, 2);
    assert_eq!(sync.pending_changes().unwrap(), 0);

    let (_peer, peer, _) = enroll(&mut server, wire, root.path(), &phrase, false).await;
    let reader = create(&root.path().join("reader"), &peer);
    attach(&reader, &peer).await.unwrap();
    let sync = reader.sync(peer);
    sync.first_sync(None).await.unwrap();
    // The fixture's epoch-dated notes are outside the recent-body window.
    assert_eq!(sync.drain_bodies(None).await.unwrap().remaining, 0);
    for id in (0..35)
        .map(|n| format!("known-{n}"))
        .chain(["offline".to_owned()])
    {
        let note = reader.notes().read(id.clone()).unwrap().unwrap();
        assert_eq!(note.summary.title, id);
        assert_eq!(note.body.text, "Offline", "{id}");
    }
}

enum Change {
    Rename,
    Append,
    Delete,
}

async fn restore_before_acknowledged(change: Change) {
    let root = tempfile::tempdir().unwrap();
    let saved = tempfile::tempdir().unwrap();
    let path = root.path().join("author");
    let start = || Server::launch_with(SCRIPT, &[root.path().to_str().unwrap(), "0"]);
    let mut server = start();
    let wire = Wire::new(&server);
    let phrase = generate_recovery_phrase();
    let (_connection, auth, _) = sign_in(&mut server, wire, root.path(), &phrase, true).await;
    let vault = create(&path, &auth);
    attach(&vault, &auth).await.unwrap();
    note(&vault, &auth, "known");
    assert!(vault.sync(auth.clone()).sync_now().await.unwrap().pushed > 0);
    server.crash();
    copy_volume(&root.path().join("data"), &saved.path().join("data"));
    let mut server = start();
    let wire = Wire::new(&server);
    let (_connection, auth, _) =
        sign_in(&mut server, wire.clone(), root.path(), &phrase, false).await;
    let device = auth.local_device_id().unwrap();
    vault
        .db_handle()
        .call_blocking(|c| {
            match change {
                Change::Rename => {
                    notes::rename(c, "known", "Renamed", &device, 5)?;
                }
                Change::Append => {
                    assert!(body_write::append_markdown(c, "known", "Later", &device, 5).unwrap());
                }
                Change::Delete => {
                    notes::delete(c, "known", &device, 5)?;
                }
            }
            Ok(())
        })
        .unwrap();
    let sync = vault.sync(auth.clone());
    sync.sync_now().await.unwrap();
    assert_eq!(sync.pending_changes().unwrap(), 0);
    let reader = create(&root.path().join("reader"), &auth);
    attach(&reader, &auth).await.unwrap();
    reader.sync(auth.clone()).sync_now().await.unwrap();
    reader
        .db_handle()
        .call_blocking(|c| {
            match change {
                Change::Rename => assert_eq!(
                    c.query_row("SELECT title FROM notes WHERE id='known'", [], |r| r
                        .get::<_, String>(0))
                        .unwrap(),
                    "Renamed"
                ),
                Change::Append => assert_eq!(
                    c.query_row(
                        "SELECT cursor FROM sync_cursors WHERE scope='crdt:known'",
                        [],
                        |r| r.get::<_, String>(0)
                    )
                    .unwrap(),
                    "2"
                ),
                Change::Delete => assert_eq!(
                    c.query_row("SELECT count(*) FROM notes WHERE id='known'", [], |r| r
                        .get::<_, i64>(0))
                        .unwrap(),
                    0
                ),
            }
            Ok(())
        })
        .unwrap();
    // Later offline edits must not hide a lost acknowledgement of this same document.
    vault
        .db_handle()
        .call_blocking(|c| {
            match change {
                Change::Rename => {
                    notes::rename(c, "known", "Local edit", &device, 6)?;
                }
                Change::Append => {
                    assert!(
                        body_write::append_markdown(c, "known", "Pending", &device, 6).unwrap()
                    );
                }
                Change::Delete => {}
            }
            Ok(())
        })
        .unwrap();
    note(&vault, &auth, "offline");
    let pending = sync.pending_changes().unwrap();
    assert!(pending > 0);
    drop((vault, sync, reader));
    server.crash();
    let mut server = restart(saved.path());
    let wire = Wire::new(&server);
    let (_connection, fresh, _) =
        sign_in(&mut server, wire.clone(), saved.path(), &phrase, false).await;
    wire.clear();
    let result = open(&path).reconcile_restored_server(fresh.clone()).await;
    let vault = open(&path);
    let state = vault.sync_eligibility(fresh.clone()).unwrap();
    let sync = vault.sync(fresh);
    let pass = sync.sync_now().await;
    assert!(
        matches!(result,Err(ref e) if e.to_string().contains("history is incomplete")),
        "{result:?}, {state:?}, {pass:?}"
    );
    assert_eq!(state, VaultEligibility::ReconciliationRequired);
    assert!(pass.is_err());
    assert_eq!(sync.pending_changes().unwrap(), pending);
    assert!(!wire.sent().iter().any(|r| r.path == "/sync/push"));
    drop((sync, vault));
    server.crash();

    // The complete volume contains this exact accepted change. It must recover.
    let mut complete = restart(root.path());
    let wire = Wire::new(&complete);
    let (_connection, auth, _) =
        sign_in(&mut complete, wire.clone(), root.path(), &phrase, false).await;
    let vault = open(&path);
    wire.clear();
    vault.reconcile_restored_server(auth.clone()).await.unwrap();
    assert!(!wire.sent().iter().any(|r| r.path == "/sync/push"));
    let sync = vault.sync(auth);
    assert_eq!(sync.pending_changes().unwrap(), pending);
    assert!(sync.sync_now().await.unwrap().pushed > 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn an_acknowledged_rename_missing_from_the_restore_holds_writes() {
    restore_before_acknowledged(Change::Rename).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_acknowledged_body_append_missing_from_the_restore_holds_writes() {
    restore_before_acknowledged(Change::Append).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_acknowledged_delete_missing_from_the_restore_holds_writes() {
    restore_before_acknowledged(Change::Delete).await;
}

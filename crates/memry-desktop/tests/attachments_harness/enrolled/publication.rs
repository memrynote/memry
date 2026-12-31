use super::restore::{copy_volume, restart};
use super::*;
use crate::content;
use memry_core::domain::attachment_uploads;

fn references(vault: &Vault) -> Vec<String> {
    vault
        .db_handle()
        .call_blocking(|c| notes::read_attachment_references(c, "note"))
        .unwrap()
}

async fn read_on_peer(
    server: &mut Server,
    root: &Path,
    phrase: &str,
    id: &str,
    expected: &[String],
) -> Vec<u8> {
    let wire = Wire::new(server);
    let (_connection, auth, _) = sign_in(server, wire, root, phrase, false).await;
    let path = root.join("reader");
    let peer = create(&path, &auth);
    attach(&peer, &auth).await.unwrap();
    let sync = peer.sync(auth);
    sync.sync_now().await.unwrap();
    assert_eq!(references(&peer), expected);
    let download = sync
        .fetch_attachment(id.into(), Reachable::Wifi)
        .await
        .unwrap();
    fs::read(path.join("images").join(download.local_path.unwrap())).unwrap()
}

fn assert_held(path: &Path, auth: &Arc<AuthSession>, id: &str, bytes: &[u8]) -> Vault {
    let vault = open(path);
    assert_eq!(
        vault.sync_eligibility(auth.clone()).unwrap(),
        VaultEligibility::ReconciliationRequired
    );
    assert_eq!(vault.sync(auth.clone()).pending_changes().unwrap(), 1);
    assert_eq!(references(&vault), [id]);
    assert_eq!(fs::read(path.join("images").join(id)).unwrap(), bytes);
    vault
}

// #8587: the upload is acknowledged before the push that names it.
#[tokio::test(flavor = "multi_thread")]
async fn restore_requires_the_publication_before_pushing_a_queued_reference() {
    let root = tempfile::tempdir().unwrap();
    let old = tempfile::tempdir().unwrap();
    let complete = tempfile::tempdir().unwrap();
    let path = root.path().join("author");
    let home = root.path().to_str().unwrap();
    let mut server = Server::launch_with(SCRIPT, &[home, "0"]);
    let wire = Wire::new(&server);
    let phrase = generate_recovery_phrase();
    let (_connection, auth, _) = sign_in(&mut server, wire, root.path(), &phrase, true).await;
    let author = create(&path, &auth);
    attach(&author, &auth).await.unwrap();
    note(&author, &auth, "note");
    let sync = author.sync(auth);
    assert!(sync.sync_now().await.unwrap().pushed > 0);
    assert_eq!(sync.pending_changes().unwrap(), 0);
    server.crash();
    copy_volume(&root.path().join("data"), &old.path().join("data"));
    let mut server = Server::launch_with(SCRIPT, &[home, server.url.rsplit_once(':').unwrap().1]);
    let bytes = content(6151, 8587);
    let id = sync
        .upload_attachment(
            "note".into(),
            NAME.into(),
            "application/octet-stream".into(),
            bytes.clone(),
        )
        .await
        .unwrap();
    let expected = std::slice::from_ref(&id);
    assert_eq!(references(&author), expected);
    assert_eq!(sync.pending_changes().unwrap(), 1);
    assert!(
        author
            .db_handle()
            .call_blocking(|c| attachment_uploads::pending_ids(c))
            .unwrap()
            .is_empty()
    );
    drop((author, sync));
    server.crash();
    copy_volume(&root.path().join("data"), &complete.path().join("data"));
    let mut server = Server::launch_with(SCRIPT, &[home, "0"]);
    assert_eq!(
        read_on_peer(&mut server, root.path(), &phrase, &id, &[]).await,
        bytes
    );
    server.crash();

    let mut server = restart(old.path());
    let wire = Wire::new(&server);
    let (_connection, auth, _) =
        sign_in(&mut server, wire.clone(), old.path(), &phrase, false).await;
    wire.clear();
    wire.cut(|r| r.url.contains("/sync/attachments/"));
    let vault = assert_held(&path, &auth, &id, &bytes);
    assert!(vault.reconcile_restored_server(auth.clone()).await.is_err());
    drop(vault);
    wire.cut(|_| false);
    let vault = assert_held(&path, &auth, &id, &bytes);
    let error = vault
        .reconcile_restored_server(auth.clone())
        .await
        .unwrap_err();
    assert!(error.to_string().contains("history is incomplete"));
    drop(vault);
    let vault = assert_held(&path, &auth, &id, &bytes);
    assert!(vault.sync(auth).sync_now().await.is_err());
    assert!(
        !wire
            .sent()
            .iter()
            .any(|r| r.path == "/sync/push" || r.path.contains("/upload/"))
    );
    drop(vault);
    server.crash();

    let mut server = restart(complete.path());
    let wire = Wire::new(&server);
    let (_connection, auth, _) =
        sign_in(&mut server, wire.clone(), complete.path(), &phrase, false).await;
    wire.clear();
    let vault = assert_held(&path, &auth, &id, &bytes);
    vault.reconcile_restored_server(auth.clone()).await.unwrap();
    drop(vault);
    let vault = open(&path);
    assert_eq!(
        vault.sync_eligibility(auth.clone()).unwrap(),
        VaultEligibility::Current
    );
    let sync = vault.sync(auth);
    assert_eq!(sync.pending_changes().unwrap(), 1);
    assert!(!wire.sent().iter().any(|r| r.path == "/sync/push"));
    assert_eq!(sync.sync_now().await.unwrap().pushed, 1);
    assert_eq!(sync.pending_changes().unwrap(), 0);
    assert!(!wire.sent().iter().any(|r| r.path.contains("/upload/")));
    assert_eq!(
        read_on_peer(&mut server, complete.path(), &phrase, &id, expected).await,
        bytes
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn an_unpublished_local_attachment_retries_after_restore() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("author");
    let mut server = Server::launch_with(SCRIPT, &[root.path().to_str().unwrap(), "0"]);
    let wire = Wire::new(&server);
    let phrase = generate_recovery_phrase();
    let (_connection, auth, _) =
        sign_in(&mut server, wire.clone(), root.path(), &phrase, true).await;
    let author = create(&path, &auth);
    attach(&author, &auth).await.unwrap();
    note(&author, &auth, "note");
    let sync = author.sync(auth);
    sync.sync_now().await.unwrap();
    wire.cut(|r| r.url.ends_with("/upload/initiate"));
    let bytes = content(4117, 8587);
    let id = sync
        .upload_attachment(
            "note".into(),
            NAME.into(),
            "application/octet-stream".into(),
            bytes.clone(),
        )
        .await
        .unwrap();
    assert!(references(&author).is_empty());
    assert_eq!(sync.pending_changes().unwrap(), 0);
    drop((author, sync));
    server.crash();

    let mut server = restart(root.path());
    let wire = Wire::new(&server);
    let (_connection, auth, _) =
        sign_in(&mut server, wire.clone(), root.path(), &phrase, false).await;
    let vault = open(&path);
    wire.clear();
    vault.reconcile_restored_server(auth.clone()).await.unwrap();
    assert!(
        !wire
            .sent()
            .iter()
            .any(|r| r.path == "/sync/push" || r.path.contains("/upload/"))
    );
    let sync = vault.sync(auth);
    assert_eq!(sync.sync_now().await.unwrap().pushed, 1);
    assert_eq!(
        read_on_peer(
            &mut server,
            root.path(),
            &phrase,
            &id,
            std::slice::from_ref(&id)
        )
        .await,
        bytes
    );
}

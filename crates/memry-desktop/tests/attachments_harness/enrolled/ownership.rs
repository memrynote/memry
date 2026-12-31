use super::*;
use memry_core::domain::attachment_uploads;
use memry_core::seams::secure_store::SecureStoreKey;
use memry_core::storage::OpenOptions;
use memry_core::sync::outbox;
use memry_desktop::account::binding::Applied;
use memry_desktop::account::vault_directory::DownloadTarget;
use memry_desktop::account::{AccountService, device};
use memry_desktop::registry::VaultRegistry;
use memry_desktop::registry::config::{AppConfig, ConfigError};
use memry_desktop::session::{OpenSource, Session};
use serde_json::json;

#[tokio::test(flavor = "multi_thread")]
async fn desktop_creation_keeps_its_uuid_until_consent() {
    let root = tempfile::tempdir().unwrap();
    let mut server = Server::launch_with(SCRIPT, &[root.path().to_str().unwrap(), "0"]);
    let wire = Wire::new(&server);
    let phrase = generate_recovery_phrase();
    let (_connection, auth, _) =
        enroll(&mut server, wire.clone(), root.path(), &phrase, true).await;
    let id = uuid::Uuid::new_v4().to_string();
    let path = root.path().join("desktop").to_string_lossy().into_owned();
    wire.clear();
    let vault =
        Vault::create_local(id.clone(), path.clone(), auth.local_device_id().unwrap()).unwrap();
    note(&vault, &auth, "local");
    drop(vault);
    let vault = Vault::open_with(path.clone(), OpenOptions::default()).unwrap();
    assert_eq!(vault.id(), id);
    assert_eq!(
        vault.sync_eligibility(auth.clone()).unwrap(),
        VaultEligibility::NeedsConsent
    );
    assert!(wire.sent().is_empty());
    attach(&vault, &auth).await.unwrap();
    drop(vault);
    let vault = Vault::open_with(path, OpenOptions::default()).unwrap();
    assert_eq!(vault.server_vault_id().unwrap(), Some(id));
    assert!(vault.sync(auth).sync_now().await.unwrap().pushed > 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn matching_cloud_cannot_claim_a_private_queue_before_its_first_pass() {
    lost_owner_before_first_pass(false).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn matching_cloud_cannot_claim_a_private_queue_with_an_interrupted_upload() {
    lost_owner_before_first_pass(true).await;
}

async fn lost_owner_before_first_pass(interrupt: bool) {
    let root = tempfile::tempdir().unwrap();
    let id = uuid::Uuid::new_v4().to_string();
    let mut server = Server::launch_with(SCRIPT, &[root.path().to_str().unwrap(), "0"]);
    let mut wire = Wire::new(&server);
    Arc::get_mut(&mut wire).unwrap().attachment_vault = id.clone();
    let phrase = generate_recovery_phrase();
    let (connection, auth, _) = enroll(&mut server, wire.clone(), root.path(), &phrase, true).await;
    let folder = root.path().join("mine");
    fs::create_dir_all(folder.join(".memry")).unwrap();
    let path = folder.join(".memry/core");
    let vault = Vault::create_local(
        id.clone(),
        path.to_string_lossy().into_owned(),
        auth.local_device_id().unwrap(),
    )
    .unwrap();
    attach(&vault, &auth).await.unwrap();
    note(&vault, &auth, "private");
    let file = folder.join("private.md");
    fs::write(&file, "Offline").unwrap();
    if interrupt {
        wire.cut(|r| r.url.ends_with("/complete"));
        let error = driver(&vault, &auth)
            .await
            .unwrap()
            .attachment_transfer(&auth, crate::sanitize_filename)
            .unwrap()
            .upload_file(fs::File::open(&file).unwrap(), NAME, &[], None)
            .await
            .unwrap_err();
        assert!(error.is_resumable());
        wire.cut(|_| false);
    }
    connection.disconnect().await.unwrap();
    vault.clear_sync_session_state().unwrap();
    let queue = |v: &Vault| {
        v.db_handle()
            .read_blocking(|c| outbox::claim(c, i64::MAX, 10, &[], &[]))
            .unwrap()
    };
    let before = queue(&vault);
    assert_eq!(before.len(), 2);
    seed(
        &vault,
        "DELETE FROM meta WHERE key IN ('sync.private-binding.v1','sync.account-binding.v1')",
    );
    drop(vault);
    let sidecar = interrupt.then(|| {
        let resume = fs::read_dir(path.join("upload-resume"))
            .unwrap()
            .map(|e| e.unwrap().path())
            .find(|p| p.extension().is_some_and(|ext| ext == "mryup"))
            .unwrap();
        let bytes = fs::read(&resume).unwrap();
        (resume, bytes)
    });

    let cloud = Server::launch("scripts/serve.ts");
    let client = crate::Device::new(&cloud, 0);
    client
        .store
        .set(SecureStoreKey::RefreshToken, b"refresh".to_vec())
        .unwrap();
    let config = Arc::new(AppConfig::load(root.path().join("config.json")));
    let account = AccountService::new(
        client.wire.clone(),
        client.store.clone(),
        cloud.url.clone(),
        device::descriptor("1.0.0"),
        config.clone(),
    )
    .unwrap();
    account
        .session()
        .register_vault(id.clone(), "Cloud".into())
        .await
        .unwrap();
    assert!(
        account
            .session()
            .vaults()
            .await
            .unwrap()
            .iter()
            .any(|row| row.id == id)
    );
    let session = Session::new(VaultRegistry::new(config));
    session.open(&folder, OpenSource::Select).unwrap();
    let open = session.current().unwrap();
    assert_eq!(open.vault.server_vault_id().unwrap().as_ref(), Some(&id));
    assert!(
        open.vault
            .has_foreign_history(vec![account.session().local_device_id().unwrap()])
            .unwrap()
    );
    let mirror = || {
        session
            .registry()
            .get(&folder.to_string_lossy())
            .unwrap()
            .account_binding
    };
    assert!(mirror().is_none());
    client.wire.clear();
    let eligible = open
        .vault
        .sync_eligibility(account.shared_session())
        .unwrap();
    let decision = account
        .apply_open_vault_binding(&open, session.registry())
        .await
        .unwrap();
    let sync = open.vault.sync(account.shared_session());
    let pass = sync.sync_now().await;
    assert_eq!(
        decision,
        Applied::Held(BindingState::Unknown),
        "{eligible:?}, {pass:?}, pending: {}",
        sync.pending_changes().unwrap()
    );
    assert_eq!(eligible, VaultEligibility::Uncertain);
    assert!(pass.is_err());
    assert!(
        driver(&open.vault, &account.shared_session())
            .await
            .is_err()
    );
    assert!(client.wire.sent().is_empty());
    assert_eq!(open.vault.account_binding().unwrap(), None);
    assert!(mirror().is_none());
    assert_eq!(open.vault.server_vault_id().unwrap(), Some(id));
    assert_eq!(queue(&open.vault), before);
    if let Some((resume, bytes)) = sidecar {
        assert_eq!(fs::read(resume).unwrap(), bytes);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn cloud_download_never_selects_an_equal_id_private_folder() {
    let root = tempfile::tempdir().unwrap();
    let mut server = Server::launch_with(SCRIPT, &[root.path().to_str().unwrap(), "0"]);
    let wire = Wire::new(&server);
    let phrase = generate_recovery_phrase();
    let (_connection, auth, _) =
        enroll(&mut server, wire.clone(), root.path(), &phrase, true).await;
    let folder = root.path().join("mine");
    fs::create_dir_all(folder.join(".memry")).unwrap();
    let vault = create(&folder.join(".memry/core"), &auth);
    attach(&vault, &auth).await.unwrap();
    note(&vault, &auth, "private");
    assert!(vault.sync(auth.clone()).sync_now().await.unwrap().pushed > 0);
    let guard = vault.account_binding().unwrap();
    drop(vault);

    let cloud = Server::launch("scripts/serve.ts");
    let client = crate::Device::new(&cloud, 0);
    client
        .store
        .set(SecureStoreKey::RefreshToken, b"refresh".to_vec())
        .unwrap();
    let config = Arc::new(AppConfig::load(root.path().join("config.json")));
    config.update(|c| {
        c.insert("sync".into(), json!({"accountVaultsCache":{"fetchedAt":1,"vaults":[{"vaultUuid":VAULT_ID,"name":"Cloud"}]}}));
        Ok::<_,ConfigError>(())
    }).unwrap();
    let account = AccountService::new(
        client.wire.clone(),
        client.store.clone(),
        cloud.url.clone(),
        device::descriptor("1.0.0"),
        config.clone(),
    )
    .unwrap();
    let session = Session::new(VaultRegistry::new(config));
    session.open(&folder, OpenSource::Select).unwrap();
    let open = session.current().unwrap();
    assert_eq!(
        account
            .apply_open_vault_binding(&open, session.registry())
            .await
            .unwrap(),
        Applied::Held(BindingState::Foreign)
    );
    let list = account.list_account_vaults(session.registry(), root.path());
    let download = account
        .prepare_vault_download(&session, VAULT_ID, root.path())
        .unwrap();
    assert!(
        list[0].local_path.is_none()
            && matches!(&download,DownloadTarget::Provisioned(path) if path != &folder),
        "{:?}, {download:?}",
        list[0].local_path
    );
    assert_eq!(open.vault.account_binding().unwrap(), guard);
    assert_eq!(
        account
            .prepare_vault_download(&session, VAULT_ID, root.path())
            .unwrap(),
        DownloadTarget::Existing(root.path().join("cloud"))
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn mobile_merge_keeps_an_owed_file_when_the_record_outbox_is_empty() {
    let server = Server::launch("scripts/serve.ts");
    let client = crate::Device::new(&server, 0);
    let dir = tempfile::tempdir().unwrap();
    let vault = open(dir.path());
    let auth = &client.session;
    note(&vault, auth, "target");
    let sync = vault.sync(auth.clone());
    assert!(sync.sync_now().await.unwrap().pushed > 0);
    assert!(vault.cloud_adoption_is_empty(auth.clone()).unwrap());
    client.wire.cut(|_| true);
    let id = sync
        .upload_attachment(
            "target".into(),
            NAME.into(),
            "text/plain".into(),
            CONTENT.as_bytes().to_vec(),
        )
        .await
        .unwrap();
    drop((sync, vault));
    let vault = open(dir.path());
    let queued = vault
        .db_handle()
        .call_blocking(|c| attachment_uploads::get(c, &id))
        .unwrap()
        .unwrap();
    assert_eq!(
        fs::read(dir.path().join("images").join(queued.local_path)).unwrap(),
        CONTENT.as_bytes()
    );
    assert_eq!(vault.sync(auth.clone()).pending_changes().unwrap(), 0);
    assert!(!vault.cloud_adoption_is_empty(auth.clone()).unwrap());
}

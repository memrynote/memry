use super::*;
use crate::vault_env::{WAIT, indexed};
use memry_core::domain::attachment_uploads;
use memry_core::seams::secure_store::SecureStoreKey;
use memry_core::storage::OpenOptions;
use memry_core::sync::outbox;
use memry_desktop::account::binding::Applied;
use memry_desktop::account::vault_directory::DownloadTarget;
use memry_desktop::account::vault_sync::{OpenVaultBinding, SyncWiring};
use memry_desktop::account::{AccountService, device};
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::registry::VaultRegistry;
use memry_desktop::registry::config::{AppConfig, ConfigError};
use memry_desktop::session::{OpenSource, Session};
use memry_desktop::tasks::defaults;
use memry_desktop::vault::consumer::VaultTier;
use memry_desktop::vault::consumer::identity::{
    Adoption, Candidate, IdentityCtx, IdentityError, NoteIdentity, Removal, Rename,
};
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
    let (client, account, session) = matching_cloud(&cloud, root.path(), &id).await;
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

async fn matching_cloud(
    cloud: &Server,
    root: &Path,
    id: &str,
) -> (crate::Device, Arc<AccountService>, Session) {
    let client = crate::Device::new(cloud, 0);
    client
        .store
        .set(SecureStoreKey::RefreshToken, b"refresh".to_vec())
        .unwrap();
    let config = Arc::new(AppConfig::load(root.join("config.json")));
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
        .register_vault(id.to_owned(), "Cloud".into())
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
    (client, Arc::new(account), session)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_registered_folder_without_owners_stays_off_cloud_before_indexing() {
    supervisor_disk(true, false).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_registered_folder_without_owners_stays_off_cloud_after_indexing() {
    supervisor_disk(false, false).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_intact_private_folder_stays_foreign_before_indexing() {
    supervisor_disk(true, true).await;
}

struct DelayedIndex {
    identity: Arc<NotesIdentity>,
    resume: Mutex<std::sync::mpsc::Receiver<()>>,
}

impl NoteIdentity for DelayedIndex {
    fn adopt_or_create(
        &self,
        ctx: &IdentityCtx<'_>,
        file: &Candidate<'_>,
    ) -> Result<Adoption, IdentityError> {
        self.resume.lock().unwrap().recv_timeout(WAIT).unwrap();
        self.identity.adopt_or_create(ctx, file)
    }

    fn on_removed(
        &self,
        ctx: &IdentityCtx<'_>,
        id: &str,
        path: &str,
    ) -> Result<Removal, IdentityError> {
        self.identity.on_removed(ctx, id, path)
    }

    fn on_renamed(
        &self,
        ctx: &IdentityCtx<'_>,
        id: &str,
        from: &str,
        to: &str,
    ) -> Result<Rename, IdentityError> {
        self.identity.on_renamed(ctx, id, from, to)
    }
}

async fn supervisor_disk(before_index: bool, intact: bool) {
    let root = tempfile::tempdir().unwrap();
    let id = uuid::Uuid::new_v4().to_string();
    let mut server = Server::launch_with(SCRIPT, &[root.path().to_str().unwrap(), "0"]);
    let phrase = generate_recovery_phrase();
    let wire = Wire::new(&server);
    let (connection, auth, _) = enroll(&mut server, wire, root.path(), &phrase, true).await;
    let folder = root.path().join("mine");
    fs::create_dir_all(folder.join(".memry")).unwrap();
    let vault = Vault::create_local(
        id.clone(),
        folder.join(".memry/core").to_string_lossy().into_owned(),
        auth.local_device_id().unwrap(),
    )
    .unwrap();
    attach(&vault, &auth).await.unwrap();
    connection.disconnect().await.unwrap();
    vault.clear_sync_session_state().unwrap();
    if !intact {
        seed(
            &vault,
            "DELETE FROM meta WHERE key IN ('sync.private-binding.v1','sync.account-binding.v1')",
        );
    }
    let owner = vault.account_binding().unwrap();
    assert_eq!(owner.is_some(), intact);
    drop(vault);
    let file = folder.join("Private.md");
    fs::write(&file, "Offline body").unwrap();

    let cloud = Server::launch("scripts/serve.ts");
    let (client, account, session) = matching_cloud(&cloud, root.path(), &id).await;
    client.wire.clear();
    let store = client.store.clone();
    let tier = VaultTier::new(store.clone());
    let mut facts = tier.subscribe();
    let (release, resume) = std::sync::mpsc::channel();
    let identity = NotesIdentity::new(store.clone());
    if before_index {
        tier.set_identity(Arc::new(DelayedIndex {
            identity,
            resume: Mutex::new(resume),
        }));
    } else {
        tier.set_identity(identity);
    }
    tier.register(&session);
    defaults::register(&session, store.clone());
    let (decided, mut changes) = tokio::sync::mpsc::unbounded_channel();
    let wiring = Arc::new(SyncWiring {
        runtime: tokio::runtime::Handle::current(),
        account,
        registry: session.registry().clone(),
        store,
        reachability: Arc::new(crate::harness_server::Online),
        power: None,
        keychain_recovered: tokio::sync::broadcast::Sender::new(4),
        keychain_unavailable: Arc::new(|| false),
        telemetry: None,
        on_status: Arc::new(|_| {}),
        on_event: Arc::new(|_| {}),
        bindings: Arc::new(OpenVaultBinding::default()),
        on_binding: Arc::new(move |state| decided.send(state.clone()).unwrap()),
        on_vault_list_changed: Arc::new(|| {}),
        on_canvas: Arc::new(|_| {}),
        on_folder_prune: Arc::new(|_| {}),
        tier: Some(tier),
        on_gate: Arc::new(|_| {}),
        on_calendar_push: Arc::new(|| {}),
    });
    if before_index {
        session.attach_sync(wiring.clone().factory());
    }
    session.open(&folder, OpenSource::Startup).unwrap();
    let open = session.current().unwrap();
    let db = open.vault.db_handle();
    let decision = async {
        tokio::time::timeout(WAIT, changes.recv())
            .await
            .unwrap()
            .unwrap()
    };
    let indexed = async {
        tokio::time::timeout(WAIT, async {
            while !indexed(&facts.recv().await.unwrap()) {}
        })
        .await
        .unwrap();
    };
    let state = if before_index {
        let state = decision.await;
        assert_eq!(db.read_blocking(outbox::depth).unwrap(), 0);
        release.send(()).unwrap();
        indexed.await;
        state
    } else {
        indexed.await;
        session.attach_sync(wiring.factory());
        decision.await
    };
    let queue = || {
        db.read_blocking(|c| outbox::claim(c, i64::MAX, 10, &[], &[]))
            .unwrap()
    };
    let queued = queue();
    let success = session.sync_supervisor().unwrap().sync_now().await.success;
    let posts = client
        .wire
        .sent()
        .iter()
        .filter(|r| r.path.starts_with("/sync/") && r.method == "POST")
        .count();
    let mirror = session
        .registry()
        .get(&folder.to_string_lossy())
        .unwrap()
        .account_binding;
    let expected = if intact {
        BindingState::Foreign
    } else {
        BindingState::Unknown
    };
    assert_eq!(
        state,
        expected,
        "success={success}, posts={posts}, pending={}, mirror={}",
        queue().len(),
        mirror.is_some()
    );
    assert!(!success);
    assert_eq!(posts, 0);
    assert_eq!(queued.len(), 2);
    assert_eq!(queue(), queued);
    assert!(mirror.is_none());
    assert_eq!(open.vault.account_binding().unwrap(), owner);
    assert_eq!(open.vault.server_vault_id().unwrap(), Some(id));
    let notes = open.vault.notes();
    let local = notes.list().unwrap().pop().unwrap();
    assert_eq!(
        notes.read(local.id).unwrap().unwrap().body.text,
        "Offline body"
    );
    assert!(fs::read_to_string(file).unwrap().contains("Offline body"));
    tokio::task::spawn_blocking(move || session.close())
        .await
        .unwrap();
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

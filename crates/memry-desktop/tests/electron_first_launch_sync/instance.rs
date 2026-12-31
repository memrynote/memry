use super::*;

impl Instance {
    fn session(
        label: &str,
        server: &Server,
        store: Arc<dyn SecureStore>,
        transport: Arc<dyn Transport>,
    ) -> Arc<AuthSession> {
        Arc::new(
            AuthSession::new(
                transport,
                store,
                server.url.clone(),
                "desktop".into(),
                DeviceDescriptor {
                    name: format!("harness-{label}"),
                    platform: DevicePlatform::Macos,
                    form_factor: None,
                    os_version: None,
                    app_version: "1.0.0".into(),
                    vault_id: None,
                },
                None,
            )
            .unwrap(),
        )
    }

    pub(super) async fn open(
        label: &'static str,
        server: &Server,
        vault_id: &str,
        core_dir: &std::path::Path,
        store: Arc<dyn SecureStore>,
        transport: Arc<dyn Transport>,
    ) -> Self {
        let fresh = !core_dir.join("data.db").try_exists().unwrap();
        let vault = Vault::open(vault_id.into(), core_dir.to_string_lossy().into_owned()).unwrap();
        let master = Zeroizing::new(store.get(SecureStoreKey::MasterKey).unwrap().unwrap());
        let key: [u8; 32] = derive_vault_key(&master)
            .unwrap()
            .as_slice()
            .try_into()
            .unwrap();
        vault.set_at_rest_key(Some(Zeroizing::new(key))).unwrap();
        let session = Self::session(label, server, store, transport);
        session
            .register_vault(vault_id.into(), "Fixture Vault".into())
            .await
            .expect("the vault is on the account");
        if fresh {
            harness_server::bind_cloud_owner(&vault, &session);
            vault.bind_server_vault(vault_id).unwrap();
        } else {
            assert_eq!(vault.server_vault_id().unwrap().as_deref(), Some(vault_id));
            let owner = memry_desktop::account::binding::read_binding(&vault)
                .unwrap()
                .unwrap();
            assert_eq!(owner.user_id, session.account_user_id().unwrap());
        }
        let driver = vault
            .sync_driver(
                session,
                Arc::new(Online),
                DriverConfig::desktop(),
                Vec::new(),
                Vec::new(),
            )
            .await
            .expect("the driver");
        Self {
            label,
            vault,
            driver,
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_migrated_profile_with_only_a_registry_owner_keeps_its_edits_offline() {
    let mut server = Server::start();
    let data_root = tempfile::tempdir().unwrap();
    let (fixture, keys) = migrate(&data_root, Profile::Captured, None);
    let signing = keys.get(SecureStoreKey::DeviceSigningKey).unwrap().unwrap();
    let token = server.adopt(&fixture.expected.device_id, &BASE64.encode(&signing[32..]));
    keys.set(SecureStoreKey::AccessToken, token.into_bytes())
        .unwrap();
    let log = Recording::new();
    let auth = Instance::session("unowned", &server, keys, log.clone());
    assert_eq!(
        auth.account_user_id().as_deref(),
        server.boot["userId"].as_str()
    );
    let core_dir = fixture.vault.join(".memry/core");
    let vault = Vault::open(
        fixture.expected.vault_uuid.clone(),
        core_dir.to_string_lossy().into_owned(),
    )
    .unwrap();
    assert_eq!(vault.account_binding().unwrap(), None);
    assert_eq!(vault.server_vault_id().unwrap(), None);
    let sync = vault.sync(auth);
    let pending = sync.pending_changes().unwrap();
    assert!(pending > 0);
    assert!(sync.sync_now().await.is_err());
    assert_eq!(sync.pending_changes().unwrap(), pending);
    assert_eq!(log.requests.load(Ordering::SeqCst), 0);
}

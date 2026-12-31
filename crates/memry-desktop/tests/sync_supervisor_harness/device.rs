use super::*;

impl Device {
    pub(super) fn new(server: &Server, at: usize) -> Self {
        Self::over(server, at, |transport| transport)
    }

    /// [`Device::new`] with its transport wrapped by `wrap`.
    pub(super) fn over(
        server: &Server,
        at: usize,
        wrap: impl FnOnce(Arc<dyn Transport>) -> Arc<dyn Transport>,
    ) -> Self {
        let boot: &Value = &server.devices[at];
        let store = device_key::with_device_key();
        let secret = BASE64
            .decode(boot["signingSecretKey"].as_str().unwrap())
            .unwrap();
        store.set(SecureStoreKey::DeviceSigningKey, secret).unwrap();
        let token = boot["accessToken"].as_str().unwrap().as_bytes().to_vec();
        store.set(SecureStoreKey::AccessToken, token).unwrap();
        store
            .set(SecureStoreKey::MasterKey, MASTER_KEY.to_vec())
            .unwrap();

        let dir = tempfile::tempdir().unwrap();
        let vault: PathBuf = dir.path().join("vault");
        let data = vault.join(".memry").join("core");
        std::fs::create_dir_all(&data).unwrap();
        let core = Vault::open("harness".into(), data.to_string_lossy().into_owned()).unwrap();
        let vault_key: [u8; 32] = derive_vault_key(&MASTER_KEY)
            .unwrap()
            .as_slice()
            .try_into()
            .unwrap();
        core.set_at_rest_key(Some(Zeroizing::new(vault_key)))
            .unwrap();
        core.bind_server_vault(VAULT).unwrap();
        let records = core.property_definition_records(store.clone()).unwrap();
        let definitions = Arc::new(PropertyDefinitions::new(
            vault,
            records,
            Some(core.search(None).unwrap()),
        ));

        let transport = wrap(app_transport(&["127.0.0.1".to_owned()], Arc::new(NoPins)));
        let session = Arc::new(
            AuthSession::new(
                transport,
                store.clone(),
                server.url.clone(),
                "desktop".into(),
                DeviceDescriptor {
                    name: format!("harness-{at}"),
                    platform: DevicePlatform::Macos,
                    form_factor: None,
                    os_version: None,
                    app_version: "1.0.0".into(),
                    vault_id: None,
                },
                None,
            )
            .unwrap(),
        );
        harness_server::bind_cloud_owner(&core, &session);
        Self {
            _dir: dir,
            core: Arc::new(core),
            store,
            definitions,
            session,
        }
    }
}

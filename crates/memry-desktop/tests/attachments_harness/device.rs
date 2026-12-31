use super::*;

impl Device {
    pub(super) fn new(server: &Server, at: usize) -> Self {
        let boot = &server.devices[at];
        let secret = BASE64
            .decode(boot["signingSecretKey"].as_str().unwrap())
            .unwrap();
        let store = device_key::with_device_key();
        store
            .set(SecureStoreKey::DeviceSigningKey, secret.clone())
            .unwrap();
        let token = boot["accessToken"].as_str().unwrap().as_bytes().to_vec();
        store.set(SecureStoreKey::AccessToken, token).unwrap();
        store
            .set(SecureStoreKey::MasterKey, MASTER_KEY.to_vec())
            .unwrap();
        let dir = tempfile::tempdir().unwrap();
        let vault = dir.path().join("vault");
        let data = vault.join(".memry").join("core");
        std::fs::create_dir_all(&data).unwrap();
        // Each device mints its own local id and binds it to the one server vault, as a device that
        // downloaded the vault does (#7246): a request that names the local id is in another scope.
        let core =
            Vault::open(format!("harness-{at}"), data.to_string_lossy().into_owned()).unwrap();
        let wire = Wire::new(server);
        let session = protocol_session(server, at, wire.clone(), &store);
        if server.boot["private"] != true {
            harness_server::bind_cloud_owner(&core, &session);
        }
        Self {
            _dir: dir,
            vault,
            db: core.db_handle(),
            core: Arc::new(core),
            store,
            clock_id: keys::local_device_id_hex(&secret[32..]).unwrap(),
            secret,
            registered: boot["deviceId"].as_str().unwrap().to_owned(),
            session,
            wire,
        }
    }
}

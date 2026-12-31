use memry_core::api::auth::{AuthSession, DeviceDescriptor};
use memry_core::api::errors::StorageError;
use memry_core::crypto::agent_envelope::AtRestKey;
use memry_core::protocol::auth::DevicePlatform;
use memry_core::protocol::types::Declaration;
use memry_core::seams::reachability::{Reachability, ReachabilityObserver, Reachable};
use memry_core::seams::secure_store::{SecureStore as _, SecureStoreKey};
use memry_core::storage::{Db, open_data};
use memry_core::sync::account_binding::{self, BindingMode, StoredBinding};
use memry_core::sync::driver::{ApplyObserver, DriverConfig, DriverParts, SyncDriver};
use memry_core::sync::engine::{MAX_PAGES_PER_PASS, PassReport};
use memry_core::sync::first_sync::FirstSyncLimits;
use memry_core::sync::server_vault;
use memry_core::sync::state::PassTrigger;
use rusqlite::Connection;

use super::*;

pub fn cloud_binding(session: &AuthSession) -> String {
    serde_json::to_string(&StoredBinding {
        user_id: session.account_user_id().expect("a signed-in desktop"),
        mode: BindingMode::Sync,
    })
    .unwrap()
}

/// Always online; [`Network::reconnect`] tells the observers it came back.
#[derive(Default)]
pub struct Network(Mutex<Vec<Arc<dyn ReachabilityObserver>>>);

impl Network {
    pub fn reconnect(&self) {
        for observer in self.0.lock().unwrap().iter() {
            observer.on_change(Reachable::Wifi);
        }
    }
}

impl Reachability for Network {
    fn current(&self) -> Reachable {
        Reachable::Wifi
    }

    fn observe(&self, observer: Arc<dyn ReachabilityObserver>) {
        self.0.lock().unwrap().push(observer);
    }
}

/// A signed-in session of this device (`server-device-1`) over `server`, and its secure store.
pub fn session_on(server: &Arc<FakeServer>) -> (Arc<AuthSession>, Arc<FakeSecureStore>) {
    let (_, own_secret) = sodium::sign_seed_keypair(&[11u8; 32]).expect("a keypair");
    let store = FakeSecureStore::new();
    store.put_text(
        SecureStoreKey::AccessToken,
        &jwt(
            json!({"sub": "user-1", "device_id": DEVICE, "type": "access",
                        "exp": 9_999_999_999u64}),
        ),
    );
    store
        .set(SecureStoreKey::MasterKey, MASTER_KEY.to_vec())
        .expect("the master key");
    store
        .set(SecureStoreKey::DeviceSigningKey, own_secret.to_vec())
        .expect("the signing key");
    let session = Arc::new(
        AuthSession::new(
            Arc::new(Routes(Arc::clone(server))),
            store.clone(),
            "https://sync.example.com".to_owned(),
            "desktop".to_owned(),
            DeviceDescriptor {
                name: "Desk".to_owned(),
                platform: DevicePlatform::Macos,
                form_factor: None,
                os_version: None,
                app_version: "1.0.0".to_owned(),
                vault_id: None,
            },
            None,
        )
        .expect("a session"),
    );
    (session, store)
}

/// One desktop vault, its driver and the server it syncs with.
pub struct Desktop {
    pub db: Db,
    pub server: Arc<FakeServer>,
    pub network: Arc<Network>,
    pub driver: SyncDriver,
}

impl Desktop {
    /// A driver declaring `types` over a vault `seed` wrote first.
    pub async fn open(
        types: &[&str],
        seed: impl FnOnce(&Connection) -> Result<(), StorageError> + Send + 'static,
    ) -> Self {
        Self::open_with(Declaration::declare(types).expect("recognised"), seed).await
    }

    /// A driver sending `declaration` over a vault `seed` wrote first.
    pub async fn open_with(
        declaration: Declaration,
        seed: impl FnOnce(&Connection) -> Result<(), StorageError> + Send + 'static,
    ) -> Self {
        Self::open_observed(declaration, seed, Vec::new()).await
    }

    /// [`Desktop::open_with`], `observers` hearing the driver from its open on.
    pub async fn open_observed(
        declaration: Declaration,
        seed: impl FnOnce(&Connection) -> Result<(), StorageError> + Send + 'static,
        observers: Vec<Arc<dyn ApplyObserver>>,
    ) -> Self {
        let dir = tempfile::Builder::new()
            .prefix("memry-driver-")
            .tempdir()
            .expect("the scratch directory")
            .keep();
        let db = open_data(&dir.join("data.db")).expect("open data.db");
        let server = FakeServer::new();
        let (session, _) = session_on(&server);
        let binding = cloud_binding(&session);
        db.call_blocking(move |conn| {
            server_vault::bind(conn, "vault-1")?;
            account_binding::write(conn, &binding)?;
            seed(conn)
        })
        .expect("seed");

        Self::drive(db, session, server, declaration, observers).await
    }

    /// A driver sending `declaration` over the vault `db` holds, bound to `vault-1`.
    pub async fn over(db: Db, declaration: Declaration) -> Self {
        let server = FakeServer::new();
        Self::drive(db, session_on(&server).0, server, declaration, Vec::new()).await
    }

    /// The app restarted: a new driver over the same `data.db` and server.
    #[cfg(feature = "markdown")]
    pub async fn reopen(self, declaration: Declaration) -> Self {
        let Self { db, server, .. } = self;
        Self::drive(db, session_on(&server).0, server, declaration, Vec::new()).await
    }

    /// The app restarted, and `observers` hear the new driver from its open on.
    #[cfg(feature = "markdown")]
    pub async fn reopen_observed(
        self,
        declaration: Declaration,
        observers: Vec<Arc<dyn ApplyObserver>>,
    ) -> Self {
        let Self { db, server, .. } = self;
        Self::drive(db, session_on(&server).0, server, declaration, observers).await
    }

    async fn drive(
        db: Db,
        session: Arc<AuthSession>,
        server: Arc<FakeServer>,
        declaration: Declaration,
        observers: Vec<Arc<dyn ApplyObserver>>,
    ) -> Self {
        let network = Arc::new(Network::default());
        let driver = SyncDriver::open(DriverParts {
            db: db.clone(),
            at_rest: AtRestKey::default(),
            session,
            reachability: network.clone(),
            config: DriverConfig {
                declaration,
                first_sync: FirstSyncLimits::ALL,
                max_pages_per_pass: MAX_PAGES_PER_PASS,
                vault_root: None,
                own_writes: None,
                crdt_flush: None,
                pre_push_hooks: Default::default(),
            },
            seeds: Vec::new(),
            pass_gate: Arc::default(),
            observers,
            spill_dir: None,
        })
        .await
        .expect("the driver");
        Self {
            db,
            server,
            network,
            driver,
        }
    }

    /// One driver pass, which must not fail.
    pub async fn pass(&self) -> PassReport {
        let pass = self
            .driver
            .run_pass(PassTrigger::Timer)
            .await
            .expect("not paused");
        assert!(pass.error().is_none(), "{:?}", pass.error());
        pass
    }
}

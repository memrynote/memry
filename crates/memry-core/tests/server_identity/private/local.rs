use memry_core::api::auth::ensure_device_identity;
use memry_core::api::errors::SyncError;
use memry_core::api::vault::Vault;

use super::*;

#[tokio::test]
async fn ordinary_local_cloud_adoption_checks_the_queue_without_claiming_it() {
    let dir = tempfile::Builder::new().prefix("mobile").tempdir().unwrap();
    let path = |name: &str| dir.path().join(name).display().to_string();
    let server = Server::start().await;
    let store = Arc::new(DeviceStore::default());
    let vault =
        Vault::create_local_with_store("same".into(), path("local"), store.clone()).unwrap();
    let session = Arc::new(cloud(&server, store.clone()));
    std::fs::create_dir(path("legacy")).unwrap();
    let legacy = Vault::open("same".into(), path("legacy")).unwrap();
    assert!(legacy.cloud_adoption_is_empty(session.clone()).unwrap());
    let author = legacy.notes_writer(store.clone()).unwrap().device_id();
    assert!(Vault::create_local_with_store("same".into(), path("legacy"), store.clone()).is_err());
    assert!(Vault::create_local_with_store("same".into(), path("local"), store.clone()).is_err());
    assert!(vault.cloud_adoption_is_empty(session.clone()).unwrap());
    let writer = vault.notes_writer(store.clone()).unwrap();
    assert_eq!(writer.device_id(), author);
    writer.create("Offline".into(), None).unwrap();
    drop((writer, vault));
    let vault = Vault::open("same".into(), path("local")).unwrap();
    assert!(!vault.cloud_adoption_is_empty(session.clone()).unwrap());
    let other = Arc::new(DeviceStore::default());
    ensure_device_identity(other.clone()).unwrap();
    assert!(
        vault
            .cloud_adoption_is_empty(Arc::new(cloud(&server, other)))
            .is_err()
    );
    assert!(
        vault
            .confirm_cloud_adoption(session, "same".into())
            .is_err()
    );
    assert!(!vault.has_foreign_history(vec![author]).unwrap());
    assert!(vault.account_binding().unwrap().is_none());
    assert!(vault.server_vault_id().unwrap().is_none());
}

#[cfg(feature = "markdown")]
mod editor {
    use std::sync::Barrier;

    use memry_core::crdt::client_id_from_device_id;
    use yrs::updates::decoder::Decode as _;
    use yrs::{ClientID, StateVector};

    use super::*;

    struct PausedRead {
        store: Arc<DeviceStore>,
        gate: Barrier,
    }

    impl SecureStore for PausedRead {
        fn get(&self, key: SecureStoreKey) -> Result<Option<Vec<u8>>, SecureStoreError> {
            let result = self.store.get(key);
            self.gate.wait();
            self.gate.wait();
            result
        }
        fn set(&self, _: SecureStoreKey, _: Vec<u8>) -> Result<(), SecureStoreError> {
            unreachable!()
        }
        fn delete(&self, _: SecureStoreKey) -> Result<(), SecureStoreError> {
            unreachable!()
        }
        fn clear(&self) -> Result<(), SecureStoreError> {
            unreachable!()
        }
    }

    #[tokio::test]
    async fn one_editor_author_survives_activation_order_and_concurrent_initialization() {
        let server = Server::start().await;
        let store = Arc::new(DeviceStore::default());
        ensure_device_identity(store.clone()).unwrap();
        let connection = connection(store.clone(), &[&server]);
        let private = confirm(&connection, &server)
            .await
            .local_device_id()
            .unwrap();
        let local = connection.local_device().unwrap();
        let vectors: Value = serde_json::from_str(include_str!(
            "../../../../../packages/contracts/test-vectors/markdown-convert/serialize-doc.json"
        ))
        .unwrap();
        let case = vectors["cases"]
            .as_array()
            .unwrap()
            .iter()
            .find(|case| case["id"] == "serialize-repair/doc-repair-ids/empty-ids")
            .unwrap();
        let update = hex::decode(case["input"]["updateHex"].as_str().unwrap()).unwrap();
        let mut outcomes = Vec::new();
        for order in [
            "ordinary first",
            "private first",
            "ordinary read in flight",
            "same author race",
        ] {
            let dir = tempfile::Builder::new()
                .prefix("editor-owner")
                .tempdir()
                .unwrap();
            let path = dir.path().join("vault").display().to_string();
            let vault = Arc::new(
                Vault::create_local("vault".into(), path.clone(), private.clone()).unwrap(),
            );
            let ordinary = vault.notes_writer(store.clone()).unwrap().device_id();
            assert_ne!(ordinary, private);
            let id = local
                .notes_writer(vault.clone())
                .unwrap()
                .create("Older note".into(), None)
                .unwrap();
            let ordinary_editor = || vault.editor(store.clone()).map_err(SyncError::from);
            let private_editor = || local.editor(&vault);
            let (first, second) = match order {
                "ordinary first" => (ordinary_editor().unwrap(), private_editor()),
                "private first" => (private_editor().unwrap(), ordinary_editor()),
                _ => std::thread::scope(|scope| {
                    let paused = Arc::new(PausedRead {
                        store: store.clone(),
                        gate: Barrier::new(2),
                    });
                    let reader = paused.clone();
                    let vault = &vault;
                    let pending = scope.spawn(move || vault.editor(reader));
                    paused.gate.wait();
                    let first = if order == "same author race" {
                        ordinary_editor()
                    } else {
                        private_editor()
                    };
                    paused.gate.wait();
                    (
                        first.unwrap(),
                        pending.join().unwrap().map_err(SyncError::from),
                    )
                }),
            };
            let ordinary_first = matches!(order, "ordinary first" | "same author race");
            let again = if ordinary_first {
                ordinary_editor()
            } else {
                private_editor()
            }
            .unwrap();
            assert!(Arc::ptr_eq(&first, &again));
            let refused = matches!(
                second,
                Err(SyncError::Auth {
                    source: AuthError::InvalidState { .. }
                })
            );
            if order == "same author race" {
                assert!(Arc::ptr_eq(&first, &second.unwrap()));
            }
            let editor = again;
            editor.open(&id, "window").unwrap();
            editor
                .apply_update(&id, &update, "window")
                .unwrap()
                .unwrap();
            editor.purge(&id);
            let repaired = editor.open(&id, "window").unwrap();
            drop((first, editor, vault));
            let reopened = Vault::open("vault".into(), path).unwrap();
            let opened = reopened
                .editor(store.clone())
                .unwrap()
                .open(&id, "window")
                .unwrap();
            let vector = StateVector::decode_v1(&opened.state_vector).unwrap();
            assert_eq!(
                vector,
                StateVector::decode_v1(&repaired.state_vector).unwrap()
            );
            let wrote =
                |device: &str| vector.get(&ClientID::new(client_id_from_device_id(device))) > 0;
            outcomes.push((order, refused, wrote(&ordinary), wrote(&private)));
        }
        assert_eq!(
            outcomes,
            [
                ("ordinary first", true, true, false),
                ("private first", true, false, true),
                ("ordinary read in flight", true, false, true),
                ("same author race", false, true, false),
            ]
        );
    }
}

#[tokio::test]
async fn cold_private_writer_uses_the_selected_identity_without_restoring_a_session() {
    let root = tempfile::Builder::new()
        .prefix("cold-private")
        .tempdir()
        .unwrap();
    let path = root.path().join("vault").to_string_lossy().into_owned();
    let server = Server::start().await;
    let store = Arc::new(DeviceStore::default());
    let first = connection(store.clone(), &[&server]);
    let auth = confirm(&first, &server).await;
    assert!(matches!(
        first.local_device(),
        Err(ConnectionError::InvalidSession)
    ));
    let device = auth.local_device_id().unwrap();
    let local = first.local_device().unwrap();
    let vault =
        Vault::create_local("vault".into(), path.clone(), local.device_id().unwrap()).unwrap();
    assert!(vault.sync_eligibility(auth.clone()).is_err());
    drop((vault, local, auth, first));
    let cold = connection(store.clone(), &[&server]);
    drop(server);
    assert!(cold.selected_server().is_ok());
    assert!(cold.restore().await.is_err());
    let vault = Arc::new(Vault::open("vault".into(), path.clone()).unwrap());
    assert!(vault.notes_writer(store.clone()).is_err());
    let local = cold.local_device().unwrap();
    let writer = local.notes_writer(vault.clone()).unwrap();
    assert_eq!(writer.device_id(), device);
    let id = writer.create("Offline".into(), None).unwrap();
    assert!(vault.account_binding().unwrap().is_none());
    assert!(vault.server_vault_id().unwrap().is_none());
    drop((writer, vault));
    let reopened = Arc::new(Vault::open("vault".into(), path).unwrap());
    assert_eq!(
        reopened.notes().read(id).unwrap().unwrap().summary.title,
        "Offline"
    );
    assert!(!reopened.has_foreign_history(vec![device]).unwrap());
    assert!(reopened.has_foreign_history(vec![]).unwrap());
    assert!(local.tasks(reopened.clone()).is_ok());
    store.locked.store(true, SeqCst);
    assert!(matches!(cold.local_device(), Err(ConnectionError::Locked)));
    assert!(matches!(
        local.device_id(),
        Err(AuthError::SecureStore {
            source: SecureStoreError::Locked
        })
    ));
    store.locked.store(false, SeqCst);
    assert!(local.notes_writer(reopened.clone()).is_ok());
    store.entries.lock().unwrap().remove(SELECTION);
    assert!(matches!(
        cold.local_device(),
        Err(ConnectionError::MissingSelection)
    ));
    assert!(local.notes_writer(reopened).is_err());
}

#[tokio::test]
async fn private_writers_never_follow_a_new_selection_or_claim_a_local_folder() {
    let dir = tempfile::Builder::new().prefix("owner").tempdir().unwrap();
    let path = |name: &str| dir.path().join(name).to_string_lossy().into_owned();
    let a = Server::start().await;
    let b = Server::start().await;
    let store = Arc::new(DeviceStore::default());
    ensure_device_identity(store.clone()).unwrap();
    let client = connection(store.clone(), &[&a, &b]);
    let auth = confirm(&client, &a).await;
    let author = auth.local_device_id().unwrap();
    let local = client.local_device().unwrap();
    let vault = Arc::new(Vault::create_local("same".into(), path("a"), author.clone()).unwrap());
    let unknown =
        Arc::new(Vault::open("same".into(), dir.path().to_string_lossy().into_owned()).unwrap());
    let ordinary = unknown.notes_writer(store.clone()).unwrap();
    let id = ordinary.create("Local".into(), None).unwrap();
    let own =
        Arc::new(Vault::create_local("same".into(), path("own"), ordinary.device_id()).unwrap());
    for other in [unknown.clone(), own] {
        assert!(matches!(
            local.notes_writer(other),
            Err(SyncError::Storage { .. })
        ));
    }
    assert!(
        unknown
            .install_private_at_rest_key(&cloud(&a, store))
            .is_err()
    );
    assert!(local.notes_writer(vault.clone()).is_ok());
    client.disconnect().await.unwrap();
    assert!(matches!(
        client.local_device(),
        Err(ConnectionError::Disconnected)
    ));
    assert!(local.device_id().is_err());
    let other = confirm(&client, &b).await;
    let second = Arc::new(
        Vault::create_local("same".into(), path("b"), other.local_device_id().unwrap()).unwrap(),
    );
    let fresh = client.local_device().unwrap();
    assert!(fresh.notes_writer(second.clone()).is_ok());
    assert!(local.notes_writer(second).is_err());
    assert!(fresh.notes_writer(vault.clone()).is_err());
    client.disconnect().await.unwrap();
    let returned = confirm(&client, &a).await;
    assert_eq!(returned.local_device_id().unwrap(), author);
    assert!(local.notes_writer(vault.clone()).is_err());
    assert!(client.local_device().unwrap().notes_writer(vault).is_ok());
    ordinary.rename(id.clone(), "Still local".into()).unwrap();
    assert_eq!(
        unknown.notes().read(id).unwrap().unwrap().summary.title,
        "Still local"
    );
}

use memry_core::api::auth::ensure_device_identity;
use memry_core::api::errors::SyncError;
use memry_core::api::vault::Vault;

use super::*;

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

use memry_core::api::auth::{
    ConnectionError, DisconnectOutcome, PrivateSyncConnection, ProbedServer,
};
use memry_core::seams::secure_store::PrivateSessionStore;

use super::*;

#[path = "private/local.rs"]
mod local;

const SELECTION: &str = "private-sync.selection";

impl PrivateSessionStore for DeviceStore {
    fn read(&self, key: String) -> Result<Option<Vec<u8>>, SecureStoreError> {
        if self.locked.load(SeqCst) {
            return Err(SecureStoreError::Locked);
        }
        if key != SELECTION {
            self.grant_reads.fetch_add(1, SeqCst);
        }
        Ok(self.entries.lock().unwrap().get(&key).cloned())
    }

    fn write(&self, key: String, bytes: Vec<u8>) -> Result<(), SecureStoreError> {
        let fail = if key == SELECTION {
            self.fail_selection_write.swap(0, SeqCst)
        } else {
            0
        };
        if fail != 1 {
            self.entries.lock().unwrap().insert(key, bytes);
        }
        if fail == 0 {
            Ok(())
        } else {
            Err(SecureStoreError::Failed {
                what: "injected interruption".into(),
            })
        }
    }

    fn remove(&self, key: String) -> Result<(), SecureStoreError> {
        if self.fail_grant_delete.load(SeqCst) {
            return Err(SecureStoreError::Denied {
                what: "injected delete refusal".into(),
            });
        }
        self.entries.lock().unwrap().remove(&key);
        Ok(())
    }
}

impl DeviceStore {
    // Enrollment belongs to #8586. Seed the persisted slots that step will write.
    fn seed_grants(&self, access: &str) {
        let mut entries = self.entries.lock().unwrap();
        let stored: Value = serde_json::from_slice(&entries[SELECTION]).unwrap();
        let pin = &stored["selection"]["pin"];
        let identity = &pin["identity"];
        let prefix = format!(
            "private-sync.v1/{}/{}/{}/{}",
            identity["origin"].as_str().unwrap(),
            identity["instanceId"].as_str().unwrap(),
            identity["generation"].as_str().unwrap(),
            pin["slot"].as_str().unwrap()
        );
        entries.insert(format!("{prefix}/access-token"), access.as_bytes().to_vec());
        entries.insert(format!("{prefix}/refresh-token"), b"old-refresh".to_vec());
    }
}

fn connection(store: Arc<DeviceStore>, servers: &[&Server]) -> PrivateSyncConnection {
    PrivateSyncConnection::new(transport(servers), store, "desktop".into(), descriptor()).unwrap()
}

async fn probe(connection: &PrivateSyncConnection, server: &Server) -> Arc<ProbedServer> {
    let proposal = connection.propose(server.origin.clone()).unwrap();
    assert_eq!(proposal.origin(), server.origin);
    connection.probe(proposal).await.unwrap()
}

async fn confirm(connection: &PrivateSyncConnection, server: &Server) -> Arc<AuthSession> {
    let probed = probe(connection, server).await;
    connection
        .confirm(probed.clone(), probed.identity().instance_id)
        .await
        .unwrap()
}

#[tokio::test]
async fn proposal_consent_and_redirects_do_not_create_a_selection() {
    let a = Server::start().await;
    let b = Server::start().await;
    let store = Arc::new(DeviceStore::default());
    let connection = connection(store.clone(), &[&a, &b]);
    let vectors: Value = serde_json::from_str(include_str!(
        "../../../../packages/contracts/test-vectors/self-hosted.json"
    ))
    .unwrap();
    let fixture = &vectors["private"];
    assert_eq!(
        connection
            .propose(fixture["connection"].as_str().unwrap().into())
            .unwrap()
            .origin(),
        fixture["proposedOrigin"]
    );
    for bad in [
        "http://127.0.0.1",
        "https://127.1",
        "https://127.0.0.1:443",
        "https://a.example:0",
        "https://A.example",
        "https://a.example.",
        "https://a.example/",
        "https://a.example?q=1",
        "https://trusted@example.com",
        "https://a.example#here",
        "https://[0:0:0:0:0:0:0:1]",
        "memry://connect?origin=https%3a%2F%2Fa.example",
        "memry://connect?origin=https%3A%2F%2Fa.example&extra=1",
        "memry://connect?origin=https%3A%2F%2F%61.example",
        "memry://connect?origin=https%3A%2F%2Fa.example#other",
    ] {
        assert!(matches!(
            connection.propose(bad.into()),
            Err(ConnectionError::InvalidProposal)
        ));
    }
    let proposal = connection.propose(a.origin.clone()).unwrap();
    let untrusted = PrivateSyncConnection::new(
        transport(&[&b]),
        store.clone(),
        "desktop".into(),
        descriptor(),
    )
    .unwrap();
    assert!(matches!(
        untrusted
            .probe(untrusted.propose(a.origin.clone()).unwrap())
            .await,
        Err(ConnectionError::UntrustedTls)
    ));
    assert_eq!(a.state.received.lock().unwrap().anonymous_probes, 0);
    *a.state.redirect.lock().unwrap() = Some(format!("{}/auth/instance", b.origin));
    assert!(matches!(
        connection.probe(proposal.clone()).await,
        Err(ConnectionError::Redirect)
    ));
    assert_eq!(b.state.received.lock().unwrap().anonymous_probes, 0);
    *a.state.redirect.lock().unwrap() = None;
    let original = a.state.identity.lock().unwrap().clone();
    *a.state.identity.lock().unwrap() = fixture["missingGeneration"].clone();
    assert!(matches!(
        connection.probe(proposal.clone()).await,
        Err(ConnectionError::InvalidIdentity)
    ));
    *a.state.identity.lock().unwrap() = fixture["server"].clone();
    assert!(matches!(
        connection.probe(proposal.clone()).await,
        Err(ConnectionError::WrongOrigin)
    ));
    *a.state.identity.lock().unwrap() = original;
    let probed = connection.probe(proposal).await.unwrap();
    assert!(matches!(
        connection.confirm(probed.clone(), "wrong".into()).await,
        Err(ConnectionError::ConfirmationMismatch)
    ));
    connection.cancel_proposal();
    assert!(matches!(
        connection
            .confirm(probed.clone(), probed.identity().instance_id)
            .await,
        Err(ConnectionError::Cancelled)
    ));
    assert!(matches!(
        connection.restore().await,
        Err(ConnectionError::MissingSelection)
    ));
    assert_eq!(store.grant_reads.load(SeqCst), 0);
    assert_eq!(a.state.received.lock().unwrap().bad_probes, 0);
}

#[tokio::test]
async fn two_real_origins_with_equal_ids_never_share_grants_or_inflight_requests() {
    let a = Server::start().await;
    let b = Server::start().await;
    let store = Arc::new(DeviceStore::default());
    let startup = connection(store.clone(), &[&a, &b]);
    confirm(&startup, &a).await;
    store.seed_grants("next-access");
    drop(startup);
    let startup = connection(store.clone(), &[&a, &b]);
    let signed_in = startup.restore().await.unwrap();
    let a_device = signed_in.local_device_id().unwrap();
    let a_status: Value = signed_in.http().send_json(status()).await.unwrap();
    let foreign = ApiRequest::get(&format!("{}/sync/status", b.origin))
        .auth(Auth::Session)
        .retry(RetryPolicy::never());
    assert!(signed_in.http().send(foreign).await.is_err());
    drop(startup);
    store.seed_grants("old-access");

    let client = connection(store.clone(), &[&a, &b]);
    let current = client.restore().await.unwrap();
    assert_eq!(current.state(), AuthState::Registered);
    assert_eq!(current.local_device_id().unwrap(), a_device);
    let other = probe(&client, &b).await;
    let a_identity = a.state.identity.lock().unwrap().clone();
    assert_eq!(other.identity().instance_id, a_identity["instanceId"]);
    assert_eq!(other.identity().generation, a_identity["generation"]);
    assert!(matches!(
        client
            .confirm(other.clone(), other.identity().instance_id)
            .await,
        Err(ConnectionError::AlreadyConnected)
    ));
    assert!(matches!(
        client.propose("http://bad".into()),
        Err(ConnectionError::InvalidProposal)
    ));
    assert!(
        current
            .request_email_code("synthetic@example.invalid".into())
            .await
            .is_err()
    );
    let http = current.http();
    let request = tokio::spawn(async move { http.send(status()).await });
    reached(&a.state.refresh_arrived).await;
    assert_eq!(
        client.disconnect().await.unwrap(),
        DisconnectOutcome::RemoteLogoutConfirmed
    );
    assert_eq!(current.state(), AuthState::SignedOut);
    let replacement = confirm(&client, &b).await;
    assert_eq!(replacement.state(), AuthState::SignedOut);
    assert_ne!(replacement.local_device_id().unwrap(), a_device);
    assert!(current.local_device_id().is_err());
    a.state.release_refresh.notify_one();
    reached(&a.state.refresh_answered).await;
    assert!(request.await.unwrap().is_err());
    assert!(current.http().send(status()).await.is_err());
    {
        let got = b.state.received.lock().unwrap();
        assert_eq!(
            (
                got.bad_probes,
                got.old_bearers,
                got.new_bearers,
                got.refreshes,
                got.logouts,
                got.unhandled
            ),
            (0, 0, 0, 0, 0, 0)
        );
    }
    assert_eq!(a.state.received.lock().unwrap().new_bearers, 1);
    store.seed_grants("next-access");
    drop(client);
    let client = connection(store, &[&a, &b]);
    let b_status: Value = client
        .restore()
        .await
        .unwrap()
        .http()
        .send_json(status())
        .await
        .unwrap();
    assert_eq!(a_status["userId"], b_status["userId"]);
    assert_eq!(a_status["vaultId"], b_status["vaultId"]);
    assert_eq!(b.state.received.lock().unwrap().new_bearers, 1);
}

#[tokio::test]
async fn a_warm_bearer_is_not_authority_when_the_selection_is_locked_or_lost() {
    let a = Server::start().await;
    let store = Arc::new(DeviceStore::default());
    let first = connection(store.clone(), &[&a]);
    confirm(&first, &a).await;
    store.seed_grants("next-access");
    drop(first);
    let owner = connection(store.clone(), &[&a]);
    let session = owner.restore().await.unwrap();
    let http = session.http();
    http.send(status()).await.unwrap();

    store.locked.store(true, SeqCst);
    assert!(http.send(status()).await.is_err(), "sent while locked");
    store.locked.store(false, SeqCst);
    http.send(status()).await.unwrap();
    store.entries.lock().unwrap().remove(SELECTION);
    assert!(http.send(status()).await.is_err(), "sent without a pin");
    assert!(session.local_device_id().is_err());
    assert_eq!(a.state.received.lock().unwrap().new_bearers, 2);
}

#[tokio::test]
async fn private_refresh_retries_after_unlock() {
    let server = Server::start().await;
    let store = Arc::new(DeviceStore::default());
    let client = connection(store.clone(), &[&server]);
    let session = confirm(&client, &server).await;
    let selected = client.selected_server().unwrap();
    store.seed_grants("old-access");
    retry_after_unlock(&server, &store, session).await;
    assert_eq!(client.selected_server().unwrap(), selected);
}

#[tokio::test]
async fn a_legacy_reader_sees_only_cloud_on_the_same_device_after_private_refresh() {
    let a = Server::start().await;
    let store = Arc::new(DeviceStore::default());
    let initial = connection(store.clone(), &[&a]);
    confirm(&initial, &a).await;
    store.seed_grants("old-access");
    drop(initial);

    let client = connection(store.clone(), &[&a]);
    let session = client.restore().await.unwrap();
    a.state.release_refresh.notify_one();
    assert_eq!(session.refresh().await.unwrap(), AuthState::Registered);
    drop(client);

    assert_eq!(
        cloud(&a, store.clone()).restore().unwrap(),
        AuthState::SignedOut
    );
    assert!(store.get(SecureStoreKey::AccessToken).unwrap().is_none());
    store
        .set(SecureStoreKey::RefreshToken, b"cloud-only".to_vec())
        .unwrap();
    assert_eq!(
        cloud(&a, store.clone()).restore().unwrap(),
        AuthState::Registered
    );

    let restarted = connection(store.clone(), &[&a]);
    restarted
        .restore()
        .await
        .unwrap()
        .http()
        .send(status())
        .await
        .unwrap();
    assert_eq!(a.state.received.lock().unwrap().new_bearers, 1);
    assert_eq!(
        restarted.disconnect().await.unwrap(),
        DisconnectOutcome::RemoteLogoutConfirmed
    );
    assert_eq!(
        store.get(SecureStoreKey::RefreshToken).unwrap().as_deref(),
        Some(b"cloud-only".as_slice())
    );
    assert_eq!(cloud(&a, store).restore().unwrap(), AuthState::Registered);
}

#[tokio::test]
async fn missing_locked_and_interrupted_selection_never_restores_orphan_grants() {
    let a = Server::start().await;
    let store = Arc::new(DeviceStore::default());
    for failure in [1, 2] {
        let client = connection(store.clone(), &[&a]);
        let observed = probe(&client, &a).await;
        store.fail_selection_write.store(failure, SeqCst);
        assert!(matches!(
            client
                .confirm(observed.clone(), observed.identity().instance_id)
                .await,
            Err(ConnectionError::StorageUnavailable)
        ));
        drop(client);
        let next = connection(store.clone(), &[&a]).restore().await;
        match failure {
            1 => assert!(matches!(next, Err(ConnectionError::MissingSelection))),
            _ => assert_eq!(next.unwrap().state(), AuthState::SignedOut),
        }
    }
    store.seed_grants("old-access");
    let client = connection(store.clone(), &[&a]);
    let probes_before = a.state.received.lock().unwrap().anonymous_probes;
    store.locked.store(true, SeqCst);
    assert!(matches!(
        client.restore().await,
        Err(ConnectionError::Locked)
    ));
    store.locked.store(false, SeqCst);
    let selection = store.entries.lock().unwrap().remove(SELECTION).unwrap();
    assert!(matches!(
        client.restore().await,
        Err(ConnectionError::MissingSelection)
    ));
    store
        .write(
            SELECTION.into(),
            br#"{"version":2,"selection":{"state":"Disconnected"}}"#.to_vec(),
        )
        .unwrap();
    assert!(matches!(
        client.restore().await,
        Err(ConnectionError::UnknownSelection)
    ));
    assert_eq!(
        a.state.received.lock().unwrap().anonymous_probes,
        probes_before
    );
    store.write(SELECTION.into(), selection).unwrap();
    assert_eq!(
        client.restore().await.unwrap().state(),
        AuthState::Registered
    );
    store.fail_grant_delete.store(true, SeqCst);
    assert!(matches!(
        client.disconnect().await,
        Err(ConnectionError::StorageUnavailable)
    ));
    drop(client);
    let restarted = connection(store.clone(), &[&a]);
    assert!(matches!(
        restarted.restore().await,
        Err(ConnectionError::Disconnected)
    ));
    assert_eq!(confirm(&restarted, &a).await.state(), AuthState::SignedOut);
    store.fail_grant_delete.store(false, SeqCst);
    drop(a);
    assert_eq!(
        restarted.disconnect().await.unwrap(),
        DisconnectOutcome::RemoteLogoutUnconfirmed
    );
    assert!(matches!(
        restarted.restore().await,
        Err(ConnectionError::Disconnected)
    ));
}

#[tokio::test]
async fn restored_and_replaced_instances_stop_before_grant_reads_and_stay_held() {
    let vectors: Value = serde_json::from_str(include_str!(
        "../../../../packages/contracts/test-vectors/self-hosted.json"
    ))
    .unwrap();
    for (case, error) in [
        (2, ConnectionError::Replaced),
        (3, ConnectionError::Restored),
    ] {
        let a = Server::start().await;
        let store = Arc::new(DeviceStore::default());
        let initial = connection(store.clone(), &[&a]);
        confirm(&initial, &a).await;
        store.seed_grants("old-access");
        drop(initial);
        let original = a.state.identity.lock().unwrap().clone();
        let mut changed = vectors["peers"][case]["server"].clone();
        changed["origin"] = json!(a.origin);
        *a.state.identity.lock().unwrap() = changed;
        let next = connection(store.clone(), &[&a]);
        assert!(next.restore().await.is_err_and(|err| err == error));
        *a.state.identity.lock().unwrap() = original;
        assert!(next.restore().await.is_err_and(|err| err == error));
        assert_eq!(store.grant_reads.load(SeqCst), 0);
        assert_eq!(a.state.received.lock().unwrap().refreshes, 0);
    }
}

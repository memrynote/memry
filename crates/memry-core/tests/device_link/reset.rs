use super::*;
use memry_core::api::errors::TransportError;
use memry_core::crypto::keys::account_key_verifier;

async fn approved_phone(
    transport: &Arc<FakeTransport>,
    store: &Arc<FakeSecureStore>,
    account_key: &[u8],
) -> Arc<DeviceLink> {
    approved_until(transport, store, account_key, now_s() + 300).await
}

async fn approved_until(
    transport: &Arc<FakeTransport>,
    store: &Arc<FakeSecureStore>,
    account_key: &[u8],
    expires_at: u64,
) -> Arc<DeviceLink> {
    let mut desktop = Desktop::new();
    desktop.expires_at = expires_at;
    let link = link_signed_in(transport.clone(), store.clone());
    link.scan(desktop.qr()).await.expect("scan");
    let subkeys = desktop.subkeys(&text(&scan_body(transport), "newDevicePublicKey"));
    transport.push(response(
        200,
        &approved_body(SESSION, &subkeys, &MASTER_KEY, None),
    ));
    let material = serde_json::json!({
        "kdfSalt": "salt",
        "keyVerifier": account_key_verifier(account_key).unwrap(),
        "pendingResetId": "reset-1"
    });
    transport.push(response(200, &material.to_string()));
    link
}

#[tokio::test(start_paused = true)]
async fn retrying_verification_does_not_consume_the_approval_twice() {
    retry_verification(429).await;
    retry_verification(503).await;
}

async fn retry_verification(status: u16) {
    let transport = FakeTransport::new(vec![response(200, r#"{"success":true}"#)]);
    let store = FakeSecureStore::new();
    let desktop = Desktop::new();
    let link = link_signed_in(transport.clone(), store.clone());
    link.scan(desktop.qr()).await.unwrap();
    let subkeys = desktop.subkeys(&text(&scan_body(&transport), "newDevicePublicKey"));
    transport.push(response(
        200,
        &approved_body(SESSION, &subkeys, &MASTER_KEY, None),
    ));
    for _ in 0..=memry_core::protocol::http::DEFAULT_MAX_RETRIES {
        transport.push(if status == 429 {
            error_response(429, "RATE_LIMITED", "slow down")
        } else {
            error_response(status, "INTERNAL_ERROR", "unavailable")
        });
    }
    let first = link.poll_once().await;
    if status == 429 {
        assert!(matches!(
            first,
            Err(LinkingError::Api {
                source: ApiError::RateLimited { .. }
            })
        ));
    } else {
        assert_eq!(first, Ok(LinkingPoll::AwaitingApproval));
    }
    assert!(store.get(SecureStoreKey::MasterKey).unwrap().is_none());
    let material = serde_json::json!({
        "kdfSalt": "salt",
        "keyVerifier": account_key_verifier(&MASTER_KEY).unwrap(),
        "pendingResetId": "reset-1"
    });
    transport.push(response(200, &material.to_string()));
    assert!(matches!(
        link.poll_once().await,
        Ok(LinkingPoll::RecoveryReady { .. })
    ));
    assert_eq!(transport.calls_to("/auth/linking/complete").len(), 1);
    assert_eq!(
        transport.calls_to("/auth/key-verifier").len(),
        memry_core::protocol::http::DEFAULT_MAX_RETRIES as usize + 2
    );
    assert!(transport.calls_to("/auth/reset/cancel").is_empty());
    assert!(store.get(SecureStoreKey::MasterKey).unwrap().is_none());
}

#[tokio::test(start_paused = true)]
async fn expiry_during_key_verification_rejects_the_approval() {
    let transport = FakeTransport::slow(vec![response(200, r#"{"success":true}"#)], 100);
    let store = FakeSecureStore::new();
    let deadline = now_s() + 1;
    let link = approved_until(&transport, &store, &MASTER_KEY, deadline).await;
    let mut poll = std::pin::pin!(link.poll_once());
    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(150), &mut poll)
            .await
            .is_err()
    );
    assert_eq!(transport.calls_to("/auth/key-verifier").len(), 1);
    tokio::time::resume();
    wait_for_expiry(deadline).await;
    assert_eq!(poll.await, Err(LinkingError::SessionExpired));
    assert!(!link.is_pending());
    assert!(store.get(SecureStoreKey::MasterKey).unwrap().is_none());
}

#[tokio::test]
async fn expiry_before_acceptance_cannot_cancel_the_reset() {
    let transport = FakeTransport::new(vec![response(200, r#"{"success":true}"#)]);
    let store = FakeSecureStore::new();
    let deadline = now_s() + 1;
    let link = approved_until(&transport, &store, &MASTER_KEY, deadline).await;
    let LinkingPoll::RecoveryReady { session_id, .. } = link.poll_once().await.unwrap() else {
        panic!("expected verified approval");
    };
    transport.push(response(200, r#"{"state":"none"}"#));
    wait_for_expiry(deadline).await;
    assert_eq!(
        link.finalize_recovery(session_id).await,
        Err(LinkingError::SessionExpired)
    );
    assert!(transport.calls_to("/auth/reset/cancel").is_empty());
    assert!(store.get(SecureStoreKey::MasterKey).unwrap().is_none());
}

async fn wait_for_expiry(deadline: u64) {
    let end = UNIX_EPOCH + std::time::Duration::from_secs(deadline + 1);
    if let Ok(remaining) = end.duration_since(SystemTime::now()) {
        tokio::time::sleep(remaining).await;
    }
}

#[tokio::test(start_paused = true)]
async fn leaving_during_key_verification_does_not_cancel_the_reset() {
    let transport = FakeTransport::slow(vec![response(200, r#"{"success":true}"#)], 100);
    let store = FakeSecureStore::new();
    let link = approved_phone(&transport, &store, &MASTER_KEY).await;
    transport.push(response(200, r#"{"state":"none"}"#));

    let mut poll = std::pin::pin!(link.poll_once());
    // The approval has arrived but the verifier response is still in flight.
    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(150), &mut poll)
            .await
            .is_err()
    );
    assert_eq!(transport.calls_to("/auth/key-verifier").len(), 1);
    link.cancel();

    assert_eq!(poll.await, Err(LinkingError::NotScanned));
    assert!(transport.calls_to("/auth/reset/cancel").is_empty());
    assert!(store.get(SecureStoreKey::MasterKey).unwrap().is_none());
}

#[tokio::test(start_paused = true)]
async fn back_then_rescan_polls_the_displayed_code_even_if_the_first_scan_returns_last() {
    let transport = FakeTransport::slow(
        vec![
            response(200, r#"{"success":true}"#),
            response(200, r#"{"success":true}"#),
            not_yet_approved(),
        ],
        100,
    );
    let link = link_over(transport.clone(), FakeSecureStore::new());
    let mut abandoned = std::pin::pin!(link.scan(Desktop::new().qr()));
    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(50), &mut abandoned)
            .await
            .is_err()
    );
    assert_eq!(transport.calls_to("/auth/linking/scan").len(), 1);
    link.cancel();

    let second = "3f2504e0-4f89-41d3-9a0c-0305e82c3302";
    let displayed = link
        .scan(Desktop::new().qr().replace(SESSION, second))
        .await
        .unwrap();
    let late = abandoned.await;
    assert_eq!(link.poll_once().await, Ok(LinkingPoll::AwaitingApproval));
    let calls = transport.calls_to("/auth/linking/complete");
    assert_eq!(body_json(&calls[0])["sessionId"], displayed.session_id);
    assert!(matches!(late, Err(LinkingError::NotScanned)));
}

async fn accept_approval(link: &DeviceLink) -> Result<(), LinkingError> {
    let LinkingPoll::RecoveryReady { session_id, .. } = link.poll_once().await? else {
        panic!("expected the receiver to finish the recovery");
    };
    link.finalize_recovery(session_id).await
}

#[tokio::test]
async fn leaving_after_verification_but_before_accepting_cannot_commit_the_link() {
    let transport = FakeTransport::new(vec![response(200, r#"{"success":true}"#)]);
    let store = FakeSecureStore::new();
    let link = approved_phone(&transport, &store, &MASTER_KEY).await;
    let LinkingPoll::RecoveryReady { session_id, .. } = link.poll_once().await.unwrap() else {
        panic!("expected verified approval");
    };
    link.cancel();
    assert_eq!(
        link.finalize_recovery(session_id).await,
        Err(LinkingError::NotScanned)
    );
    assert!(transport.calls_to("/auth/reset/cancel").is_empty());
    assert!(
        store
            .get(SecureStoreKey::PendingRecovery)
            .unwrap()
            .is_none()
    );
    assert!(store.get(SecureStoreKey::MasterKey).unwrap().is_none());
}

#[tokio::test]
async fn a_phone_that_cannot_save_the_key_does_not_cancel_cloud_deletion() {
    let transport = FakeTransport::new(vec![response(200, r#"{"success":true}"#)]);
    let store = FakeSecureStore::new();
    let link = approved_phone(&transport, &store, &MASTER_KEY).await;
    store.deny_write(SecureStoreKey::PendingRecovery);
    transport.push(response(200, r#"{"state":"none"}"#));

    assert!(accept_approval(&link).await.is_err());
    assert!(transport.calls_to("/auth/reset/cancel").is_empty());
    assert!(store.get(SecureStoreKey::MasterKey).unwrap().is_none());
}

#[tokio::test]
async fn failed_activation_after_cancel_preserves_the_durable_recovery() {
    let transport = FakeTransport::new(vec![response(200, r#"{"success":true}"#)]);
    let store = FakeSecureStore::new();
    let link = approved_phone(&transport, &store, &MASTER_KEY).await;
    store.deny_write(SecureStoreKey::MasterKey);
    transport.push(response(200, r#"{"state":"none"}"#));

    assert!(accept_approval(&link).await.is_err());
    assert_eq!(transport.calls_to("/auth/reset/cancel").len(), 1);
    assert!(store.get(SecureStoreKey::MasterKey).unwrap().is_none());
    assert!(
        store
            .get(SecureStoreKey::PendingRecovery)
            .unwrap()
            .is_some()
    );
}

#[tokio::test]
async fn interrupted_cancellation_leaves_no_linked_key_for_the_next_launch() {
    let transport = FakeTransport::new(vec![response(200, r#"{"success":true}"#)]);
    let store = FakeSecureStore::new();
    let link = approved_phone(&transport, &store, &MASTER_KEY).await;
    transport.push(Err(TransportError::Cancelled));

    let result = accept_approval(&link).await;
    assert!(
        store
            .get(SecureStoreKey::PendingRecovery)
            .unwrap()
            .is_some()
    );
    assert!(store.get(SecureStoreKey::MasterKey).unwrap().is_none());
    assert!(result.is_err());
    assert_eq!(transport.calls_to("/auth/reset/cancel").len(), 1);
}

#[tokio::test]
async fn a_restart_after_a_lost_cancel_reply_requires_live_proof_before_unlocking() {
    retry_canceled_reset(r#"{"state":"none"}"#).await;
}

#[tokio::test]
async fn a_lost_cancel_reply_before_the_first_replacement_vault_preserves_the_verified_key() {
    retry_canceled_reset(r#"{"state":"needsVault","newVaultOnly":true}"#).await;
}

async fn retry_canceled_reset(status: &str) {
    let transport = FakeTransport::new(vec![response(200, r#"{"success":true}"#)]);
    let store = FakeSecureStore::new();
    let link = approved_phone(&transport, &store, &MASTER_KEY).await;
    transport.push(Err(TransportError::Cancelled));
    assert!(accept_approval(&link).await.is_err());
    drop(link);

    let phone = restored_phone(transport.clone(), store.clone());
    transport.push(Err(TransportError::Cancelled));
    assert!(phone.retry_pending_recovery().await.is_err());
    assert!(store.get(SecureStoreKey::MasterKey).unwrap().is_none());
    transport.push(response(200, status));
    transport.push(response(
        200,
        &serde_json::json!({
            "kdfSalt": "salt",
            "keyVerifier": account_key_verifier(&MASTER_KEY).unwrap()
        })
        .to_string(),
    ));
    phone.retry_pending_recovery().await.unwrap();
    assert_eq!(
        store.get(SecureStoreKey::MasterKey).unwrap(),
        Some(MASTER_KEY.to_vec())
    );
    assert!(
        store
            .get(SecureStoreKey::PendingRecovery)
            .unwrap()
            .is_none()
    );
    assert_eq!(transport.calls_to("/auth/reset/cancel").len(), 1);
}

#[tokio::test]
async fn a_rebuilt_cloud_vault_releases_the_old_recovery_without_activating_its_key() {
    let transport = FakeTransport::new(vec![response(200, r#"{"success":true}"#)]);
    let store = FakeSecureStore::new();
    let link = approved_phone(&transport, &store, &MASTER_KEY).await;
    transport.push(Err(TransportError::Cancelled));
    assert!(accept_approval(&link).await.is_err());
    drop(link);

    let phone = restored_phone(transport.clone(), store.clone());
    let replacement = account_key_verifier(&[0x55; 32]).unwrap();
    let material = |verifier: &str| {
        response(
            200,
            &serde_json::json!({"kdfSalt":"new", "keyVerifier":verifier}).to_string(),
        )
    };
    let rebuilt = r#"{"state":"none","newVaultOnly":true}"#;
    for (status, verifier) in [(r#"{"state":"none"}"#, replacement.as_str()), (rebuilt, "")] {
        transport.push(response(200, status));
        transport.push(material(verifier));
        assert!(phone.retry_pending_recovery().await.is_err());
        assert!(
            store
                .get(SecureStoreKey::PendingRecovery)
                .unwrap()
                .is_some()
        );
        assert!(store.get(SecureStoreKey::MasterKey).unwrap().is_none());
    }

    transport.push(response(200, rebuilt));
    transport.push(material(&replacement));
    phone.retry_pending_recovery().await.unwrap();
    assert!(
        store
            .get(SecureStoreKey::PendingRecovery)
            .unwrap()
            .is_none()
    );
    assert!(store.get(SecureStoreKey::MasterKey).unwrap().is_none());
    assert_eq!(transport.calls_to("/auth/reset/cancel").len(), 1);
}

#[tokio::test]
async fn phrase_retry_never_cancels_a_replacement_reset() {
    let transport = FakeTransport::new(vec![]);
    let store = FakeSecureStore::new();
    let phone = restored_phone(transport.clone(), store.clone());
    let material = |id: &str| {
        response(
            200,
            &serde_json::json!({
                "kdfSalt": "salt", "pendingResetId": id,
                "keyVerifier": account_key_verifier(&MASTER_KEY).unwrap()
            })
            .to_string(),
        )
    };
    transport.push(material("first"));
    transport.push(Err(TransportError::Cancelled));
    assert!(
        phone
            .recover_pending_reset(MASTER_KEY.to_vec(), "first".into())
            .await
            .is_err()
    );
    transport.push(response(
        200,
        r#"{"state":"scheduled","requestId":"second","deleteAt":123}"#,
    ));
    transport.push(material("second"));
    assert!(phone.retry_pending_recovery().await.is_err());
    assert!(store.get(SecureStoreKey::MasterKey).unwrap().is_none());
    assert!(
        store
            .get(SecureStoreKey::PendingRecovery)
            .unwrap()
            .is_some()
    );
    assert_eq!(transport.calls_to("/auth/reset/cancel").len(), 1);
}

#[tokio::test]
async fn verified_link_cancels_the_pending_reset_and_unlocks_the_phone() {
    let transport = FakeTransport::new(vec![response(200, r#"{"success":true}"#)]);
    let store = FakeSecureStore::new();
    let link = approved_phone(&transport, &store, &MASTER_KEY).await;
    transport.push(response(200, r#"{"state":"none"}"#));

    accept_approval(&link).await.unwrap();
    assert!(
        store
            .get(SecureStoreKey::PendingRecovery)
            .unwrap()
            .is_none()
    );
    let calls = transport.calls_to("/auth/reset/cancel");
    assert_eq!(calls.len(), 1);
    assert_eq!(body_json(&calls[0])["requestId"], "reset-1");
    assert_eq!(
        store.get(SecureStoreKey::MasterKey).unwrap(),
        Some(MASTER_KEY.to_vec())
    );
}

#[tokio::test]
async fn wrong_account_key_neither_cancels_the_reset_nor_unlocks_the_phone() {
    let transport = FakeTransport::new(vec![response(200, r#"{"success":true}"#)]);
    let store = FakeSecureStore::new();
    let link = approved_phone(&transport, &store, &[0x55; 32]).await;

    assert!(link.poll_once().await.is_err());
    assert!(transport.calls_to("/auth/reset/cancel").is_empty());
    assert!(store.get(SecureStoreKey::MasterKey).unwrap().is_none());
}

use super::*;
use memry_core::api::errors::TransportError;
use memry_core::crypto::keys::account_key_verifier;

async fn approved_phone(
    transport: &Arc<FakeTransport>,
    store: &Arc<FakeSecureStore>,
    account_key: &[u8],
) -> Arc<DeviceLink> {
    let desktop = Desktop::new();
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

#[tokio::test]
async fn interrupted_cancellation_leaves_no_linked_key_for_the_next_launch() {
    let transport = FakeTransport::new(vec![response(200, r#"{"success":true}"#)]);
    let store = FakeSecureStore::new();
    let link = approved_phone(&transport, &store, &MASTER_KEY).await;
    transport.push(Err(TransportError::Cancelled));

    let result = link.poll_once().await;
    assert!(store.get(SecureStoreKey::MasterKey).unwrap().is_none());
    assert!(result.is_err());
    assert_eq!(transport.calls_to("/auth/reset/cancel").len(), 1);
}

#[tokio::test]
async fn verified_link_cancels_the_pending_reset_and_unlocks_the_phone() {
    let transport = FakeTransport::new(vec![response(200, r#"{"success":true}"#)]);
    let store = FakeSecureStore::new();
    let link = approved_phone(&transport, &store, &MASTER_KEY).await;
    transport.push(response(200, r#"{"state":"none"}"#));

    assert!(matches!(
        link.poll_once().await,
        Ok(LinkingPoll::Linked { .. })
    ));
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

//! A device used without an account, then signed in: the device identity it
//! writes under, attaching its vault to the account, and the billing routes.
//!
//! | Test                                                 | Rule                                   |
//! | ---------------------------------------------------- | -------------------------------------- |
//! | the identity is minted once and then reused          | one key per device (data-model §B)     |
//! | a locked keychain mints nothing                      | locked is not absent                   |
//! | an offline write is queued and seeding adds nothing  | outbox commits with the write (FR-030) |
//! | sign-in commits the key minted offline               | chapter 02 §2.5, offline clocks' owner |
//! | a registered vault name opens with the vault key     | desktop `vault-name-crypto.ts`         |
//! | 402 is PaymentRequired, 409 is success               | `routes/sync.ts:107-131`               |
//! | no master key makes no request                       | nothing to seal the name with          |
//! | the billing routes post their documented bodies      | `routes/auth.ts:812-867`               |
//! | desktop's billing routes send their documented bodies | `routes/auth.ts:851-907`               |
//! | a plan change is sent once                           | Electron `http-client.ts:197-210`      |

#[allow(unused_imports)]
use crate::{http_fakes, support};

use std::sync::Arc;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use http_fakes::*;
use memry_core::api::auth::{AuthSession, DeviceDescriptor, ensure_device_identity};
use memry_core::api::crypto::{decrypt_vault_icon, decrypt_vault_name, encrypt_vault_icon};
use memry_core::api::errors::{
    ApiError, AuthError, SecureStoreError, StorageError, TransportError,
};
use memry_core::api::vault::Vault;
use memry_core::protocol::auth::{DevicePlatform, TokenClaims};
use memry_core::protocol::billing::{
    PlanChangeCadence, PlanChangeEffective, PlanChangeTarget, PlanChangeTier,
};
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_core::seams::transport::HttpResponse;
use memry_core::storage::open_data;
use rusqlite::Connection;
use serde_json::json;

const MASTER_KEY: [u8; 32] = [11u8; 32];
type Script = Vec<Result<HttpResponse, TransportError>>;

fn session(transport: Arc<FakeTransport>, store: Arc<FakeSecureStore>) -> AuthSession {
    let device = DeviceDescriptor {
        name: "iPhone".to_string(),
        platform: DevicePlatform::Ios,
        form_factor: None,
        os_version: None,
        app_version: "1.0.0".to_string(),
        vault_id: None,
    };
    AuthSession::new(
        transport,
        store,
        "https://sync.example.com".to_string(),
        "ios".to_string(),
        device,
        None,
    )
    .unwrap()
}

fn sign_in_script() -> Script {
    let setup = jwt(json!({ "sub": "u", "jti": "jti-1", "exp": 4_102_444_800u64 }));
    sign_in_script_with_verification(&format!(r#"{{"success":true,"setupToken":"{setup}"}}"#))
}

fn sign_in_script_with_verification(verification: &str) -> Script {
    vec![
        response(200, r#"{"success":true,"expiresIn":600}"#),
        response(200, verification),
        response(
            200,
            r#"{"success":true,"deviceId":"d","accessToken":"access-1","refreshToken":"refresh-1"}"#,
        ),
    ]
}

async fn sign_in(session: &AuthSession) {
    session
        .request_email_code("k@example.com".into())
        .await
        .unwrap();
    session.verify_email_code("123456".into()).await.unwrap();
    session.register_device().await.unwrap();
}

/// Signed in, unlocked with the master key, then `extra` answered in order.
async fn signed_in(extra: Script) -> (AuthSession, Arc<FakeTransport>) {
    let mut script = sign_in_script();
    script.extend(extra);
    let transport = FakeTransport::new(script);
    let store = FakeSecureStore::new();
    store
        .set(SecureStoreKey::MasterKey, MASTER_KEY.to_vec())
        .unwrap();
    let session = session(transport.clone(), store);
    sign_in(&session).await;
    (session, transport)
}

fn last_call(transport: &FakeTransport) -> memry_core::seams::transport::HttpRequest {
    transport.calls().pop().expect("a request")
}

#[test]
fn the_identity_is_minted_once_and_then_reused() {
    let store = FakeSecureStore::new();
    ensure_device_identity(store.clone()).unwrap();
    let first = store
        .get(SecureStoreKey::DeviceSigningKey)
        .unwrap()
        .unwrap();
    assert_eq!(first.len(), 64);
    ensure_device_identity(store.clone()).unwrap();
    assert_eq!(
        store.get(SecureStoreKey::DeviceSigningKey).unwrap(),
        Some(first)
    );
}

#[test]
fn a_locked_keychain_mints_nothing() {
    let store = FakeSecureStore::new();
    store.lock_device();
    assert!(matches!(
        ensure_device_identity(store.clone()),
        Err(AuthError::SecureStore {
            source: SecureStoreError::Locked
        })
    ));
    store.unlock_device();
    assert_eq!(store.get(SecureStoreKey::DeviceSigningKey).unwrap(), None);
}

#[test]
fn an_offline_write_is_queued_and_seeding_adds_nothing() {
    let dir = tempfile::Builder::new()
        .prefix("memry-local-first-")
        .tempdir()
        .expect("the scratch directory")
        .keep();
    std::fs::create_dir_all(&dir).unwrap();
    let vault = Vault::open("vault-local".into(), dir.display().to_string()).unwrap();

    // A device that never signed in has no identity, so a writer is refused
    // until the shell ensures one.
    let store = FakeSecureStore::new();
    assert!(vault.notes_writer(store.clone()).is_err());
    ensure_device_identity(store.clone()).unwrap();
    let writer = vault.notes_writer(store).unwrap();
    writer.create("Offline".into(), None).unwrap();
    writer.create("Also offline".into(), None).unwrap();

    let count = |sql: &str| -> i64 {
        open_data(&dir.join("data.db"))
            .unwrap()
            .call_blocking(move |conn: &mut Connection| {
                conn.query_row(sql, [], |row| row.get(0))
                    .map_err(|e| StorageError::Failed {
                        what: e.to_string(),
                    })
            })
            .unwrap()
    };
    // Every locally written record already has its outbox row: the state
    // desktop's seed exists to reach.
    let unqueued = "SELECT COUNT(*) FROM sync_items s WHERE s.payload_state = 'full'
                    AND NOT EXISTS (SELECT 1 FROM outbox o
                      WHERE o.item_type = s.item_type AND o.item_id = s.item_id)";
    assert_eq!(count(unqueued), 0);
    let queued = count("SELECT COUNT(*) FROM outbox");
    assert!(queued >= 2, "{queued}");

    assert_eq!(vault.seed_unsynced().unwrap(), 0);
    assert_eq!(count("SELECT COUNT(*) FROM outbox"), queued);
}

#[tokio::test]
async fn self_hosted_vectors_cloud_examples_reach_device_registration() {
    let examples = support::vector_file("self-hosted");
    for case in ["legacy", "paid"] {
        let verification = examples["cloud"][case].to_string();
        let transport = FakeTransport::new(sign_in_script_with_verification(&verification));
        sign_in(&session(transport.clone(), FakeSecureStore::new())).await;
        assert_eq!(transport.calls_to("/auth/devices").len(), 1, "{case}");
    }
}

#[test]
fn self_hosted_vectors_private_grants_supply_a_device_challenge_id() {
    let examples = support::vector_file("self-hosted");
    for case in ["claimed", "returning"] {
        let token = support::str_field(&examples["private"][case], "setupToken");
        let claims = TokenClaims::parse(token).unwrap();
        assert!(!claims.require_jti().unwrap().is_empty(), "{case}");
    }
}

#[tokio::test]
async fn sign_in_commits_the_key_minted_offline() {
    let store = FakeSecureStore::new();
    ensure_device_identity(store.clone()).unwrap();
    let offline = store
        .get(SecureStoreKey::DeviceSigningKey)
        .unwrap()
        .unwrap();
    let public = BASE64.encode(&offline[32..64]);

    let transport = FakeTransport::new(sign_in_script());
    sign_in(&session(transport.clone(), store.clone())).await;

    let calls = transport.calls();
    assert_eq!(body_json(&calls[1])["devicePublicKey"], public);
    assert_eq!(body_json(&calls[2])["authPublicKey"], public);
    assert_eq!(
        store.get(SecureStoreKey::DeviceSigningKey).unwrap(),
        Some(offline)
    );
}

#[tokio::test]
async fn a_registered_vault_name_opens_with_the_vault_key() {
    let (session, transport) = signed_in(vec![response(200, r#"{"success":true}"#)]).await;
    let id = "0f8e3a52-9c1d-4b7e-a2f0-5d6c7b8a9e01";
    session
        .register_vault(id.into(), "Phone".into())
        .await
        .unwrap();

    let call = last_call(&transport);
    assert_eq!(call.method, "POST");
    assert!(call.url.ends_with("/sync/vaults"), "{}", call.url);
    let body = body_json(&call);
    assert_eq!(body["vaultUuid"], id);
    let opened = decrypt_vault_name(
        MASTER_KEY.to_vec(),
        id.into(),
        body["encryptedName"].as_str().unwrap().into(),
        body["nameNonce"].as_str().unwrap().into(),
    );
    assert_eq!(opened.as_deref(), Some("Phone"));
}

/// `PUT /sync/vaults/:vaultId/icon` (chapter 05 §5.11.1): an icon goes up
/// sealed and opens with the vault key, a reset sends both fields null, and
/// the answer is the server's `applied`.
#[tokio::test]
async fn a_vault_icon_goes_up_sealed_and_returns_applied() {
    let (session, transport) = signed_in(vec![
        response(200, r#"{"success":true,"applied":true}"#),
        response(200, r#"{"success":true,"applied":false}"#),
        response(200, r#"{"success":true}"#),
    ])
    .await;
    let id = "0f8e3a52-9c1d-4b7e-a2f0-5d6c7b8a9e01";
    let sealed = encrypt_vault_icon(&MASTER_KEY, id, "icon:Book01Icon").unwrap();

    assert!(
        session
            .set_vault_icon(id, Some(&sealed), 1_700_000_000_000)
            .await
            .unwrap()
    );
    let call = last_call(&transport);
    assert_eq!(call.method, "PUT");
    assert!(
        call.url.ends_with(&format!("/sync/vaults/{id}/icon")),
        "{}",
        call.url
    );
    let body = body_json(&call);
    assert_eq!(body["iconUpdatedAt"], 1_700_000_000_000_i64);
    let opened = decrypt_vault_icon(
        &MASTER_KEY,
        id,
        body["encryptedIcon"].as_str().unwrap(),
        body["iconNonce"].as_str().unwrap(),
    );
    assert_eq!(opened.as_deref(), Some("icon:Book01Icon"));

    assert!(
        !session
            .set_vault_icon(id, None, 1_700_000_000_001)
            .await
            .unwrap()
    );
    let body = body_json(&last_call(&transport));
    assert!(body["encryptedIcon"].is_null() && body["iconNonce"].is_null());
    assert!(body.as_object().unwrap().contains_key("encryptedIcon"));

    match session.set_vault_icon(id, None, 1_700_000_000_002).await {
        Err(ApiError::MalformedResponse { .. }) => {}
        other => panic!("a reply without `applied` is malformed, got {other:?}"),
    }
}

#[tokio::test]
async fn payment_required_is_typed_and_a_conflict_is_success() {
    let (session, _t) = signed_in(vec![
        response(402, r#"{"error":"Active sync subscription required"}"#),
        error_response(402, "SYNC_VAULT_LIMIT_EXCEEDED", "full"),
        error_response(409, "CONFLICT", "exists"),
    ])
    .await;
    match session.register_vault("v1".into(), "A".into()).await {
        Err(ApiError::PaymentRequired { code: None, .. }) => {}
        other => panic!("expected PaymentRequired, got {other:?}"),
    }
    match session.register_vault("v1".into(), "A".into()).await {
        Err(ApiError::PaymentRequired {
            code: Some(code), ..
        }) => {
            assert_eq!(code, "SYNC_VAULT_LIMIT_EXCEEDED")
        }
        other => panic!("expected PaymentRequired, got {other:?}"),
    }
    session
        .register_vault("v1".into(), "A".into())
        .await
        .unwrap();
}

#[tokio::test]
async fn no_master_key_makes_no_request() {
    let transport = FakeTransport::new(sign_in_script());
    let session = session(transport.clone(), FakeSecureStore::new());
    sign_in(&session).await;
    assert_eq!(
        session.register_vault("v1".into(), "A".into()).await,
        Err(ApiError::NoMasterKey)
    );
    assert_eq!(transport.call_count(), 3);
    // An id that would change a route is refused before sealing anything.
    let (unlocked, _t) = signed_in(vec![]).await;
    assert!(matches!(
        unlocked.register_vault("../x".into(), "A".into()).await,
        Err(ApiError::InvalidClientIdentity { .. })
    ));
}

const BILLING: &str = r#"{"plan":"plus","status":"active","limits":{"storageLimit":1},
    "usage":{"storageUsed":0},"expiresAt":1,"store":"app_store","willRenew":true,
    "appAccountToken":"0f8e3a52-9c1d-4b7e-a2f0-5d6c7b8a9e01","canManageBilling":false}"#;

#[tokio::test]
async fn the_billing_routes_post_their_documented_bodies() {
    let (session, transport) = signed_in(vec![
        response(200, BILLING),
        response(200, BILLING),
        response(200, r#"{"checkoutToken":"p.s","expiresAt":1700000000}"#),
        response(200, r#"{"portalUrl":"https://portal.example.com/x"}"#),
        error_response(409, "VALIDATION_ERROR", "no customer"),
    ])
    .await;

    let status = session
        .submit_app_store_transaction("jws.value.sig".into())
        .await
        .unwrap();
    assert_eq!(status.store.as_deref(), Some("app_store"));
    assert_eq!(status.will_renew, Some(true));
    let call = last_call(&transport);
    assert!(call.url.ends_with("/auth/billing/app-store/transactions"));
    assert_eq!(
        body_json(&call),
        json!({ "signedTransactionInfo": "jws.value.sig" })
    );

    assert_eq!(session.refresh_billing().await.unwrap().plan, "plus");
    assert!(
        last_call(&transport)
            .url
            .ends_with("/auth/billing/reconcile")
    );

    let token = session.checkout_token().await.unwrap();
    assert_eq!(
        (token.token.as_str(), token.expires_at),
        ("p.s", 1_700_000_000)
    );
    assert!(last_call(&transport).url.ends_with("/auth/checkout-token"));

    assert_eq!(
        session.billing_portal_url().await.unwrap(),
        "https://portal.example.com/x"
    );
    assert!(matches!(
        session.billing_portal_url().await,
        Err(ApiError::BillingPortalUnavailable { .. })
    ));
    assert!(
        last_call(&transport)
            .url
            .ends_with("/auth/billing/portal-session")
    );
    assert_eq!(last_call(&transport).method, "POST");
}

const BELIEVER: &str = r#"{"plan":"believer","cadence":"lifetime","status":"active",
    "limits":{"storageLimit":53687091200,"maxFileSize":209715200,"maxVaults":null,
    "versionHistoryDays":365},"usage":{"storageUsed":3},"expiresAt":null,
    "canManageBilling":true}"#;

#[tokio::test]
async fn desktop_billing_routes_send_their_documented_bodies() {
    let (session, transport) = signed_in(vec![
        response(200, BELIEVER),
        response(200, BELIEVER),
        response(200, BELIEVER),
        response(
            200,
            r#"{"plan":"plus","cadence":"annual","isUpgrade":true,"effective":"immediate",
            "immediateChargeAmount":"3000","recurringAmount":"4800","currencyCode":"USD",
            "nextBilledAt":"2026-01-01T00:00:00Z"}"#,
        ),
        response(200, BELIEVER),
        error_response(
            409,
            "BILLING_MANAGED_BY_APP_STORE",
            "managed by the App Store",
        ),
    ])
    .await;

    let snapshot = session.billing_snapshot().await.unwrap();
    assert_eq!(
        (snapshot.plan.as_str(), snapshot.max_vaults),
        ("believer", None)
    );
    assert!(snapshot.can_manage_billing);
    let call = last_call(&transport);
    assert_eq!(call.method, "GET");
    assert!(call.url.ends_with("/auth/billing"));

    session
        .reconcile_billing(Some("txn_01".into()))
        .await
        .unwrap();
    let call = last_call(&transport);
    assert_eq!(call.method, "POST");
    assert!(call.url.ends_with("/auth/billing/reconcile"));
    assert_eq!(body_json(&call), json!({ "transactionId": "txn_01" }));

    // A link without a transaction id reconciles with an empty body, as an empty id does.
    session
        .reconcile_billing(Some(String::new()))
        .await
        .unwrap();
    assert_eq!(body_json(&last_call(&transport)), json!({}));

    let annual = PlanChangeTarget {
        plan: PlanChangeTier::Plus,
        cadence: PlanChangeCadence::Annual,
    };
    let preview = session.preview_plan_change(annual).await.unwrap();
    assert_eq!(preview.effective, PlanChangeEffective::Immediate);
    assert_eq!(preview.immediate_charge_amount.as_deref(), Some("3000"));
    let call = last_call(&transport);
    assert_eq!(call.method, "POST");
    assert!(call.url.ends_with("/auth/billing/change-plan/preview"));
    assert_eq!(
        body_json(&call),
        json!({ "plan": "plus", "cadence": "annual" })
    );

    assert_eq!(session.change_plan(annual).await.unwrap().plan, "believer");
    let call = last_call(&transport);
    assert!(call.url.ends_with("/auth/billing/change-plan"));
    assert_eq!(
        body_json(&call),
        json!({ "plan": "plus", "cadence": "annual" })
    );

    // An App Store subscription keeps its status and code, so the caller can say where to change it.
    match session.change_plan(annual).await {
        Err(ApiError::Status {
            status: 409,
            code: Some(code),
            ..
        }) => assert_eq!(code, "BILLING_MANAGED_BY_APP_STORE"),
        other => panic!("expected a 409 status, got {other:?}"),
    }
}

const ANNUAL_PLUS: PlanChangeTarget = PlanChangeTarget {
    plan: PlanChangeTier::Plus,
    cadence: PlanChangeCadence::Annual,
};

/// The server answers a declined charge with a 502 (`paddle-billing.ts:469-479`):
/// a resend could charge again, so a plan change is sent once, as on Electron.
#[tokio::test]
async fn a_plan_change_502_is_not_resent() {
    let (session, transport) = signed_in(vec![
        error_response(502, "INTERNAL_ERROR", "payment failed"),
        response(200, BELIEVER),
    ])
    .await;

    assert!(matches!(
        session.change_plan(ANNUAL_PLUS).await,
        Err(ApiError::Status { status: 502, .. })
    ));
    assert_eq!(transport.calls_to("/auth/billing/change-plan").len(), 1);
}

/// A lost response may hide a change that went through; a resend would answer
/// `409 Already on this plan` and hide the outcome the caller must reconcile.
#[tokio::test]
async fn a_plan_change_timeout_is_returned_not_resent() {
    let (session, transport) = signed_in(vec![
        Err(TransportError::Timeout { elapsed_ms: 30_000 }),
        error_response(409, "CONFLICT", "Already on this plan."),
    ])
    .await;

    assert!(matches!(
        session.change_plan(ANNUAL_PLUS).await,
        Err(ApiError::Transport {
            source: TransportError::Timeout { .. }
        })
    ));
    assert_eq!(transport.calls_to("/auth/billing/change-plan").len(), 1);
}

//! The new device's half of chapter 03, behind the scripted transport.
//!
//! Every case here is the phone's side of a link with a fake desktop played by
//! the test: the "desktop" holds the initiator's ephemeral secret and seals the
//! master key exactly as §3.9 and §3.10 say it must, and the assertions are
//! about what the core did with what it received. Nothing reaches a network.
//!
//! The `complete` response cannot be scripted before the run, because it is
//! sealed under a shared secret that does not exist until the core has
//! generated its ephemeral key and posted the public half. So each test scans
//! first, reads the posted key out of the recorded request, and only then
//! pushes the answer.

#[allow(unused_imports)]
use crate::http_fakes;

#[path = "device_link/reset.rs"]
mod reset;

use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use http_fakes::{FakeSecureStore, FakeTransport, body_json, error_response, response};
use memry_core::api::auth::{AuthSession, DeviceDescriptor};
use memry_core::api::errors::ApiError;
use memry_core::api::linking::{DeviceLink, LinkingPoll, POLL_BUDGET_REQUESTS};
use memry_core::crypto::sodium;
use memry_core::protocol::account::VaultSummary;
use memry_core::protocol::auth::DevicePlatform;
use memry_core::protocol::linking::{
    self, LinkingError, LinkingSubkeys, MasterKeyBlock, confirm_mac, linking_proof_message,
    scan_confirm_message, vault_transfer_confirm_message, verify_confirm_mac, verify_scan_mac,
};
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};

const SESSION: &str = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
const SECRET: [u8; 32] = [0x11; 32];
const MASTER_KEY: [u8; 32] = [0x42; 32];
/// What `UIDevice.name` gives a phone without the user-assigned-name
/// entitlement: the model, never what someone called their phone.
const DEVICE_NAME: &str = "iPhone";

/// The desktop's half: the initiator's ephemeral pair, and the QR it printed.
struct Desktop {
    public_b64: String,
    secret: zeroize::Zeroizing<Vec<u8>>,
    expires_at: u64,
}

impl Desktop {
    fn new() -> Self {
        let (public, secret) = linking::ephemeral_keypair().expect("initiator pair");
        Self {
            public_b64: BASE64_STANDARD.encode(&public),
            secret,
            expires_at: now_s() + 300,
        }
    }

    fn qr(&self) -> String {
        self.qr_with(SESSION, &BASE64_STANDARD.encode(SECRET), self.expires_at)
    }

    fn qr_with(&self, session_id: &str, secret_b64: &str, expires_at: u64) -> String {
        format!(
            r#"{{"sessionId":"{session_id}","ephemeralPublicKey":"{}","linkingSecret":"{secret_b64}","expiresAt":{expires_at}}}"#,
            self.public_b64
        )
    }

    /// The subkeys §3.5 says both sides reach independently.
    fn subkeys(&self, device_public_b64: &str) -> LinkingSubkeys {
        let device_public = BASE64_STANDARD.decode(device_public_b64).expect("base64");
        let shared = linking::shared_secret(&self.secret, &device_public).expect("agreement");
        linking::derive_subkeys(&shared).expect("subkeys")
    }
}

fn now_s() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("clock")
        .as_secs()
}

fn link_over(transport: Arc<FakeTransport>, store: Arc<FakeSecureStore>) -> Arc<DeviceLink> {
    link_named(transport, store, DEVICE_NAME)
}

/// The same client with a chosen `deviceName`, for the two cases that are
/// about the name itself.
fn link_named(
    transport: Arc<FakeTransport>,
    store: Arc<FakeSecureStore>,
    device_name: &str,
) -> Arc<DeviceLink> {
    Arc::new(
        DeviceLink::new(
            transport,
            store,
            "https://sync.example".to_string(),
            // `CLIENT_PLATFORMS` (chapter 11) — the `x-memry-client` half.
            "ios".to_string(),
            "1.0.0".to_string(),
            device_name.to_string(),
            // Chapter 02 §2.12's registration enum. A different list that
            // happens to read the same on a phone.
            DevicePlatform::Ios,
            None,
        )
        .expect("a device link"),
    )
}

fn restored_phone(transport: Arc<FakeTransport>, store: Arc<FakeSecureStore>) -> AuthSession {
    let refresh = http_fakes::jwt(serde_json::json!({
        "sub": "user-1", "exp": 4_102_444_800u64, "type": "refresh"
    }));
    store.put_text(SecureStoreKey::RefreshToken, &refresh);
    store.put_text(SecureStoreKey::AccessToken, "access-1");
    let session = AuthSession::new(
        transport.clone(),
        store.clone(),
        "https://sync.example".to_string(),
        "ios".to_string(),
        DeviceDescriptor {
            name: DEVICE_NAME.to_string(),
            platform: DevicePlatform::Ios,
            form_factor: None,
            os_version: None,
            app_version: "1.0.0".to_string(),
            vault_id: None,
        },
        None,
    )
    .expect("a session");
    session.restore().expect("restore the signed-in phone");
    session
}

/// A link built beside a signed-in session, as the phone builds it (#6319).
fn link_signed_in(transport: Arc<FakeTransport>, store: Arc<FakeSecureStore>) -> Arc<DeviceLink> {
    let session = restored_phone(transport.clone(), store.clone());
    Arc::new(
        DeviceLink::new(
            transport,
            store,
            "https://sync.example".to_string(),
            "ios".to_string(),
            "1.0.0".to_string(),
            DEVICE_NAME.to_string(),
            DevicePlatform::Ios,
            Some(Arc::new(session)),
        )
        .expect("a device link"),
    )
}

/// The `/scan` body the core posted.
fn scan_body(transport: &FakeTransport) -> serde_json::Value {
    let calls = transport.calls_to("/auth/linking/scan");
    assert_eq!(calls.len(), 1, "exactly one scan request");
    body_json(&calls[0])
}

fn text(body: &serde_json::Value, name: &str) -> String {
    body[name]
        .as_str()
        .unwrap_or_else(|| panic!("{name}"))
        .to_string()
}

/// An approved `complete` body, sealed the way §3.9 and §3.10 require.
fn approved_body(
    session_id: &str,
    subkeys: &LinkingSubkeys,
    master_key: &[u8],
    vaults: Option<&str>,
) -> String {
    let (block, key_confirm) =
        linking::send_master_key(session_id, master_key, subkeys, &[0x33u8; 24])
            .expect("sealed master key");
    let mut body = serde_json::json!({
        "success": true,
        "encryptedMasterKey": block.encrypted_master_key_b64,
        "encryptedKeyNonce": block.encrypted_key_nonce_b64,
        "keyConfirm": BASE64_STANDARD.encode(key_confirm),
    });
    if let Some(plaintext) = vaults {
        let nonce = [0x44u8; 24];
        let aad = format!("vault-transfer-v1:{session_id}");
        let ciphertext = sodium::aead_encrypt(
            plaintext.as_bytes(),
            Some(aad.as_bytes()),
            &nonce,
            &subkeys.encryption,
        )
        .expect("sealed transfer");
        let ciphertext_b64 = BASE64_STANDARD.encode(&ciphertext);
        let message =
            vault_transfer_confirm_message(session_id, &ciphertext_b64).expect("confirm message");
        body["encryptedVaultTransfer"] = ciphertext_b64.into();
        body["encryptedVaultTransferNonce"] = BASE64_STANDARD.encode(nonce).into();
        body["vaultTransferConfirm"] = BASE64_STANDARD
            .encode(confirm_mac(&message, &subkeys.mac).expect("tag"))
            .into();
    }
    body.to_string()
}

/// `409 LINKING_INVALID_TRANSITION` — §3.12's "keep polling".
fn not_yet_approved()
-> Result<memry_core::seams::transport::HttpResponse, memry_core::api::errors::TransportError> {
    error_response(409, "LINKING_INVALID_TRANSITION", "not approved yet")
}

// ---------------------------------------------------------------------------
// scan, §3.3 and §3.7
// ---------------------------------------------------------------------------

/// The one body carries both scan-channel tags and the confirm-channel tag,
/// and `scanProof` and `newDeviceConfirm` cover **identical** CBOR bytes under
/// different keys and different primitives (§3.7).
#[tokio::test]
async fn scan_posts_both_mac_families_over_the_same_proof() {
    let desktop = Desktop::new();
    let transport = FakeTransport::new(vec![response(200, r#"{"success":true}"#)]);
    let link = link_over(transport.clone(), FakeSecureStore::new());

    let scanned = link.scan(desktop.qr()).await.expect("scan");
    let body = scan_body(&transport);

    // §3.3: echoed byte-exact, string for string.
    assert_eq!(text(&body, "linkingSecret"), BASE64_STANDARD.encode(SECRET));

    let device_public_b64 = text(&body, "newDevicePublicKey");
    let proof = linking_proof_message(SESSION, &device_public_b64).expect("proof");
    let confirm =
        scan_confirm_message(SESSION, &desktop.public_b64, &device_public_b64).expect("confirm");
    let subkeys = desktop.subkeys(&device_public_b64);

    // The server verifies these two, under the decoded 32 bytes.
    verify_scan_mac(&proof, &text(&body, "scanProof"), &SECRET).expect("scanProof");
    verify_scan_mac(&confirm, &text(&body, "scanConfirm"), &SECRET).expect("scanConfirm");
    // Only the peer device verifies this one, under `memrymac`.
    verify_confirm_mac(&proof, &text(&body, "newDeviceConfirm"), &subkeys.mac)
        .expect("newDeviceConfirm");

    // §3.6: both sides reach the same six digits from the raw scalarmult.
    assert_eq!(scanned.sas_code.len(), 6);
    assert!(scanned.sas_code.chars().all(|c| c.is_ascii_digit()));
    assert_eq!(
        scanned.sas_code,
        linking::sas_code_from_key(&subkeys.sas).expect("desktop sas")
    );
    // §3.4: the server's `expiresAt`, not 300 seconds from now.
    assert_eq!(scanned.expires_at, desktop.expires_at as i64);
    assert_eq!(text(&body, "sessionId"), SESSION);
}

/// **The wire shape of `POST /auth/linking/scan`, pinned key by key.**
///
/// This is the test spec-defect 140 did not have. Every other case in this
/// file scripts its own server, so every one of them passed for months against
/// a body the real route rejects with a bare `400 VALIDATION_ERROR` — the
/// failure was invisible precisely because the fake transport validates
/// nothing. What a scripted server cannot check is the **set of keys**, so
/// that is what is checked here and nothing else.
///
/// **Pinned to `apps/sync-server/src/routes/linking.ts:50-59`**, the route's
/// own `ScanLinkingSchema`. That list is a **copy of a schema this repository
/// does not own**: `apps/sync-server` is out of this feature's scope, the
/// exported `ScanLinkingRequestSchema`
/// (`packages/contracts/src/linking-api.ts:19-26`) declares only six of the
/// eight and is the thing that is wrong, and chapter 03 §3.1 writes out no
/// body at all. So this assertion cannot be derived from anything importable,
/// and it will not notice if the server adds a ninth field. What it does catch
/// is the drift that actually happened — the core quietly sending fewer keys
/// than the route requires — and it fails at `cargo test` rather than on
/// somebody's phone.
#[tokio::test]
async fn the_scan_body_carries_exactly_the_keys_the_route_requires() {
    let desktop = Desktop::new();
    let transport = FakeTransport::new(vec![response(200, r#"{"success":true}"#)]);
    let link = link_over(transport.clone(), FakeSecureStore::new());

    link.scan(desktop.qr()).await.expect("scan");

    let body = scan_body(&transport);
    let mut keys: Vec<&str> = body
        .as_object()
        .expect("a JSON object")
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        [
            "deviceName",
            "devicePlatform",
            "linkingSecret",
            "newDeviceConfirm",
            "newDevicePublicKey",
            "scanConfirm",
            "scanProof",
            "sessionId",
        ],
        "the exact key set of ScanLinkingSchema, routes/linking.ts:50-59"
    );

    // The two the core used to omit. `devicePlatform` is chapter 02 §2.12's
    // registration enum, lowercase on the wire, and **not** `CLIENT_PLATFORMS`
    // — which is why it is a separate constructor parameter and not the
    // `client_platform` the same object already holds.
    assert_eq!(text(&body, "deviceName"), DEVICE_NAME);
    assert_eq!(text(&body, "devicePlatform"), "ios");
}

/// #6319: a signed-in phone names its account on `scan`, so the server can
/// refuse a code shown by another account. `complete` stays unauthenticated,
/// and a phone with no session sends no header at all.
#[tokio::test]
async fn scan_carries_the_session_token_and_complete_does_not() {
    let desktop = Desktop::new();
    let transport = FakeTransport::new(vec![
        response(200, r#"{"success":true}"#),
        not_yet_approved(),
    ]);
    let link = link_signed_in(transport.clone(), FakeSecureStore::new());

    link.scan(desktop.qr()).await.expect("scan");
    link.poll_once().await.expect("poll");

    let scan = &transport.calls_to("/auth/linking/scan")[0];
    assert_eq!(
        scan.headers.get("authorization").map(String::as_str),
        Some("Bearer access-1")
    );
    let complete = &transport.calls_to("/auth/linking/complete")[0];
    assert!(!complete.headers.contains_key("authorization"));

    let signed_out = FakeTransport::new(vec![response(200, r#"{"success":true}"#)]);
    link_over(signed_out.clone(), FakeSecureStore::new())
        .scan(Desktop::new().qr())
        .await
        .expect("scan");
    assert!(
        !signed_out.calls_to("/auth/linking/scan")[0]
            .headers
            .contains_key("authorization")
    );
}

/// A desktop's link: signed in by email code, not yet registered (#6319).
async fn link_setup_pending(transport: Arc<FakeTransport>) -> DeviceLink {
    let store = FakeSecureStore::new();
    let session = Arc::new(
        AuthSession::new(
            transport.clone(),
            store.clone(),
            "https://sync.example".to_string(),
            "desktop".to_string(),
            DeviceDescriptor {
                name: "Mac".to_string(),
                platform: DevicePlatform::Macos,
                form_factor: None,
                os_version: None,
                app_version: "1.0.0".to_string(),
                vault_id: None,
            },
            None,
        )
        .expect("a session"),
    );
    session
        .request_email_code("kaan@example.com".to_string())
        .await
        .expect("code");
    session
        .verify_email_code("123456".to_string())
        .await
        .expect("setup token");
    DeviceLink::new(
        transport.clone(),
        FakeSecureStore::new(),
        "https://sync.example".to_string(),
        "desktop".to_string(),
        "1.0.0".to_string(),
        "Mac".to_string(),
        DevicePlatform::Macos,
        Some(session),
    )
    .expect("a device link")
}

/// #6319: a desktop scans before it registers, so its sign-in holds only the
/// setup token. That token names the account on `scan`; `complete` stays
/// unauthenticated.
#[tokio::test]
async fn a_device_waiting_for_setup_scans_with_its_setup_token() {
    let setup = http_fakes::jwt(serde_json::json!({
        "sub": "user-1", "jti": "jti-1", "exp": 4_102_444_800u64, "type": "setup"
    }));
    let transport = FakeTransport::new(vec![
        response(200, r#"{"success":true,"expiresIn":600}"#),
        response(
            200,
            &format!(r#"{{"success":true,"setupToken":"{setup}"}}"#),
        ),
        response(200, r#"{"success":true}"#),
        not_yet_approved(),
    ]);
    let link = link_setup_pending(transport.clone()).await;

    link.scan(Desktop::new().qr()).await.expect("scan");
    link.poll_once().await.expect("poll");

    let scan = &transport.calls_to("/auth/linking/scan")[0];
    assert_eq!(
        scan.headers.get("authorization").map(String::as_str),
        Some(format!("Bearer {setup}").as_str())
    );
    let complete = &transport.calls_to("/auth/linking/complete")[0];
    assert!(!complete.headers.contains_key("authorization"));
}

/// #6319: an expired setup token is not sent, so the scan links as it did
/// before and the registration after it reports the expiry.
#[tokio::test]
async fn an_expired_setup_token_scans_unnamed() {
    let setup = http_fakes::jwt(serde_json::json!({
        "sub": "user-1", "jti": "jti-1", "exp": 1u64, "type": "setup"
    }));
    let transport = FakeTransport::new(vec![
        response(200, r#"{"success":true,"expiresIn":600}"#),
        response(
            200,
            &format!(r#"{{"success":true,"setupToken":"{setup}"}}"#),
        ),
        response(200, r#"{"success":true}"#),
    ]);
    let link = link_setup_pending(transport.clone()).await;

    link.scan(Desktop::new().qr()).await.expect("scan");

    let scan = &transport.calls_to("/auth/linking/scan")[0];
    assert!(!scan.headers.contains_key("authorization"));
}

/// #6319: the account refusal ends the attempt with nothing pending, so the
/// next code from the right account scans at once.
#[tokio::test]
async fn an_account_mismatch_leaves_no_session_pending() {
    let transport = FakeTransport::new(vec![error_response(
        403,
        "LINKING_ACCOUNT_MISMATCH",
        "different account",
    )]);
    let link = link_signed_in(transport, FakeSecureStore::new());

    let refused = link.scan(Desktop::new().qr()).await;

    assert!(matches!(
        refused,
        Err(LinkingError::Api { source: ApiError::Status { status: 403, ref code, .. } })
            if code.as_deref() == Some("LINKING_ACCOUNT_MISMATCH")
    ));
    assert!(!link.is_pending());
}

/// The route's `min(1)`/`max(100)` on `deviceName`, honoured by the client
/// rather than discovered as a `400`.
///
/// An empty name is refused **before** a client exists, because a shell that
/// cannot name its device would otherwise spend a whole 300-second window
/// learning that from a sentence that says nothing. An over-long one is
/// truncated instead: the field is a label a human reads on the approving
/// computer, and refusing to link a machine with a long hostname is the worse
/// of the two failures.
#[tokio::test]
async fn the_device_name_is_refused_when_empty_and_truncated_when_too_long() {
    let transport = FakeTransport::new(vec![]);
    let refused = DeviceLink::new(
        transport.clone(),
        FakeSecureStore::new(),
        "https://sync.example".to_string(),
        "ios".to_string(),
        "1.0.0".to_string(),
        String::new(),
        DevicePlatform::Ios,
        None,
    );
    let refused = refused.err();
    assert!(
        matches!(refused, Some(ApiError::InvalidClientIdentity { .. })),
        "an empty deviceName is refused locally, got {refused:?}"
    );
    assert_eq!(transport.calls_to("/auth/linking/scan").len(), 0);

    let desktop = Desktop::new();
    let transport = FakeTransport::new(vec![response(200, r#"{"success":true}"#)]);
    let long = "é".repeat(140);
    let link = link_named(transport.clone(), FakeSecureStore::new(), &long);
    link.scan(desktop.qr()).await.expect("scan");

    let sent = text(&scan_body(&transport), "deviceName");
    // 100 characters, and still every byte of a whole character.
    assert_eq!(sent.chars().count(), 100);
    assert_eq!(sent, "é".repeat(100));
}

/// §3.3: the length check is the client's, and it happens before the request.
/// §3.8: an expired session is refused before any crypto. A malformed payload
/// is a third, distinct refusal. **None of the three sends anything.**
#[tokio::test]
async fn each_bad_qr_payload_is_its_own_refusal_and_costs_no_request() {
    let desktop = Desktop::new();
    let transport = FakeTransport::new(vec![]);
    let link = link_over(transport.clone(), FakeSecureStore::new());

    let short = desktop.qr_with(
        SESSION,
        &BASE64_STANDARD.encode([0x11u8; 31]),
        desktop.expires_at,
    );
    assert_eq!(
        link.scan(short).await,
        Err(LinkingError::InvalidLength {
            what: "linkingSecret".into(),
            expected: 32,
            actual: 31,
        })
    );

    let expired = desktop.qr_with(SESSION, &BASE64_STANDARD.encode(SECRET), now_s() - 1);
    assert_eq!(link.scan(expired).await, Err(LinkingError::SessionExpired));

    assert_eq!(
        link.scan("{".to_string()).await,
        Err(LinkingError::InvalidQrPayload {
            what: "not JSON".into()
        })
    );

    let not_a_uuid = desktop.qr_with(
        "session-1",
        &BASE64_STANDARD.encode(SECRET),
        desktop.expires_at,
    );
    assert_eq!(
        link.scan(not_a_uuid).await,
        Err(LinkingError::InvalidQrPayload {
            what: "sessionId is not a UUID".into()
        })
    );

    assert_eq!(transport.call_count(), 0, "no request leaves the device");
    assert!(!link.is_pending());
}

/// A second QR while one is pending is refused rather than silently replacing
/// the first — and refused with its own variant, not with `NotScanned`.
#[tokio::test]
async fn a_second_scan_is_refused_while_one_is_pending() {
    let desktop = Desktop::new();
    let transport = FakeTransport::new(vec![response(200, r#"{"success":true}"#)]);
    let link = link_over(transport.clone(), FakeSecureStore::new());

    link.scan(desktop.qr()).await.expect("first scan");
    assert_eq!(
        link.scan(desktop.qr()).await.unwrap_err(),
        LinkingError::AlreadyScanned
    );
    assert_eq!(transport.call_count(), 1);
}

/// A pending session whose window closed does not block the next code. The
/// phone's poll can stop before the window closes, and nothing else clears the
/// session, so refusing here refused every later code without a request.
#[tokio::test]
async fn an_expired_pending_session_gives_way_to_a_new_scan() {
    let first = Desktop::new();
    let transport = FakeTransport::new(vec![
        response(200, r#"{"success":true}"#),
        response(200, r#"{"success":true}"#),
    ]);
    let link = link_over(transport.clone(), FakeSecureStore::new());

    let closing = first.qr_with(SESSION, &BASE64_STANDARD.encode(SECRET), now_s());
    link.scan(closing).await.expect("first scan");
    tokio::time::sleep(std::time::Duration::from_millis(1_100)).await;

    let scanned = link.scan(Desktop::new().qr()).await.expect("second scan");
    assert_eq!(scanned.session_id, SESSION);
    assert_eq!(transport.call_count(), 2);
    assert!(link.is_pending());
}

// ---------------------------------------------------------------------------
// complete, §3.9 and §3.10
// ---------------------------------------------------------------------------

/// The happy path: the master key lands in the secure store and **never** in a
/// return value, and §3.10's transferred vault list comes back.
#[tokio::test]
async fn a_completed_link_stores_the_master_key_and_returns_the_vaults() {
    let desktop = Desktop::new();
    let transport = FakeTransport::new(vec![response(200, r#"{"success":true}"#)]);
    let store = FakeSecureStore::new();
    let link = link_over(transport.clone(), store.clone());

    link.scan(desktop.qr()).await.expect("scan");
    let subkeys = desktop.subkeys(&text(&scan_body(&transport), "newDevicePublicKey"));

    // §3.12: the poll before approval is a 409, and it is not a failure.
    transport.push(not_yet_approved());
    assert_eq!(
        link.poll_once().await.expect("a poll"),
        LinkingPoll::AwaitingApproval
    );
    assert_eq!(
        store.get(SecureStoreKey::MasterKey).expect("store"),
        None,
        "nothing is stored before approval"
    );

    transport.push(response(
        200,
        &approved_body(
            SESSION,
            &subkeys,
            &MASTER_KEY,
            Some(r#"{"version":1,"vaults":[{"vaultUuid":"vault-a"},{"vaultUuid":"vault-b"}]}"#),
        ),
    ));
    assert_eq!(
        link.poll_once().await.expect("a completed link"),
        LinkingPoll::Linked {
            vaults: vec![
                VaultSummary {
                    id: "vault-a".into(),
                    name: None,
                    encrypted_name: None,
                    name_nonce: None,
                    encrypted_icon: None,
                    icon_nonce: None,
                    icon_updated_at: None,
                },
                VaultSummary {
                    id: "vault-b".into(),
                    name: None,
                    encrypted_name: None,
                    name_nonce: None,
                    encrypted_icon: None,
                    icon_nonce: None,
                    icon_updated_at: None,
                },
            ]
        }
    );
    assert_eq!(
        store.get(SecureStoreKey::MasterKey).expect("store"),
        Some(MASTER_KEY.to_vec())
    );
    // The session is spent, so a further poll is not a second link.
    assert!(!link.is_pending());
    assert_eq!(
        link.poll_once().await.unwrap_err(),
        LinkingError::NotScanned
    );

    // Both routes are unauthenticated (§3.1).
    for call in transport.calls() {
        assert!(
            !call.headers.contains_key("authorization"),
            "{} must carry no Authorization header",
            call.url
        );
    }
}

/// §3.10: an absent block is an empty list and not a failure.
#[tokio::test]
async fn an_absent_vault_transfer_completes_with_an_empty_list() {
    let desktop = Desktop::new();
    let transport = FakeTransport::new(vec![response(200, r#"{"success":true}"#)]);
    let store = FakeSecureStore::new();
    let link = link_over(transport.clone(), store.clone());

    link.scan(desktop.qr()).await.expect("scan");
    let subkeys = desktop.subkeys(&text(&scan_body(&transport), "newDevicePublicKey"));
    transport.push(response(
        200,
        &approved_body(SESSION, &subkeys, &MASTER_KEY, None),
    ));

    assert_eq!(
        link.poll_once().await.expect("a completed link"),
        LinkingPoll::Linked { vaults: Vec::new() }
    );
    assert_eq!(
        store.get(SecureStoreKey::MasterKey).expect("store"),
        Some(MASTER_KEY.to_vec())
    );
}

/// §3.9: `keyConfirm` is verified **before** the master key is decrypted, so a
/// peer that does not hold the shared secret never gets a key stored.
#[tokio::test]
async fn a_bad_key_confirm_fails_the_link_and_stores_nothing() {
    let desktop = Desktop::new();
    let transport = FakeTransport::new(vec![response(200, r#"{"success":true}"#)]);
    let store = FakeSecureStore::new();
    let link = link_over(transport.clone(), store.clone());

    link.scan(desktop.qr()).await.expect("scan");
    let subkeys = desktop.subkeys(&text(&scan_body(&transport), "newDevicePublicKey"));
    let mut body: serde_json::Value =
        serde_json::from_str(&approved_body(SESSION, &subkeys, &MASTER_KEY, None)).expect("json");
    body["keyConfirm"] = BASE64_STANDARD.encode([0u8; 32]).into();
    transport.push(response(200, &body.to_string()));

    assert_eq!(
        link.poll_once().await.unwrap_err(),
        LinkingError::ConfirmMacInvalid
    );
    assert_eq!(store.get(SecureStoreKey::MasterKey).expect("store"), None);
    // §3.9: the session is cleared, so the subkeys are gone with it.
    assert!(!link.is_pending());
}

/// §3.10: vault transfer is **hard-fail**. A block that fails its MAC fails the
/// whole link, even though the master key block above it verified perfectly.
#[tokio::test]
async fn a_bad_vault_transfer_fails_the_link_and_stores_nothing() {
    let desktop = Desktop::new();
    let transport = FakeTransport::new(vec![response(200, r#"{"success":true}"#)]);
    let store = FakeSecureStore::new();
    let link = link_over(transport.clone(), store.clone());

    link.scan(desktop.qr()).await.expect("scan");
    let subkeys = desktop.subkeys(&text(&scan_body(&transport), "newDevicePublicKey"));
    let mut body: serde_json::Value = serde_json::from_str(&approved_body(
        SESSION,
        &subkeys,
        &MASTER_KEY,
        Some(r#"{"version":1,"vaults":[{"vaultUuid":"vault-a"}]}"#),
    ))
    .expect("json");
    body["vaultTransferConfirm"] = BASE64_STANDARD.encode([0u8; 32]).into();
    transport.push(response(200, &body.to_string()));

    assert_eq!(
        link.poll_once().await.unwrap_err(),
        LinkingError::ConfirmMacInvalid
    );
    assert_eq!(
        store.get(SecureStoreKey::MasterKey).expect("store"),
        None,
        "§3.10: a failing transfer must not leave a key behind"
    );
    assert!(!link.is_pending());
}

/// A 200 that carries no block is a malformed response, never a link that
/// quietly completed with no key.
#[tokio::test]
async fn a_success_with_no_master_key_is_reported_rather_than_ignored() {
    let desktop = Desktop::new();
    let transport = FakeTransport::new(vec![response(200, r#"{"success":true}"#)]);
    let store = FakeSecureStore::new();
    let link = link_over(transport.clone(), store.clone());

    link.scan(desktop.qr()).await.expect("scan");
    transport.push(response(200, r#"{"success":true}"#));

    assert!(matches!(
        link.poll_once().await.unwrap_err(),
        LinkingError::Api {
            source: memry_core::api::errors::ApiError::MalformedResponse { .. }
        }
    ));
    assert_eq!(store.get(SecureStoreKey::MasterKey).expect("store"), None);
}

// ---------------------------------------------------------------------------
// the budget and the window, §3.4 and §3.11.3
// ---------------------------------------------------------------------------

/// A poll with nothing scanned is `NotScanned`, and it is not a request.
#[tokio::test]
async fn polling_before_scanning_is_its_own_refusal() {
    let transport = FakeTransport::new(vec![]);
    let link = link_over(transport.clone(), FakeSecureStore::new());
    assert_eq!(
        link.poll_once().await.unwrap_err(),
        LinkingError::NotScanned
    );
    assert_eq!(transport.call_count(), 0);
}

/// §3.4: 30 requests per 60 seconds per session. The thirty-first is refused
/// **without a request**, which is the whole point — a client that exceeded the
/// budget would spend the rest of its 300 s window on 429s.
#[tokio::test]
async fn the_poll_budget_is_enforced_before_the_request() {
    let desktop = Desktop::new();
    let transport = FakeTransport::new(vec![response(200, r#"{"success":true}"#)]);
    let link = link_over(transport.clone(), FakeSecureStore::new());
    link.scan(desktop.qr()).await.expect("scan");

    for _ in 0..POLL_BUDGET_REQUESTS {
        transport.push(not_yet_approved());
        assert_eq!(
            link.poll_once().await.expect("a poll"),
            LinkingPoll::AwaitingApproval
        );
    }
    let spent = transport.call_count();
    assert!(matches!(
        link.poll_once().await.unwrap_err(),
        LinkingError::PollBudgetExhausted { .. }
    ));
    assert_eq!(
        transport.call_count(),
        spent,
        "the refusal costs no request"
    );
    // The session survives a spent budget: §3.4's window outlives it.
    assert!(link.is_pending());
}

/// §3.11.3: on `LINKING_IP_MISMATCH` a client MUST zero the linking subkeys and
/// MUST NOT retry. Dropping the session is how both are done here.
#[tokio::test]
async fn a_permanent_refusal_clears_the_session_and_a_rate_limit_does_not() {
    let desktop = Desktop::new();
    let transport = FakeTransport::new(vec![response(200, r#"{"success":true}"#)]);
    let link = link_over(transport.clone(), FakeSecureStore::new());
    link.scan(desktop.qr()).await.expect("scan");

    // A 429 is transient: the session stays and the next poll is ordinary.
    transport.push(error_response(429, "RATE_LIMITED", "slow down"));
    assert!(matches!(
        link.poll_once().await.unwrap_err(),
        LinkingError::Api {
            source: memry_core::api::errors::ApiError::RateLimited { .. }
        }
    ));
    assert!(
        link.is_pending(),
        "a rate limit is not the end of a session"
    );

    transport.push(error_response(
        403,
        "LINKING_IP_MISMATCH",
        "scanner ip changed",
    ));
    assert!(link.poll_once().await.is_err());
    assert!(!link.is_pending());
    assert_eq!(
        link.poll_once().await.unwrap_err(),
        LinkingError::NotScanned
    );
}

/// The three subkeys go when the user backs out, and `cancel` on nothing is not
/// an error.
#[tokio::test]
async fn cancel_abandons_a_pending_session() {
    let desktop = Desktop::new();
    let transport = FakeTransport::new(vec![response(200, r#"{"success":true}"#)]);
    let link = link_over(transport.clone(), FakeSecureStore::new());

    link.cancel();
    link.scan(desktop.qr()).await.expect("scan");
    assert!(link.is_pending());
    link.cancel();
    assert!(!link.is_pending());
    assert_eq!(
        link.poll_once().await.unwrap_err(),
        LinkingError::NotScanned
    );
}

/// A master key block that is not 32 bytes after decryption is refused, so a
/// peer cannot install a key of a length nothing else in the product accepts.
#[tokio::test]
async fn a_master_key_of_the_wrong_length_is_refused() {
    let desktop = Desktop::new();
    let transport = FakeTransport::new(vec![response(200, r#"{"success":true}"#)]);
    let store = FakeSecureStore::new();
    let link = link_over(transport.clone(), store.clone());

    link.scan(desktop.qr()).await.expect("scan");
    let subkeys = desktop.subkeys(&text(&scan_body(&transport), "newDevicePublicKey"));

    // Sealed and MAC'd correctly — only the plaintext length is wrong.
    let short = [0x42u8; 16];
    let ciphertext =
        sodium::aead_encrypt(&short, None, &[0x33u8; 24], &subkeys.encryption).expect("sealed");
    let block = MasterKeyBlock {
        encrypted_master_key_b64: BASE64_STANDARD.encode(&ciphertext),
        encrypted_key_nonce_b64: BASE64_STANDARD.encode([0x33u8; 24]),
    };
    let message = memry_core::protocol::linking::key_confirm_message(
        SESSION,
        &block.encrypted_master_key_b64,
    )
    .expect("message");
    transport.push(response(
        200,
        &serde_json::json!({
            "success": true,
            "encryptedMasterKey": block.encrypted_master_key_b64,
            "encryptedKeyNonce": block.encrypted_key_nonce_b64,
            "keyConfirm": BASE64_STANDARD.encode(confirm_mac(&message, &subkeys.mac).expect("tag")),
        })
        .to_string(),
    ));

    assert_eq!(
        link.poll_once().await.unwrap_err(),
        LinkingError::InvalidLength {
            what: "master key".into(),
            expected: 32,
            actual: 16,
        }
    );
    assert_eq!(store.get(SecureStoreKey::MasterKey).expect("store"), None);
}

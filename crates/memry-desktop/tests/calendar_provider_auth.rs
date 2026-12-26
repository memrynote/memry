//! The Google tokens of device linking (`provider-auth-transfer.ts`): a block the Electron desktop
//! sealed (`fixtures/provider-auth-transfer.json`, written by running the real
//! `encryptGoogleProviderAuthTransfer`) opens in the core and imports into this device's keychain,
//! and a block this device seals reads back as the same transfer. The plaintext is peer data, so
//! its decode has a size cap, a depth bound and a property test. Fake tokens and keychain only.

use std::sync::Arc;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64;
use memry_core::protocol::linking::LinkingSubkeys;
use memry_core::protocol::linking::provider_auth::{
    ProviderAuthBlock, open_provider_auth, seal_provider_auth,
};
use memry_core::protocol::linking::routes::EncryptedBlock;
use memry_desktop::calendar_providers::credentials::ProviderCredentials;
use memry_desktop::calendar_providers::google::auth::{GoogleAuth, GoogleClientConfig};
use memry_desktop::calendar_providers::provider_auth::{
    self, DecodeError, GoogleToken, ImportReport, MAX_PLAINTEXT, decode, encode,
};
use memry_test_kit::{on_small_stack, proptest_config};
use proptest::prelude::*;
use serde_json::{Value, json};
use zeroize::Zeroizing;

use crate::caldav_server::dav::Secrets;

const SERVICE: &str = "com.memrynote.memry.calendar.google";

fn fixture() -> Value {
    serde_json::from_str(include_str!("fixtures/provider-auth-transfer.json")).unwrap()
}

fn text(value: &Value, key: &str) -> String {
    value[key].as_str().unwrap().to_owned()
}

fn fixture_keys(fixture: &Value) -> LinkingSubkeys {
    LinkingSubkeys {
        encryption: Zeroizing::new(B64.decode(text(fixture, "encKey")).unwrap()),
        mac: Zeroizing::new(B64.decode(text(fixture, "macKey")).unwrap()),
        sas: Zeroizing::new(vec![0; 32]),
    }
}

fn fixture_block(fixture: &Value) -> ProviderAuthBlock {
    ProviderAuthBlock {
        sealed: EncryptedBlock {
            ciphertext_b64: text(fixture, "encryptedProviderAuth"),
            nonce_b64: text(fixture, "encryptedProviderAuthNonce"),
            confirm_b64: text(fixture, "providerAuthConfirm"),
        },
        version: fixture["providerAuthVersion"].as_u64().unwrap(),
    }
}

fn auth(secrets: Arc<Secrets>) -> Arc<GoogleAuth> {
    let config = GoogleClientConfig {
        client_id: Some("cid.apps.googleusercontent.com".into()),
        client_secret: None,
    };
    GoogleAuth::new(
        config,
        memry_desktop::http::client(),
        Arc::new(ProviderCredentials::new(secrets, None)),
    )
}

fn secret(secrets: &Secrets, key: &str) -> Option<String> {
    secrets
        .get(SERVICE, key)
        .map(|v| String::from_utf8(v).unwrap())
}

#[tokio::test]
async fn an_electron_block_opens_and_imports_each_refresh_token() {
    let fixture = fixture();
    let session = text(&fixture, "sessionId");
    let plaintext = open_provider_auth(&session, &fixture_block(&fixture), &fixture_keys(&fixture))
        .expect("Electron's block opens");

    let tokens = decode(&plaintext).expect("Electron's plaintext reads");
    let read: Vec<(String, String)> = tokens
        .iter()
        .map(|t| (t.account_id.clone(), t.refresh_token.to_string()))
        .collect();
    let want: Vec<(String, String)> = fixture["transfer"]["providers"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| (text(p, "accountId"), text(p, "refreshToken")))
        .collect();
    assert_eq!(read, want);

    let secrets = Arc::new(Secrets::default());
    secrets.0.lock().unwrap().insert(
        (SERVICE.into(), "access-token-first@example.com".into()),
        b"stale".to_vec(),
    );
    let report = provider_auth::import(&auth(secrets.clone()), &plaintext).await;
    assert_eq!(
        report,
        ImportReport {
            imported: 2,
            failed: 0
        }
    );
    for (account, token) in &want {
        assert_eq!(
            secret(&secrets, &format!("refresh-token-{account}")).as_deref(),
            Some(token.as_str())
        );
        assert_eq!(secret(&secrets, &format!("access-token-{account}")), None);
    }
}

/// The block this desktop seals is the one Electron reads: the same plaintext shape under the
/// same AAD and tag, opened with the fixture's keys in another session id.
#[test]
fn a_block_sealed_here_reads_as_the_electron_transfer() {
    let fixture = fixture();
    let keys = fixture_keys(&fixture);
    let tokens: Vec<GoogleToken> = fixture["transfer"]["providers"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| {
            let refresh = Zeroizing::new(text(p, "refreshToken"));
            GoogleToken {
                account_id: text(p, "accountId"),
                refresh_token: refresh,
            }
        })
        .collect();
    let plaintext = encode(&tokens).expect("two accounts");
    let as_json: Value = serde_json::from_slice(&plaintext).unwrap();
    assert_eq!(
        as_json, fixture["transfer"],
        "Electron's schema, field for field"
    );

    let block = seal_provider_auth("s-2", &plaintext, &keys, &[5u8; 24]).expect("seal");
    let opened = open_provider_auth("s-2", &block, &keys).expect("open");
    assert_eq!(opened.as_slice(), plaintext.as_slice());
    assert!(encode(&[]).is_none(), "no accounts sends no block");
}

#[test]
fn the_decode_ignores_unknown_keys_and_refuses_a_bad_entry_whole() {
    let read = decode(
        br#"{"version":1,"extra":true,"providers":[{"provider":"google","accountId":"a","refreshToken":"r","scope":"x"}]}"#,
    )
    .expect("unknown keys are ignored, as zod's z.object does");
    assert_eq!(read.len(), 1);
    for refused in [
        json!({"version": 2, "providers": []}),
        json!({"version": 1}),
        json!({"version": 1, "providers": [{"provider": "outlook", "accountId": "a", "refreshToken": "r"}]}),
        json!({"version": 1, "providers": [{"provider": "google", "accountId": "", "refreshToken": "r"}]}),
        json!({"version": 1, "providers": [
            {"provider": "google", "accountId": "a", "refreshToken": "r"},
            {"provider": "google", "accountId": "b", "refreshToken": ""},
        ]}),
    ] {
        assert!(
            matches!(
                decode(refused.to_string().as_bytes()).map(|t| t.len()),
                Err(DecodeError::Invalid(_))
            ),
            "{refused}"
        );
    }
}

/// The size cap holds before any parse: a well-formed transfer one byte over is refused.
#[test]
fn a_plaintext_over_the_cap_is_refused_before_the_parse() {
    let head = r#"{"version":1,"providers":[{"provider":"google","accountId":"a","refreshToken":""#;
    let tail = r#""}]}"#;
    let token = "r".repeat(MAX_PLAINTEXT + 1 - head.len() - tail.len());
    let over = format!("{head}{token}{tail}");
    assert_eq!(over.len(), MAX_PLAINTEXT + 1);
    assert_eq!(
        decode(over.as_bytes()).map(|t| t.len()),
        Err(DecodeError::TooLarge(over.len()))
    );
    let at = format!("{head}{}{tail}", &token[1..]);
    assert_eq!(decode(at.as_bytes()).expect("at the cap").len(), 1);
}

/// Nesting as deep as the cap allows never overflows a 2 MiB stack. Under an unknown key the
/// decode skips it without recursing (serde_json's skip is iterative); where the schema reads
/// it, serde_json's recursion limit refuses it.
#[test]
fn deep_nesting_within_the_cap_never_overflows_a_small_stack() {
    let depth = (MAX_PLAINTEXT - 64) / 2;
    let nest = |key: &str| {
        format!(
            r#"{{"version":1,"providers":[],"{key}":{}{}}}"#,
            "[".repeat(depth),
            "]".repeat(depth)
        )
    };
    let skipped = nest("x");
    assert!(skipped.len() <= MAX_PLAINTEXT);
    let outcome = on_small_stack(move || decode(skipped.as_bytes()).map(|t| t.len()));
    assert_eq!(outcome, Ok(0), "an unknown key is skipped");

    let read = format!(
        r#"{{"version":1,"providers":{}{}}}"#,
        "[".repeat(depth),
        "]".repeat(depth)
    );
    assert!(read.len() <= MAX_PLAINTEXT);
    let outcome = on_small_stack(move || decode(read.as_bytes()).map(|t| t.len()));
    assert!(
        matches!(outcome, Err(DecodeError::Invalid(_))),
        "{outcome:?}"
    );
}

proptest! {
    #![proptest_config(proptest_config(256))]

    /// Any bytes decode or refuse without a panic, and never yield more accounts than bytes.
    #[test]
    fn any_plaintext_decodes_or_refuses(bytes in proptest::collection::vec(any::<u8>(), 0..512)) {
        if let Ok(tokens) = decode(&bytes) {
            prop_assert!(tokens.len() <= bytes.len());
        }
    }

    /// What this desktop encodes always decodes to the same accounts and tokens.
    #[test]
    fn an_encoded_transfer_decodes_back(
        accounts in proptest::collection::vec(("[a-z@.]{1,24}", "[ -~]{1,64}"), 1..8)
    ) {
        let tokens: Vec<GoogleToken> = accounts
            .iter()
            .map(|(a, r)| GoogleToken {
                account_id: a.clone(),
                refresh_token: Zeroizing::new(r.clone()),
            })
            .collect();
        let back = decode(&encode(&tokens).unwrap()).unwrap();
        let back: Vec<(String, String)> = back
            .into_iter()
            .map(|t| (t.account_id, t.refresh_token.to_string()))
            .collect();
        prop_assert_eq!(back, accounts);
    }
}

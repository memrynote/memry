//! Record envelope `cryptoVersion` handling (chapter 00 §0.2.1, #6954).
//!
//! Real `HttpClient`, real SQLite, real `envelope` parser/crypto, real `PullLoop`,
//! `SyncEngine`, `PackBootstrap`, `FirstSync`, and `ManifestCheck`.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use crate::driver_fakes::Desktop;
use crate::http_fakes::{FakeTransport, bytes_response, response};
use memry_core::api::errors::{ApiError, CryptoError, SyncError};
use memry_core::crdt::{BODY_FRAGMENT, update_log};
use memry_core::crypto::{keys, sodium};
use memry_core::protocol::envelope::{
    self, EnvelopeError, RecordEnvelope, RecordMaterial, RecordRequest, SyncOperation,
};
use memry_core::protocol::http::{ClientIdentity, HttpClient};
use memry_core::protocol::types::Declaration;
use memry_core::seams::reachability::{Reachability, ReachabilityObserver, Reachable};
use memry_core::storage::{Db, open_data};
use memry_core::sync::body_pull::{BodyPull, CrdtCipher, PackedUpdate};
use memry_core::sync::engine::{PushWave, SyncEngine};
use memry_core::sync::first_sync::{FirstSync, FirstSyncError, META_FIRST_SYNC_COMPLETED};
use memry_core::sync::first_sync_store::read_meta;
use memry_core::sync::hardening::manifest::ManifestCheck;
use memry_core::sync::outbox::{self, Change};
use memry_core::sync::pack_bootstrap::{
    META_RECORD_PACKS_DONE, PackBootstrap, RECORD_CHUNK_ENTRIES,
};
use memry_core::sync::pull::{PullError, PullLoop, RecordCipher};
use memry_core::sync::state::{PassTrigger, SyncState};
use memry_core::sync::store::{self, RECORD_CURSOR_SCOPE};
use serde_json::{Value as Json, json};
use sha2::{Digest as _, Sha256};
use yrs::{ReadTxn as _, StateVector, Transact as _, XmlFragment as _, XmlTextPrelim};

fn scratch_db(label: &str) -> Db {
    let dir = tempfile::Builder::new()
        .prefix(&format!("memry-crypto-version-{label}-"))
        .tempdir()
        .expect("create scratch directory")
        .keep();
    open_data(&dir.join("data.db")).expect("open data.db")
}

fn signed_v1_envelope(id: &str, content: &[u8]) -> (Json, Vec<u8>, Vec<u8>) {
    let vault_key = keys::derive_vault_key(&[9u8; 32]).expect("vault key");
    let (public_key, secret_key) = sodium::sign_seed_keypair(&[11u8; 32]).expect("keypair");
    let sealed = envelope::encrypt(
        &RecordRequest {
            id,
            item_type: "note",
            operation: SyncOperation::Create,
            content,
            vault_key: &vault_key,
            signing_secret_key: secret_key.as_slice(),
            signer_device_id: "device-a",
            clock: Some([("device-a".to_owned(), 1)].into()),
            state_vector: None,
            deleted_at: None,
        },
        &RecordMaterial::random(),
    )
    .expect("sealed");
    (
        envelope::to_json(&sealed.envelope),
        vault_key.to_vec(),
        public_key.to_vec(),
    )
}

struct RecordingCipher {
    vault_key: Vec<u8>,
    public_key: Vec<u8>,
    opened: Mutex<Vec<String>>,
}

impl RecordingCipher {
    fn new(vault_key: Vec<u8>, public_key: Vec<u8>) -> Arc<Self> {
        Arc::new(Self {
            vault_key,
            public_key,
            opened: Mutex::new(Vec::new()),
        })
    }

    fn opened(&self) -> Vec<String> {
        self.opened.lock().unwrap().clone()
    }
}

impl RecordCipher for RecordingCipher {
    fn open(&self, envelope: &RecordEnvelope) -> Result<Vec<u8>, EnvelopeError> {
        self.opened.lock().unwrap().push(envelope.id.clone());
        envelope::decrypt(envelope, &self.vault_key, &self.public_key)
    }
}

struct NoBodies;

impl CrdtCipher for NoBodies {
    fn open(&self, _update: &PackedUpdate<'_>) -> Result<Vec<u8>, EnvelopeError> {
        Err(EnvelopeError::SignatureInvalid)
    }
}

struct Online;

impl Reachability for Online {
    fn current(&self) -> Reachable {
        Reachable::Wifi
    }
    fn observe(&self, _observer: Arc<dyn ReachabilityObserver>) {}
}

struct CountingPush(AtomicUsize);

#[async_trait::async_trait]
impl PushWave for CountingPush {
    async fn pending(&self) -> Result<usize, ApiError> {
        Ok(1)
    }
    async fn drain(&self) -> Result<usize, ApiError> {
        self.0.fetch_add(1, Ordering::Relaxed);
        Ok(1)
    }
}

fn corrupt_count(db: &Db) -> i64 {
    db.call_blocking(|conn| {
        conn.query_row(
            "SELECT COUNT(*) FROM sync_items WHERE corrupt_at IS NOT NULL",
            [],
            |row| row.get(0),
        )
        .map_err(|e| memry_core::api::errors::StorageError::Failed {
            what: e.to_string(),
        })
    })
    .expect("count corrupt")
}

fn has_item(db: &Db, item_type: &str, id: &str) -> bool {
    db.call_blocking(|conn| {
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sync_items WHERE item_type = ?1 AND item_id = ?2",
                [item_type, id],
                |row| row.get(0),
            )
            .map_err(|e| memry_core::api::errors::StorageError::Failed {
                what: e.to_string(),
            })?;
        Ok(count > 0)
    })
    .expect("check item")
}

fn read_cursor(db: &Db) -> Option<String> {
    db.call_blocking(|conn| store::read_cursor(conn, RECORD_CURSOR_SCOPE))
        .expect("read cursor")
}

fn pull_for(transport: Arc<FakeTransport>, db: Db, cipher: Arc<dyn RecordCipher>) -> PullLoop {
    let http = HttpClient::new(
        transport,
        "https://sync.example",
        ClientIdentity::new("desktop", "1.0.0").expect("identity"),
    );
    PullLoop::new(Arc::new(http), db, Declaration::subscribed(), cipher)
}

/// Builds a chapter 08 `record` pack with each entry carrying `(id, sortKey, meta, blob)`.
fn record_pack(entries: &[(&str, i64, Json, Json)]) -> Vec<u8> {
    let write_text = |out: &mut Vec<u8>, value: &str| {
        out.extend((value.len() as u16).to_be_bytes());
        out.extend(value.as_bytes());
    };
    let mut payload = Vec::new();
    let mut index = Vec::new();
    for (id, cursor, meta, blob) in entries {
        let bytes = blob.to_string().into_bytes();
        index.push(0u8);
        write_text(&mut index, &format!("note:{id}"));
        write_text(&mut index, &format!("u/note/{id}"));
        index.extend((*cursor as u64).to_be_bytes());
        write_text(&mut index, &meta.to_string());
        index.extend((payload.len() as u64).to_be_bytes());
        index.extend((bytes.len() as u64).to_be_bytes());
        index.extend(Sha256::digest(&bytes));
        payload.extend(bytes);
    }
    let mut out = b"MPAK".to_vec();
    out.extend([1u8, 0, 0, 0]);
    out.extend(&payload);
    let index_offset = out.len() as u64;
    out.extend(&index);
    out.extend(Sha256::digest(&payload));
    out.extend((entries.len() as u64).to_be_bytes());
    out.extend(index_offset.to_be_bytes());
    out.extend(b"MPAK");
    out.push(1);
    out
}

fn split_pack_meta_and_blob(mut flat: Json, crypto_version: Json) -> (Json, Json) {
    let obj = flat.as_object_mut().expect("object");
    let blob = json!({
        "encryptedKey": obj.remove("encryptedKey").unwrap(),
        "keyNonce": obj.remove("keyNonce").unwrap(),
        "encryptedData": obj.remove("encryptedData").unwrap(),
        "dataNonce": obj.remove("dataNonce").unwrap(),
    });
    obj.remove("id");
    obj.remove("type");
    obj.insert("cryptoVersion".to_owned(), crypto_version);
    (flat, blob)
}

#[test]
fn from_json_rejects_unknown_and_invalid_crypto_versions() {
    let (base, vault_key, public_key) = signed_v1_envelope("note-1", br#"{"title":"Hi"}"#);

    // Absent defaults to v1; explicit 1 succeeds.
    for valid in [base.clone(), {
        let mut v = base.clone();
        v["cryptoVersion"] = json!(1);
        v
    }] {
        let parsed = envelope::from_json(&valid).expect("v1 envelope parses");
        assert_eq!(
            envelope::decrypt(&parsed, &vault_key, &public_key).unwrap(),
            br#"{"title":"Hi"}"#
        );
    }

    // Invalid (< 1 or non-integer) fails as Malformed before signature verify.
    for bad in [
        json!(0),
        json!(-1),
        json!(1.5),
        json!("1"),
        json!(true),
        json!(null),
        json!({}),
        json!([]),
    ] {
        let mut item = base.clone();
        item["cryptoVersion"] = bad.clone();
        let err = envelope::from_json(&item).expect_err("invalid cryptoVersion must fail");
        assert!(
            matches!(err, EnvelopeError::Malformed { .. }),
            "cryptoVersion {bad} must fail with Malformed, got {err:?}"
        );
    }

    // Unsupported (> 1) fails with distinct UnsupportedCryptoVersion before verify.
    for future in [2u64, 99] {
        let mut item = base.clone();
        item["cryptoVersion"] = json!(future);
        assert_eq!(
            envelope::from_json(&item),
            Err(EnvelopeError::UnsupportedCryptoVersion { version: future })
        );
        // Even with v1 fields missing, future version still reports UnsupportedCryptoVersion.
        assert_eq!(
            envelope::from_json(&json!({ "cryptoVersion": future })),
            Err(EnvelopeError::UnsupportedCryptoVersion { version: future })
        );
    }
}

#[tokio::test]
async fn inline_pull_holds_cursor_on_unsupported_and_invalid_crypto_versions() {
    let (valid_item, vault_key, public_key) =
        signed_v1_envelope("note-11", br#"{"title":"Valid"}"#);

    // Case 1: cryptoVersion 2 on an inline `/sync/changes?inline=1` page.
    let db = scratch_db("inline-v2");
    db.call_blocking(|conn| store::write_cursor(conn, RECORD_CURSOR_SCOPE, Some("10"), 1000))
        .expect("seed cursor");
    let (mut v2_item, _, _) = signed_v1_envelope("note-12", br#"{"title":"Future"}"#);
    v2_item["cryptoVersion"] = json!(2);
    let transport = FakeTransport::new(vec![response(
        200,
        &json!({
            "items": [
                {"id": "note-11", "type": "note"},
                {"id": "note-12", "type": "note"},
            ],
            "inline": [valid_item.clone(), v2_item],
            "deleted": [],
            "hasMore": false,
            "nextCursor": "12",
        })
        .to_string(),
    )]);
    let cipher = RecordingCipher::new(vault_key.clone(), public_key.clone());
    let pull = pull_for(transport, db.clone(), cipher.clone());

    let err = pull
        .pull_first_page()
        .await
        .expect_err("inline cryptoVersion 2 must fail hard");
    assert!(
        matches!(err, PullError::UnsupportedCryptoVersion { version: 2 }),
        "expected UnsupportedCryptoVersion(2), got {err:?}"
    );
    assert_eq!(read_cursor(&db).as_deref(), Some("10"));
    assert!(!has_item(&db, "note", "note-12"));
    assert_eq!(corrupt_count(&db), 0);
    assert!(!cipher.opened().contains(&"note-12".to_owned()));

    // Case 2: invalid cryptoVersion (< 1 and non-integer) on inline pull also holds cursor.
    for (label, bad_version) in [
        ("zero", json!(0)),
        ("neg", json!(-1)),
        ("float", json!(1.5)),
        ("null", json!(null)),
    ] {
        let db = scratch_db(&format!("inline-{label}"));
        db.call_blocking(|conn| store::write_cursor(conn, RECORD_CURSOR_SCOPE, Some("10"), 1000))
            .expect("seed cursor");
        let (mut bad_item, _, _) = signed_v1_envelope("note-12", br#"{"title":"Bad"}"#);
        bad_item["cryptoVersion"] = bad_version;
        let transport = FakeTransport::new(vec![response(
            200,
            &json!({
                "items": [
                    {"id": "note-11", "type": "note"},
                    {"id": "note-12", "type": "note"},
                ],
                "inline": [valid_item.clone(), bad_item],
                "deleted": [],
                "hasMore": false,
                "nextCursor": "12",
            })
            .to_string(),
        )]);
        let cipher = RecordingCipher::new(vault_key.clone(), public_key.clone());
        let pull = pull_for(transport, db.clone(), cipher.clone());

        let err = pull
            .pull_first_page()
            .await
            .expect_err("invalid cryptoVersion must fail hard");
        assert!(
            matches!(err, PullError::InvalidCryptoVersion { .. }),
            "{label}: expected InvalidCryptoVersion, got {err:?}"
        );
        assert_eq!(read_cursor(&db).as_deref(), Some("10"), "{label}");
        assert!(!has_item(&db, "note", "note-12"), "{label}");
        assert_eq!(corrupt_count(&db), 0, "{label}");
        assert!(!cipher.opened().contains(&"note-12".to_owned()), "{label}");
    }
}

#[tokio::test]
async fn batch_pull_holds_cursor_on_partial_page_for_unsupported_and_invalid_versions() {
    let (item1, vault_key, public_key) = signed_v1_envelope("note-10", br#"{"title":"Ok"}"#);

    for (label, bad_version, expect_unsupported) in [
        ("v2", json!(2), true),
        ("v99", json!(99), true),
        ("v0", json!(0), false),
        ("neg1", json!(-1), false),
    ] {
        let db = scratch_db(&format!("batch-{label}"));
        db.call_blocking(|conn| store::write_cursor(conn, RECORD_CURSOR_SCOPE, Some("9"), 1000))
            .expect("seed cursor");
        let (mut item2, _, _) = signed_v1_envelope("note-11", br#"{"title":"Next"}"#);
        item2["cryptoVersion"] = bad_version;

        let transport = FakeTransport::new(vec![
            response(
                200,
                &json!({
                    "items": [
                        {"id": "note-10", "type": "note"},
                        {"id": "note-11", "type": "note"},
                    ],
                    "deleted": [],
                    "hasMore": false,
                    "nextCursor": "11",
                })
                .to_string(),
            ),
            response(200, &json!({ "items": [item1.clone(), item2] }).to_string()),
        ]);
        let cipher = RecordingCipher::new(vault_key.clone(), public_key.clone());
        let pull = pull_for(transport, db.clone(), cipher.clone());

        let err = pull
            .pull_page()
            .await
            .expect_err("batch pull must fail hard");
        if expect_unsupported {
            assert!(
                matches!(err, PullError::UnsupportedCryptoVersion { .. }),
                "{label}: got {err:?}"
            );
        } else {
            assert!(
                matches!(err, PullError::InvalidCryptoVersion { .. }),
                "{label}: got {err:?}"
            );
        }
        assert_eq!(read_cursor(&db).as_deref(), Some("9"), "{label}");
        assert!(!has_item(&db, "note", "note-11"), "{label}");
        assert_eq!(corrupt_count(&db), 0, "{label}");
        assert!(!cipher.opened().contains(&"note-11".to_owned()), "{label}");
    }
}

#[tokio::test]
async fn sync_engine_holds_cursor_at_last_good_page_and_surfaces_unsupported_crypto_version() {
    let db = scratch_db("engine-multipage");
    let (item1, vault_key, public_key) = signed_v1_envelope("note-10", br#"{"title":"Seq 10"}"#);
    let (mut item2, _, _) = signed_v1_envelope("note-11", br#"{"title":"Seq 11"}"#);
    item2["cryptoVersion"] = json!(2);

    // Page 1 applies note-10 and advances cursor to "10"; page 2 carries cryptoVersion 2
    // at seq 11 and must fail hard without advancing cursor to "11" or running push.
    let transport = FakeTransport::new(vec![
        response(200, &json!({ "clientPolicy": {} }).to_string()),
        response(
            200,
            &json!({
                "items": [{"id": "note-10", "type": "note"}],
                "deleted": [],
                "hasMore": true,
                "nextCursor": "10",
            })
            .to_string(),
        ),
        response(200, &json!({ "items": [item1] }).to_string()),
        response(
            200,
            &json!({
                "items": [{"id": "note-11", "type": "note"}],
                "deleted": [],
                "hasMore": false,
                "nextCursor": "11",
            })
            .to_string(),
        ),
        response(200, &json!({ "items": [item2] }).to_string()),
    ]);
    let http = Arc::new(HttpClient::new(
        transport,
        "https://sync.example",
        ClientIdentity::new("desktop", "1.0.0").expect("identity"),
    ));
    let cipher = RecordingCipher::new(vault_key, public_key);
    let pull = Arc::new(PullLoop::new(
        Arc::clone(&http),
        db.clone(),
        Declaration::subscribed(),
        cipher.clone(),
    ));
    let push = Arc::new(CountingPush(AtomicUsize::new(0)));
    let engine = SyncEngine::new(pull, http, Arc::new(Online)).with_push(push.clone());

    let report = engine.run_pass(PassTrigger::Explicit).await;
    assert_eq!(report.final_state, SyncState::Failed);
    assert_eq!(
        report.pull_error,
        Some(SyncError::UnsupportedCryptoVersion { version: 2 })
    );
    assert_eq!(read_cursor(&db).as_deref(), Some("10"));
    assert!(has_item(&db, "note", "note-10"));
    assert!(!has_item(&db, "note", "note-11"));
    assert_eq!(corrupt_count(&db), 0);
    assert_eq!(push.0.load(Ordering::Relaxed), 0);
    assert!(!cipher.opened().contains(&"note-11".to_owned()));
}

#[tokio::test]
async fn sync_engine_surfaces_invalid_crypto_version_and_holds_cursor() {
    let db = scratch_db("engine-invalid");
    let (mut item, vault_key, public_key) = signed_v1_envelope("note-11", br#"{"title":"Bad"}"#);
    item["cryptoVersion"] = json!(0);

    let transport = FakeTransport::new(vec![
        response(200, &json!({ "clientPolicy": {} }).to_string()),
        response(
            200,
            &json!({
                "items": [{"id": "note-11", "type": "note"}],
                "deleted": [],
                "hasMore": false,
                "nextCursor": "11",
            })
            .to_string(),
        ),
        response(200, &json!({ "items": [item] }).to_string()),
    ]);
    let http = Arc::new(HttpClient::new(
        transport,
        "https://sync.example",
        ClientIdentity::new("desktop", "1.0.0").expect("identity"),
    ));
    let cipher = RecordingCipher::new(vault_key, public_key);
    let pull = Arc::new(PullLoop::new(
        Arc::clone(&http),
        db.clone(),
        Declaration::subscribed(),
        cipher,
    ));
    let engine = SyncEngine::new(pull, http, Arc::new(Online));

    let report = engine.run_pass(PassTrigger::Explicit).await;
    assert_eq!(report.final_state, SyncState::Failed);
    assert!(
        matches!(
            report.pull_error,
            Some(SyncError::Crypto {
                source: CryptoError::InvalidParameter { .. }
            })
        ),
        "expected Crypto(InvalidParameter), got {:?}",
        report.pull_error
    );
    assert_eq!(read_cursor(&db), None);
    assert_eq!(corrupt_count(&db), 0);
}

#[tokio::test]
async fn record_pack_rejects_unsupported_and_invalid_crypto_version_and_holds_cursor() {
    let (item1, vault_key, public_key) = signed_v1_envelope("note-10", br#"{"title":"Seq 10"}"#);

    for (label, bad_version, expect_unsupported) in
        [("v2", json!(2), true), ("v0", json!(0), false)]
    {
        let db = scratch_db(&format!("pack-{label}"));
        let (item2, _, _) = signed_v1_envelope("note-11", br#"{"title":"Seq 11"}"#);
        let (meta1, blob1) = split_pack_meta_and_blob(item1.clone(), json!(1));
        let (meta2, blob2) = split_pack_meta_and_blob(item2, bad_version);
        let pack_bytes =
            record_pack(&[("note-10", 10, meta1, blob1), ("note-11", 11, meta2, blob2)]);

        let transport = FakeTransport::new(vec![
            response(
                200,
                &json!({
                    "packs": [{
                        "id": "pack-1",
                        "itemKind": "record",
                        "maxCursor": 11,
                        "itemCount": 2,
                        "byteSize": pack_bytes.len(),
                        "coverFrom": 0,
                        "coverThrough": 11,
                        "url": "https://cdn.example/pack-1.mpak",
                        "expiresAt": 9_999_999_999i64,
                    }],
                    "coverage": [{
                        "itemKind": "record",
                        "packedThrough": 11,
                        "coveredThrough": 11,
                    }],
                })
                .to_string(),
            ),
            bytes_response(pack_bytes),
        ]);
        let http = Arc::new(HttpClient::new(
            transport,
            "https://sync.example",
            ClientIdentity::new("desktop", "1.0.0").expect("identity"),
        ));
        let cipher = RecordingCipher::new(vault_key.clone(), public_key.clone());
        let pull = Arc::new(PullLoop::new(
            Arc::clone(&http),
            db.clone(),
            Declaration::subscribed(),
            cipher.clone(),
        ));
        let bodies = Arc::new(BodyPull::new(
            Arc::clone(&http),
            db.clone(),
            Declaration::subscribed(),
            Arc::new(NoBodies),
        ));
        let packs = Arc::new(PackBootstrap::new(
            Arc::clone(&http),
            db.clone(),
            Arc::clone(&bodies),
        ));
        let first = FirstSync::new(pull, bodies, db.clone()).with_packs(packs);

        let err = first
            .run(1_700_000_000_000)
            .await
            .expect_err("record pack must fail hard on bad cryptoVersion");
        if expect_unsupported {
            assert!(
                matches!(
                    err,
                    FirstSyncError::Pull {
                        source: PullError::UnsupportedCryptoVersion { version: 2 }
                    }
                ),
                "{label}: got {err:?}"
            );
            assert_eq!(
                SyncError::from(err),
                SyncError::UnsupportedCryptoVersion { version: 2 }
            );
        } else {
            assert!(
                matches!(
                    err,
                    FirstSyncError::Pull {
                        source: PullError::InvalidCryptoVersion { .. }
                    }
                ),
                "{label}: got {err:?}"
            );
        }
        assert_eq!(read_cursor(&db), None, "{label}: cursor must hold");
        let packs_done = db
            .call_blocking(|conn| read_meta(conn, META_RECORD_PACKS_DONE))
            .expect("read done");
        assert_eq!(packs_done, None, "{label}: pack must not be marked done");
        let completed = db
            .call_blocking(|conn| read_meta(conn, META_FIRST_SYNC_COMPLETED))
            .expect("read completed");
        assert_eq!(completed, None, "{label}: first sync must not complete");
        assert!(!has_item(&db, "note", "note-11"), "{label}");
        assert_eq!(corrupt_count(&db), 0, "{label}");
        assert!(!cipher.opened().contains(&"note-11".to_owned()), "{label}");
    }
}

#[tokio::test]
async fn socket_items_refetch_and_manifest_ask_reject_unsupported_crypto_version() {
    let (item1, vault_key, public_key) = signed_v1_envelope("note-1", br#"{"title":"Valid"}"#);
    let (mut v2_item, _, _) = signed_v1_envelope("note-2", br#"{"title":"Future"}"#);
    v2_item["cryptoVersion"] = json!(2);

    // 1. Socket items
    {
        let db = scratch_db("socket-v2");
        let transport = FakeTransport::new(vec![]);
        let cipher = RecordingCipher::new(vault_key.clone(), public_key.clone());
        let pull = pull_for(transport, db.clone(), cipher.clone());
        let err = pull
            .apply_socket_items(vec![item1.clone(), v2_item.clone()])
            .await
            .expect_err("socket items must reject cryptoVersion 2");
        assert!(matches!(
            err,
            PullError::UnsupportedCryptoVersion { version: 2 }
        ));
        assert!(!has_item(&db, "note", "note-1"));
        assert!(!has_item(&db, "note", "note-2"));
        assert!(!cipher.opened().contains(&"note-2".to_owned()));
    }

    // 2. Refused-items refetch at start of `pull_first_page` must surface v2, not swallow it.
    {
        let db = scratch_db("refetch-v2");
        db.call_blocking(|conn| {
            conn.execute(
                "INSERT INTO sync_refused_items (item_type, item_id, refused_by_version, refused_at)
                 VALUES ('note', 'note-2', '0.0.1+older', 1000)",
                [],
            )
            .map_err(|e| memry_core::api::errors::StorageError::Failed {
                what: e.to_string(),
            })?;
            Ok(())
        })
        .expect("seed refused ledger");
        let transport = FakeTransport::new(vec![response(
            200,
            &json!({ "items": [v2_item.clone()] }).to_string(),
        )]);
        let cipher = RecordingCipher::new(vault_key.clone(), public_key.clone());
        let pull = pull_for(transport, db.clone(), cipher);
        let err = pull
            .pull_first_page()
            .await
            .expect_err("refetch must surface UnsupportedCryptoVersion");
        assert!(matches!(
            err,
            PullError::UnsupportedCryptoVersion { version: 2 }
        ));
    }

    // 3. Manifest check's `manifest_ask` probe must surface v2 on returned items.
    {
        let db = scratch_db("manifest-ask-v2");
        db.call_blocking(|conn| {
            conn.execute(
                "INSERT INTO sync_items
                    (item_type, item_id, payload, clock, payload_state, updated_at)
                 VALUES ('note', 'note-2', '{\"title\":\"Local\"}', '{\"device-a\":1}', 'full', 1000)",
                [],
            )
            .map_err(|e| memry_core::api::errors::StorageError::Failed {
                what: e.to_string(),
            })?;
            Ok(())
        })
        .expect("seed local-only note");
        let transport = FakeTransport::new(vec![
            response(
                200,
                &json!({ "items": [], "serverCursor": 5, "hasMore": false }).to_string(),
            ),
            response(200, &json!({ "items": [v2_item] }).to_string()),
        ]);
        let cipher = RecordingCipher::new(vault_key, public_key);
        let pull = pull_for(transport, db, cipher);
        let check = ManifestCheck::default();
        let err = check
            .run(&pull, 2_000)
            .await
            .expect_err("manifest ask must reject cryptoVersion 2");
        assert!(matches!(
            err,
            PullError::UnsupportedCryptoVersion { version: 2 }
        ));
    }
}

fn total_sync_items(db: &Db) -> i64 {
    db.call_blocking(|conn| {
        conn.query_row("SELECT COUNT(*) FROM sync_items", [], |row| row.get(0))
            .map_err(|e| memry_core::api::errors::StorageError::Failed {
                what: e.to_string(),
            })
    })
    .expect("count sync_items")
}

fn seed_permanent_quarantine(db: &Db, item_type: &str, item_id: &str) {
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("clock")
        .as_millis() as i64;
    let item_type = item_type.to_owned();
    let item_id = item_id.to_owned();
    db.call_blocking(move |conn| {
        conn.execute(
            "INSERT INTO sync_quarantine
                (item_type, item_id, signer_device_id, failed_at, attempt_count, last_error)
             VALUES (?1, ?2, 'device-a', ?3, 3, 'pre-upgrade signature failure')",
            rusqlite::params![item_type, item_id, now_ms],
        )
        .map_err(|e| memry_core::api::errors::StorageError::Failed {
            what: e.to_string(),
        })?;
        Ok(())
    })
    .expect("seed permanent quarantine");
}

#[tokio::test]
async fn hardened_pull_and_socket_reject_crypto_version_2_even_when_permanently_quarantined() {
    let (mut v2_item, vault_key, public_key) =
        signed_v1_envelope("n1", br#"{"title":"Upgraded v2"}"#);
    v2_item["cryptoVersion"] = json!(2);

    // 1. Hardened inline `/sync/changes?inline=1`
    {
        let db = scratch_db("quarantined-inline-v2");
        db.call_blocking(|conn| store::write_cursor(conn, RECORD_CURSOR_SCOPE, Some("10"), 1000))
            .expect("seed cursor");
        seed_permanent_quarantine(&db, "note", "n1");
        let transport = FakeTransport::new(vec![response(
            200,
            &json!({
                "items": [{"id": "n1", "type": "note"}],
                "inline": [v2_item.clone()],
                "deleted": [],
                "hasMore": false,
                "nextCursor": "11",
            })
            .to_string(),
        )]);
        let cipher = RecordingCipher::new(vault_key.clone(), public_key.clone());
        let pull = pull_for(transport, db.clone(), cipher.clone()).with_hardening();

        let err = pull
            .pull_first_page()
            .await
            .expect_err("quarantined v2 item must not be skipped on inline pull");
        assert!(
            matches!(err, PullError::UnsupportedCryptoVersion { version: 2 }),
            "expected UnsupportedCryptoVersion(2), got {err:?}"
        );
        assert_eq!(read_cursor(&db).as_deref(), Some("10"));
        assert!(cipher.opened().is_empty());
    }

    // 2. Hardened batch `POST /sync/pull`
    {
        let db = scratch_db("quarantined-batch-v2");
        db.call_blocking(|conn| store::write_cursor(conn, RECORD_CURSOR_SCOPE, Some("10"), 1000))
            .expect("seed cursor");
        seed_permanent_quarantine(&db, "note", "n1");
        let transport = FakeTransport::new(vec![
            response(
                200,
                &json!({
                    "items": [{"id": "n1", "type": "note"}],
                    "deleted": [],
                    "hasMore": false,
                    "nextCursor": "11",
                })
                .to_string(),
            ),
            response(200, &json!({ "items": [v2_item.clone()] }).to_string()),
        ]);
        let cipher = RecordingCipher::new(vault_key.clone(), public_key.clone());
        let pull = pull_for(transport, db.clone(), cipher.clone()).with_hardening();

        let err = pull
            .pull_page()
            .await
            .expect_err("quarantined v2 item must not be skipped on batch pull");
        assert!(
            matches!(err, PullError::UnsupportedCryptoVersion { version: 2 }),
            "expected UnsupportedCryptoVersion(2), got {err:?}"
        );
        assert_eq!(read_cursor(&db).as_deref(), Some("10"));
        assert!(cipher.opened().is_empty());
    }

    // 3. Hardened `apply_socket_items`
    {
        let db = scratch_db("quarantined-socket-v2");
        seed_permanent_quarantine(&db, "note", "n1");
        let transport = FakeTransport::new(vec![]);
        let cipher = RecordingCipher::new(vault_key, public_key);
        let pull = pull_for(transport, db, cipher.clone()).with_hardening();

        let err = pull
            .apply_socket_items(vec![v2_item])
            .await
            .expect_err("quarantined v2 item must not be skipped on socket items");
        assert!(
            matches!(err, PullError::UnsupportedCryptoVersion { version: 2 }),
            "expected UnsupportedCryptoVersion(2), got {err:?}"
        );
        assert!(cipher.opened().is_empty());
    }
}

#[tokio::test]
async fn multi_chunk_record_pack_rejects_v2_in_chunk_2_without_partial_chunk_1_writes() {
    let db = scratch_db("pack-multichunk-v2");
    let total = RECORD_CHUNK_ENTRIES + 1;
    let (_, vault_key, public_key) = signed_v1_envelope("seed", br#"{"title":"Seed"}"#);

    let mut owned = Vec::with_capacity(total);
    for idx in 1..=total {
        let id = format!("note-{idx}");
        let body = format!(r#"{{"title":"Note {idx}"}}"#);
        let (flat, _, _) = signed_v1_envelope(&id, body.as_bytes());
        let version = if idx == total { json!(2) } else { json!(1) };
        let (meta, blob) = split_pack_meta_and_blob(flat, version);
        owned.push((id, idx as i64, meta, blob));
    }
    let refs: Vec<(&str, i64, Json, Json)> = owned
        .iter()
        .map(|(id, cursor, meta, blob)| (id.as_str(), *cursor, meta.clone(), blob.clone()))
        .collect();
    let pack_bytes = record_pack(&refs);
    let last_cursor = total as i64;

    let transport = FakeTransport::new(vec![
        response(
            200,
            &json!({
                "packs": [{
                    "id": "pack-multi",
                    "itemKind": "record",
                    "maxCursor": last_cursor,
                    "itemCount": total,
                    "byteSize": pack_bytes.len(),
                    "coverFrom": 0,
                    "coverThrough": last_cursor,
                    "url": "https://cdn.example/pack-multi.mpak",
                    "expiresAt": 9_999_999_999i64,
                }],
                "coverage": [{
                    "itemKind": "record",
                    "packedThrough": last_cursor,
                    "coveredThrough": last_cursor,
                }],
            })
            .to_string(),
        ),
        bytes_response(pack_bytes),
    ]);
    let http = Arc::new(HttpClient::new(
        transport,
        "https://sync.example",
        ClientIdentity::new("desktop", "1.0.0").expect("identity"),
    ));
    let cipher = RecordingCipher::new(vault_key, public_key);
    let pull = Arc::new(PullLoop::new(
        Arc::clone(&http),
        db.clone(),
        Declaration::subscribed(),
        cipher.clone(),
    ));
    let bodies = Arc::new(BodyPull::new(
        Arc::clone(&http),
        db.clone(),
        Declaration::subscribed(),
        Arc::new(NoBodies),
    ));
    let packs = Arc::new(PackBootstrap::new(
        Arc::clone(&http),
        db.clone(),
        Arc::clone(&bodies),
    ));
    let first = FirstSync::new(pull, bodies, db.clone()).with_packs(packs);

    let err = first
        .run(1_700_000_000_000)
        .await
        .expect_err("multi-chunk pack with v2 in chunk 2 must fail hard");
    assert!(
        matches!(
            err,
            FirstSyncError::Pull {
                source: PullError::UnsupportedCryptoVersion { version: 2 }
            }
        ),
        "expected UnsupportedCryptoVersion(2), got {err:?}"
    );
    assert_eq!(
        total_sync_items(&db),
        0,
        "chunk 1 rows must not be partially committed when chunk 2 holds cryptoVersion 2"
    );
    assert_eq!(read_cursor(&db), None);
    assert!(cipher.opened().is_empty());
}

#[tokio::test]
async fn sync_driver_surfaces_crypto_version_2_discovered_by_manifest_check_without_throttling() {
    let desktop = Desktop::open(&["note"], |_| Ok(())).await;
    // Queue a local body edit so `engine.run_pass` pushes its CRDT update and
    // requests a snapshot before `check_manifest` discovers `manifest-v2`.
    let doc = yrs::Doc::with_client_id(1);
    let fragment = doc.get_or_insert_xml_fragment(BODY_FRAGMENT);
    fragment.push_back(&mut doc.transact_mut(), XmlTextPrelim::new("local edit"));
    let update = doc
        .transact()
        .encode_state_as_update_v1(&StateVector::default());
    desktop
        .db
        .call_blocking(move |conn| {
            outbox::commit(
                conn,
                &Change::crdt_update("note", "local-doc", update.clone()),
                1,
                |tx| {
                    update_log::append_local_update_in(tx, "local-doc", &update, 1).map_err(|e| {
                        memry_core::api::errors::StorageError::Failed {
                            what: e.to_string(),
                        }
                    })
                },
            )?;
            Ok(())
        })
        .expect("queue local body edit");

    desktop.server.put_with_crypto_version(
        "note",
        "manifest-v2",
        json!({ "title": "Future note" }),
        json!(2),
    );

    // Pass 1: feed page is empty, manifest check discovers `manifest-v2` as
    // server-only and pulls it by id -> must fail visibly with UnsupportedCryptoVersion
    // AND close the snapshot gate so no CRDT snapshot pushes after the failed pass.
    let pass1 = desktop
        .driver
        .run_pass(PassTrigger::Explicit)
        .await
        .expect("not paused");
    assert_eq!(pass1.final_state, SyncState::Failed);
    assert_eq!(
        pass1.pull_error,
        Some(SyncError::UnsupportedCryptoVersion { version: 2 })
    );

    let later = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("clock")
        .as_millis() as i64
        + 300_000;
    assert!(desktop.driver.snapshots_due(later));
    let round = desktop.driver.push_due_snapshots(later).await;
    assert_eq!(
        (round.pushed, round.requeued, round.dropped),
        (0, 1, 0),
        "snapshot gate must stay closed after check_manifest failed with UnsupportedCryptoVersion"
    );
    assert!(
        !desktop
            .server
            .urls()
            .iter()
            .any(|url| url.contains("/sync/crdt/snapshot")),
        "no snapshot HTTP request may leave after check_manifest failed"
    );

    // Pass 2 immediately after: the 30-minute manifest throttle must NOT hide
    // the version-incompatible failure and turn the next pass green.
    let pass2 = desktop
        .driver
        .run_pass(PassTrigger::Explicit)
        .await
        .expect("not paused");
    assert_eq!(pass2.final_state, SyncState::Failed);
    assert_eq!(
        pass2.pull_error,
        Some(SyncError::UnsupportedCryptoVersion { version: 2 })
    );
}

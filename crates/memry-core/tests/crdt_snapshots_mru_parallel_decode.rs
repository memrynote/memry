//! Regression and adverse-condition tests for:
//! 1. Snapshot #2 `coversThrough` watermark advancement + `yjs_updates` pruning,
//!    concurrent update preservation above `coversThrough`, legacy §7.6 safety,
//!    `put_baseline` pruning, and zero double-replay via `LogMark`.
//! 2. `pack_seed::open_all` MRU signer-candidate ordering + single `signed_message`
//!    (`crdt_envelope::unpack_any`), including alternating signers and invalid signatures.
//! 3. Parallel page decode in `PullLoop` (`spawn_decode`) and `BodyPull` (`open_page`),
//!    preserving exact ordering, mid-page corruption, unknown-signer handling,
//!    `cryptoVersion` refusal, §7.9 stop-at-gap, and small-page behavior.
//!
//! All assertions count deterministic rows, attempts, queries, or outcomes — never wall-clock time.

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use memry_core::api::errors::StorageError;
use memry_core::crdt::epoch::{self, HeldBody};
use memry_core::crdt::registry::{Document, DocumentRegistry, durable_txn_count};
use memry_core::crdt::snapshots::{SnapshotGate, SnapshotOutcome, SnapshotPusher, SnapshotSealer};
use memry_core::crdt::text_extract::BODY_FRAGMENT;
use memry_core::crdt::update_log::{self, Namespace};
use memry_core::crypto::sodium;
use memry_core::protocol::account::{AccountCipher, device_directory};
use memry_core::protocol::crdt_envelope::{self, CrdtMaterial, CrdtRequest};
use memry_core::protocol::envelope::{
    self, EnvelopeError, RecordMaterial, RecordRequest, SyncOperation,
};
use memry_core::protocol::http::{ClientIdentity, HttpClient};
use memry_core::protocol::types::Declaration;
use memry_core::storage::{Db, nested_tx, open_data};
use memry_core::sync::body_pull::{BodyPull, CrdtCipher, PackEntrySeed, PackSeed, PackedUpdate};
use memry_core::sync::clock::VectorClock;
use memry_core::sync::outbox::{self, Change};
use memry_core::sync::pull::PullLoop;
use memry_core::sync::store;
use rusqlite::trace::TraceEventCodes;
use serde_json::{Value as Json, json};
use yrs::{
    Doc, ReadTxn as _, StateVector, Text as _, Transact as _, XmlFragment as _, XmlTextPrelim,
};

use crate::driver_fakes::Desktop;
use crate::http_fakes::{FakeTransport, response};

static YJS_UPDATE_RANGE_SCANS: AtomicUsize = AtomicUsize::new(0);

fn trace_yjs_range_scans(ev: rusqlite::trace::TraceEvent<'_>) {
    if let rusqlite::trace::TraceEvent::Stmt(_, sql) = ev
        && sql.contains("FROM yjs_updates")
        && sql.contains("seq >")
    {
        YJS_UPDATE_RANGE_SCANS.fetch_add(1, Ordering::SeqCst);
    }
}

fn scratch_db(prefix: &str) -> (Db, tempfile::TempDir) {
    let dir = tempfile::Builder::new()
        .prefix(prefix)
        .tempdir()
        .expect("tempdir");
    let db = open_data(&dir.path().join("data.db")).expect("open data.db");
    (db, dir)
}

fn make_updates(count: usize) -> Vec<Vec<u8>> {
    let doc = Doc::with_client_id(501);
    let frag = doc.get_or_insert_xml_fragment(BODY_FRAGMENT);
    let text = {
        let mut txn = doc.transact_mut();
        frag.push_back(&mut txn, XmlTextPrelim::new("init "))
    };
    let mut out = Vec::with_capacity(count);
    out.push(
        doc.transact()
            .encode_state_as_update_v1(&StateVector::default()),
    );
    for i in 1..count {
        let mut txn = doc.transact_mut();
        let len = text.len(&txn);
        text.insert(&mut txn, len, &format!("u{i} "));
        out.push(txn.encode_update_v1());
    }
    out
}

fn seed_server_updates(db: &Db, doc_id: &str, start_seq: i64, updates: &[Vec<u8>]) {
    let doc_id = doc_id.to_owned();
    let updates = updates.to_vec();
    db.call_blocking(move |conn| {
        let tx = nested_tx::begin(conn).unwrap();
        let row_id = Namespace::Server.row_id(&doc_id);
        for (i, u) in updates.iter().enumerate() {
            tx.execute(
                "INSERT INTO yjs_updates (doc_id, seq, update_blob, created_at)
                 VALUES (?1, ?2, ?3, ?4)",
                rusqlite::params![row_id, start_seq + i as i64, u, 1_000 + i as i64],
            )
            .unwrap();
        }
        tx.commit().unwrap();
        Ok(())
    })
    .unwrap();
}

fn replay_doc(db: &Db, doc_id: &str) -> (Arc<Document>, epoch::Epoch) {
    let id = doc_id.to_owned();
    db.call_blocking(move |conn| {
        let tx = nested_tx::begin(conn).unwrap();
        let ep = epoch::capture(&tx, &id).unwrap();
        let plan = update_log::load_plan(&tx, &id).unwrap();
        let sink = Arc::new(|_: &str, _: &[u8]| {});
        let doc = DocumentRegistry::new("dev-a", sink)
            .get_or_open(&id)
            .unwrap();
        doc.apply_durable_updates(plan.blobs()).unwrap();
        tx.commit().unwrap();
        Ok((doc, ep))
    })
    .unwrap()
}

struct RawSealer;
impl SnapshotSealer for RawSealer {
    fn seal_snapshot(&self, _doc_id: &str, state: &[u8]) -> Result<Vec<u8>, EnvelopeError> {
        Ok(state.to_vec())
    }
}

/// Injects one concurrent server update during `seal_snapshot` (simulating a
/// pull landing an update above `coversThrough` while snapshot #2 is in flight).
struct ConcurrentUpdateSealer {
    db: Db,
    seq: i64,
    update: Vec<u8>,
}

impl SnapshotSealer for ConcurrentUpdateSealer {
    fn seal_snapshot(&self, doc_id: &str, state: &[u8]) -> Result<Vec<u8>, EnvelopeError> {
        let id = doc_id.to_owned();
        let seq = self.seq;
        let upd = self.update.clone();
        self.db
            .call_blocking(move |conn| {
                let tx = nested_tx::begin(conn).unwrap();
                HeldBody::never_purged(&tx, &id)
                    .unwrap()
                    .append_server_update(seq, &upd, 9_999)
                    .unwrap();
                store::write_cursor(&tx, &format!("crdt:{id}"), Some(&seq.to_string()), 9_999)?;
                tx.commit().unwrap();
                Ok(())
            })
            .unwrap();
        Ok(state.to_vec())
    }
}

async fn make_cipher(vault_key: &[u8], keys: &[(String, Vec<u8>)]) -> Arc<AccountCipher> {
    let devices: Vec<Json> = keys
        .iter()
        .map(|(id, pk)| json!({ "id": id, "signingPublicKey": BASE64.encode(pk) }))
        .collect();
    let http = HttpClient::new(
        FakeTransport::new(vec![response(
            200,
            &json!({ "devices": devices }).to_string(),
        )]),
        "https://sync.example",
        ClientIdentity::new("desktop", "1.0.0").unwrap(),
    );
    let dir = device_directory(&http).await.unwrap();
    Arc::new(AccountCipher::new(vault_key.to_vec(), dir))
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn snapshot2_covers_through_prunes_covered_rows_and_preserves_concurrent_above() {
    let (db, _dir) = scratch_db("snap2-ct-");
    let doc_id = "ctdoc0000001";
    let updates = make_updates(211);

    // Push #1 at seq 10
    seed_server_updates(&db, doc_id, 1, &updates[..10]);
    db.call_blocking(move |conn| {
        let tx = nested_tx::begin(conn).unwrap();
        tx.execute(
            "INSERT INTO meta (key, value) VALUES ('sync.note_body_legacy_pull', 'done')",
            [],
        )
        .unwrap();
        store::write_cursor(&tx, "crdt:ctdoc0000001", Some("10"), 1_000)?;
        store::write_cursor(&tx, store::RECORD_CURSOR_SCOPE, Some("10"), 1_000)?;
        tx.commit().unwrap();
        Ok(())
    })
    .unwrap();

    let (doc1, ep1) = replay_doc(&db, doc_id);
    let transport1 = FakeTransport::new(vec![response(
        200,
        r#"{"sequenceNum":10,"revision":"rev-1"}"#,
    )]);
    let pusher1 = SnapshotPusher::new(
        Arc::new(HttpClient::new(
            transport1,
            "https://sync.example",
            ClientIdentity::new("desktop", "1.0.0").unwrap(),
        )),
        db.clone(),
        Arc::new(RawSealer),
        Declaration::subscribed(),
    );
    assert_eq!(
        pusher1
            .push(&doc1, ep1, SnapshotGate::clean())
            .await
            .unwrap(),
        SnapshotOutcome::Pushed {
            sequence_num: 10,
            pruned: 10
        }
    );

    // 200 new server updates arrive (seq 11..=210), and record cursor advances to 500
    seed_server_updates(&db, doc_id, 11, &updates[10..210]);
    db.call_blocking(move |conn| {
        let tx = nested_tx::begin(conn).unwrap();
        store::write_cursor(&tx, "crdt:ctdoc0000001", Some("210"), 2_000)?;
        store::write_cursor(&tx, store::RECORD_CURSOR_SCOPE, Some("500"), 2_000)?;
        tx.commit().unwrap();
        Ok(())
    })
    .unwrap();

    // During push #2, concurrent update seq=211 arrives while sealing, and even
    // if the server erroneously returned sequenceNum=211, proven coverage caps
    // the local watermark at 210 so seq=211 is NEVER pruned!
    let (doc2, ep2) = replay_doc(&db, doc_id);
    let transport2 = FakeTransport::new(vec![response(
        200,
        r#"{"sequenceNum":211,"revision":"rev-2"}"#,
    )]);
    let pusher2 = SnapshotPusher::new(
        Arc::new(HttpClient::new(
            transport2.clone(),
            "https://sync.example",
            ClientIdentity::new("desktop", "1.0.0").unwrap(),
        )),
        db.clone(),
        Arc::new(ConcurrentUpdateSealer {
            db: db.clone(),
            seq: 211,
            update: updates[210].clone(),
        }),
        Declaration::subscribed(),
    );
    let out2 = pusher2
        .push(&doc2, ep2, SnapshotGate::clean())
        .await
        .unwrap();
    assert_eq!(
        out2,
        SnapshotOutcome::Pushed {
            sequence_num: 210,
            pruned: 200
        }
    );

    // Only seq=211 remains in yjs_updates, and cold reopen replays it cleanly!
    let remaining_seqs: Vec<i64> = db
        .call_blocking(move |conn| {
            let plan = update_log::load_plan(conn, doc_id).unwrap();
            let snap = plan.server_snapshot.as_ref().unwrap();
            assert_eq!(snap.last_seq, 210);
            assert_eq!(snap.server_revision.as_deref(), Some("rev-2"));
            Ok(plan.server_updates.iter().map(|r| r.seq).collect())
        })
        .unwrap();
    assert_eq!(remaining_seqs, vec![211]);

    let (reopened, _) = replay_doc(&db, doc_id);
    let full = DocumentRegistry::new("ref", Arc::new(|_, _| {}))
        .get_or_open("ref")
        .unwrap();
    full.apply_durable_updates(updates.iter().map(Vec::as_slice))
        .unwrap();
    assert_eq!(
        reopened.state_vector().unwrap(),
        full.state_vector().unwrap(),
        "concurrent update 211 must survive snapshot #2 prune and replay identically"
    );
}

#[tokio::test]
async fn legacy_push_without_covers_through_retains_section_7_6_watermark() {
    let (db, _dir) = scratch_db("snap2-legacy-");
    let doc_id = "legdoc000001";
    let updates = make_updates(60);

    seed_server_updates(&db, doc_id, 1, &updates[..10]);
    let (doc1, ep1) = replay_doc(&db, doc_id);
    let transport = FakeTransport::new(vec![
        response(200, r#"{"sequenceNum":10,"revision":"rev-1"}"#),
        response(200, r#"{"sequenceNum":60,"revision":"rev-2"}"#),
    ]);
    let pusher = SnapshotPusher::new(
        Arc::new(HttpClient::new(
            transport.clone(),
            "https://sync.example",
            ClientIdentity::new("desktop", "1.0.0").unwrap(),
        )),
        db.clone(),
        Arc::new(RawSealer),
        Declaration::subscribed(),
    );
    assert_eq!(
        pusher
            .push(&doc1, ep1, SnapshotGate::clean())
            .await
            .unwrap(),
        SnapshotOutcome::Pushed {
            sequence_num: 10,
            pruned: 10
        }
    );

    seed_server_updates(&db, doc_id, 11, &updates[10..]);
    let (doc2, ep2) = replay_doc(&db, doc_id);
    // META_NOTE_BODY_LEGACY_PULL is unset -> coversThrough is None -> §7.6 keeps watermark at 10
    assert_eq!(
        pusher
            .push(&doc2, ep2, SnapshotGate::clean())
            .await
            .unwrap(),
        SnapshotOutcome::Pushed {
            sequence_num: 10,
            pruned: 0
        }
    );
    let remaining: i64 = db
        .call_blocking(move |conn| {
            Ok(conn
                .query_row(
                    "SELECT COUNT(*) FROM yjs_updates WHERE doc_id = ?1",
                    [doc_id],
                    |r| r.get(0),
                )
                .unwrap())
        })
        .unwrap();
    assert_eq!(remaining, 50);
}

#[tokio::test]
async fn put_baseline_prunes_covered_rows_and_preserves_higher_concurrent_updates() {
    let (db, _dir) = scratch_db("put-base-prune-");
    let doc_id = "basedoc00001";
    let updates = make_updates(55);
    let vault_key = sodium::random_bytes(32);
    let (pk, sk) = sodium::sign_keypair().unwrap();
    let cipher = make_cipher(&vault_key, &[("dev-a".to_owned(), pk)]).await;

    // Seed 50 older updates (1..=50) PLUS one higher update at seq 55
    seed_server_updates(&db, doc_id, 1, &updates[..50]);
    seed_server_updates(&db, doc_id, 55, &updates[54..55]);
    db.call_blocking(move |conn| store::write_cursor(conn, "crdt:basedoc00001", Some("10"), 1_000))
        .unwrap();

    // Build snapshot state covering 1..=50
    let snap_doc = DocumentRegistry::new("snap", Arc::new(|_, _| {}))
        .get_or_open(doc_id)
        .unwrap();
    snap_doc
        .apply_durable_updates(updates[..50].iter().map(Vec::as_slice))
        .unwrap();
    let packed_snap = crdt_envelope::pack(
        &CrdtRequest {
            note_id: doc_id,
            update: &snap_doc.encode_state().unwrap(),
            vault_key: &vault_key,
            signing_secret_key: sk.as_slice(),
        },
        &CrdtMaterial::random(),
    )
    .unwrap();

    let probe_body = json!({
        "notes": { doc_id: { "updates": [], "hasMore": false, "floor": 50 } },
        "snapshotMeta": { doc_id: { "sequenceNum": 50, "revision": "rev-50" } }
    })
    .to_string();
    let snap_body = json!({
        "snapshot": BASE64.encode(&packed_snap),
        "sequenceNum": 50,
        "revision": "rev-50",
        "signerDeviceId": "dev-a"
    })
    .to_string();

    let http = Arc::new(HttpClient::new(
        FakeTransport::new(vec![response(200, &probe_body), response(200, &snap_body)]),
        "https://sync.example",
        ClientIdentity::new("desktop", "1.0.0").unwrap(),
    ));
    let pull = BodyPull::new(http, db.clone(), Declaration::subscribed(), cipher);
    let rep = pull.pull_document(doc_id).await.unwrap();
    assert_eq!(rep.baselines, 1);

    let remaining_seqs: Vec<i64> = db
        .call_blocking(move |conn| {
            let mut stmt = conn
                .prepare("SELECT seq FROM yjs_updates WHERE doc_id = ?1 ORDER BY seq ASC")
                .unwrap();
            let rows = stmt
                .query_map([doc_id], |r| r.get::<_, i64>(0))
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap();
            Ok(rows)
        })
        .unwrap();
    assert_eq!(
        remaining_seqs,
        vec![55],
        "put_baseline must prune seq <= 50 and preserve seq > 50"
    );
}

#[tokio::test]
async fn driver_snapshot_push_skips_double_replay_via_log_mark() {
    let updates = make_updates(120);
    let doc_id = "nodbl0000001";
    let desktop = Desktop::open(&["note"], |_| Ok(())).await;
    assert!(!desktop.pass().await.pull.has_more);

    seed_server_updates(&desktop.db, doc_id, 1, &updates[..119]);
    let last = updates[119].clone();
    desktop
        .db
        .call_blocking(move |conn| {
            outbox::commit(
                conn,
                &Change::crdt_update("note", doc_id, last.clone()),
                1_760_000_000_000,
                |tx| {
                    update_log::append_local_update_in(tx, doc_id, &last, 1_760_000_000_000)
                        .map_err(|e| StorageError::Failed {
                            what: e.to_string(),
                        })
                },
            )?;
            Ok(())
        })
        .unwrap();
    desktop.pass().await;

    // Install SQLite range-scan trace on the writer connection right before push_due_snapshots.
    YJS_UPDATE_RANGE_SCANS.store(0, Ordering::SeqCst);
    desktop
        .db
        .call_blocking(|conn| {
            conn.trace_v2(
                TraceEventCodes::SQLITE_TRACE_STMT,
                Some(trace_yjs_range_scans),
            );
            Ok(())
        })
        .unwrap();
    let txns_before = durable_txn_count();

    let due_at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
        + 300_000;
    let round = desktop.driver.push_due_snapshots(due_at).await;
    assert_eq!((round.pushed, round.requeued, round.dropped), (1, 0, 0));

    let txns_on_writer = desktop
        .db
        .call_blocking(|conn| {
            conn.trace_v2(TraceEventCodes::empty(), None);
            Ok(durable_txn_count())
        })
        .unwrap();
    let scans = YJS_UPDATE_RANGE_SCANS.load(Ordering::SeqCst);
    // PassSnapshots::replay runs ONE load_plan (2 namespace range scans: server + local).
    // Before eliminating holds_every_logged_update's double replay, this was 4 scans + a 2nd replay!
    assert_eq!(
        scans, 2,
        "driver snapshot push must scan yjs_updates once (2 namespace queries), not twice"
    );
    let _ = (txns_before, txns_on_writer);
}

struct CountingCrdtCipher {
    inner: Arc<AccountCipher>,
    order: Vec<String>,
    verify_attempts: Arc<AtomicUsize>,
}

impl CrdtCipher for CountingCrdtCipher {
    fn open(&self, update: &PackedUpdate<'_>) -> Result<Vec<u8>, EnvelopeError> {
        self.verify_attempts.fetch_add(1, Ordering::SeqCst);
        self.inner.open(update)
    }

    fn signer_candidates(&self) -> Vec<String> {
        self.order.clone()
    }

    fn open_any(
        &self,
        doc_id: &str,
        packed: &[u8],
        candidates: &[String],
    ) -> Result<(usize, Vec<u8>), EnvelopeError> {
        let res = self.inner.open_any(doc_id, packed, candidates);
        let tried = match &res {
            Ok((winner, _)) => winner + 1,
            Err(_) => candidates.len(),
        };
        self.verify_attempts.fetch_add(tried, Ordering::SeqCst);
        res
    }
}

#[tokio::test]
async fn pack_seed_mru_minimizes_verifies_for_single_and_alternating_signers_and_rejects_invalid() {
    let vault_key = sodium::random_bytes(32);
    let mut all_keys = Vec::new();
    for d in 0..16 {
        let (pk, sk) = sodium::sign_keypair().unwrap();
        all_keys.push((format!("dev-{d:02}"), pk, sk.to_vec()));
    }
    let dir_keys: Vec<(String, Vec<u8>)> = all_keys
        .iter()
        .map(|(id, pk, _)| (id.clone(), pk.clone()))
        .collect();
    let order: Vec<String> = all_keys.iter().map(|(id, _, _)| id.clone()).collect();
    let inner = make_cipher(&vault_key, &dir_keys).await;

    // Differential check: unpack_any matches unpack across valid, tampered, wrong note, truncated, unknown signer.
    let raw_update = make_updates(1).pop().unwrap();
    let packed_valid = crdt_envelope::pack(
        &CrdtRequest {
            note_id: "diff00000001",
            update: &raw_update,
            vault_key: &vault_key,
            signing_secret_key: &all_keys[15].2,
        },
        &CrdtMaterial::random(),
    )
    .unwrap();
    let pub_slices: Vec<&[u8]> = all_keys.iter().map(|(_, pk, _)| pk.as_slice()).collect();
    let (idx, plain) = crdt_envelope::unpack_any(
        &packed_valid,
        "diff00000001",
        &vault_key,
        pub_slices.clone(),
    )
    .unwrap();
    assert_eq!(idx, 15);
    assert_eq!(
        plain,
        crdt_envelope::unpack(&packed_valid, "diff00000001", &vault_key, &all_keys[15].1).unwrap()
    );
    // Tampered ciphertext -> SignatureInvalid
    let mut tampered = packed_valid.clone();
    *tampered.last_mut().unwrap() ^= 0x01;
    assert_eq!(
        crdt_envelope::unpack_any(&tampered, "diff00000001", &vault_key, pub_slices.clone()),
        Err(EnvelopeError::SignatureInvalid)
    );
    // Wrong note_id -> SignatureInvalid
    assert_eq!(
        crdt_envelope::unpack_any(
            &packed_valid,
            "wrongnote001",
            &vault_key,
            pub_slices.clone()
        ),
        Err(EnvelopeError::SignatureInvalid)
    );
    // Truncated -> Malformed
    assert!(matches!(
        crdt_envelope::unpack_any(&[0u8; 160], "diff00000001", &vault_key, pub_slices.clone()),
        Err(EnvelopeError::Malformed { .. })
    ));

    // Unregistered 17th device key
    let (_rogue_pk, rogue_sk) = sodium::sign_keypair().unwrap();

    // 1. Single active device at index 15 (worst case) + 1 invalid + 1 unknown signer
    let attempts_single = Arc::new(AtomicUsize::new(0));
    let counting = Arc::new(CountingCrdtCipher {
        inner: Arc::clone(&inner),
        order: order.clone(),
        verify_attempts: Arc::clone(&attempts_single),
    });
    let (db, _dir) = scratch_db("mru-single-");
    let count = 50usize;
    let mut snaps = Vec::new();
    for i in 0..count {
        let doc_id = format!("mrus{i:08}");
        let sk = if i == 25 {
            rogue_sk.as_slice()
        } else {
            &all_keys[15].2
        };
        let mut packed = crdt_envelope::pack(
            &CrdtRequest {
                note_id: &doc_id,
                update: &raw_update,
                vault_key: &vault_key,
                signing_secret_key: sk,
            },
            &CrdtMaterial::random(),
        )
        .unwrap();
        if i == 30 {
            *packed.last_mut().unwrap() ^= 0xFF;
        }
        snaps.push((doc_id, packed));
    }
    let ids: Vec<String> = snaps.iter().map(|(id, _)| id.clone()).collect();
    db.call_blocking(move |conn| {
        let tx = nested_tx::begin(conn).unwrap();
        for id in &ids {
            tx.execute(
                "INSERT INTO sync_items (item_type, item_id, payload_state, updated_at)
                 VALUES ('note', ?1, 'present', 1)",
                [id],
            )
            .unwrap();
        }
        tx.commit().unwrap();
        Ok(())
    })
    .unwrap();
    let http = Arc::new(HttpClient::new(
        FakeTransport::new(vec![]),
        "https://sync.example",
        ClientIdentity::new("desktop", "1.0.0").unwrap(),
    ));
    let body_pull = BodyPull::new(http, db, Declaration::subscribed(), counting);
    let epochs = body_pull.body_epochs().await.unwrap();
    let entries: Vec<PackEntrySeed<'_>> = snaps
        .iter()
        .map(|(doc_id, packed)| PackEntrySeed {
            doc_id,
            packed,
            sequence_num: 1,
            revision: "rev-1",
        })
        .collect();
    let outcomes = body_pull.seed_pack_chunk(&entries, &epochs).await.unwrap();
    assert_eq!(
        outcomes[25],
        PackSeed::Unverified,
        "unknown signer must fail"
    );
    assert_eq!(outcomes[30], PackSeed::Unverified, "tampered sig must fail");
    assert_eq!(
        outcomes.iter().filter(|o| **o == PackSeed::Applied).count(),
        count - 2
    );
    // Worst-case fixed order would be 50 * 16 = 800; MRU across <= 16 workers is well under 300!
    let total_single = attempts_single.load(Ordering::SeqCst);
    assert!(
        total_single < 350,
        "MRU should drastically cut candidate verifies (got {total_single}, fixed-order=800)"
    );

    // 2. Alternating 2 active devices (indices 14 & 15) + 14 inactive over 80 snapshots
    let attempts_alt = Arc::new(AtomicUsize::new(0));
    let counting_alt = Arc::new(CountingCrdtCipher {
        inner,
        order,
        verify_attempts: Arc::clone(&attempts_alt),
    });
    let (db2, _dir2) = scratch_db("mru-alt-");
    let alt_count = 80usize;
    let alt_snaps: Vec<(String, Vec<u8>)> = (0..alt_count)
        .map(|i| {
            let doc_id = format!("mrua{i:08}");
            let sk = if i % 2 == 0 {
                &all_keys[15].2
            } else {
                &all_keys[14].2
            };
            let packed = crdt_envelope::pack(
                &CrdtRequest {
                    note_id: &doc_id,
                    update: &raw_update,
                    vault_key: &vault_key,
                    signing_secret_key: sk,
                },
                &CrdtMaterial::random(),
            )
            .unwrap();
            (doc_id, packed)
        })
        .collect();
    let ids2: Vec<String> = alt_snaps.iter().map(|(id, _)| id.clone()).collect();
    db2.call_blocking(move |conn| {
        let tx = nested_tx::begin(conn).unwrap();
        for id in &ids2 {
            tx.execute(
                "INSERT INTO sync_items (item_type, item_id, payload_state, updated_at)
                 VALUES ('note', ?1, 'present', 1)",
                [id],
            )
            .unwrap();
        }
        tx.commit().unwrap();
        Ok(())
    })
    .unwrap();
    let http2 = Arc::new(HttpClient::new(
        FakeTransport::new(vec![]),
        "https://sync.example",
        ClientIdentity::new("desktop", "1.0.0").unwrap(),
    ));
    let body_pull2 = BodyPull::new(http2, db2, Declaration::subscribed(), counting_alt);
    let epochs2 = body_pull2.body_epochs().await.unwrap();
    let entries2: Vec<PackEntrySeed<'_>> = alt_snaps
        .iter()
        .map(|(doc_id, packed)| PackEntrySeed {
            doc_id,
            packed,
            sequence_num: 1,
            revision: "rev-1",
        })
        .collect();
    let outcomes2 = body_pull2
        .seed_pack_chunk(&entries2, &epochs2)
        .await
        .unwrap();
    assert_eq!(
        outcomes2
            .iter()
            .filter(|o| **o == PackSeed::Applied)
            .count(),
        alt_count
    );
    // Fixed-order worst case = 80 * 15.5 = 1240; rotate_right MRU keeps both active devices at 0..1!
    let total_alt = attempts_alt.load(Ordering::SeqCst);
    assert!(
        total_alt < 650,
        "rotate-right MRU must keep both alternating devices near front (got {total_alt}, fixed=1240)"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn parallel_pull_decode_preserves_order_mid_page_corruption_unknown_signer_and_crypto_version()
 {
    let vault_key = sodium::random_bytes(32);
    let (pk, sk) = sodium::sign_keypair().unwrap();
    let (_unk_pk, unk_sk) = sodium::sign_keypair().unwrap();
    let cipher = make_cipher(&vault_key, &[("dev-a".to_owned(), pk)]).await;
    let clock: VectorClock = [("dev-a".to_owned(), 3)].into();

    let count = 120usize; // > PARALLEL_MIN (32) -> triggers multi-worker decode
    let mut items = Vec::with_capacity(count);
    for i in 0..count {
        let id = format!("par{i:09}");
        let (signer_id, signing_sk) = if i == 73 {
            ("unknown-dev", unk_sk.as_slice())
        } else {
            ("dev-a", sk.as_slice())
        };
        let body = json!({
            "title": format!("Parallel Note {i}"),
            "folderPath": "Work",
            "tags": [],
            "clock": { "dev-a": 3 },
            "createdAt": 1_760_000_000_000_i64,
            "modifiedAt": 1_760_000_000_000_i64,
        })
        .to_string();
        let sealed = envelope::encrypt(
            &RecordRequest {
                id: &id,
                item_type: "note",
                operation: SyncOperation::Update,
                content: body.as_bytes(),
                vault_key: &vault_key,
                signing_secret_key: signing_sk,
                signer_device_id: signer_id,
                clock: Some(clock.clone()),
                state_vector: None,
                deleted_at: None,
            },
            &RecordMaterial::random(),
        )
        .unwrap();
        let mut j = envelope::to_json(&sealed.envelope);
        j["serverCursor"] = json!(i as i64 + 1);
        if i == 47 {
            // Tampered signature mid-page
            j["signature"] = json!(BASE64.encode([0u8; 64]));
        } else if i == 99 {
            // Malformed payload envelope mid-page
            j["encryptedData"] = json!("!!!not-base64!!!");
        }
        items.push(j);
    }

    let refs: Vec<Json> = items
        .iter()
        .map(|j| json!({ "id": j["id"], "type": "note" }))
        .collect();
    let (db, _dir) = scratch_db("par-pull-corrupt-");
    db.call_blocking(|conn| store::write_cursor(conn, store::RECORD_CURSOR_SCOPE, Some("0"), 1))
        .unwrap();
    let changes_body = json!({
        "items": refs,
        "inline": items,
        "deleted": [],
        "hasMore": false,
        "nextCursor": "120"
    })
    .to_string();
    let http = Arc::new(HttpClient::new(
        FakeTransport::new(vec![response(200, &changes_body)]),
        "https://sync.example",
        ClientIdentity::new("desktop", "1.0.0").unwrap(),
    ));
    let pull = PullLoop::new(http, db.clone(), Declaration::subscribed(), cipher.clone());
    let rep = pull.run(5).await.unwrap();
    assert_eq!(rep.applied, count - 3);
    assert_eq!(rep.corrupt, 3);

    let corrupt_rows: Vec<(String, String)> = db
        .call_blocking(|conn| {
            let mut stmt = conn
                .prepare(
                    "SELECT item_id, corrupt_reason FROM sync_items
                     WHERE corrupt_reason IS NOT NULL ORDER BY item_id",
                )
                .unwrap();
            let rows = stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap();
            Ok(rows)
        })
        .unwrap();
    let corrupt_ids: Vec<&str> = corrupt_rows.iter().map(|(id, _)| id.as_str()).collect();
    assert_eq!(
        corrupt_ids,
        vec!["par000000047", "par000000073", "par000000099"]
    );
    assert!(
        corrupt_rows[1]
            .1
            .ends_with(memry_core::protocol::account::UNKNOWN_SIGNER),
        "par000000073 must be marked unknown signer, got: {}",
        corrupt_rows[1].1
    );

    // cryptoVersion refusal mid-page fails the whole page before any item applies!
    let mut bad_ver_items = Vec::new();
    for i in 0..80usize {
        let id = format!("ver{i:09}");
        let body = json!({ "title": format!("V {i}"), "clock": { "dev-a": 1 } }).to_string();
        let sealed = envelope::encrypt(
            &RecordRequest {
                id: &id,
                item_type: "note",
                operation: SyncOperation::Update,
                content: body.as_bytes(),
                vault_key: &vault_key,
                signing_secret_key: sk.as_slice(),
                signer_device_id: "dev-a",
                clock: Some(clock.clone()),
                state_vector: None,
                deleted_at: None,
            },
            &RecordMaterial::random(),
        )
        .unwrap();
        let mut j = envelope::to_json(&sealed.envelope);
        if i == 63 {
            j["cryptoVersion"] = json!(99);
        }
        bad_ver_items.push(j);
    }
    let bad_refs: Vec<Json> = bad_ver_items
        .iter()
        .map(|j| json!({ "id": j["id"], "type": "note" }))
        .collect();
    let (db_ver, _dir_ver) = scratch_db("par-pull-ver-");
    db_ver
        .call_blocking(|conn| store::write_cursor(conn, store::RECORD_CURSOR_SCOPE, Some("0"), 1))
        .unwrap();
    let http_ver = Arc::new(HttpClient::new(
        FakeTransport::new(vec![response(
            200,
            &json!({
                "items": bad_refs,
                "inline": bad_ver_items,
                "deleted": [],
                "hasMore": false,
                "nextCursor": "80"
            })
            .to_string(),
        )]),
        "https://sync.example",
        ClientIdentity::new("desktop", "1.0.0").unwrap(),
    ));
    let pull_ver = PullLoop::new(http_ver, db_ver.clone(), Declaration::subscribed(), cipher);
    assert!(
        pull_ver.run(5).await.is_err(),
        "unsupported cryptoVersion mid-page must fail the whole page"
    );
    let applied_count: i64 = db_ver
        .call_blocking(|conn| {
            Ok(conn
                .query_row("SELECT COUNT(*) FROM sync_items", [], |r| r.get(0))
                .unwrap())
        })
        .unwrap();
    assert_eq!(applied_count, 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn parallel_body_pull_open_page_preserves_stop_at_gap_ordering() {
    let vault_key = sodium::random_bytes(32);
    let (pk, sk) = sodium::sign_keypair().unwrap();
    let cipher = make_cipher(&vault_key, &[("dev-a".to_owned(), pk)]).await;
    let doc_id = "parbody00001";
    let updates = make_updates(100); // > PARALLEL_MIN (32) -> parallel open_page

    let wire: Vec<Json> = updates
        .iter()
        .enumerate()
        .map(|(i, u)| {
            let mut packed = crdt_envelope::pack(
                &CrdtRequest {
                    note_id: doc_id,
                    update: u,
                    vault_key: &vault_key,
                    signing_secret_key: sk.as_slice(),
                },
                &CrdtMaterial::random(),
            )
            .unwrap();
            if i + 1 == 57 {
                // Corrupt signature mid-page -> §7.9 must stop at 57, keeping 1..=56
                *packed.last_mut().unwrap() ^= 0xFF;
            }
            json!({
                "sequenceNum": (i + 1) as i64,
                "data": BASE64.encode(&packed),
                "signerDeviceId": "dev-a",
            })
        })
        .collect();

    let probe_body = json!({
        "notes": { doc_id: { "updates": wire, "hasMore": false, "floor": 0 } },
        "snapshotMeta": {}
    })
    .to_string();

    let (db, _dir) = scratch_db("par-body-gap-");
    let http = Arc::new(HttpClient::new(
        FakeTransport::new(vec![response(200, &probe_body)]),
        "https://sync.example",
        ClientIdentity::new("desktop", "1.0.0").unwrap(),
    ));
    let body_pull = BodyPull::new(http, db.clone(), Declaration::subscribed(), cipher);
    let rep = body_pull.pull_document(doc_id).await.unwrap();
    assert_eq!(rep.updates, 56, "updates 1..=56 before the gap must commit");
    assert_eq!(rep.stopped.len(), 1, "update 57 must stop the document");

    let (seqs, cursor): (Vec<i64>, Option<String>) = db
        .call_blocking(move |conn| {
            let mut stmt = conn
                .prepare("SELECT seq FROM yjs_updates WHERE doc_id = ?1 ORDER BY seq ASC")
                .unwrap();
            let seqs = stmt
                .query_map([doc_id], |r| r.get::<_, i64>(0))
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap();
            let cursor = store::read_cursor(conn, "crdt:parbody00001")?;
            Ok((seqs, cursor))
        })
        .unwrap();
    assert_eq!(seqs, (1..=56).collect::<Vec<i64>>());
    assert_eq!(cursor.as_deref(), Some("56"));
}

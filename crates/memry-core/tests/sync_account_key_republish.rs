//! Account-key change republishing (issue #7867 item [19], commit 4c6f106541d8):
//!
//! When a vault is bound to a new account key (`agent_records::rebind_verifier`),
//! a sync reset may have deleted the server's copies encrypted under the old key:
//!
//! - Queued note and journal updates carry their full CRDT body snapshots before
//!   `POST /sync/push` while `sync.body_republish_pending` is armed.
//! - `ManifestCheck` skips its 30-minute in-session throttle and forces a full
//!   manifest listing while `sync.body_republish_pending` is armed, and only
//!   clears it once a complete check settles every missing note/journal.
//! - Notes, file notes, and journal days with attachments are checked against
//!   the server so lost files upload again from the local copy.
//! - Interrupted retries (failed manifest probe, stalled manifest cursor,
//!   crash/restart after manifest check, transient snapshot refusal, failed
//!   attachment check mid-pass) converge cleanly without reimport.

#[allow(unused_imports)]
use crate::http_fakes;
#[allow(unused_imports)]
use crate::support;

use std::fs::{self, File};
use std::io;
use std::path::Path;
use std::sync::{Arc, Mutex};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use http_fakes::{FakeTransport, RecordingSleeper, error_response, response};
use memry_core::api::errors::{ApiError, StorageError};
#[cfg(feature = "markdown")]
use memry_core::crdt::{BODY_FRAGMENT, update_log};
use memry_core::domain::agent_records::rebind_verifier;
use memry_core::domain::notes::{self, NewNote};
use memry_core::protocol::attachments::SignerResolver;
use memry_core::protocol::envelope::EnvelopeError;
use memry_core::protocol::http::{ClientIdentity, HttpClient};
use memry_core::protocol::types::Declaration;
use memry_core::storage::Db;
#[cfg(feature = "markdown")]
use memry_core::sync::attachments::backfill::backfill;
use memry_core::sync::attachments::queue::VaultFiles;
use memry_core::sync::attachments::revival::{revived, settle_revived};
use memry_core::sync::attachments::server::AttachmentServer;
use memry_core::sync::attachments::store::{files, upload_queue};
#[cfg(feature = "markdown")]
use memry_core::sync::engine::MAX_PAGES_PER_PASS;
use memry_core::sync::hardening::body_republish;
use memry_core::sync::hardening::body_state::pushes_of;
use memry_core::sync::hardening::manifest::ManifestCheck;
use memry_core::sync::outbox::{self, Change};
use memry_core::sync::push::{
    PendingRecord, PushCoordinator, PushSealer, SnapshotFallback, SnapshotFallbackOutcome,
};
use serde_json::{Value as Json, json};
use support::{hex_field, scratch_data_db, scratch_dir, str_field, vector_file};
#[cfg(feature = "markdown")]
use yrs::{ReadTxn as _, StateVector, Transact as _, XmlFragment as _, XmlTextPrelim};

#[cfg(feature = "markdown")]
use crate::driver_fakes::Desktop;
use crate::sync_hardening_repairs::{
    envelope, manifest, now_ms, pull_live, pull_loop, queued, scratch_db,
};

const MINUTE_MS: i64 = 60_000;
const NOW: i64 = 1_800_000_000_000;
const DEVICE: &str = "device-a";
const PNG: &[u8] = b"\x89PNG\r\n\x1a\npicture";

struct RecordPassthrough;

impl PushSealer for RecordPassthrough {
    fn seal_record(&self, item: &PendingRecord) -> Result<Json, EnvelopeError> {
        Ok(json!({
            "id": item.row.item_id,
            "type": item.row.item_type,
            "operation": item.operation.as_str(),
        }))
    }

    fn seal_crdt_update(&self, _doc_id: &str, update: &[u8]) -> Result<Vec<u8>, EnvelopeError> {
        Ok(update.to_vec())
    }
}

struct RecordingSnapshots {
    calls: Mutex<Vec<String>>,
    outcome: SnapshotFallbackOutcome,
}

impl RecordingSnapshots {
    fn new(outcome: SnapshotFallbackOutcome) -> Arc<Self> {
        Arc::new(Self {
            calls: Mutex::default(),
            outcome,
        })
    }

    fn calls(&self) -> Vec<String> {
        self.calls.lock().unwrap().clone()
    }
}

#[async_trait::async_trait]
impl SnapshotFallback for RecordingSnapshots {
    async fn push_snapshot(&self, doc_id: &str) -> Result<SnapshotFallbackOutcome, ApiError> {
        self.calls.lock().unwrap().push(doc_id.to_owned());
        Ok(self.outcome.clone())
    }
}

fn push_coordinator(
    db: &Db,
    transport: Arc<FakeTransport>,
    snapshots: Arc<dyn SnapshotFallback>,
) -> PushCoordinator {
    let http = HttpClient::new(
        transport,
        "https://sync.example",
        ClientIdentity::new("desktop", "1.2.3").expect("a valid identity"),
    );
    PushCoordinator::new(
        Arc::new(http),
        db.clone(),
        Declaration::subscribed(),
        Arc::new(RecordPassthrough),
        DEVICE,
    )
    .with_snapshot_fallback(snapshots)
}

fn seed_item(db: &Db, item_type: &str, item_id: &str, payload: Json, deleted_at: Option<i64>) {
    let item_type = item_type.to_owned();
    let item_id = item_id.to_owned();
    let raw = payload.to_string();
    db.call_blocking(move |conn| {
        conn.execute(
            "INSERT INTO sync_items
               (item_type, item_id, clock, payload, payload_state, deleted_at, updated_at)
             VALUES (?1, ?2, '{\"device-a\":1}', ?3, 'full', ?4, 1)",
            rusqlite::params![item_type, item_id, raw, deleted_at],
        )
        .map(drop)
        .map_err(|e| StorageError::Failed {
            what: e.to_string(),
        })
    })
    .expect("seed sync_item");
}

fn enqueue_change(db: &Db, change: Change) {
    db.call_blocking(move |conn| {
        outbox::commit(conn, &change, 1, |_| Ok::<(), StorageError>(()))?;
        Ok(())
    })
    .expect("enqueue");
}

/// Writes a real Yjs body for `doc_id` into `yjs_updates` (as synced under the
/// old key: durable in the local update log, nothing queued in `outbox`).
#[cfg(feature = "markdown")]
fn seed_body_log(db: &Db, doc_id: &str, text: &str) {
    let author = yrs::Doc::with_client_id(1);
    let fragment = author.get_or_insert_xml_fragment(BODY_FRAGMENT);
    fragment.push_back(&mut author.transact_mut(), XmlTextPrelim::new(text));
    let update = author
        .transact()
        .encode_state_as_update_v1(&StateVector::default());
    let doc_id = doc_id.to_owned();
    db.call_blocking(move |conn| {
        let tx = conn
            .unchecked_transaction()
            .map_err(|e| StorageError::Failed {
                what: e.to_string(),
            })?;
        update_log::append_local_update_in(&tx, &doc_id, &update, 1).map_err(|e| {
            StorageError::Failed {
                what: e.to_string(),
            }
        })?;
        tx.commit().map_err(|e| StorageError::Failed {
            what: e.to_string(),
        })?;
        Ok(())
    })
    .expect("seed body log");
}

#[tokio::test]
async fn note_and_journal_updates_push_snapshots_only_while_republish_is_pending() {
    let setup = |arm: bool| {
        let db = scratch_db();
        seed_item(
            &db,
            "note",
            "n1",
            json!({"title": "Note", "fileType": "markdown", "clock": {"device-a": 1}}),
            None,
        );
        seed_item(
            &db,
            "journal",
            "j2026-01-05",
            json!({"date": "2026-01-05", "clock": {"device-a": 1}}),
            None,
        );
        seed_item(
            &db,
            "note",
            "n-pdf",
            json!({"title": "Doc", "fileType": "pdf", "clock": {"device-a": 1}}),
            None,
        );
        seed_item(
            &db,
            "note",
            "n-del",
            json!({"title": "Gone", "fileType": "markdown", "clock": {"device-a": 1}}),
            Some(NOW),
        );
        enqueue_change(&db, Change::upsert("note", "n1"));
        enqueue_change(&db, Change::upsert("journal", "j2026-01-05"));
        enqueue_change(&db, Change::upsert("note", "n-pdf"));
        enqueue_change(&db, Change::delete("note", "n-del"));
        if arm {
            db.call_blocking(|c| body_republish::arm_all(c))
                .expect("arm");
        }
        db
    };

    // Baseline: without republish armed, UPDATEs never trigger snapshots.
    let db = setup(false);
    let snaps = RecordingSnapshots::new(SnapshotFallbackOutcome::Pushed);
    let transport = FakeTransport::new(vec![response(
        200,
        &json!({"accepted": ["n1", "j2026-01-05", "n-pdf", "n-del"], "rejected": []}).to_string(),
    )]);
    push_coordinator(&db, transport, snaps.clone())
        .drain_wave()
        .await
        .expect("baseline push");
    assert!(snaps.calls().is_empty(), "normal updates push no snapshot");

    // Armed: markdown note and journal UPDATEs carry snapshots; PDF and DELETE do not.
    let db = setup(true);
    let snaps = RecordingSnapshots::new(SnapshotFallbackOutcome::Pushed);
    let transport = FakeTransport::new(vec![response(
        200,
        &json!({"accepted": ["n1", "j2026-01-05", "n-pdf", "n-del"], "rejected": []}).to_string(),
    )]);
    push_coordinator(&db, transport, snaps.clone())
        .drain_wave()
        .await
        .expect("republish push");
    let mut pushed_snaps = snaps.calls();
    pushed_snaps.sort();
    assert_eq!(pushed_snaps, vec!["j2026-01-05", "n1"]);
    assert!(
        db.call_blocking(|c| pushes_of(c, "n1"))
            .unwrap()
            .and_then(|p| p.snapshot)
            .is_some(),
        "snapshot recorded in note_body_sync"
    );
    assert!(
        db.call_blocking(|c| pushes_of(c, "j2026-01-05"))
            .unwrap()
            .and_then(|p| p.snapshot)
            .is_some(),
        "journal snapshot recorded in note_body_sync"
    );
}

/// Finding 1 defense-in-depth: a stale `SnapshotFallbackOutcome::Purged` on a
/// live note must NOT clear `body_republish` or push the record without its body.
#[tokio::test]
async fn stale_purged_snapshot_outcome_for_live_note_defers_republish_without_pushing_record() {
    let db = scratch_db();
    seed_item(
        &db,
        "note",
        "n1",
        json!({"title": "Revived", "fileType": "markdown", "clock": {"device-a": 2}}),
        None,
    );
    enqueue_change(&db, Change::upsert("note", "n1"));
    db.call_blocking(|conn| body_republish::mark_doc(conn, "n1"))
        .expect("mark doc");

    let snaps = RecordingSnapshots::new(SnapshotFallbackOutcome::Purged);
    // Empty transport: pushing the record to /sync/push without its body panics.
    let transport = FakeTransport::new(vec![]);
    let report = push_coordinator(&db, transport.clone(), snaps.clone())
        .drain_wave()
        .await
        .expect("wave");

    assert_eq!(snaps.calls(), vec!["n1"]);
    assert_eq!(transport.calls_to("/sync/push").len(), 0);
    assert_eq!((report.accepted, report.rejected), (0, 1));
    assert!(
        db.call_blocking(|conn| body_republish::is_doc_pending(conn, "n1"))
            .unwrap(),
        "republish mark stays armed until the live body actually pushes"
    );
}

#[tokio::test]
async fn manifest_check_skips_in_session_throttle_while_republish_is_pending() {
    let db = scratch_db();
    pull_live(
        &db,
        vec![envelope("n1", "note"), envelope("j2026-01-05", "journal")],
    )
    .await;
    let check = ManifestCheck::default();
    let start = now_ms();

    // First check establishes the in-session 30-minute throttle.
    let t1 = FakeTransport::new(vec![response(
        200,
        &manifest(&[("note", "n1"), ("journal", "j2026-01-05")]),
    )]);
    assert!(
        check
            .run(&pull_loop(&db, t1), start)
            .await
            .expect("initial check")
            .is_some()
    );
    assert!(
        check
            .run(
                &pull_loop(&db, FakeTransport::new(vec![])),
                start + MINUTE_MS
            )
            .await
            .expect("throttled")
            .is_none()
    );

    // Account key changes: rebind arms body_republish_pending.
    db.call_blocking(|conn| rebind_verifier(conn, "new-verifier", start + 2 * MINUTE_MS))
        .expect("rebind");
    assert!(db.call_blocking(|c| body_republish::is_pending(c)).unwrap());

    // 2 minutes later on the SAME ManifestCheck instance: skips throttle, lists
    // empty reset server, queues both as create, marks both docs, clears flag.
    let t2 = FakeTransport::new(vec![
        response(200, &manifest(&[])),
        response(200, &json!({ "items": [] }).to_string()),
    ]);
    let outcome = check
        .run(&pull_loop(&db, t2.clone()), start + 2 * MINUTE_MS)
        .await
        .expect("republish check")
        .expect("throttle skipped while republish pending");
    assert_eq!(
        t2.calls_to("&cursor=0").len(),
        1,
        "full manifest from cursor 0"
    );
    assert_eq!(outcome.reuploaded.len(), 2);
    assert!(!db.call_blocking(|c| body_republish::is_pending(c)).unwrap());
    assert_eq!(
        db.call_blocking(|c| body_republish::pending_docs(c))
            .unwrap(),
        vec!["j2026-01-05", "n1"]
    );
    assert_eq!(
        queued(&db),
        vec![
            (
                "journal".to_owned(),
                "j2026-01-05".to_owned(),
                "create".to_owned()
            ),
            ("note".to_owned(), "n1".to_owned(), "create".to_owned()),
        ]
    );

    // Once settled, the 30-minute throttle resumes immediately.
    assert!(
        check
            .run(
                &pull_loop(&db, FakeTransport::new(vec![])),
                start + 3 * MINUTE_MS,
            )
            .await
            .expect("throttled again")
            .is_none()
    );
}

#[tokio::test]
async fn interrupted_manifest_check_keeps_republish_pending_and_converges_on_retry() {
    let db = scratch_db();
    pull_live(&db, vec![envelope("n1", "note")]).await;
    let check = ManifestCheck::default();
    let start = now_ms();
    db.call_blocking(|conn| rebind_verifier(conn, "new-verifier", start))
        .expect("rebind");

    // Interruption 1: stalled manifest cursor leaves listing incomplete.
    let stalled = FakeTransport::new(vec![
        response(200, r#"{"items":[],"nextCursor":0}"#),
        response(200, &json!({ "items": [] }).to_string()),
    ]);
    check
        .run(&pull_loop(&db, stalled), start)
        .await
        .expect("stalled check")
        .expect("ran");
    assert!(
        db.call_blocking(|c| body_republish::is_pending(c)).unwrap(),
        "stalled manifest never clears body_republish_pending"
    );

    // Reset n1 out of outbox so we can also prove an interrupted probe (`ask` 500)
    // keeps republish pending and retries without waiting 30 minutes.
    db.call_blocking(|conn| {
        conn.execute("DELETE FROM outbox", [])
            .map(drop)
            .map_err(|e| StorageError::Failed {
                what: e.to_string(),
            })
    })
    .unwrap();
    let failed_probe = FakeTransport::new(vec![
        response(200, &manifest(&[])),
        error_response(500, "INTERNAL", "boom"),
        error_response(500, "INTERNAL", "boom"),
        error_response(500, "INTERNAL", "boom"),
        error_response(500, "INTERNAL", "boom"),
    ]);
    let probe_http = HttpClient::new(
        failed_probe,
        "https://sync.example",
        ClientIdentity::new("desktop", "1.0.0").unwrap(),
    )
    .with_sleeper(RecordingSleeper::new());
    let probe_pull = memry_core::sync::pull::PullLoop::new(
        Arc::new(probe_http),
        db.clone(),
        Declaration::declare(&["note", "journal", "task", "project", "task_activity"]).unwrap(),
        Arc::new(NoOpen),
    )
    .with_hardening();
    check
        .run(&probe_pull, start + MINUTE_MS)
        .await
        .expect("probe failure is logged, not fatal")
        .expect("throttle still skipped");
    assert!(
        db.call_blocking(|c| body_republish::is_pending(c)).unwrap(),
        "failed probe keeps body_republish_pending armed"
    );
    assert!(queued(&db).is_empty(), "failed probe queued nothing");

    // Retry 1 minute later on the SAME ManifestCheck succeeds and settles.
    let retry = FakeTransport::new(vec![
        response(200, &manifest(&[])),
        response(200, &json!({ "items": [] }).to_string()),
    ]);
    let outcome = check
        .run(&pull_loop(&db, retry), start + 2 * MINUTE_MS)
        .await
        .expect("retry check")
        .expect("throttle still skipped until settled");
    assert_eq!(
        outcome.reuploaded,
        vec![("note".to_owned(), "n1".to_owned())]
    );
    assert!(!db.call_blocking(|c| body_republish::is_pending(c)).unwrap());
    assert_eq!(
        db.call_blocking(|c| body_republish::pending_docs(c))
            .unwrap(),
        vec!["n1"]
    );
}

/// Full driver + restart proof without reimport:
/// 1. Vault holds synced note `n1`, synced journal `j2026-01-05`, and a queued
///    local edit (`upsert`) for note `n2`, all with real Yjs bodies.
/// 2. `rebind_verifier` simulates an account-key change; the server is empty.
/// 3. Pass 1 pushes `n2`'s body snapshot + record, then manifest check queues
///    `n1` and `j2026-01-05` as `create` with durable per-doc republish marks
///    and clears `sync.body_republish_pending`.
/// 4. Crash/restart (new `SyncDriver` over the same `data.db`, no reimport)
///    into an interrupted pass whose pull stops at the page cap (`SnapshotGate`
///    refuses `Transient(UnmergedRemoteState)`): neither `n1` nor `j2026-01-05`
///    is pushed to `/sync/push` without its body, and both stay marked.
/// 5. Second restart into a clean pass: both snapshots push before their
///    `create` records, outbox drains to 0, and every republish mark clears.
#[cfg(feature = "markdown")]
#[tokio::test]
async fn interrupted_body_republish_converges_across_restarts_without_reimport() {
    let desktop = Desktop::open(&["note", "journal"], |conn| {
        conn.execute_batch(
            "INSERT INTO sync_items
               (item_type, item_id, clock, payload, payload_state, updated_at)
             VALUES
               ('note', 'n1', '{\"device-a\":1}',
                '{\"title\":\"N1\",\"fileType\":\"markdown\",\"clock\":{\"device-a\":1}}', 'full', 1),
               ('note', 'n2', '{\"device-a\":2}',
                '{\"title\":\"N2\",\"fileType\":\"markdown\",\"clock\":{\"device-a\":2}}', 'full', 1),
               ('journal', 'j2026-01-05', '{\"device-a\":1}',
                '{\"date\":\"2026-01-05\",\"clock\":{\"device-a\":1}}', 'full', 1);",
        )
        .map_err(|e| StorageError::Failed {
            what: e.to_string(),
        })?;
        outbox::commit(conn, &Change::upsert("note", "n2"), 1, |_| {
            Ok::<(), StorageError>(())
        })?;
        rebind_verifier(conn, "new-verifier", NOW)
    })
    .await;
    seed_body_log(&desktop.db, "n1", "Kept note body");
    seed_body_log(&desktop.db, "n2", "Edited note body");
    seed_body_log(&desktop.db, "j2026-01-05", "Kept journal body");

    // Pass 1: n2 pushes snapshot + update; manifest queues n1 and j2026-01-05
    // (and n2 too, since FakeServer does not persist /sync/push into /sync/manifest).
    desktop.pass().await;
    assert_eq!(desktop.server.snapshot_note_ids(), vec!["n2"]);
    assert_eq!(
        desktop.server.pushed(),
        vec![("note".into(), "n2".into(), "update".into())]
    );
    assert!(
        !desktop
            .db
            .call_blocking(|c| body_republish::is_pending(c))
            .unwrap()
    );
    assert_eq!(
        desktop
            .db
            .call_blocking(|c| body_republish::pending_docs(c))
            .unwrap(),
        vec!["j2026-01-05", "n1", "n2"]
    );

    // Restart #1 into an unread feed (pull hits page cap -> SnapshotGate refuses
    // transiently): records must NOT go to /sync/push without their bodies.
    let decl = Declaration::declare(&["note", "journal"]).expect("recognised");
    let desktop = desktop.reopen(decl.clone()).await;
    for page in 0..=MAX_PAGES_PER_PASS {
        desktop.server.deleted_page(&[], &format!("c-{page}"), true);
    }
    let interrupted = desktop.pass().await;
    assert!(interrupted.pull.has_more);
    assert_eq!(
        desktop.server.snapshot_note_ids(),
        vec!["n2"],
        "gate blocked snapshots on unread feed"
    );
    assert_eq!(
        desktop.server.pushed(),
        vec![("note".into(), "n2".into(), "update".into())],
        "records deferred instead of landing without bodies"
    );
    assert_eq!(
        desktop
            .db
            .call_blocking(|c| body_republish::pending_docs(c))
            .unwrap(),
        vec!["j2026-01-05", "n1", "n2"]
    );

    // Advance past deferral backoff without wall-clock sleep, then restart #2.
    desktop
        .db
        .call_blocking(|conn| {
            conn.execute("UPDATE outbox SET next_attempt_at = NULL", [])
                .map(drop)
                .map_err(|e| StorageError::Failed {
                    what: e.to_string(),
                })
        })
        .unwrap();
    let desktop = desktop.reopen(decl).await;
    let recovered = desktop.pass().await;
    assert!(!recovered.pull.has_more, "clean pass reached feed head");
    assert_eq!(
        recovered.pushed_items, 3,
        "all three deferred records pushed on the first clean pass after restart"
    );

    let mut snapped = desktop.server.snapshot_note_ids();
    snapped.sort();
    snapped.dedup();
    assert_eq!(snapped, vec!["j2026-01-05", "n1", "n2"]);
    let mut pushed = desktop.server.pushed();
    pushed.sort();
    assert_eq!(
        pushed,
        vec![
            ("journal".into(), "j2026-01-05".into(), "create".into()),
            ("note".into(), "n1".into(), "create".into()),
            ("note".into(), "n2".into(), "create".into()),
            ("note".into(), "n2".into(), "update".into()),
        ]
    );
    assert!(
        desktop
            .db
            .call_blocking(|c| body_republish::pending_docs(c))
            .unwrap()
            .is_empty()
    );
}

struct TempVault(tempfile::TempDir);

impl TempVault {
    fn new() -> Self {
        Self(scratch_dir("republish-attachments"))
    }

    fn write(&self, rel: &str, bytes: &[u8]) {
        let path = self.0.path().join(rel);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, bytes).unwrap();
    }
}

impl VaultFiles for TempVault {
    fn root(&self) -> &Path {
        self.0.path()
    }

    fn open(&self, rel: &str) -> io::Result<File> {
        File::open(self.0.path().join(rel))
    }

    fn is_reachable(&self) -> bool {
        self.0.path().is_dir()
    }

    fn list_files(&self, rel_dir: &str) -> io::Result<Vec<String>> {
        let mut names = Vec::new();
        for entry in fs::read_dir(self.0.path().join(rel_dir))? {
            let entry = entry?;
            if entry.file_type()?.is_file() {
                names.push(entry.file_name().to_string_lossy().into_owned());
            }
        }
        names.sort();
        Ok(names)
    }
}

struct NoOpen;

impl memry_core::sync::pull::RecordCipher for NoOpen {
    fn open(
        &self,
        _envelope: &memry_core::protocol::envelope::RecordEnvelope,
    ) -> Result<Vec<u8>, EnvelopeError> {
        unreachable!("probe returns 500 before opening any envelope")
    }
}

struct VectorSigners {
    device_id: String,
    public_key: Vec<u8>,
}

impl SignerResolver for VectorSigners {
    fn public_key(&self, device_id: &str) -> Option<Vec<u8>> {
        (device_id == self.device_id).then(|| self.public_key.clone())
    }
}

#[tokio::test]
async fn rebind_rechecks_note_file_and_journal_attachments_and_converges_after_interrupt() {
    let db = scratch_data_db("rebind-attachments");
    let vault = Arc::new(TempVault::new());

    let manifest_vec = vector_file("attachment-manifest");
    let meta = &manifest_vec["meta"];
    let vault_key = hex_field(meta, "vaultKeyHex");
    let signers = VectorSigners {
        device_id: str_field(meta, "signerDeviceId").to_owned(),
        public_key: BASE64
            .decode(str_field(meta, "signerPublicKeyB64"))
            .unwrap(),
    };
    let live_manifest_body = serde_json::to_string(&manifest_vec["cases"][0]["envelope"]).unwrap();

    let gone_path = "attachments/n-gone/cccccc-gone.png";
    let live_path = "attachments/n-live/dddddd-live.png";
    let day_path = "attachments/j2026-01-05/eeeeee-day.png";
    let pdf_path = "Files/doc.pdf";
    vault.write(gone_path, PNG);
    vault.write(live_path, PNG);
    vault.write(day_path, PNG);
    vault.write(pdf_path, b"%PDF-1.4\n");
    let pdf_stamp = vault
        .open(pdf_path)
        .unwrap()
        .metadata()
        .ok()
        .and_then(|m| files::stamp(&m));

    let failed = |e: rusqlite::Error| StorageError::Failed {
        what: e.to_string(),
    };
    db.call_blocking(move |conn| {
        for (id, path, att) in [
            ("n-gone", "Gone.md", "att-gone"),
            ("n-live", "Live.md", "att-single"),
            ("j2026-01-05", "journal/2026-01-05.md", "att-day"),
        ] {
            let new = NewNote {
                id,
                title: id,
                folder_path: None,
                content: "",
                tags: &[],
                properties: None,
                emoji: None,
            };
            notes::create(conn, &new, DEVICE, NOW).map_err(|e| StorageError::Failed {
                what: e.to_string(),
            })?;
            notes::add_attachment_reference(conn, id, att, DEVICE, NOW)?;
            conn.execute(
                "INSERT INTO note_files (note_id, path, file_type, local_only, indexed_at)
                 VALUES (?1, ?2, 'markdown', 0, 1)",
                rusqlite::params![id, path],
            )
            .map_err(failed)?;
        }
        let pdf = NewNote {
            id: "n-pdf",
            title: "Doc",
            folder_path: Some("Files"),
            content: "",
            tags: &[],
            properties: None,
            emoji: None,
        };
        notes::create(conn, &pdf, DEVICE, NOW).map_err(|e| StorageError::Failed {
            what: e.to_string(),
        })?;
        notes::add_attachment_reference(conn, "n-pdf", "att-pdf", DEVICE, NOW)?;
        conn.execute(
            "UPDATE notes SET file_type = 'pdf', attachment_id = 'att-pdf' WHERE id = 'n-pdf'",
            [],
        )
        .map_err(failed)?;
        conn.execute(
            "INSERT INTO note_files (note_id, path, file_type, local_only, indexed_at)
             VALUES ('n-pdf', 'Files/doc.pdf', 'pdf', 0, 1)",
            [],
        )
        .map_err(failed)?;
        files::record(conn, "n-gone", gone_path, "att-gone", None, NOW)?;
        files::record(conn, "n-live", live_path, "att-single", None, NOW)?;
        files::record(conn, "j2026-01-05", day_path, "att-day", None, NOW)?;
        files::record(
            conn,
            "n-pdf",
            pdf_path,
            "att-pdf",
            pdf_stamp.as_deref(),
            NOW,
        )?;
        Ok(())
    })
    .unwrap();

    // Before key change, backfill sees every file already recorded and queues 0.
    #[cfg(feature = "markdown")]
    assert_eq!(backfill(&db, vault.clone()).await.unwrap().queued, 0);

    // Key change arms attachment recheck for all four.
    db.call_blocking(|conn| rebind_verifier(conn, "new-verifier", NOW))
        .unwrap();
    assert_eq!(
        db.call_blocking(|c| revived(c)).unwrap(),
        vec!["j2026-01-05", "n-gone", "n-live", "n-pdf"]
    );

    // Pass 1 (interrupted mid-pass):
    // - j2026-01-05: 404 -> queued & settled
    // - n-gone: 503 (all retries) -> deferred & stays pending
    // - n-live: valid manifest + probe ok (missing: []) + release -> NOT queued & settled
    // - n-pdf: 404 -> queued & settled
    let missing = || error_response(404, "ATTACHMENT_NOT_FOUND", "not found");
    let unavailable = || error_response(503, "UNAVAILABLE", "try again");
    let t1 = FakeTransport::new(vec![
        missing(),
        unavailable(),
        unavailable(),
        unavailable(),
        unavailable(),
        response(200, &live_manifest_body),
        response(200, r#"{"missing":[]}"#),
        response(200, "{}"),
        missing(),
    ]);
    let http1 = HttpClient::new(
        t1,
        "https://sync.example",
        ClientIdentity::new("desktop", "1.0.0").unwrap(),
    )
    .with_sleeper(RecordingSleeper::new());
    let server1 = AttachmentServer {
        http: &http1,
        vault_id: "default",
        vault_key: &vault_key,
        own_device_id: DEVICE,
        signers: &signers,
    };
    let pass1 = settle_revived(&db, server1, vault.clone(), DEVICE)
        .await
        .unwrap();
    assert_eq!(
        (pass1.settled, pass1.queued, pass1.pending.len()),
        (3, 2, 1)
    );
    assert_eq!(
        db.call_blocking(|c| revived(c)).unwrap(),
        vec!["n-gone"],
        "only the failed note remains for the next pass"
    );

    // Pass 2 (retry without reimport): checks only n-gone and converges.
    let t2 = FakeTransport::new(vec![missing()]);
    let http2 = HttpClient::new(
        t2,
        "https://sync.example",
        ClientIdentity::new("desktop", "1.0.0").unwrap(),
    )
    .with_sleeper(RecordingSleeper::new());
    let server2 = AttachmentServer {
        http: &http2,
        vault_id: "default",
        vault_key: &vault_key,
        own_device_id: DEVICE,
        signers: &signers,
    };
    let pass2 = settle_revived(&db, server2, vault.clone(), DEVICE)
        .await
        .unwrap();
    assert_eq!(
        (pass2.settled, pass2.queued, pass2.pending.len()),
        (1, 1, 0)
    );
    assert!(db.call_blocking(|c| revived(c)).unwrap().is_empty());

    let mut uploads = db.read(upload_queue::list_all).await.unwrap();
    uploads.sort();
    assert_eq!(
        uploads,
        vec![
            ("j2026-01-05".to_owned(), day_path.to_owned()),
            ("n-gone".to_owned(), gone_path.to_owned()),
            ("n-pdf".to_owned(), pdf_path.to_owned()),
        ]
    );
}

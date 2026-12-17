//! Stage 36c3: Electron's `sync_state` keys and `sync_history`, each into the core owner of
//! that state, read back from the installed core pair and, for the cursor, by a real core pull.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use memry_core::api::errors::{ApiError, TransportError};
use memry_core::protocol::envelope::{EnvelopeError, RecordEnvelope};
use memry_core::protocol::http::{ClientIdentity, HttpClient};
use memry_core::protocol::types::Declaration;
use memry_core::seams::reachability::{Reachability, ReachabilityObserver, Reachable};
use memry_core::seams::transport::{
    HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
};
use memry_core::storage::import::DATA_FILE;
use memry_core::sync::engine::{PushWave, SyncEngine};
use memry_core::sync::hardening::{declined, history};
use memry_core::sync::pull::{PullLoop, RecordCipher};
use memry_core::sync::state::PassTrigger;
use memry_desktop::electron_import::ImportError;
use memry_desktop::electron_import::vault_db::sync_state::{KeyRule, SYNC_STATE_KEYS};
use rusqlite::Connection;
use rusqlite::types::Value;

use super::queue::text;
use super::{NOW_MS, Vault, assert_refused, electron_db, import};

fn seed_key(vault: &Vault, key: &str, value: &str) {
    electron_db::seed(
        &vault.data_conn(),
        "sync_state",
        &[("key", text(key)), ("value", text(value))],
    );
}

fn core_conn(vault: &Vault) -> Connection {
    Connection::open(vault.core().join(DATA_FILE)).unwrap()
}

fn meta(vault: &Vault, key: &str) -> Option<String> {
    use rusqlite::OptionalExtension;
    core_conn(vault)
        .query_row("SELECT value FROM meta WHERE key = ?1", [key], |row| {
            row.get(0)
        })
        .optional()
        .unwrap()
}

fn record_cursor(vault: &Vault) -> Option<String> {
    use rusqlite::OptionalExtension;
    core_conn(vault)
        .query_row(
            "SELECT cursor FROM sync_cursors WHERE scope = 'record'",
            [],
            |row| row.get::<_, Option<String>>(0),
        )
        .optional()
        .unwrap()
        .flatten()
}

/// A sync server that answers every request with an empty last page and records the URLs.
#[derive(Default)]
struct Server {
    urls: Mutex<Vec<String>>,
}

#[async_trait::async_trait]
impl Transport for Server {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        self.urls.lock().unwrap().push(request.url);
        let body = r#"{"items":[],"deleted":[],"hasMore":false,"nextCursor":4300}"#;
        Ok(HttpResponse {
            status: 200,
            headers: HashMap::new(),
            body: body.as_bytes().to_vec(),
        })
    }

    fn open_socket(
        &self,
        _request: SocketRequest,
        _listener: Arc<dyn SocketListener>,
    ) -> Result<Arc<dyn SocketHandle>, TransportError> {
        Err(TransportError::Offline)
    }
}

struct NoRecords;

impl RecordCipher for NoRecords {
    fn open(&self, _envelope: &RecordEnvelope) -> Result<Vec<u8>, EnvelopeError> {
        Err(EnvelopeError::SignatureInvalid)
    }
}

/// A push wave with one row queued that logs its drain among the server's URLs.
struct Wave(Arc<Server>);

#[async_trait::async_trait]
impl PushWave for Wave {
    async fn pending(&self) -> Result<usize, ApiError> {
        Ok(1)
    }

    async fn drain(&self) -> Result<usize, ApiError> {
        self.0.urls.lock().unwrap().push("push wave".into());
        Ok(1)
    }
}

struct Online;

impl Reachability for Online {
    fn current(&self) -> Reachable {
        Reachable::Wifi
    }
    fn observe(&self, _observer: Arc<dyn ReachabilityObserver>) {}
}

/// A desktop core pull of the installed vault against `server`.
fn core_pull(vault: &Vault, server: &Arc<Server>) -> (Arc<HttpClient>, PullLoop) {
    let db = memry_core::storage::open_data(&vault.core().join(DATA_FILE)).unwrap();
    let http = Arc::new(HttpClient::new(
        Arc::clone(server) as Arc<dyn Transport>,
        "https://sync.example",
        ClientIdentity::new("desktop", "1.0.0").unwrap(),
    ));
    let pull = PullLoop::new(
        Arc::clone(&http),
        db,
        Declaration::desktop(),
        Arc::new(NoRecords),
    );
    (http, pull)
}

fn block_on<F: std::future::Future>(future: F) -> F::Output {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(future)
}

/// The URL of the first request a desktop core pull of the installed vault sends.
fn first_pull_url(vault: &Vault) -> String {
    let server = Arc::new(Server::default());
    let (_, pull) = core_pull(vault, &server);
    block_on(pull.run(1)).unwrap();
    server.urls.lock().unwrap()[0].clone()
}

/// The requests and the push of the first core sync pass over the installed vault, in order.
fn first_pass(vault: &Vault) -> Vec<String> {
    let server = Arc::new(Server::default());
    let (http, pull) = core_pull(vault, &server);
    let engine = SyncEngine::new(Arc::new(pull), http, Arc::new(Online))
        .with_push(Arc::new(Wave(Arc::clone(&server))));
    block_on(engine.run_pass(PassTrigger::Explicit));
    server.urls.lock().unwrap().clone()
}

#[test]
fn a_resumed_pull_after_import_asks_from_electrons_cursor() {
    let vault = Vault::new();
    seed_key(&vault, "lastCursor", "4200");
    seed_key(&vault, "cursorSkipRepair", "done");
    let report = import(&vault);
    assert_eq!(report.tables["data.db/sync_state"].target_count, 2);
    assert_eq!(record_cursor(&vault).as_deref(), Some("4200"));
    // Electron's `isFreshDevice` is "no lastCursor": a device holding one runs no first sync.
    assert!(meta(&vault, "first_sync.completed").is_some());
    assert_eq!(
        first_pull_url(&vault),
        "https://sync.example/sync/changes?limit=500&cursor=4200&inline=1"
    );
}

#[test]
fn a_cursor_without_a_finished_repair_is_repaired_as_electron_would() {
    // Absent: Electron's next full sync resets the cursor and re-reads the feed (#2382).
    let vault = Vault::new();
    seed_key(&vault, "lastCursor", "4200");
    import(&vault);
    assert_eq!(meta(&vault, "sync.cursor_skip_repair"), None);
    assert_eq!(
        first_pull_url(&vault),
        "https://sync.example/sync/changes?limit=500"
    );

    // Pending: the re-read resumes from the stored cursor and never resets again.
    let vault = Vault::new();
    seed_key(&vault, "lastCursor", "50");
    seed_key(&vault, "cursorSkipRepair", "pending:900");
    import(&vault);
    assert_eq!(
        meta(&vault, "sync.cursor_skip_repair").as_deref(),
        Some("pending:900")
    );
    assert_eq!(
        first_pull_url(&vault),
        "https://sync.example/sync/changes?limit=500&cursor=50&inline=1"
    );

    // A value Electron reads as not started is not started for the core either.
    let vault = Vault::new();
    seed_key(&vault, "lastCursor", "50");
    seed_key(&vault, "cursorSkipRepair", "pending:soon");
    let report = import(&vault);
    assert_eq!(meta(&vault, "sync.cursor_skip_repair"), None);
    assert_eq!(report.dropped["unreadableCursorSkipRepair"], 1);
}

#[test]
fn a_cursor_electron_cannot_read_is_not_carried() {
    let vault = Vault::new();
    seed_key(&vault, "lastCursor", "42abc");
    let report = import(&vault);
    assert_eq!(record_cursor(&vault), None);
    assert_eq!(meta(&vault, "first_sync.completed"), None);
    assert_eq!(report.dropped["unreadableLastCursor"], 1);
}

#[test]
fn a_paused_vault_stays_paused() {
    for (value, stored) in [("true", "1"), ("false", "0")] {
        let vault = Vault::new();
        seed_key(&vault, "syncPaused", value);
        import(&vault);
        assert_eq!(
            meta(&vault, "sync.paused").as_deref(),
            Some(stored),
            "{value}"
        );
    }
}

#[test]
fn the_pack_watermark_is_dropped_with_a_report_line() {
    let vault = Vault::new();
    seed_key(&vault, "packsAppliedThroughCursor", "777");
    let report = import(&vault);
    assert_eq!(meta(&vault, "pack_bootstrap.applied_through_cursor"), None);
    assert_eq!(report.dropped["packsAppliedThroughCursor"], 1);
}

#[test]
fn quarantined_items_survive_with_their_reasons() {
    let vault = Vault::new();
    let entry = |id: &str| {
        format!(
            r#"{{"itemId":"{id}","itemType":"note","signerDeviceId":"dev-B","failedAt":{},"attemptCount":3,"lastError":"bad signature {id}"}}"#,
            NOW_MS - 1_000
        )
    };
    seed_key(
        &vault,
        "quarantinedItems",
        &format!(
            r#"{{"v":2,"entries":[{},{},{{"itemId":7}}]}}"#,
            entry("n-1"),
            entry("n-2")
        ),
    );
    let report = import(&vault);
    let rows: Vec<(String, String, String, i64, i64, String)> = core_conn(&vault)
        .prepare(
            "SELECT item_type, item_id, signer_device_id, failed_at, attempt_count, last_error
             FROM sync_quarantine ORDER BY item_id",
        )
        .unwrap()
        .query_map([], |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
                row.get(5)?,
            ))
        })
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(
        rows[0],
        (
            "note".into(),
            "n-1".into(),
            "dev-B".into(),
            NOW_MS - 1_000,
            3,
            "bad signature n-1".into()
        )
    );
    assert_eq!(report.notices["unreadableQuarantineEntries"], 1);

    // The id-keyed v1 array: Electron discards it on load.
    let vault = Vault::new();
    seed_key(&vault, "quarantinedItems", "[]");
    let report = import(&vault);
    assert_eq!(report.dropped["legacyQuarantineState"], 1);
}

#[test]
fn schema_invalid_items_are_refetched_and_keep_their_kind() {
    let vault = Vault::new();
    seed_key(
        &vault,
        "schemaInvalidItems",
        r#"{
          "task:t-1":{"id":"t-1","type":"task","kind":"payload","lastRefusedByVersion":"1.4.0","failedAt":1700000000000},
          "note:n-1":{"id":"n-1","type":"note","kind":"newer","lastRefusedByVersion":"1.4.0","failedAt":1700000000001},
          "inbox:i-1":{"id":"i-1","type":"inbox","kind":"pending_intent","lastRefusedByVersion":"1.5.0","failedAt":1700000000002},
          "note_body:n-1":{"id":"n-1","type":"note_body","kind":"envelope","lastRefusedByVersion":"1.5.0","failedAt":1700000000003},
          "bad":{"id":"x"}
        }"#,
    );
    let report = import(&vault);
    let rows: Vec<(String, String, String, i64)> = core_conn(&vault)
        .prepare(
            "SELECT item_type, item_id, refused_by_version, refused_at
             FROM sync_refused_items ORDER BY item_type, item_id",
        )
        .unwrap()
        .query_map([], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    // `refused_at` 0: no entry waits out the core's cooldown. The `note_body` entry is owed as a
    // body debt instead.
    assert_eq!(
        rows,
        [
            (
                "inbox".into(),
                "i-1".into(),
                "electron 1.5.0 pending_intent".into(),
                0
            ),
            // An older build reads a kind it does not know as `payload`.
            (
                "note".into(),
                "n-1".into(),
                "electron 1.4.0 payload".into(),
                0
            ),
            (
                "task".into(),
                "t-1".into(),
                "electron 1.4.0 payload".into(),
                0
            ),
        ]
    );
    assert_eq!(report.notices["unreadableSchemaInvalidEntries"], 1);
    assert_eq!(report.notices["schemaInvalidNoteBodies"], 1);
}

/// A peer's edit refused a minute before the import, behind this device's unsettled intent:
/// the first pass refetches it by id before it pushes the local edit, as Electron's next pull
/// start retries every entry another app version wrote (`schema-invalid-ledger.ts` `retryable`).
/// Waiting out the core's cooldown would push the local edit over the peer's unmerged version.
#[test]
fn a_recent_refusal_is_refetched_before_the_first_push() {
    let vault = Vault::new();
    seed_key(&vault, "lastCursor", "4200");
    seed_key(&vault, "cursorSkipRepair", "done");
    seed_key(
        &vault,
        "schemaInvalidItems",
        &format!(
            r#"{{"task:t-1":{{"id":"t-1","type":"task","kind":"pending_intent","lastRefusedByVersion":"1.5.0","failedAt":{}}}}}"#,
            NOW_MS - 60_000
        ),
    );
    import(&vault);
    let pass = first_pass(&vault);
    let at = |what: &str| pass.iter().position(|request| request == what);
    let (refetch, push) = (at("https://sync.example/sync/pull"), at("push wave"));
    assert!(
        matches!((refetch, push), (Some(refetch), Some(push)) if refetch < push),
        "{pass:?}"
    );
}

#[test]
fn sync_history_rows_of_one_second_keep_their_order() {
    let vault = Vault::new();
    let conn = vault.data_conn();
    for id in ["h-earlier", "h-later"] {
        electron_db::seed(
            &conn,
            "sync_history",
            &[
                ("id", text(id)),
                ("type", text("pull")),
                ("item_count", Value::Integer(1)),
                ("created_at", Value::Integer(1_700_000_000)),
            ],
        );
    }
    import(&vault);
    let (rows, _) = history::entries(&core_conn(&vault), 10, 0).unwrap();
    let ids: Vec<&str> = rows.iter().map(|row| row.id.as_str()).collect();
    assert_eq!(ids, ["h-later", "h-earlier"]);
}

#[test]
fn sync_history_keeps_the_newest_500_with_kind_and_ms() {
    let vault = Vault::new();
    let conn = vault.data_conn();
    let kinds = ["push", "pull", "error"];
    for n in 0..503_i64 {
        let kind = kinds[n as usize % 3];
        electron_db::seed(
            &conn,
            "sync_history",
            &[
                ("id", text(&format!("h-{n}"))),
                ("type", text(kind)),
                ("item_count", Value::Integer(n)),
                (
                    "direction",
                    if kind == "error" {
                        Value::Null
                    } else {
                        text(kind)
                    },
                ),
                ("details", text("d")),
                ("duration_ms", Value::Integer(5)),
                ("created_at", Value::Integer(1_700_000_000 + n)),
            ],
        );
    }
    // A time Electron's schema would not hold sorts first and is not carried.
    electron_db::seed(
        &conn,
        "sync_history",
        &[("type", text("pull")), ("created_at", text("yesterday"))],
    );
    let report = import(&vault);
    let table = &report.tables["data.db/sync_history"];
    assert_eq!((table.source_count, table.target_count), (504, 500));
    assert_eq!(report.dropped["syncHistoryBeyond500"], 3);
    assert_eq!(report.dropped["unreadableSyncHistoryRows"], 1);
    let core = core_conn(&vault);
    let (count, oldest): (i64, i64) = core
        .query_row(
            "SELECT count(*), min(created_at) FROM sync_history",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!((count, oldest), (500, 1_700_000_003_000));
    let newest: (String, String, i64, Option<String>, i64) = core
        .query_row(
            "SELECT id, kind, item_count, direction, created_at FROM sync_history
             ORDER BY created_at DESC LIMIT 1",
            [],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        )
        .unwrap();
    assert_eq!(
        newest,
        (
            "h-502".into(),
            "pull".into(),
            502,
            Some("pull".into()),
            1_700_000_502_000
        )
    );
}

/// The manifest check skips the declined calendar sources (`sync_hardening_declined`); a declined
/// note, journal or project is counted and pulled again.
#[test]
fn declined_calendar_sources_carry_into_the_set_the_manifest_check_skips() {
    let vault = Vault::new();
    seed_key(
        &vault,
        "declinedSyncRefs",
        r#"[{"type":"calendar_source","id":"cs-dup"},{"type":"project","id":"inbox-2"},{"id":"x"},3]"#,
    );
    let report = import(&vault);
    let set = declined::read(&core_conn(&vault)).unwrap();
    assert_eq!(
        set.into_iter().collect::<Vec<_>>(),
        vec![("calendar_source".to_owned(), "cs-dup".to_owned())]
    );
    assert_eq!(report.notices["declinedSyncRefsPulledAgain"], 1);
    assert!(!report.dropped.contains_key("declinedSyncRefs"));
}

#[test]
fn an_unknown_sync_state_key_is_reported_not_refused() {
    let vault = Vault::new();
    seed_key(&vault, "fromANewerElectron", "1");
    let report = import(&vault);
    assert_eq!(report.dropped["unknownSyncStateKeys"], 1);
    assert_eq!(report.tables["data.db/sync_state"].dropped, 1);
}

#[test]
fn a_ledger_over_the_cap_fails_before_it_is_parsed() {
    let vault = Vault::new();
    seed_key(
        &vault,
        "schemaInvalidItems",
        &format!("{{\"pad\":\"{}\"}}", "x".repeat(16 * 1024 * 1024)),
    );
    assert_refused(&vault, |e| {
        matches!(
            e,
            ImportError::MalformedRow {
                table: "sync_state",
                ..
            }
        )
    });
}

/// A case twin hold the core has no home for is reported as an omission (`caseTwinHolds`), which
/// the import notice warns about; an empty value is bookkeeping under the key's own name.
#[test]
fn an_active_case_twin_hold_is_reported_as_an_omission() {
    let vault = Vault::new();
    seed_key(&vault, "caseTwinForeignBytes:n-1", r#"{"sha256":"ab"}"#);
    seed_key(&vault, "caseTwinHeldChanges", r#"["Files/a.png"]"#);
    seed_key(&vault, "caseTwinLandedHashes", "{}");
    let report = import(&vault);
    assert_eq!(report.dropped["caseTwinHolds"], 2);
    assert_eq!(report.dropped["caseTwinLandedHashes"], 1);
    assert!(!report.dropped.contains_key("unknownSyncStateKeys"));
    assert_eq!(report.tables["data.db/sync_state"].dropped, 3);
}

/// Bookkeeping keys alone, the case twin keys empty: every row is reported under a `Skip` rule's
/// report name, which the import notice keeps silent.
#[test]
fn bookkeeping_keys_alone_report_no_omission() {
    let vault = Vault::new();
    let keys = [
        ("journalClockEra", "2026-12-01T00:00:00.000Z"),
        ("caseTwinHeldChanges", "[]"),
        ("caseTwinLandedHashes", "{}"),
        ("caseTwinKeptCopies", "{}"),
        ("caseTwinForeignBytes", "{}"),
        ("attachmentUploadRefusals", "{}"),
        ("binarySyncedHash:n-1", "ab"),
        ("sync.binaryNoteRecordHeal:n-1", "1"),
        ("sync.reviveHeal:n-1", "healthy"),
        ("sync.reviveHealTried:n-1", "1767225600000"),
        ("journal.fields:j-1", r#"{"tags":["a"],"properties":{}}"#),
        ("journalReplayTick:j-1", "ab"),
        ("binaryNoteTextBlobs", "[]"),
        ("bootstrapPending", "1"),
        ("recordPacksApplied", "{}"),
        ("recordPacksUnresolved", "[]"),
        ("bodyRepublishPending", "1"),
    ];
    for (key, value) in keys {
        seed_key(&vault, key, value);
    }
    let report = import(&vault);
    let silent: Vec<&str> = SYNC_STATE_KEYS
        .iter()
        .filter(|rule| matches!(rule.rule, KeyRule::Skip { .. }))
        .map(|rule| rule.report_name())
        .collect();
    let warned: Vec<&String> = report
        .dropped
        .keys()
        .filter(|reason| !silent.contains(&reason.as_str()))
        .collect();
    assert_eq!(warned, Vec::<&String>::new());
    assert_eq!(
        report.tables["data.db/sync_state"].dropped,
        keys.len() as u64
    );
}

fn seed_note(vault: &Vault, id: &str, path: &str, extra: &[(&str, Value)]) {
    let mut values = vec![
        ("id", text(id)),
        ("path", text(path)),
        ("title", text(id)),
        ("file_type", text("markdown")),
        ("local_only", Value::Integer(0)),
        ("created_at", text("2026-01-02T03:04:05.000Z")),
        ("modified_at", text("2026-01-03T03:04:05.000Z")),
    ];
    values.retain(|(name, _)| !extra.iter().any(|(column, _)| column == name));
    values.extend(extra.iter().cloned());
    electron_db::seed(&vault.data_conn(), "note_metadata", &values);
}

/// A key change in Electron owes every note with attachments the revived-note check
/// (`queueKeyChangeRecheck`): the core's check owes the same notes, and stage check 5 reads them
/// back.
#[test]
fn a_pending_attachment_recheck_owes_every_note_with_attachments_the_revival_check() {
    let vault = Vault::new();
    seed_note(
        &vault,
        "n-refs",
        "Refs.md",
        &[("attachment_references", text(r#"["att-1"]"#))],
    );
    seed_note(
        &vault,
        "n-file",
        "Files/doc.pdf",
        &[
            ("file_type", text("pdf")),
            ("mime_type", text("application/pdf")),
            ("file_size", Value::Integer(1234)),
            ("attachment_id", text("att-2")),
        ],
    );
    seed_note(&vault, "n-plain", "Plain.md", &[]);
    seed_key(&vault, "attachmentRecheckPending", "1");
    let report = import(&vault);
    assert_eq!(report.tables["data.db/sync_state"].target_count, 1);
    let marked: Vec<String> = core_conn(&vault)
        .prepare("SELECT note_id FROM attachment_revived_notes ORDER BY note_id")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(marked, ["n-file", "n-refs"]);
}

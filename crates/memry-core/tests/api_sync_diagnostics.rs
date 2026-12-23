//! The shell's one registered sink sees a real first sync and a real drain
//! round through the exported API (#5215).
//!
//! The sink is a process-global, so this binary holds a single test: a second
//! one would run alongside it and report into the same sink. Real `HttpClient`,
//! `AuthSession`, SQLite and update log; only the transport and the secure
//! store are fakes.

mod http_fakes;

use std::future::Future;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use http_fakes::{FakeSecureStore, FakeTransport, jwt, response};
use memry_core::api::auth::{AuthSession, DeviceDescriptor};
use memry_core::api::diagnostics::set_diagnostics_sink;
use memry_core::api::errors::{StorageError, TransportError};
use memry_core::api::sync::{SyncPhase, SyncProgress, SyncProgressListener};
use memry_core::api::vault::Vault;
use memry_core::crypto::sodium;
use memry_core::protocol::auth::DevicePlatform;
use memry_core::seams::diagnostics::{
    BootstrapOutcome, CoreDiagnostic, DiagnosticItemType, DiagnosticPhase, DiagnosticsSink,
    UnopenedCause,
};
use memry_core::seams::secure_store::{SecureStore as _, SecureStoreKey};
use memry_core::seams::transport::{
    HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
};
use memry_core::storage::Db;
use memry_core::sync::{body_debt, first_sync::META_FIRST_SYNC_RECORD_PACKS};
use serde_json::json;
use tokio::sync::{Notify, oneshot};

const BASE: &str = "https://sync.example.com";
const MASTER_KEY: [u8; 32] = [7u8; 32];
const SIGNING_SEED: [u8; 32] = [11u8; 32];

type Answer = Result<HttpResponse, TransportError>;

// A harness watchdog, not a performance assertion: channels order the test.
async fn milestone<T>(label: &str, future: impl Future<Output = T>) -> T {
    tokio::time::timeout(Duration::from_secs(30), future)
        .await
        .unwrap_or_else(|_| panic!("timed out waiting for {label}"))
}

fn vault_with_side(label: &str, transport: Arc<dyn Transport>) -> (Vault, Db, Arc<AuthSession>) {
    let (_public, secret) = sodium::sign_seed_keypair(&SIGNING_SEED).expect("a keypair");
    let store = FakeSecureStore::new();
    store.put_text(
        SecureStoreKey::AccessToken,
        &jwt(json!({"sub": "user-1", "device_id": "server-device-1", "type": "access", "exp": 9_999_999_999u64})),
    );
    store
        .set(SecureStoreKey::MasterKey, MASTER_KEY.to_vec())
        .expect("plant the master key");
    store
        .set(SecureStoreKey::DeviceSigningKey, secret.to_vec())
        .expect("plant the signing key");
    // Own test binary, so `support::scratch_dir` is out of reach: the same tempfile builder.
    let dir: PathBuf = tempfile::Builder::new()
        .prefix(&format!("memry-api-sync-diagnostics-{label}-"))
        .tempdir()
        .expect("the scratch directory")
        .keep();
    let vault = Vault::open("vault-1".to_string(), dir.display().to_string()).expect("open");
    let side = memry_core::storage::open_data(&dir.join("data.db")).expect("a second handle");
    let session = Arc::new(
        AuthSession::new(
            transport,
            store,
            BASE.to_string(),
            "ios".to_string(),
            DeviceDescriptor {
                name: "Phone".to_string(),
                platform: DevicePlatform::Ios,
                form_factor: None,
                os_version: None,
                app_version: "1.0.0".to_string(),
                vault_id: None,
            },
            None,
        )
        .expect("a session"),
    );
    (vault, side, session)
}

/// `count` live notes, every one owed a body and holding a body cursor, so
/// the round probes them first (§7.8).
fn owed_notes(side: &Db, count: usize) -> Vec<String> {
    let ids: Vec<String> = (0..count)
        .map(|index| format!("drained{index:05}"))
        .collect();
    let seeded = ids.clone();
    side.call_blocking(move |conn| {
        conn.execute(
            "INSERT INTO meta (key, value) VALUES (?1, 'done')",
            [memry_core::sync::note_body_feed::META_NOTE_BODY_LEGACY_PULL],
        )
        .map_err(|error| StorageError::Failed {
            what: error.to_string(),
        })?;
        for id in &seeded {
            memry_core::domain::notes::create(
                conn,
                &memry_core::domain::notes::NewNote {
                    id,
                    title: "From another device",
                    folder_path: Some("Notes"),
                    content: "",
                    tags: &[],
                    properties: None,
                    emoji: None,
                },
                "device-b",
                1_760_000_000_000,
            )?;
            memry_core::sync::store::write_cursor(conn, &format!("crdt:{id}"), Some("5"), 1)?;
            body_debt::owe(conn, id)?;
        }
        Ok(())
    })
    .expect("owed notes");
    ids
}

fn devices() -> Answer {
    let (public, _secret) = sodium::sign_seed_keypair(&SIGNING_SEED).expect("a keypair");
    response(
        200,
        &json!({"devices": [{"id": "server-device-1", "signingPublicKey": BASE64.encode(&public)}]})
            .to_string(),
    )
}

fn probe_page() -> Answer {
    response(200, &json!({"notes": {}}).to_string())
}

fn updates_page() -> Answer {
    response(200, &json!({"updates": [], "hasMore": false}).to_string())
}

fn granted() -> Answer {
    response(
        200,
        &json!({"session": {"token": "boot-token", "expiresAt": 4_000_000_000i64}, "tailCursor": 10})
            .to_string(),
    )
}

// Pause bootstrap close after the durable completion write but before the
// inventory can start. All other traffic uses the existing transport script.
struct PauseClose {
    inner: Arc<FakeTransport>,
    paused: Mutex<Option<(oneshot::Sender<()>, oneshot::Receiver<()>)>>,
}

#[async_trait::async_trait]
impl Transport for PauseClose {
    async fn send(&self, request: HttpRequest) -> Answer {
        if request.url.ends_with("/sync/bootstrap/close") {
            let pause = self.paused.lock().unwrap().take();
            if let Some((entered, release)) = pause {
                entered.send(()).expect("observe bootstrap close");
                milestone("bootstrap close release", release)
                    .await
                    .expect("bootstrap close release sender dropped");
            }
        }
        self.inner.send(request).await
    }

    fn open_socket(
        &self,
        request: SocketRequest,
        listener: Arc<dyn SocketListener>,
    ) -> Result<Arc<dyn SocketHandle>, TransportError> {
        self.inner.open_socket(request, listener)
    }
}

#[derive(Default)]
struct Completed(AtomicBool);

impl SyncProgressListener for Completed {
    fn progress(&self, progress: SyncProgress) {
        if progress.phase == SyncPhase::Done {
            self.0.store(true, Ordering::Relaxed);
        }
    }
}

#[derive(Default)]
struct Captured(Mutex<Vec<CoreDiagnostic>>, Notify);

impl Captured {
    /// What arrived since the last call.
    fn take(&self) -> Vec<CoreDiagnostic> {
        std::mem::take(&mut *self.0.lock().unwrap())
    }
}

impl DiagnosticsSink for Captured {
    fn record(&self, event: CoreDiagnostic) {
        self.0.lock().unwrap().push(event);
        if is_inventory(&event) {
            self.1.notify_one();
        }
    }
}

fn is_inventory(event: &CoreDiagnostic) -> bool {
    matches!(
        event,
        CoreDiagnostic::UnopenedItems { .. } | CoreDiagnostic::UnopenedInventoryFailed
    )
}

/// The request count of the one final `PhaseStats` of `phase`.
fn finished_requests(events: &[CoreDiagnostic], phase: DiagnosticPhase) -> u32 {
    let counts: Vec<u32> = events
        .iter()
        .filter_map(|event| match event {
            CoreDiagnostic::PhaseStats {
                phase: seen,
                finished: true,
                requests,
                ..
            } if *seen == phase => Some(requests.requests),
            _ => None,
        })
        .collect();
    assert_eq!(counts.len(), 1, "{events:?}");
    counts[0]
}

// Registers the process-global sink, so this must stay the binary's only test.
#[tokio::test]
async fn the_registered_sink_hears_a_first_sync_and_a_drain_round_and_counts_only_their_requests() {
    let sink = Arc::new(Captured::default());
    set_diagnostics_sink(sink.clone());

    // Interrupt the first sync after its refs are durable. On retry the
    // two outstanding metadata items arrive, but neither can be opened.
    let unopened = ["abc123def456", "def456abc789"];
    let refs = unopened.map(|id| {
        json!({"id": id, "type": "note", "version": 1, "modifiedAt": 1_760_000_000_000i64, "size": 12})
    });
    let incomplete = unopened.map(|id| json!({"id": id, "type": "note"}));
    let transport = FakeTransport::new(vec![]);
    let close = Arc::new(PauseClose {
        inner: transport.clone(),
        paused: Mutex::new(None),
    });
    let (vault, side, session) = vault_with_side("first", close.clone());
    for answer in [
        devices(),
        granted(),
        response(
            404,
            r#"{"error":{"code":"NOT_FOUND","message":"no pack route"}}"#,
        ),
        response(
            200,
            &json!({"items": refs, "deleted": [], "hasMore": false, "nextCursor": 10}).to_string(),
        ),
        Err(TransportError::Cancelled),
        response(200, &json!({"success": true}).to_string()),
    ] {
        transport.push(answer);
    }
    let sync = vault.sync(session);
    assert!(
        sync.first_sync(None).await.is_err(),
        "a failed metadata request must still fail first sync"
    );
    assert!(!sync.is_first_sync_complete().expect("no fill marker"));
    let failed_events = sink.take();
    assert!(
        !failed_events
            .iter()
            .any(|event| matches!(event, CoreDiagnostic::UnopenedItems { .. }))
    );
    assert_eq!(
        finished_requests(&failed_events, DiagnosticPhase::RecordPacks),
        1
    );

    // Resume from a pack-covered checkpoint with one item behind the manifest.
    // Reconcile and metadata both fetch that same item; both attempts fail.
    side.call_blocking(|conn| {
        conn.execute(
            "UPDATE meta SET value = '1' WHERE key = ?1",
            [META_FIRST_SYNC_RECORD_PACKS],
        )
        .map_err(|error| StorageError::Failed {
            what: error.to_string(),
        })
    })
    .map(|updated| assert_eq!(updated, 1))
    .expect("pack-covered checkpoint");
    for answer in [
        devices(),
        granted(),
        response(
            200,
            r#"{"items":[],"deleted":[],"hasMore":false,"nextCursor":10}"#,
        ),
        response(
            200,
            &json!({"items": [{"id": unopened[0], "type": "note", "serverCursor": 9}]}).to_string(),
        ),
        response(200, &json!({"items": [incomplete[0]]}).to_string()),
        response(200, &json!({"items": incomplete}).to_string()),
        response(
            404,
            r#"{"error":{"code":"NOT_FOUND","message":"no pack route"}}"#,
        ),
        response(200, &json!({"success": true}).to_string()),
    ] {
        transport.push(answer);
    }
    let (close_entered, entered) = oneshot::channel();
    let (resume_close, close_release) = oneshot::channel();
    *close.paused.lock().unwrap() = Some((close_entered, close_release));
    let progress = Arc::new(Completed::default());
    let fill = tokio::spawn({
        let sync = sync.clone();
        let progress = progress.clone();
        async move { sync.first_sync(Some(progress)).await }
    });
    milestone("first sync to reach bootstrap close", entered)
        .await
        .expect("bootstrap close hook dropped before entry");

    // Hold all four readers on the actual vault handle, not a separate pool.
    // Release by dropping the senders, including if the test panics.
    let mut readers = Vec::new();
    let mut holds = Vec::new();
    for _ in 0..4 {
        let (acquired, ready) = oneshot::channel();
        let (hold, release) = mpsc::channel::<()>();
        let db = vault.db_handle();
        readers.push(tokio::task::spawn_blocking(move || {
            db.read_blocking(|_| {
                acquired.send(()).expect("observe reader checkout");
                let _ = release.recv();
                Ok(())
            })
        }));
        holds.push(hold);
        milestone("vault reader checkout", ready)
            .await
            .expect("reader dropped before checkout");
    }
    resume_close.send(()).expect("release bootstrap close");
    let report = milestone("first sync to finish with inventory readers held", fill)
        .await
        .expect("first sync task")
        .expect("the continued first sync");
    assert!(
        progress.0.load(Ordering::Relaxed),
        "Done must arrive with readers still held"
    );
    assert_eq!(
        milestone(
            "same-vault drain to take the pass gate",
            sync.drain_bodies(None)
        )
        .await
        .expect("next pass takes the gate")
        .remaining,
        0
    );
    let events = sink.take();
    assert!(
        !events.iter().any(is_inventory),
        "inventory must still be waiting for a reader: {events:?}"
    );

    drop(holds);
    milestone(
        "all four inventory readers to release their checkouts",
        async {
            for reader in readers {
                reader.await.expect("reader task").expect("reader released");
            }
        },
    )
    .await;
    milestone(
        "post-sync inventory sample after releasing readers",
        sink.1.notified(),
    )
    .await;
    assert_eq!(
        sink.take(),
        [CoreDiagnostic::UnopenedItems {
            cause: UnopenedCause::MalformedEnvelope,
            item_type: DiagnosticItemType::Note,
            count: 2,
        }]
    );
    let refs = transport
        .calls()
        .into_iter()
        .filter(|request| request.url.contains("/sync/changes?"))
        .collect::<Vec<_>>();
    assert_eq!(refs.len(), 2);
    assert!(
        refs[1].url.ends_with("&cursor=10"),
        "the retry starts from the committed cursor"
    );
    assert_eq!(
        report.metadata_corrupt, 2,
        "reconcile and metadata must count the same corrupt item only once"
    );
    let pulls = transport.calls_to("/sync/pull");
    assert_eq!(
        http_fakes::body_json(&pulls[1])["itemIds"],
        json!([unopened[0]])
    );
    let metadata = http_fakes::body_json(&pulls[2]);
    let mut ids: Vec<_> = metadata["itemIds"]
        .as_array()
        .unwrap()
        .iter()
        .map(|id| id.as_str().unwrap())
        .collect();
    ids.sort_unstable();
    assert_eq!(
        ids, unopened,
        "one reconcile attempt plus two metadata attempts"
    );
    assert!(sync.is_first_sync_complete().expect("durable fill marker"));

    assert_eq!(
        events[0],
        CoreDiagnostic::BootstrapOpened {
            outcome: BootstrapOutcome::Granted,
            status: 200,
        },
        "{events:?}"
    );
    assert_eq!(finished_requests(&events, DiagnosticPhase::Refs), 1);
    assert_eq!(finished_requests(&events, DiagnosticPhase::Reconcile), 2);
    assert_eq!(finished_requests(&events, DiagnosticPhase::BodyPacks), 1);

    // A drain round of two owed notes under a granted session.
    let transport = FakeTransport::new(vec![]);
    let (vault, side, session) = vault_with_side("drain", transport.clone());
    owed_notes(&side, 2);
    transport.push(devices());
    transport.push(granted());
    for answer in [probe_page(), updates_page(), updates_page()] {
        transport.push(answer);
    }
    transport.push(response(200, &json!({"success": true}).to_string()));
    vault
        .sync(session)
        .drain_bodies(None)
        .await
        .expect("the round");

    let events = sink.take();
    assert_eq!(
        events[..2],
        [
            CoreDiagnostic::BootstrapOpened {
                outcome: BootstrapOutcome::Granted,
                status: 200,
            },
            CoreDiagnostic::BodyPassStarted {
                elevated: true,
                concurrency: 2,
                documents: 2,
                up_to_date: None,
            },
        ],
        "{events:?}"
    );
    assert_eq!(
        finished_requests(&events, DiagnosticPhase::DrainBodies),
        3,
        "the probe and the two documents' updates, not the open, the close or the directory"
    );
}

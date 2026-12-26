//! The `inbox_capture_text`, `inbox_list` and `inbox_get` commands through the IPC a renderer
//! calls, over a real vault (Electron's `inbox:captureText`, `inbox:list`, `inbox:get`): a capture
//! lands with its tags and is announced, a duplicate answers the live one, a schema refusal
//! rejects without writing, and the list filters, sorts and pages as desktop's query does.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::support::{MemoryStore, Mocked, WAIT};
use memry_core::api::errors::SyncError;
use memry_core::crypto::sodium;
use memry_core::seams::reachability::{Reachability, ReachabilityObserver, Reachable};
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_core::sync::driver::ApplyObserver;
use memry_core::sync::driver::progress::InitialSyncSink;
use memry_core::sync::engine::PassReport;
use memry_core::sync::policy::ServerClock;
use memry_core::sync::socket::HintSink;
use memry_core::sync::socket_run::TerminalLatch;
use memry_core::sync::state::PassTrigger;
use memry_desktop::registry::AppConfig;
use memry_desktop::seams::secure_store::{DeviceIdentityStore, KeyringStore, Store, StoreFactory};
use memry_desktop::session::OpenVault;
use memry_desktop::settings::SettingsService;
use memry_desktop::sync::backend::{SyncBackend, SyncPasses};
use memry_desktop::sync::gate::{AuthFacts, Entitlement, SyncStartGate, VaultBinding};
use memry_desktop::sync::realtime::{RealtimeSocket, SocketEnd};
use memry_desktop::sync::signals::AuthSignals;
use memry_desktop::sync::supervisor::{SupervisorParts, SyncSupervisor};
use memry_tauri::events::InboxCapturedEvent;
use serde_json::{Value, json};
use tauri::test::MockRuntime;
use tauri::{Listener, Manager};
use tauri_specta::{Event, collect_commands};

/// One in-memory keychain, shared by every build.
struct Keychain(Store);

impl StoreFactory for Keychain {
    fn build(&self) -> keyring_core::Result<Store> {
        Ok(self.0.clone())
    }
}

pub(crate) struct Fixture {
    pub(crate) mocked: Mocked,
    _keys: tempfile::TempDir,
    heard: Arc<Mutex<Vec<Value>>>,
}

pub(crate) fn commands() -> tauri_specta::Builder<MockRuntime> {
    tauri_specta::Builder::<MockRuntime>::new()
        .error_handling(tauri_specta::ErrorHandlingMode::Throw)
        .commands(collect_commands![
            memry_tauri::commands::calendar::calendar_create_event::<MockRuntime>,
            memry_tauri::commands::calendar::calendar_delete_event::<MockRuntime>,
            memry_tauri::commands::calendar::calendar_update_event::<MockRuntime>,
            memry_tauri::commands::inbox::inbox_capture_text::<MockRuntime>,
            memry_tauri::commands::inbox::inbox_get::<MockRuntime>,
            memry_tauri::commands::inbox::inbox_list::<MockRuntime>,
            memry_tauri::commands::inbox_batch::inbox_bulk_archive::<MockRuntime>,
            memry_tauri::commands::inbox_batch::inbox_bulk_snooze::<MockRuntime>,
            memry_tauri::commands::inbox_batch::inbox_bulk_tag::<MockRuntime>,
            memry_tauri::commands::inbox_capture::inbox_capture_clip,
            memry_tauri::commands::inbox_capture::inbox_capture_link::<MockRuntime>,
            memry_tauri::commands::inbox_capture::inbox_capture_pdf,
            memry_tauri::commands::inbox_capture::inbox_preview_link::<MockRuntime>,
            memry_tauri::commands::inbox_capture::inbox_retry_metadata::<MockRuntime>,
            memry_tauri::commands::inbox_convert::inbox_convert_to_event::<MockRuntime>,
            memry_tauri::commands::inbox_convert::inbox_convert_to_note::<MockRuntime>,
            memry_tauri::commands::inbox_convert::inbox_convert_to_reminder::<MockRuntime>,
            memry_tauri::commands::inbox_convert::inbox_convert_to_task::<MockRuntime>,
            memry_tauri::commands::inbox_crud::inbox_add_tag::<MockRuntime>,
            memry_tauri::commands::inbox_crud::inbox_archive::<MockRuntime>,
            memry_tauri::commands::inbox_crud::inbox_delete_permanent::<MockRuntime>,
            memry_tauri::commands::inbox_crud::inbox_mark_viewed::<MockRuntime>,
            memry_tauri::commands::inbox_crud::inbox_remove_tag::<MockRuntime>,
            memry_tauri::commands::inbox_crud::inbox_unarchive::<MockRuntime>,
            memry_tauri::commands::inbox_crud::inbox_undo_archive::<MockRuntime>,
            memry_tauri::commands::inbox_crud::inbox_undo_file::<MockRuntime>,
            memry_tauri::commands::inbox_crud::inbox_update::<MockRuntime>,
            memry_tauri::commands::inbox_file::inbox_bulk_file::<MockRuntime>,
            memry_tauri::commands::inbox_file::inbox_file::<MockRuntime>,
            memry_tauri::commands::inbox_file::inbox_file_all_stale::<MockRuntime>,
            memry_tauri::commands::inbox_query::inbox_get_filing_history::<MockRuntime>,
            memry_tauri::commands::inbox_query::inbox_get_jobs::<MockRuntime>,
            memry_tauri::commands::inbox_query::inbox_get_patterns::<MockRuntime>,
            memry_tauri::commands::inbox_query::inbox_get_stale_threshold::<MockRuntime>,
            memry_tauri::commands::inbox_query::inbox_get_stats::<MockRuntime>,
            memry_tauri::commands::inbox_query::inbox_get_tags::<MockRuntime>,
            memry_tauri::commands::inbox_query::inbox_list_archived::<MockRuntime>,
            memry_tauri::commands::inbox_query::inbox_set_stale_threshold::<MockRuntime>,
            memry_tauri::commands::inbox_snooze::inbox_get_snoozed::<MockRuntime>,
            memry_tauri::commands::inbox_snooze::inbox_snooze::<MockRuntime>,
            memry_tauri::commands::inbox_snooze::inbox_unsnooze::<MockRuntime>,
            memry_tauri::commands::inbox_suggest::inbox_get_suggestions::<MockRuntime>,
            memry_tauri::commands::inbox_suggest::inbox_track_suggestion::<MockRuntime>,
            memry_tauri::commands::inbox_suggest::folder_view_get_folder_suggestions::<MockRuntime>,
            memry_tauri::commands::search::search_query::<MockRuntime>,
            memry_tauri::commands::task_writes::tasks_complete::<MockRuntime>,
            memry_tauri::commands::task_writes::tasks_create::<MockRuntime>,
            memry_tauri::commands::task_writes::tasks_delete::<MockRuntime>,
            memry_tauri::commands::tasks::notes_get_carried_tasks::<MockRuntime>,
            memry_tauri::commands::tasks::tasks_update::<MockRuntime>,
        ])
}

pub(crate) fn opened() -> Fixture {
    opened_with(&[])
}

/// [`opened`] over a vault holding `files`, walked.
pub(crate) fn opened_with(files: &[(&str, &str)]) -> Fixture {
    opened_using(files, commands())
}

/// [`opened_with`], serving `commands` instead of the inbox's.
pub(crate) fn opened_using(
    files: &[(&str, &str)],
    commands: tauri_specta::Builder<MockRuntime>,
) -> Fixture {
    let mocked = Mocked::open(files, commands);
    let keys = tempfile::tempdir().unwrap();
    let keychain = Keychain(keyring_core::mock::Store::new().unwrap());
    let keyring = Arc::new(KeyringStore::with_factory(keychain, None, WAIT));
    let store = Arc::new(DeviceIdentityStore::with_probe(
        &keyring,
        keys.path(),
        || false,
    ));
    let (_, secret) = sodium::sign_seed_keypair(&[9u8; 32]).unwrap();
    store
        .set(SecureStoreKey::DeviceSigningKey, secret.to_vec())
        .unwrap();
    let app = mocked.webview.app_handle().clone();
    app.manage(store);
    app.manage(SettingsService::new(
        Arc::new(MemoryStore::default()),
        Arc::new(AppConfig::load(keys.path().join("memry-config.json"))),
    ));
    let heard: Arc<Mutex<Vec<Value>>> = Arc::default();
    let sink = Arc::clone(&heard);
    app.listen_any(InboxCapturedEvent::NAME, move |event| {
        sink.lock()
            .unwrap()
            .push(serde_json::from_str(event.payload()).unwrap());
    });
    Fixture {
        mocked,
        _keys: keys,
        heard,
    }
}

impl Fixture {
    pub(crate) fn invoke(&self, cmd: &str, args: Value) -> Result<Value, Value> {
        self.mocked.invoke(cmd, args)
    }

    pub(crate) fn ok(&self, cmd: &str, args: Value) -> Value {
        self.invoke(cmd, args)
            .unwrap_or_else(|error| panic!("{cmd}: {error}"))
    }

    pub(crate) fn capture(&self, input: Value) -> Value {
        self.ok("inbox_capture_text", json!({ "input": input }))
    }

    pub(crate) fn heard(&self) -> Vec<Value> {
        std::mem::take(&mut *self.heard.lock().unwrap())
    }

    pub(crate) fn list(&self, input: Value) -> Value {
        self.ok("inbox_list", json!({ "input": input }))
    }

    fn titles(&self, input: Value) -> Vec<String> {
        self.list(input)["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["title"].as_str().unwrap().to_owned())
            .collect()
    }
}

#[test]
fn a_text_capture_lands_with_its_tags_is_announced_and_reads_back() {
    let f = opened();
    let answer = f.capture(json!({
        "content": "Inbox item for search coverage.",
        "title": "Search Inbox",
        "tags": ["e2e", "E2E", "later"],
        "source": "api",
    }));
    assert_eq!(answer["success"], true);
    assert!(answer.get("duplicate").is_none());
    let item = &answer["item"];
    let id = item["id"].as_str().unwrap().to_owned();
    assert_eq!(item["type"], "note");
    assert_eq!(item["title"], "Search Inbox");
    assert_eq!(item["captureSource"], "api");
    assert_eq!(item["processingStatus"], "complete");
    assert_eq!(item["isStale"], false);
    assert!(item["createdAt"].as_str().unwrap().ends_with('Z'));
    let mut tags: Vec<&str> = item["tags"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tag| tag.as_str().unwrap())
        .collect();
    tags.sort_unstable();
    assert_eq!(tags, ["e2e", "later"]);

    let heard = f.heard();
    assert_eq!(heard.len(), 1);
    assert_eq!(heard[0]["item"]["id"], id.as_str());
    assert_eq!(heard[0]["item"]["title"], "Search Inbox");

    assert_eq!(f.ok("inbox_get", json!({ "id": id })), *item);
    assert_eq!(f.ok("inbox_get", json!({ "id": "missing" })), Value::Null);
    let list = f.list(json!({}));
    assert_eq!(list["total"], 1);
    assert_eq!(list["hasMore"], false);
    assert_eq!(list["items"][0]["id"], id.as_str());
}

#[test]
fn a_duplicate_answers_the_live_capture_unless_forced() {
    let f = opened();
    let content = "Pick up the cable before Friday, please";
    let first = f.capture(json!({ "content": content }));
    f.heard();
    let again = f.capture(json!({ "content": content }));
    assert_eq!(again["success"], true);
    assert_eq!(again["item"], Value::Null);
    assert_eq!(again["duplicate"], true);
    assert_eq!(again["existingItem"]["id"], first["item"]["id"]);
    assert_eq!(again["existingItem"]["title"], first["item"]["title"]);
    assert!(f.heard().is_empty(), "a duplicate writes nothing");

    let forced = f.capture(json!({ "content": content, "force": true }));
    assert_ne!(forced["item"]["id"], first["item"]["id"]);
    assert_eq!(f.list(json!({}))["total"], 2);
}

#[test]
fn a_schema_refusal_rejects_and_writes_nothing() {
    let f = opened();
    for input in [
        json!({ "content": "" }),
        json!({ "content": "x", "title": "" }),
        json!({ "content": "x", "source": "cli" }),
        json!({ "content": "x", "tags": vec!["t"; 21] }),
    ] {
        let refused = f
            .invoke("inbox_capture_text", json!({ "input": input }))
            .expect_err("refused");
        assert_eq!(refused["kind"], "invalid", "{refused}");
    }
    assert!(f.heard().is_empty());
    assert_eq!(f.list(json!({}))["total"], 0);
}

#[test]
fn the_list_filters_sorts_and_pages_as_desktop() {
    let f = opened();
    for title in ["b", "c", "a"] {
        f.capture(json!({ "content": format!("body {title}"), "title": title }));
    }
    // Newest first by default.
    assert_eq!(f.titles(json!({})), ["a", "c", "b"]);
    assert_eq!(
        f.titles(json!({ "sortBy": "title", "sortOrder": "asc" })),
        ["a", "b", "c"]
    );
    let page = f.list(json!({ "sortBy": "title", "limit": 2, "offset": 0 }));
    assert_eq!(page["total"], 3);
    assert_eq!(page["hasMore"], true);
    assert_eq!(
        f.titles(json!({ "sortBy": "title", "limit": 2, "offset": 2 })),
        ["a"]
    );
    assert!(f.titles(json!({ "type": "link" })).is_empty());
    assert_eq!(f.titles(json!({ "type": "note" })).len(), 3);
    // No input at all is desktop's `input || {}`.
    assert_eq!(f.ok("inbox_list", json!({}))["total"], 3);
    let refused = f
        .invoke("inbox_list", json!({ "input": { "limit": 0 } }))
        .expect_err("limit 0");
    assert_eq!(refused["kind"], "invalid");
}

/// Signed in and keyed; every pass is counted and does nothing.
#[derive(Default)]
struct CountedPasses(Arc<AtomicUsize>);

#[async_trait::async_trait]
impl SyncBackend for CountedPasses {
    async fn auth_facts(&self) -> AuthFacts {
        AuthFacts {
            signed_in: true,
            key_verified: true,
            recovery_confirmed: true,
            keychain_unavailable: false,
        }
    }
    async fn open(
        &self,
        _observers: Vec<Arc<dyn ApplyObserver>>,
    ) -> Result<Arc<dyn SyncPasses>, SyncError> {
        Ok(Arc::new(Counted(Arc::clone(&self.0))))
    }
    fn refresh_refused(&self) -> bool {
        false
    }
    fn close(&self) {}
}

struct Counted(Arc<AtomicUsize>);

#[async_trait::async_trait]
impl SyncPasses for Counted {
    async fn run_pass(&self, _trigger: PassTrigger) -> Option<PassReport> {
        self.0.fetch_add(1, Ordering::SeqCst);
        None
    }
    async fn wake(&self, _cursor: Option<i64>) -> Option<PassReport> {
        None
    }
    async fn needs_first_sync(&self) -> Result<bool, SyncError> {
        Ok(false)
    }
    async fn first_sync(
        &self,
        _progress: Arc<dyn InitialSyncSink>,
    ) -> Result<Option<PassReport>, SyncError> {
        Ok(None)
    }
    fn realtime(
        &self,
        _sink: Arc<dyn HintSink>,
        _latch: Arc<TerminalLatch>,
        _on_connected: Arc<dyn Fn() + Send + Sync>,
    ) -> Arc<dyn RealtimeSocket> {
        Arc::new(Silent)
    }
    fn pause(&self) {}
    fn resume(&self) {}
    fn set_entitled(&self, _entitled: bool) {}
    fn server_clock(&self) -> Option<ServerClock> {
        None
    }
}

/// A socket that never opens a frame: only a push can start a pass.
struct Silent;

#[async_trait::async_trait]
impl RealtimeSocket for Silent {
    async fn run(&self) -> SocketEnd {
        std::future::pending().await
    }
    fn stop(&self) {}
}

struct Online;

impl Reachability for Online {
    fn current(&self) -> Reachable {
        Reachable::Wifi
    }
    fn observe(&self, _observer: Arc<dyn ReachabilityObserver>) {}
}

pub(crate) fn wait_until(what: &str, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + WAIT;
    while !done() {
        assert!(Instant::now() < deadline, "{what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// `emitCapturedAndSync` -> `syncInboxCreate`: a capture asks the supervisor for a push, so the
/// outbox row leaves now instead of at the next 60 s tick (every sibling inbox write does).
#[test]
fn a_capture_requests_a_push() {
    let f = opened();
    let passes = counted_sync(&f);
    let answer = f.capture(json!({ "content": "Sync this capture now." }));
    assert_eq!(answer["success"], true);
    wait_until("the capture requested no push", || {
        passes.load(Ordering::SeqCst) >= 2
    });
}

/// A sync supervisor whose passes are counted, once its start pass ran and nothing else did.
pub(crate) fn counted_sync(f: &Fixture) -> Arc<AtomicUsize> {
    counted_passes(&f.mocked)
}

/// [`counted_sync`] over any mocked app.
pub(crate) fn counted_passes(mocked: &Mocked) -> Arc<AtomicUsize> {
    let passes = Arc::new(AtomicUsize::new(0));
    let backend = Arc::new(CountedPasses(Arc::clone(&passes)));
    let session = mocked.session().inner().clone();
    let runtime = tauri::async_runtime::handle().inner().clone();
    session.attach_sync(Arc::new(move |open: &OpenVault, signals: &AuthSignals| {
        let gate = Arc::new(SyncStartGate::default());
        gate.set_binding(VaultBinding::Bound);
        gate.set_entitlement(Entitlement::Entitled);
        Some(SyncSupervisor::start(
            &runtime,
            SupervisorParts {
                backend: backend.clone(),
                gate,
                reachability: Arc::new(Online),
                power: None,
                keychain_recovered: None,
                db: open.vault.db_handle(),
                telemetry: None,
                signals: signals.clone(),
                on_status: Arc::new(|_| {}),
                on_event: Arc::new(|_| {}),
            },
        ))
    }));
    wait_until("the start pass never ran", || {
        passes.load(Ordering::SeqCst) == 1
    });
    // The tick is 60 s away: no other trigger starts a pass inside this test.
    std::thread::sleep(Duration::from_secs(1));
    assert_eq!(
        passes.load(Ordering::SeqCst),
        1,
        "nothing but the start pass ran"
    );
    passes
}

/// `inbox.upserted` -> `upsertInboxItem` (`search-projector.ts`): a capture is in `fts_inbox`
/// when the capture answers, so the palette finds it before the next reindex pass.
#[test]
fn a_capture_is_found_by_search_at_once() {
    let f = opened();
    let answer = f.capture(json!({ "content": "Plain body.", "title": "Quokka Ledger" }));
    let id = answer["item"]["id"].as_str().unwrap().to_owned();

    let found = f.ok(
        "search_query",
        json!({ "input": { "text": "Quokka", "types": ["inbox"] } }),
    );
    let ids: Vec<&str> = found["groups"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|group| group["results"].as_array().unwrap())
        .map(|item| item["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, [id.as_str()]);
}

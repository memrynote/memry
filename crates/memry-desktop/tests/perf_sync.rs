//! Release measurements on miniflare. Set MEMRY_BENCH_VAULT to a seed1k vault.
//! #3558: run-sync-pass.mjs times B per SYNC_PASS_SHAPE in scripts/perf/compare.mjs.
//! #3534: perf_sync_idle_pass times unchanged passes (300 ms median, enforced with
//! MEMRY_PERF_ENFORCE=1, scaled by MEMRY_PERF_FACTOR), then checks idle traffic.

#[path = "device_key/mod.rs"]
mod device_key;
#[path = "harness_server/mod.rs"]
mod harness_server;

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use harness_server::{NoPins, Online, Server};
use memry_core::api::auth::{AuthSession, DeviceDescriptor};
use memry_core::api::errors::{StorageError, TransportError};
use memry_core::api::vault::Vault;
use memry_core::crypto::keys::derive_vault_key;
use memry_core::domain::external_feed::{FeedInput, FeedOutcome};
use memry_core::domain::write_back::BodyRead;
use memry_core::markdown::convert::NoEmbeds;
use memry_core::markdown::convert::api::Converter;
use memry_core::markdown::frontmatter::split_frontmatter_block;
use memry_core::markdown::schema::callout_types::CalloutTypes;
use memry_core::protocol::auth::DevicePlatform;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_core::seams::transport::{
    HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
};
use memry_core::sync::driver::{DriverConfig, SyncDriver};
use memry_core::sync::engine::{PassReport, PassSeed};
use memry_core::sync::policy::STATUS_PATH;
use memry_core::sync::socket::KEEPALIVE_FRAME;
use memry_core::sync::state::{PassTrigger, SyncState};
use memry_desktop::notes::property_definitions::{DefinitionsSeed, PropertyDefinitions};
use memry_desktop::seams::transport::app_transport;
use memry_desktop::session::at_rest_key::AtRestKeys;
use memry_desktop::sync::backend::VaultSyncBackend;
use memry_desktop::sync::gate::{SyncStartGate, VaultBinding};
use memry_desktop::sync::supervisor::{SupervisorParts, SyncSupervisor};
use memry_desktop::sync::triggers::TICK;
use serde_json::Value;
use zeroize::Zeroizing;

const MASTER_KEY: [u8; 32] = [9u8; 32];
const VAULT: &str = "harness-vault";
const IDLE_PASSES: usize = 30;
const FIRST_SYNC_RUNS: usize = 3;
const BUDGET_MS: f64 = 300.0;
/// How long after its tick a tick pass's request may start on a loaded machine.
const TICK_SLACK: Duration = Duration::from_secs(15);

/// Every HTTP request (when, `METHOD /path`), the socket's opens and the frames it sent.
#[derive(Default)]
struct Log {
    requests: Mutex<Vec<(Instant, String)>>,
    opens: AtomicUsize,
    opened: AtomicBool,
    pings: AtomicUsize,
    other_frames: AtomicUsize,
}

impl Log {
    fn take(&self) -> Vec<(Instant, String)> {
        std::mem::take(&mut *self.requests.lock().unwrap())
    }
}

struct Recording {
    inner: Arc<dyn Transport>,
    log: Arc<Log>,
}

#[async_trait::async_trait]
impl Transport for Recording {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        let after_scheme = request.url.split_once("://").map_or("", |(_, rest)| rest);
        let path = after_scheme.find('/').map_or("/", |at| &after_scheme[at..]);
        let path = path.split('?').next().unwrap_or_default();
        let line = format!("{} {path}", request.method);
        self.log
            .requests
            .lock()
            .unwrap()
            .push((Instant::now(), line));
        self.inner.send(request).await
    }

    fn open_socket(
        &self,
        request: SocketRequest,
        listener: Arc<dyn SocketListener>,
    ) -> Result<Arc<dyn SocketHandle>, TransportError> {
        self.log.opens.fetch_add(1, Ordering::SeqCst);
        let listener = Arc::new(Opened {
            inner: listener,
            log: Arc::clone(&self.log),
        });
        let inner = self.inner.open_socket(request, listener)?;
        Ok(Arc::new(Frames {
            inner,
            log: Arc::clone(&self.log),
        }))
    }
}

struct Opened {
    inner: Arc<dyn SocketListener>,
    log: Arc<Log>,
}

impl SocketListener for Opened {
    fn on_open(&self) {
        self.inner.on_open();
        self.log.opened.store(true, Ordering::SeqCst);
    }
    fn on_message(&self, payload: Vec<u8>) {
        self.inner.on_message(payload);
    }
    fn on_closed(&self, code: u16, reason: String) {
        self.inner.on_closed(code, reason);
    }
    fn on_error(&self, error: TransportError) {
        self.inner.on_error(error);
    }
}

struct Frames {
    inner: Arc<dyn SocketHandle>,
    log: Arc<Log>,
}

impl SocketHandle for Frames {
    fn send(&self, payload: Vec<u8>) -> Result<(), TransportError> {
        let counter = if payload == KEEPALIVE_FRAME {
            &self.log.pings
        } else {
            &self.log.other_frames
        };
        counter.fetch_add(1, Ordering::SeqCst);
        self.inner.send(payload)
    }
    fn close(&self) {
        self.inner.close();
    }
}

/// One desktop vault bound to [`VAULT`], signed in as the server's device `at`, every request
/// through a [`Recording`] transport.
struct Device {
    _dir: tempfile::TempDir,
    core: Arc<Vault>,
    store: Arc<dyn SecureStore>,
    definitions: Arc<PropertyDefinitions>,
    session: Arc<AuthSession>,
    log: Arc<Log>,
}

impl Device {
    fn new(server: &Server, at: usize) -> Self {
        let boot: &Value = &server.devices[at];
        let store = device_key::with_device_key();
        let secret = BASE64
            .decode(boot["signingSecretKey"].as_str().unwrap())
            .unwrap();
        store.set(SecureStoreKey::DeviceSigningKey, secret).unwrap();
        let token = boot["accessToken"].as_str().unwrap().as_bytes().to_vec();
        store.set(SecureStoreKey::AccessToken, token).unwrap();
        store
            .set(SecureStoreKey::MasterKey, MASTER_KEY.to_vec())
            .unwrap();

        let dir = tempfile::tempdir().unwrap();
        let vault: PathBuf = dir.path().join("vault");
        let data = vault.join(".memry").join("core");
        std::fs::create_dir_all(&data).unwrap();
        let core = Vault::open("harness".into(), data.to_string_lossy().into_owned()).unwrap();
        let vault_key: [u8; 32] = derive_vault_key(&MASTER_KEY)
            .unwrap()
            .as_slice()
            .try_into()
            .unwrap();
        core.set_at_rest_key(Some(Zeroizing::new(vault_key)))
            .unwrap();
        core.bind_server_vault(VAULT).unwrap();
        let records = core.property_definition_records(store.clone()).unwrap();
        let definitions = Arc::new(PropertyDefinitions::new(
            vault,
            records,
            Some(core.search(None).unwrap()),
        ));

        let log = Arc::new(Log::default());
        let transport = Arc::new(Recording {
            inner: app_transport(&["127.0.0.1".to_owned()], Arc::new(NoPins)),
            log: Arc::clone(&log),
        });
        let session = Arc::new(
            AuthSession::new(
                transport,
                store.clone(),
                server.url.clone(),
                "desktop".into(),
                DeviceDescriptor {
                    name: format!("perf-{at}"),
                    platform: DevicePlatform::Macos,
                    form_factor: None,
                    os_version: None,
                    app_version: "1.0.0".into(),
                    vault_id: None,
                },
                None,
            )
            .unwrap(),
        );
        Self {
            _dir: dir,
            core: Arc::new(core),
            store,
            definitions,
            session,
            log,
        }
    }

    fn seeds(&self) -> Vec<Arc<dyn PassSeed>> {
        vec![Arc::new(DefinitionsSeed(Arc::clone(&self.definitions)))]
    }

    async fn driver(&self) -> SyncDriver {
        self.core
            .sync_driver(
                Arc::clone(&self.session),
                Arc::new(Online),
                DriverConfig::desktop(),
                self.seeds(),
                Vec::new(),
            )
            .await
            .expect("the driver")
    }

    fn supervisor(&self, gate: &Arc<SyncStartGate>) -> SyncSupervisor {
        let backend = VaultSyncBackend::new(
            Arc::clone(&self.core),
            Arc::clone(&self.session),
            Arc::clone(&self.store),
            Arc::new(Online),
            self.seeds(),
            Arc::new(|| (true, true)),
            AtRestKeys::new(Arc::clone(&self.store)),
        );
        SyncSupervisor::start(
            &tokio::runtime::Handle::current(),
            SupervisorParts {
                backend: Arc::new(backend),
                gate: Arc::clone(gate),
                reachability: Arc::new(Online),
                power: None,
                keychain_recovered: None,
                db: self.core.db_handle(),
                telemetry: None,
                signals: memry_desktop::sync::signals::AuthSignals::new(),
                on_status: Arc::new(|_| {}),
                on_event: Arc::new(|_| {}),
            },
        )
    }

    /// Every Markdown file of the bench vault as a note with its folder and its body, fed the
    /// way the indexer feeds a vault's files. Returns how many.
    fn take_bench_vault(&self, bench: &Path) -> usize {
        let writer = self.core.notes_writer(self.store.clone()).unwrap();
        let feed = self.core.external_feed(self.store.clone()).unwrap();
        let converter = Converter::new(CalloutTypes::new(Vec::new()));
        let files = markdown_files(bench);
        for file in &files {
            let relative = file.strip_prefix(bench).unwrap();
            let path = relative.to_string_lossy().replace('\\', "/");
            let title = file.file_stem().unwrap().to_string_lossy().into_owned();
            let folder = relative
                .parent()
                .map(|p| p.to_string_lossy().replace('\\', "/"))
                .filter(|p| !p.is_empty());
            let text = std::fs::read_to_string(file).unwrap();
            let id = writer.create(title, folder).unwrap();
            let split = split_frontmatter_block(&text);
            let input = FeedInput {
                note_id: &id,
                markdown: split.body,
                note_path: Some(&path),
                writing: None,
                frontmatter: split.block,
                embeds: None,
            };
            let fed = feed.seed_body_if_empty(&converter, input).unwrap();
            assert_eq!(fed, FeedOutcome::Fed, "{path}");
        }
        files.len()
    }

    fn notes(&self) -> i64 {
        self.count(
            "SELECT COUNT(*) FROM sync_items WHERE item_type = 'note' AND deleted_at IS NULL",
        )
    }

    fn contents(&self) -> BTreeMap<String, (String, String)> {
        let converter = Converter::new(CalloutTypes::new(Vec::new()));
        let reader = self.core.write_back();
        let mut bodies = BTreeMap::new();
        for note in self.core.notes().list().unwrap() {
            let folder = note.folder_path.map_or(String::new(), |f| format!("{f}/"));
            let path = format!("{folder}{}.md", note.title);
            let read = reader
                .body(&converter, &note.id, &path, None, &NoEmbeds)
                .unwrap();
            let BodyRead::Body(body) = read else {
                panic!("missing or unreadable note body");
            };
            assert!(!body.markdown.trim().is_empty());
            bodies.insert(note.id, (path, body.markdown));
        }
        bodies
    }

    fn outbox(&self) -> i64 {
        self.count("SELECT COUNT(*) FROM outbox")
    }

    fn count(&self, sql: &'static str) -> i64 {
        self.core
            .db_handle()
            .call_blocking(move |conn| {
                conn.query_row(sql, [], |row| row.get(0))
                    .map_err(|error| StorageError::Failed {
                        what: error.to_string(),
                    })
            })
            .unwrap()
    }
}

/// The vault's `.md` files, sorted, outside its dot folders (`.memry`).
fn markdown_files(root: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    let mut dirs = vec![root.to_path_buf()];
    while let Some(dir) = dirs.pop() {
        for entry in std::fs::read_dir(&dir).unwrap() {
            let path = entry.unwrap().path();
            if path
                .file_name()
                .is_some_and(|n| n.to_string_lossy().starts_with('.'))
            {
                continue;
            }
            if path.is_dir() {
                dirs.push(path);
            } else if path.extension().is_some_and(|e| e == "md") {
                files.push(path);
            }
        }
    }
    files.sort();
    files
}

async fn pass(driver: &SyncDriver) -> PassReport {
    driver
        .run_pass(PassTrigger::Explicit)
        .await
        .expect("not paused")
}

/// A's passes until its outbox is empty: the bench vault is on the server.
async fn push_all(a: &Device) {
    let driver_a = a.driver().await;
    let pushing = Instant::now();
    for _ in 0..500 {
        let report = pass(&driver_a).await;
        assert_eq!(report.error(), None, "A's push: {report:?}");
        assert_eq!(report.final_state, SyncState::Idle);
        if a.outbox() == 0 && !report.bodies_left {
            println!("A pushed in {:?}", pushing.elapsed());
            return;
        }
    }
    panic!("A never drained its pushes");
}

/// Stop at the first caught-up idle pass, not a further no-change pass.
async fn first_sync(driver_b: &SyncDriver, b: &Device, notes: usize) -> usize {
    let mut passes = 0;
    loop {
        let report = pass(driver_b).await;
        assert_eq!(report.error(), None, "B's first sync: {report:?}");
        passes += 1;
        assert_eq!(report.final_state, SyncState::Idle);
        assert_eq!(report.pull.corrupt, 0);
        let settled = !report.pull.has_more && !report.bodies_left && b.outbox() == 0;
        if settled && b.notes() == notes as i64 {
            return passes;
        }
        assert!(passes < 500, "B's first sync never settled: {report:?}");
    }
}

async fn until(what: &str, done: impl Fn() -> bool) {
    for _ in 0..2_400 {
        if done() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("{what} never happened");
}

fn percentile(sorted: &[Duration], p: usize) -> Duration {
    sorted[(sorted.len() * p / 100).min(sorted.len() - 1)]
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "a measurement on the seed1k vault in a release build; see the module docs"]
async fn perf_sync_idle_pass() {
    let bench = PathBuf::from(
        std::env::var_os("MEMRY_BENCH_VAULT").expect("MEMRY_BENCH_VAULT: a pnpm seed1k vault"),
    );
    let factor: f64 = std::env::var("MEMRY_PERF_FACTOR")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(1.0);
    let idle_window = Duration::from_secs(
        std::env::var("MEMRY_PERF_IDLE_SECS")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(440),
    );
    let server = Server::start();
    let a = Device::new(&server, 0);
    let b = Device::new(&server, 1);

    let seeded = Instant::now();
    let notes = a.take_bench_vault(&bench);
    println!(
        "A took {notes} notes in {:?}; outbox {}",
        seeded.elapsed(),
        a.outbox()
    );
    push_all(&a).await;

    let driver_b = b.driver().await;
    let first = Instant::now();
    let passes = first_sync(&driver_b, &b, notes).await;
    let idle = pass(&driver_b).await;
    assert_eq!(idle.error(), None);
    assert!(idle.pull.applied == 0 && !idle.pull.has_more && !idle.bodies_left);
    println!(
        "B's first sync: {notes} notes in {:?} over {} passes",
        first.elapsed(),
        passes + 1
    );

    // The idle pass: no remote change, nothing local to push.
    let mut samples = Vec::with_capacity(IDLE_PASSES);
    let mut idle_requests = BTreeSet::new();
    b.log.take();
    for _ in 0..IDLE_PASSES {
        let started = Instant::now();
        let report = pass(&driver_b).await;
        samples.push(started.elapsed());
        assert_eq!(report.error(), None, "{report:?}");
        assert_eq!(report.pull.applied, 0, "no remote change: {report:?}");
        assert!(!report.pushed, "nothing to push: {report:?}");
        idle_requests.extend(b.log.take().into_iter().map(|(_, line)| line));
    }
    drop(driver_b);
    samples.sort();
    let (p50, p95, max) = (
        percentile(&samples, 50),
        percentile(&samples, 95),
        samples[samples.len() - 1],
    );
    println!(
        "idle sync pass over {notes} notes ({IDLE_PASSES} passes): p50 {p50:?}, p95 {p95:?}, max {max:?} (budget median {BUDGET_MS} ms x {factor})"
    );
    println!("an idle pass sends: {idle_requests:?}");
    let over = p50.as_secs_f64() * 1000.0 > BUDGET_MS * factor;
    if std::env::var("MEMRY_PERF_ENFORCE").is_ok_and(|v| v == "1") {
        assert!(
            !over,
            "idle sync pass median {p50:?} over {BUDGET_MS} ms x {factor}"
        );
    } else if over {
        println!("over budget (not enforced): idle sync pass median {p50:?}");
    }

    // The idle app: B's supervisor with its socket open, nothing changing anywhere.
    let gate = Arc::new(SyncStartGate::default());
    let ticks_from = Instant::now();
    let supervisor = b.supervisor(&gate);
    gate.set_binding(VaultBinding::Bound);
    until("B's start pass", || {
        supervisor.status().last_sync_at.is_some()
    })
    .await;
    until("B's socket", || b.log.opened.load(Ordering::SeqCst)).await;
    // The start pass's requests belong to the start, not to the idle time.
    tokio::time::sleep(Duration::from_secs(5)).await;
    b.log.take();
    let (opens_before, pings_before, frames_before) = (
        b.log.opens.load(Ordering::SeqCst),
        b.log.pings.load(Ordering::SeqCst),
        b.log.other_frames.load(Ordering::SeqCst),
    );
    let watched = ticks_from.elapsed();
    tokio::time::sleep(idle_window).await;
    let requests = b.log.take();
    let (opens, pings, frames) = (
        b.log.opens.load(Ordering::SeqCst) - opens_before,
        b.log.pings.load(Ordering::SeqCst) - pings_before,
        b.log.other_frames.load(Ordering::SeqCst) - frames_before,
    );
    supervisor.stop().await;

    let mut allowed = idle_requests;
    allowed.insert(format!("GET {STATUS_PATH}"));
    let mut off_tick = Vec::new();
    for (at, line) in &requests {
        let since_start = at.duration_since(ticks_from);
        let since_tick = Duration::from_nanos((since_start.as_nanos() % TICK.as_nanos()) as u64);
        let on_tick = since_start >= TICK && since_tick <= TICK_SLACK;
        println!(
            "  {:.1} s after the start: {line}",
            since_start.as_secs_f64()
        );
        if !on_tick || !allowed.contains(line) {
            off_tick.push(format!("+{since_start:?} {line}"));
        }
    }
    println!(
        "idle {watched:.1?} to {:.1?} after the start: {} requests, socket reopens {opens}, pings {pings}, other frames {frames}",
        watched + idle_window,
        requests.len()
    );
    assert!(
        off_tick.is_empty(),
        "requests outside a tick's pass or not an idle pass's: {off_tick:?}"
    );
    assert_eq!(opens, 0, "the socket stayed up: no reconnect");
    assert_eq!(frames, 0, "the socket sent only ping");
    assert!(pings > 0, "the socket pinged");
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "a measurement on the seed1k vault in a release build; see the module docs"]
async fn perf_sync_first_sync() {
    let bench = PathBuf::from(std::env::var_os("MEMRY_BENCH_VAULT").unwrap());
    let mut runs = Vec::with_capacity(FIRST_SYNC_RUNS);
    for run in 1..=FIRST_SYNC_RUNS {
        let server = Server::start_with_env(&[("MEMRY_PERF_SYNC", "1"), ("DEVICES", "2")]);
        let a = Device::new(&server, 0);
        let b = Device::new(&server, 1);
        let notes = a.take_bench_vault(&bench);
        assert_eq!(notes, 1000, "expected the seed1k bench vault");
        push_all(&a).await;
        let source = a.contents();
        assert_eq!(source.len(), notes);

        let started = Instant::now();
        let driver_b = b.driver().await;
        let passes = first_sync(&driver_b, &b, notes).await;
        let pass_ms = started.elapsed().as_secs_f64() * 1000.0;
        let received = b.contents();
        assert!(received == source, "note identity, path or body mismatch");
        let present = received.len();
        println!(
            "B's first sync, run {run}: {present} notes in {pass_ms:.0} ms over {passes} passes"
        );
        runs.push(serde_json::json!({ "passMs": pass_ms.round(), "notesPresent": present }));
    }
    let report = serde_json::json!({
        "producer": "sync-pass",
        "side": "tauri",
        "level": "service",
        "expectedNotes": 1000,
        "runs": runs,
    });
    if let Some(out) = std::env::var_os("MEMRY_SYNC_PASS_OUT") {
        let out = PathBuf::from(out);
        std::fs::write(&out, format!("{report:#}\n")).unwrap();
        println!("sync-pass report: {}", out.display());
    }
}

//! `import_readwise_take_over` ("Sync here instead", Electron's `import:readwise:take-over`)
//! through the IPC a renderer calls, over a real vault, a local Readwise stand-in and a sync
//! view whose claim reaches the server at once. The ordering and the data-loss cases live in
//! memry-desktop's `readwise_run/takeover.rs`; this holds the command's contract. The fixture
//! serves `readwise_preview.rs`, `readwise_books.rs` and `readwise_import.rs` too.

use std::collections::HashMap;
use std::io::{BufRead as _, BufReader, Write as _};
use std::net::TcpListener;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use crate::support::Mocked;
use memry_core::api::errors::SecureStoreError;
use memry_desktop::attachments::RemoteImages;
use memry_desktop::editor::EditorHost;
use memry_desktop::i18n::{self, Args};
use memry_desktop::import::Registry;
use memry_desktop::import::runner::ImportRunner;
use memry_desktop::notes::service::NotesService;
use memry_desktop::readwise::claim::{Claim, clear_claim, write_claim};
use memry_desktop::readwise::client::ReadwiseClient;
use memry_desktop::readwise::engine::Engine;
use memry_desktop::readwise::image_staging::ImageStaging;
use memry_desktop::readwise::library::Library;
use memry_desktop::readwise::pull_gate::{PullEnv, PullGate, SyncView};
use memry_desktop::readwise::run_types::{RunGate, system_time_zone};
use memry_desktop::readwise::scheduler::{ReadwiseRuns, RunsParts};
use memry_desktop::readwise::slot::ReadwiseSlot;
use memry_desktop::readwise::token::{ReadwiseToken, TOKEN_SERVICE, token_account};
use memry_desktop::seams::secure_store::GenericSecrets;
use memry_desktop::session::OpenSource;
use memry_desktop::vault::activity::ActivityLog;
use serde_json::{Value, json};
use tauri::Manager;
use tauri::test::MockRuntime;
use tauri_specta::collect_commands;

pub(crate) const TOKEN: &str = "pasted-token";

#[derive(Default)]
pub(crate) struct Keychain(pub(crate) Mutex<HashMap<(String, String), Vec<u8>>>);

impl GenericSecrets for Keychain {
    fn get_secret(
        &self,
        service: &str,
        account: &str,
    ) -> Result<Option<Vec<u8>>, SecureStoreError> {
        let key = (service.to_owned(), account.to_owned());
        Ok(self.0.lock().unwrap().get(&key).cloned())
    }

    fn set_secret(
        &self,
        service: &str,
        account: &str,
        value: &[u8],
    ) -> Result<(), SecureStoreError> {
        let key = (service.to_owned(), account.to_owned());
        self.0.lock().unwrap().insert(key, value.to_vec());
        Ok(())
    }

    fn delete_secret(&self, service: &str, account: &str) -> Result<(), SecureStoreError> {
        let key = (service.to_owned(), account.to_owned());
        self.0.lock().unwrap().remove(&key);
        Ok(())
    }
}

/// This device (`dev-b`) with sync on and pulled; every push lands at once.
pub(crate) struct Sync {
    pub(crate) env: Mutex<PullEnv>,
    pulls: AtomicU64,
}

impl SyncView for Sync {
    fn env(&self) -> PullEnv {
        self.env.lock().unwrap().clone()
    }
    fn caught_up(&self) -> bool {
        true
    }
    fn request_push(&self) {
        self.pulls.fetch_add(1, Ordering::SeqCst);
    }
    fn settings_queued(&self) -> bool {
        false
    }
    fn completed_pulls(&self) -> u64 {
        self.pulls.load(Ordering::SeqCst)
    }
    fn device_name(&self) -> Option<String> {
        None
    }
    fn indexing(&self) -> bool {
        false
    }
}

/// Readwise: `/api/v2/auth/` accepts only [`TOKEN`]; every list is empty.
fn readwise() -> url::Url {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { return };
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut head = Vec::new();
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                    break;
                }
                head.push(line);
            }
            let target = head.first().cloned().unwrap_or_default();
            let token = head.iter().any(|line| {
                line.to_ascii_lowercase().starts_with("authorization:") && line.contains(TOKEN)
            });
            let (status, body) = match (target.contains("/api/v2/auth/"), token) {
                (_, false) => ("401 Unauthorized", String::new()),
                (true, true) => ("204 No Content", String::new()),
                (false, true) => (
                    "200 OK",
                    json!({ "results": [], "nextPageCursor": null }).to_string(),
                ),
            };
            let reply = format!(
                "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(reply.as_bytes());
        }
    });
    url::Url::parse(&url).unwrap()
}

pub(crate) struct Fixture {
    pub(crate) mocked: Mocked,
    pub(crate) runs: Arc<ReadwiseRuns>,
    pub(crate) sync: Arc<Sync>,
    pub(crate) keychain: Arc<Keychain>,
}

/// The open vault's Readwise runs, as `shell::readwise` builds them, with Desk Mac holding the
/// claim.
fn fixture() -> Fixture {
    let f = fixture_at(readwise());
    f.claim(Some(("dev-a", Some("Desk Mac"))));
    f
}

/// [`fixture`] over the Readwise at `origin`, with nobody holding the claim.
pub(crate) fn fixture_at(origin: url::Url) -> Fixture {
    let mocked = Mocked::open(
        &[],
        tauri_specta::Builder::<MockRuntime>::new()
            .error_handling(tauri_specta::ErrorHandlingMode::Throw)
            .commands(collect_commands![
                memry_tauri::commands::import::import_cancel::<MockRuntime>,
                memry_tauri::commands::import::import_start::<MockRuntime>,
                memry_tauri::commands::readwise::import_readwise_list_deleted::<MockRuntime>,
                memry_tauri::commands::readwise::import_readwise_preview::<MockRuntime>,
                memry_tauri::commands::readwise::import_readwise_refresh_book::<MockRuntime>,
                memry_tauri::commands::readwise::import_readwise_reimport_book::<MockRuntime>,
                memry_tauri::commands::readwise::import_readwise_restore_book::<MockRuntime>,
                memry_tauri::commands::readwise::import_readwise_status::<MockRuntime>,
                memry_tauri::commands::readwise::import_readwise_take_over::<MockRuntime>,
            ]),
    );
    let readwise = memry_tauri::commands::import::readwise_importer(mocked.webview.app_handle());
    let registry = Registry::with_readwise(readwise);
    mocked
        .webview
        .manage(Arc::new(ImportRunner::new(Arc::new(registry))));
    // The shell's editor host serves the open vault; a host that serves none counts every note
    // as busy. It starts serving at an open, so the vault opens again.
    let editor = EditorHost::new(mocked.store.clone(), |_| {});
    editor.register(&mocked.session());
    mocked.session().close();
    mocked
        .session()
        .open(&mocked.vault, OpenSource::Select)
        .unwrap();
    let open = mocked.session().current().unwrap();
    let notes = mocked.webview.state::<Arc<NotesService>>().inner().clone();
    let runtime = tauri::async_runtime::handle().inner().clone();
    let library = Library::new(
        open.clone(),
        notes,
        mocked.store.clone(),
        editor,
        Arc::new(RemoteImages::new(memry_desktop::http::builder().no_proxy()).unwrap()),
        ImageStaging::new(mocked.vault.parent().unwrap()),
        Arc::new(|| false),
        runtime,
        ActivityLog::new(),
    );
    let keychain = Arc::new(Keychain::default());
    let token = || {
        let secrets: Arc<dyn GenericSecrets> = keychain.clone();
        ReadwiseToken::new(secrets, &open.path, None).unwrap()
    };
    let sync = Arc::new(Sync {
        env: Mutex::new(PullEnv {
            decided: true,
            eligible: true,
            pulled: true,
            device_id: Some("dev-b".to_owned()),
        }),
        pulls: AtomicU64::new(0),
    });
    let settings = open.vault.settings(mocked.store.clone()).unwrap();
    let gate = Arc::new(PullGate::new(
        library.store(),
        settings,
        token(),
        sync.clone(),
    ));
    let http = memry_desktop::http::builder().no_proxy().build().unwrap();
    let client = ReadwiseClient::with_origin(http, origin);
    let clock = Arc::new(|| 1_800_000_000_000_i64);
    let engine = Engine::new(
        client.clone(),
        Arc::clone(&gate) as Arc<dyn RunGate>,
        clock.clone(),
        Arc::new(system_time_zone),
    );
    let runs = Arc::new(ReadwiseRuns::new(RunsParts {
        library,
        engine,
        gate,
        token: token(),
        client,
        sync: sync.clone(),
        online: Arc::new(|| true),
        clock,
        track: Arc::new(|_| {}),
    }));
    let slot = Arc::new(ReadwiseSlot::default());
    slot.settle(&mocked.session(), &open, Some(Arc::clone(&runs)));
    mocked.webview.manage(slot);
    Fixture {
        mocked,
        runs,
        sync,
        keychain,
    }
}

impl Fixture {
    fn take_over(&self, token: &str) -> Result<Value, Value> {
        self.mocked
            .invoke("import_readwise_take_over", json!({ "token": token }))
    }

    pub(crate) fn holder(&self) -> Option<String> {
        Claim::read(&self.runs.library().store()).unwrap().device_id
    }

    fn has_token(&self) -> bool {
        !self.keychain.0.lock().unwrap().is_empty()
    }

    /// `(device id, device name)` holds the claim; `None` clears it.
    pub(crate) fn claim(&self, holder: Option<(&str, Option<&str>)>) {
        let open = self.mocked.session().current().unwrap();
        let settings = open.vault.settings(self.mocked.store.clone()).unwrap();
        match holder {
            Some((id, name)) => write_claim(&settings, id, name).unwrap(),
            None => clear_claim(&self.runs.library().store(), &settings).unwrap(),
        }
    }

    /// The keychain holds `token` for this vault, as a connect leaves it.
    pub(crate) fn store_token(&self, token: &str) {
        let path = self.mocked.session().current().unwrap().path;
        let key = (
            TOKEN_SERVICE.to_owned(),
            token_account(&path, None).unwrap(),
        );
        self.keychain
            .0
            .lock()
            .unwrap()
            .insert(key, token.as_bytes().to_vec());
    }
}

fn sentence(key: &str) -> String {
    i18n::t("en", key, &Args::new())
}

#[test]
fn take_over_moves_the_claim_here_and_answers_the_status() {
    let f = fixture();

    let status = f.take_over(TOKEN).expect("the takeover");

    assert_eq!(status["connected"], true);
    assert_eq!(status["thisDevicePulls"], true);
    assert_eq!(status["pullingDeviceName"], Value::Null);
    assert_eq!(status["hasImported"], false);
    assert_eq!(f.holder().as_deref(), Some("dev-b"));
    assert!(f.has_token());
    f.runs.stop();
}

#[test]
fn take_over_answers_electrons_sentence_and_moves_nothing_when_refused() {
    let f = fixture();

    let refused = f.take_over("not-the-token").unwrap_err();
    assert_eq!(refused["code"], "readwise_take_over_failed");
    assert_eq!(
        refused["message"],
        sentence("errors:importer.readwiseInvalidToken")
    );
    assert_eq!(f.holder().as_deref(), Some("dev-a"));
    assert!(!f.has_token());

    f.sync.env.lock().unwrap().eligible = false;
    let refused = f.take_over(TOKEN).unwrap_err();
    assert_eq!(
        refused["message"],
        sentence("errors:importer.readwiseNeedsSync")
    );
    assert_eq!(f.holder().as_deref(), Some("dev-a"));
    assert!(!f.has_token());
    f.runs.stop();
}

fn launch_env(gate: &str, origin: Option<&str>) -> memry_desktop::launch_env::LaunchEnv {
    let mut env = memry_desktop::launch_env::LaunchEnv::default();
    env.set("MEMRY_E2E", gate);
    if let Some(origin) = origin {
        env.set(memry_tauri::shell::readwise::TEST_ORIGIN_VAR, origin);
    }
    env
}

/// The fake-server switch of the e2e suite: honoured only by an e2e build under an open gate,
/// so a release build (no `e2e` feature, as CI's test run) always talks to readwise.io.
#[test]
fn only_an_e2e_build_under_an_open_gate_points_readwise_at_the_test_origin() {
    use memry_tauri::shell::readwise::test_origin;

    let fake = "http://127.0.0.1:4567/";
    assert_eq!(
        test_origin(&launch_env("1", Some(fake))),
        cfg!(feature = "e2e").then(|| url::Url::parse(fake).unwrap()),
    );
    assert_eq!(
        test_origin(&launch_env("0", Some(fake))),
        None,
        "closed gate"
    );
    assert_eq!(test_origin(&launch_env("1", None)), None, "no switch");
    assert_eq!(
        test_origin(&launch_env("1", Some("not a url"))),
        None,
        "an unreadable origin never reaches the client"
    );
}

/// Readwise: the token check passes; every other request reaches `reached` and never answers,
/// so the run that sent it stays in flight until it is cancelled.
pub(crate) fn hanging_readwise(reached: std::sync::mpsc::Sender<()>) -> url::Url {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { return };
            let reached = reached.clone();
            std::thread::spawn(move || {
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut target = String::new();
                let _ = reader.read_line(&mut target);
                if target.contains("/api/v2/auth/") {
                    let _ = stream.write_all(
                        b"HTTP/1.1 204 No Content\r\ncontent-length: 0\r\nconnection: close\r\n\r\n",
                    );
                    return;
                }
                let _ = reached.send(());
                // Held open until the client drops the request.
                let mut rest = String::new();
                while reader.read_line(&mut rest).unwrap_or(0) > 0 {}
            });
        }
    });
    url::Url::parse(&url).unwrap()
}

/// RW-QUIT: the quit's `stop-schedulers` step, as the shell registers it (Electron
/// `index.ts:2243-2244`, `stopReadwiseScheduler`, `runtime-effects.ts:94-97`), cancels the run
/// in flight, keeps the cursor and refuses a new run. The late-build and non-cancellable cases
/// are memry-desktop's `readwise_run/slot.rs`.
#[test]
fn a_quit_cancels_the_run_in_flight_keeps_the_cursor_and_refuses_a_new_run() {
    use memry_desktop::readwise::run_state::RunState;
    use memry_desktop::readwise::scheduler::SyncNowError;
    use memry_desktop::shell::shutdown::{Deadline, ShutdownContext, ShutdownReason};
    use std::time::Duration;

    const CURSOR: &str = "2026-10-22T00:00:00.000Z";
    let (reached, in_flight) = std::sync::mpsc::channel();
    let f = fixture_at(hanging_readwise(reached));
    f.store_token(TOKEN);
    let state = RunState::new(f.runs.library().store());
    state.set_cursor(CURSOR).unwrap();
    let runs = Arc::clone(&f.runs);
    let (ended, run) = std::sync::mpsc::channel();
    std::thread::spawn(move || ended.send(runs.sync_now()));
    in_flight
        .recv_timeout(Duration::from_secs(60))
        .expect("the run reached Readwise");

    let slot = f
        .mocked
        .webview
        .state::<Arc<ReadwiseSlot>>()
        .inner()
        .clone();
    let context = ShutdownContext {
        installing_update: false,
        reason: ShutdownReason::Quit,
    };
    tauri::async_runtime::block_on(slot.quit_step()(
        context,
        Deadline::after(Duration::from_secs(60)),
    ))
    .expect("the step");

    let result = run
        .recv_timeout(Duration::from_secs(60))
        .expect("the run is still in flight after the step")
        .expect("the run ends cancelled");
    assert!(result.cancelled, "{result:?}");
    assert_eq!(state.cursor().unwrap().as_deref(), Some(CURSOR));
    assert!(matches!(f.runs.sync_now(), Err(SyncNowError::Closing)));
    f.runs.stop();
}

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use memry_desktop::electron_import::progress::{Phase, ProgressSink, ProgressUpdate};
use memry_desktop::electron_import::report::{
    REPORT_FILE, VaultSection, VaultStatus, VerificationReport,
};
use memry_desktop::electron_import::secrets_import::SecretsMode;
use memry_desktop::locale::LocaleService;
use memry_desktop::registry::AppConfig;
use memry_desktop::seams::transport::NativeTransport;
use memry_desktop::telemetry::events::TelemetryEvent;
use memry_desktop::telemetry::service::{self, Context, Service};

use super::completion;
use super::status::{MigrationState, MigrationStatus};
use super::{
    Backend, LazyTelemetry, Migration, MigrationFailure, TelemetrySink, locale_after_import,
    update_script,
};

/// Answers each run with the next outcome of its script, after the run's progress updates, and
/// holds a run while `gate` is armed.
struct Script {
    outcomes: Mutex<Vec<Result<(), MigrationFailure>>>,
    runs: AtomicU32,
    modes: Mutex<Vec<SecretsMode>>,
    gate: Mutex<Option<Receiver<()>>>,
}

impl Script {
    fn new(outcomes: Vec<Result<(), MigrationFailure>>) -> Arc<Self> {
        Arc::new(Self {
            outcomes: Mutex::new(outcomes),
            runs: AtomicU32::new(0),
            modes: Mutex::new(Vec::new()),
            gate: Mutex::new(None),
        })
    }

    fn arm(&self) -> Sender<()> {
        let (open, gate) = channel();
        *self.gate.lock().unwrap() = Some(gate);
        open
    }
}

impl Backend for Script {
    fn needed(&self) -> bool {
        true
    }

    fn run(
        &self,
        mode: SecretsMode,
        progress: &dyn ProgressSink,
        telemetry: &dyn TelemetrySink,
    ) -> Result<(), MigrationFailure> {
        self.runs.fetch_add(1, Ordering::SeqCst);
        self.modes.lock().unwrap().push(mode);
        if let Some(gate) = self.gate.lock().unwrap().take() {
            gate.recv().unwrap();
        }
        telemetry.record(Service::event("migration_started", "app", "started"));
        for (phase, current, total) in [(Phase::Secrets, 1, 1), (Phase::Vault, 1, 2)] {
            progress.update(ProgressUpdate {
                phase,
                current,
                total,
                label: String::new(),
            });
        }
        let outcome = self.outcomes.lock().unwrap().remove(0);
        let end = if outcome.is_ok() {
            "completed"
        } else {
            "failed"
        };
        telemetry.record(Service::event(&format!("migration_{end}"), "app", end));
        if outcome
            .as_ref()
            .is_err_and(|failure| failure.check == "panic!")
        {
            panic!("the backend panicked");
        }
        outcome
    }

    fn backup(&self) -> PathBuf {
        PathBuf::from("/backup")
    }

    fn take_change_notice(&self) -> Option<PathBuf> {
        None
    }
}

/// The events a run sent.
#[derive(Default)]
struct Sent(Mutex<Vec<String>>);

impl TelemetrySink for Sent {
    fn record(&self, event: TelemetryEvent) {
        self.0.lock().unwrap().push(event.name);
    }
}

struct World {
    migration: Arc<Migration>,
    shown: Arc<Mutex<Vec<MigrationStatus>>>,
    finished: Arc<AtomicU32>,
    sent: Arc<Sent>,
}

fn world(backend: Arc<Script>) -> World {
    let shown = Arc::new(Mutex::new(Vec::new()));
    let finished = Arc::new(AtomicU32::new(0));
    let (page, done) = (shown.clone(), finished.clone());
    let sent = Arc::new(Sent::default());
    let migration = Arc::new(Migration::new(
        backend,
        "en",
        std::path::Path::new("/data"),
        sent.clone(),
        Some(Box::new(move |status: &MigrationStatus| {
            page.lock().unwrap().push(status.clone());
        })),
        Box::new(move || {
            done.fetch_add(1, Ordering::SeqCst);
        }),
    ));
    World {
        migration,
        shown,
        finished,
        sent,
    }
}

fn failure(check: &str) -> MigrationFailure {
    MigrationFailure {
        check: check.to_owned(),
        details: format!("{check} failed"),
        day_files: Vec::new(),
    }
}

fn wait_for(migration: &Migration, state: MigrationState) -> MigrationStatus {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let status = migration.status();
        if status.state == state {
            return status;
        }
        assert!(Instant::now() < deadline, "still {:?}", status.state);
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn a_run_shows_every_update_in_order_then_done_and_resumes_the_boot_once() {
    let w = world(Script::new(vec![Ok(())]));
    assert_eq!(w.migration.status().state, MigrationState::Idle);
    assert!(w.migration.start());
    let done = wait_for(&w.migration, MigrationState::Done);
    assert_eq!(done.percent, 100);
    let shown = w.shown.lock().unwrap().clone();
    let seqs: Vec<u32> = shown.iter().map(|status| status.seq).collect();
    assert_eq!(
        seqs,
        [1, 2, 3, 4],
        "each change reaches the page once, in order"
    );
    let phases: Vec<Option<&str>> = shown.iter().map(|s| s.phase.as_deref()).collect();
    assert_eq!(
        phases,
        [
            Some("Preparing…"),
            Some("Moving your secrets…"),
            Some("Moving vault 1 of 2…"),
            None
        ]
    );
    assert_eq!(shown.last(), Some(&done));
    assert_eq!(w.finished.load(Ordering::SeqCst), 1);
    assert!(
        !w.migration.start(),
        "a finished migration does not run again"
    );
}

#[test]
fn a_failure_names_its_check_and_try_again_runs_the_import_again() {
    let script = Script::new(vec![Err(failure("check-3")), Ok(())]);
    let w = world(script.clone());
    assert!(w.migration.start());
    let failed = wait_for(&w.migration, MigrationState::Failed);
    assert_eq!(failed.check.as_deref(), Some("check-3"));
    assert_eq!(failed.check_line.as_deref(), Some("Failed check: check-3"));
    assert_eq!(failed.details.as_deref(), Some("check-3 failed"));
    assert_eq!(
        w.finished.load(Ordering::SeqCst),
        0,
        "the boot stays paused"
    );

    assert!(w.migration.start(), "Try again");
    wait_for(&w.migration, MigrationState::Done);
    assert_eq!(script.runs.load(Ordering::SeqCst), 2);
    assert_eq!(w.finished.load(Ordering::SeqCst), 1);
}

/// Sign in again runs only after a failure that offers it, once, and in `SignInAgain` mode.
#[test]
fn sign_in_again_runs_only_after_a_failure_that_offers_it() {
    let script = Script::new(vec![
        Err(failure("disk-space")),
        Err(failure("secrets:unreadable")),
        Ok(()),
    ]);
    let w = world(script.clone());
    assert!(!w.migration.sign_in_again(), "nothing failed yet");
    assert!(w.migration.start());
    assert!(!wait_for(&w.migration, MigrationState::Failed).sign_in_again);
    assert!(!w.migration.sign_in_again(), "disk space is not a secret");

    assert!(w.migration.start(), "Try again");
    let failed = wait_for(&w.migration, MigrationState::Failed);
    assert!(failed.sign_in_again && failed.seq > 1);
    let open = script.arm();
    assert!(w.migration.sign_in_again());
    assert!(!w.migration.sign_in_again(), "one run at a time");
    open.send(()).unwrap();
    wait_for(&w.migration, MigrationState::Done);
    assert_eq!(
        *script.modes.lock().unwrap(),
        [
            SecretsMode::Full,
            SecretsMode::Full,
            SecretsMode::SignInAgain
        ]
    );
    assert_eq!(w.finished.load(Ordering::SeqCst), 1);
}

#[test]
fn try_again_while_a_run_is_going_starts_no_second_run() {
    let script = Script::new(vec![Ok(())]);
    let open = script.arm();
    let w = world(script.clone());
    assert!(w.migration.start());
    assert!(!w.migration.start());
    open.send(()).unwrap();
    wait_for(&w.migration, MigrationState::Done);
    assert_eq!(script.runs.load(Ordering::SeqCst), 1);
}

#[test]
fn a_panicking_import_fails_with_a_check_instead_of_hanging() {
    let w = world(Script::new(vec![Err(failure("panic!"))]));
    assert!(w.migration.start());
    let failed = wait_for(&w.migration, MigrationState::Failed);
    assert_eq!(failed.check.as_deref(), Some("panic"));
}

#[test]
fn the_update_script_cannot_close_a_script_tag() {
    let mut status = super::status::failed("en", &failure("x"));
    status.details = Some("</script><img src=x onerror=alert(1)>".to_owned());
    let script = update_script(&status);
    assert!(script.starts_with("window.memryMigration&&window.memryMigration.update({"));
    assert!(!script.contains("</script>"));
    assert!(script.contains(r"\u003c/script>"));
}

/// A failed run never resumes the boot, so `Stage::Telemetry` never runs: the run's own sink
/// still carries `migration_failed`, and Try again gets the sink again.
#[test]
fn a_failed_run_still_sends_its_failure_and_try_again_reports_too() {
    let w = world(Script::new(vec![Err(failure("disk-space")), Ok(())]));
    assert!(w.migration.start());
    wait_for(&w.migration, MigrationState::Failed);
    assert_eq!(
        *w.sent.0.lock().unwrap(),
        ["migration_started", "migration_failed"]
    );
    assert!(w.migration.start());
    wait_for(&w.migration, MigrationState::Done);
    assert_eq!(
        w.sent.0.lock().unwrap()[2..],
        ["migration_started", "migration_completed"]
    );
}

/// Telemetry starts at the first event, after the import carried Electron's opt-out, and once.
#[test]
fn telemetry_starts_at_the_first_event_and_only_once() {
    let starts = Arc::new(AtomicU32::new(0));
    let counted = starts.clone();
    let sink = LazyTelemetry::new(
        Box::new(move || {
            counted.fetch_add(1, Ordering::SeqCst);
            None
        }),
        Box::new(|| true),
    );
    assert_eq!(
        starts.load(Ordering::SeqCst),
        0,
        "nothing starts before an event"
    );
    sink.record(Service::event("migration_started", "app", "started"));
    sink.record(Service::event("migration_failed", "app", "failed"));
    assert_eq!(starts.load(Ordering::SeqCst), 1);
}

/// The failed run started telemetry; the user then opted out in the old app and pressed Try
/// again in this window. The retry's events are not queued, and the service stays off.
#[test]
fn an_opt_out_made_between_two_attempts_stops_the_next_attempts_events() {
    let dir = tempfile::tempdir().unwrap();
    let context = Context {
        install_id: "11111111-1111-4111-8111-111111111111".into(),
        session_id: "s".into(),
        app_version: "1.0.0".into(),
        build_channel: "production".into(),
        platform: "linux".into(),
        arch: "x64".into(),
        locale: "en".into(),
        timezone_offset_minutes: 0,
    };
    // A dead endpoint: a failed flush keeps the queue, so the queue shows what would be sent.
    let service = Arc::new(Service::start(
        dir.path(),
        context,
        service::Sender::new(
            "http://127.0.0.1:9/telemetry/batch",
            NativeTransport::loopback(),
        ),
        true,
    ));
    let opted_in = Arc::new(AtomicBool::new(true));
    let (started, read) = (service.clone(), opted_in.clone());
    let sink = LazyTelemetry::new(
        Box::new(move || Some(started.clone())),
        Box::new(move || read.load(Ordering::SeqCst)),
    );
    sink.record(Service::event("migration_started", "app", "started"));
    sink.record(Service::event("migration_failed", "app", "failed"));
    assert!(service.enabled());

    opted_in.store(false, Ordering::SeqCst);
    let retry = Service::event("migration_started", "app", "started");
    let retry_id = retry.id.clone();
    sink.record(retry);

    assert!(
        !service.enabled(),
        "the service still sends after the opt-out"
    );
    assert!(
        !service.queued().iter().any(|event| event.id == retry_id),
        "the retry's event was queued after the opt-out"
    );
}

/// The `I18n` stage stored the OS language in the empty config; the import merged Electron's
/// over it, so the rest of the boot (menu, tray, main window) runs in Electron's language.
#[test]
fn after_the_import_the_boot_uses_the_imported_locale_not_the_os_one() {
    let dir = tempfile::tempdir().unwrap();
    let config = Arc::new(AppConfig::load(dir.path().join("memry-config.json")));
    let os = || Some("ja-JP".to_owned());
    let live = LocaleService::new(crate::shell::services::boot_locale(&config, os));
    assert_eq!(live.get(), "ja", "first run adopts the OS language");

    config
        .update(|map| {
            map.insert("locale".to_owned(), "en".into());
            Ok::<_, memry_desktop::registry::ConfigError>(())
        })
        .unwrap();

    assert_eq!(locale_after_import(&config, &live, os), "en");
    assert_eq!(live.get(), "en");
}

fn write_report(dir: &std::path::Path, vaults: &[(&str, VaultStatus)]) -> PathBuf {
    let report = VerificationReport {
        vaults: vaults
            .iter()
            .map(|(path, status)| VaultSection::new(path, *status))
            .collect(),
        ..VerificationReport::default()
    };
    super::completion_notice_tests::write_marker(dir, vaults);
    let file = dir.join(REPORT_FILE);
    std::fs::write(&file, serde_json::to_vec(&report).unwrap()).unwrap();
    file
}

/// A vault the run kept (`VaultStatus::Kept`: opened here after an earlier import, then written
/// by the previous app) did not get the previous app's later changes, so the completion message
/// names it and says so instead of telling the user everything moved.
#[test]
fn the_completion_message_names_each_kept_vault_and_what_did_not_move() {
    let dir = tempfile::tempdir().unwrap();
    let backup = std::path::Path::new("/electron-profile");
    let report = write_report(
        dir.path(),
        &[
            ("/vaults/Home", VaultStatus::Imported),
            ("/vaults/Work", VaultStatus::Kept),
            ("/vaults/Side", VaultStatus::Kept),
        ],
    );

    let body = completion::message("en", &report, backup).body;

    assert_eq!(
        body,
        "Your notes, settings and sign-in now live in this version of MemryNote. The previous \
         app's data stays untouched at /electron-profile.\n\nThese vaults keep the copy moved \
         earlier, because MemryNote already opened them:\n/vaults/Work\n/vaults/Side\n\nChanges \
         made to them in the previous MemryNote app after that weren't moved. They're still \
         there: make them again in MemryNote."
    );
    let single = tempfile::tempdir().unwrap();
    let one = write_report(single.path(), &[("/vaults/Work", VaultStatus::Kept)]);
    assert!(completion::message("en", &one, backup).body.contains(
        "This vault keeps the copy moved earlier, because MemryNote already opened \
             it:\n/vaults/Work\n"
    ));
    for locale in memry_desktop::i18n::locales() {
        assert!(
            memry_desktop::i18n::keys(locale).contains(&"system:migration.completedKept.body"),
            "{locale} has its own text"
        );
        for file in [&one, &report] {
            let body = completion::message(locale, file, backup).body;
            assert!(
                body.contains("/vaults/Work\n")
                    && body.contains("/electron-profile")
                    && !body.contains('{'),
                "{locale}: {body}"
            );
        }
    }
}

#[test]
fn without_a_kept_vault_the_completion_message_says_everything_moved() {
    let dir = tempfile::tempdir().unwrap();
    let backup = std::path::Path::new("/electron-profile");
    let everything = "Your notes, settings and sign-in now live in this version of MemryNote. The \
                      previous app's data stays untouched at /electron-profile.";
    let report = write_report(
        dir.path(),
        &[
            ("/vaults/Home", VaultStatus::Imported),
            ("/vaults/Old", VaultStatus::AlreadyImported),
        ],
    );
    assert_eq!(completion::message("en", &report, backup).body, everything);
    // A run that read no profile writes no report.
    let missing = dir.path().join("none.json");
    assert_eq!(completion::message("en", &missing, backup).body, everything);
}

#[test]
fn completion_distinguishes_named_omissions_from_sync_holds() {
    use serde_json::json;

    let dir = tempfile::tempdir().unwrap();
    super::completion_notice_tests::write_marker(dir.path(), &[("Home", VaultStatus::Imported)]);
    let path = dir.path().join(REPORT_FILE);
    let mut report = json!({
        "version": 1,
        "vaults": [{"path": "Home", "status": "imported", "stage": {
            "tables": {"index.db/note_cache": {"class": "rebuild", "dropped": 7}},
            "dropped": {"eventkitEvents": 0},
            "notices": {"canvasDocumentsMoved": 1}
        }}]
    });
    let read = |report: &serde_json::Value| {
        std::fs::write(&path, report.to_string()).unwrap();
        completion::message("en", &path, std::path::Path::new("Electron"))
    };
    assert!(!read(&report).show_report);

    report["vaults"][0]["stage"]["dropped"] = json!({
        "canvasesWithoutDocument": 1, "unknownFieldsWithoutRecord": 2, "overSyncCapQueueRows": 1
    });
    let warning = read(&report);
    assert!(warning.show_report);
    assert!(
        warning
            .body
            .contains("wasn't imported:\nCanvases\nMetadata")
    );
    assert!(warning.body.contains("imported but are too large to sync"));
    assert!(warning.body.ends_with(&*path.to_string_lossy()));

    report["vaults"][0]["stage"]["dropped"] = json!({});
    report["vaults"][0]["stage"]["notices"]["canvasesOverSyncCap"] = json!(1);
    let held_only = read(&report);
    assert!(held_only.show_report);
    assert!(
        held_only
            .body
            .contains("imported but are too large to sync")
    );
    assert!(!held_only.body.contains("wasn't imported"));

    report["failure"] = json!({"check": "vault", "message": "failed"});
    assert!(!read(&report).show_report);
}

#[derive(Clone, Default)]
struct Logged(Arc<Mutex<Vec<u8>>>);

impl std::io::Write for Logged {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// A report this build cannot read (cut short, or written by another report version) names no
/// vault as kept: the message is the plain completion one, and the reason is logged.
#[test]
fn an_unreadable_report_gives_the_plain_completion_message_and_a_warning() {
    let dir = tempfile::tempdir().unwrap();
    let backup = std::path::Path::new("/electron-profile");
    let everything = completion::message("en", &dir.path().join("none.json"), backup).body;
    let kept = write_report(dir.path(), &[("/vaults/Work", VaultStatus::Kept)]);
    let mut old: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&kept).unwrap()).unwrap();
    old["version"] = serde_json::json!(0);
    let old_version = dir.path().join("old.json");
    std::fs::write(&old_version, serde_json::to_vec(&old).unwrap()).unwrap();
    let full = std::fs::read(&kept).unwrap();
    let corrupt = dir.path().join("corrupt.json");
    std::fs::write(&corrupt, &full[..full.len() / 2]).unwrap();

    for report in [old_version, corrupt] {
        let logged = Logged::default();
        let subscriber = tracing_subscriber::fmt()
            .with_writer({
                let logged = logged.clone();
                move || logged.clone()
            })
            .with_ansi(false)
            .finish();
        let body = tracing::subscriber::with_default(subscriber, || {
            tracing::callsite::rebuild_interest_cache();
            completion::message("en", &report, backup).body
        });
        assert_eq!(body, everything, "{}", report.display());
        let text = String::from_utf8(logged.0.lock().unwrap().clone()).unwrap();
        assert!(
            text.contains("WARN") && text.contains("import report not read"),
            "{}: {text}",
            report.display()
        );
    }
}

/// The production backend's events: the closed name list, counts and the check only. Red with
/// a path in any field, or a name `Service::admit` drops.
#[test]
fn a_run_event_becomes_a_known_telemetry_event_without_a_path() {
    use memry_desktop::electron_import::orchestrator::{MigrationEvent, MigrationEventName};

    let event = super::electron::telemetry_event(&MigrationEvent {
        name: MigrationEventName::Failed,
        duration_ms: 1_250,
        item_count: 3,
        queue_count: 1,
        error_code: Some("secrets:unreadable".to_owned()),
    });

    assert!(event.is_known(), "{event:?}");
    assert_eq!(event.name, "migration_failed");
    assert_eq!(event.result.as_deref(), Some("failed"));
    assert_eq!(event.error_code.as_deref(), Some("secrets:unreadable"));
    let metrics = event.metrics.as_ref().unwrap();
    assert_eq!(metrics.duration_ms, Some(1_250.0));
    assert_eq!(metrics.item_count, Some(3.0));
    assert_eq!(metrics.queue_count, Some(1.0));
    let json = serde_json::to_string(&event).unwrap();
    assert!(!json.contains('/') && !json.contains('\\'), "{json}");
}

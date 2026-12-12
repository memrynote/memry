//! The session's open hook as the shell installs it ([`DeferredImports::migrator`], #3554 S1): a real
//! `Session` over a vault the first-launch run deferred.

use super::*;
use crate::session::StartupOutcome;

const AWAY_UUID: &str = "4a5b6c7d-0000-4000-8000-0000000000bb";

#[derive(Default)]
struct Shared(Mutex<Vec<MigrationEventName>>);

impl MigrationTelemetry for Shared {
    fn record(&self, event: MigrationEvent) {
        self.0.lock().unwrap().push(event.name);
    }
}

impl Shared {
    fn started(&self) -> usize {
        let names = self.0.lock().unwrap();
        names
            .iter()
            .filter(|n| **n == MigrationEventName::Started)
            .count()
    }
}

/// What the hook saw at each call: whether `.memry/core` existed.
type Calls = Arc<Mutex<Vec<bool>>>;

/// A session whose hook is the shell's [`DeferredImports::migrator`], wrapped only to record
/// each call.
fn session(w: &World, telemetry: &Arc<Shared>) -> (Session, Calls) {
    let config = Arc::new(AppConfig::load(w.data.join("session-config.json")));
    let session = Session::new(VaultRegistry::new(config));
    let migrate = DeferredImports {
        env: w.ctx(None).env,
        tauri_data_dir: w.data.clone(),
        telemetry: telemetry.clone(),
        crash_after: None,
        keychain: None,
    }
    .migrator();
    let calls = Calls::default();
    let seen = calls.clone();
    session.set_vault_migrator(Arc::new(move |path| {
        let core = path.join(".memry").join(vault_db::CORE_DIR);
        seen.lock().unwrap().push(core.exists());
        migrate(path)
    }));
    (session, calls)
}

/// Work imports at first launch; Away is missing then, so the run defers it.
fn deferred_world() -> World {
    let w = World::new(&[("Work", None), ("Away", Some(AWAY_UUID))]);
    w.electron_vault("Work", Some("4a5b6c7d-0000-4000-8000-000000000001"));
    w.run().unwrap();
    assert_eq!(w.status("Away"), VaultStatus::Deferred);
    w
}

/// Red with no hook installed (or one installed after `prepare_core_dir`): Away opens with a
/// native core over Electron's data and its import never runs. Red with a hook that imports on
/// every open: `migration_started` is sent twice.
#[test]
fn an_open_imports_a_deferred_vault_once_before_its_core_exists() {
    let w = deferred_world();
    w.electron_vault("Away", None);
    let away = PathBuf::from(w.vault("Away"));
    let telemetry = Arc::new(Shared::default());
    let (session, calls) = session(&w, &telemetry);

    session.open(&away, OpenSource::Select).unwrap();
    session.close();

    assert_eq!(*calls.lock().unwrap(), [false], "one call, before the core");
    assert_eq!(telemetry.started(), 1);
    assert!(w.core_data("Away").is_file());
    assert_eq!(w.status("Away"), VaultStatus::Imported);

    session.open(&away, OpenSource::Select).unwrap();
    session.close();

    assert_eq!(calls.lock().unwrap().len(), 2);
    assert_eq!(telemetry.started(), 1, "the second open imports nothing");
    assert_eq!(w.status("Away"), VaultStatus::Imported);
}

/// A failed deferred import stops the open with the run's message, leaves the Electron vault
/// byte for byte as it was and creates no core; the next open tries again.
#[test]
fn a_failed_import_refuses_the_open_and_leaves_the_vault_untouched() {
    let w = deferred_world();
    let conn = w.electron_vault("Away", None);
    electron_db::seed(&conn, "reminders", &[]);
    drop(conn);
    let away = PathBuf::from(w.vault("Away"));
    let before = tree(&away);
    let telemetry = Arc::new(Shared::default());
    let (session, calls) = session(&w, &telemetry);

    let Err(SessionError::NotMigrated(message)) = session.open(&away, OpenSource::Select) else {
        panic!("opened over a failed import");
    };

    // The status the renderer reads names the failure.
    assert_eq!(session.status().error.as_deref(), Some(message.as_str()));
    assert!(!session.status().is_open);
    assert_eq!(tree(&away), before, "the Electron vault is untouched");
    assert!(!w.core_data("Away").parent().unwrap().exists(), "no core");
    let report = VerificationReport::parse(&fs::read(w.data.join(REPORT_FILE)).unwrap()).unwrap();
    assert!(
        report.failure.is_some(),
        "the report names the failing check"
    );
    let marker = w.marker().unwrap();
    let entry = marker.vaults.iter().find(|v| v.path == w.vault("Away"));
    assert_eq!(entry.map(|v| v.status), Some(VaultStatus::Deferred));

    let again = session.open(&away, OpenSource::Select);
    assert!(again.is_err());
    assert_eq!(calls.lock().unwrap().len(), 2, "every open asks again");
    assert_eq!(tree(&away), before);
}

/// Before the first-launch run finished, the hook refuses every vault of the Electron profile.
#[test]
fn an_open_before_the_first_launch_run_is_refused() {
    let w = World::new(&[("Work", None)]);
    w.electron_vault("Work", Some("4a5b6c7d-0000-4000-8000-000000000001"));
    let work = PathBuf::from(w.vault("Work"));
    let before = tree(&work);
    let telemetry = Arc::new(Shared::default());
    let (session, _) = session(&w, &telemetry);

    let Err(SessionError::NotMigrated(message)) = session.open(&work, OpenSource::Select) else {
        panic!("opened before the run");
    };

    assert!(
        message.contains("Finish moving your data first"),
        "{message}"
    );
    assert_eq!(tree(&work), before);
    assert!(!w.core_data("Work").exists());
}

/// A refusal is never a verdict on the vault (Electron still running, no disk space, a drive
/// away): the startup open keeps it current and the next launch tries it again. Red with the
/// refusal mapped to `SessionError::Invalid`, which `open_startup` treats as permanent.
#[test]
fn a_refused_startup_open_keeps_the_vault_current() {
    let w = deferred_world();
    let work = PathBuf::from(w.vault("Work"));
    let telemetry = Arc::new(Shared::default());
    let (session, _) = session(&w, &telemetry);
    session.open(&work, OpenSource::Select).unwrap();
    session.close();
    session.set_vault_migrator(Arc::new(|_| {
        Err(SessionError::NotMigrated("electron is running".to_owned()))
    }));

    let outcome = session.open_startup(&crate::launch_env::LaunchEnv::default());

    let StartupOutcome::Failed { error, .. } = outcome else {
        panic!("opened");
    };
    assert!(matches!(error, SessionError::NotMigrated(_)), "{error}");
    assert_eq!(
        session.registry().current().as_deref(),
        Some(&*work.to_string_lossy())
    );
}

/// A machine with no Electron profile and no first-launch marker (#6138): a session with the
/// shell's hook installed and the profile's config gone.
fn no_profile_world() -> World {
    let w = World::new(&[]);
    fs::remove_file(w.profile.join("memry-config.json")).unwrap();
    w
}

/// A copied or file-synced Electron vault on a machine that never ran the previous app (#6138).
/// Red without the refusal: the open creates an empty core over Electron's `data.db`, tagged
/// `electron`, and no `.md` file ever becomes a note.
#[test]
fn an_electron_vault_without_a_profile_is_refused_and_gets_no_core() {
    let w = no_profile_world();
    drop(w.electron_vault("Copied", Some("4a5b6c7d-0000-4000-8000-000000000002")));
    let copied = PathBuf::from(w.vault("Copied"));
    fs::write(copied.join("second.md"), "# Second\n").unwrap();
    let before = tree(&copied);
    let telemetry = Arc::new(Shared::default());
    let (session, _) = session(&w, &telemetry);

    let Err(SessionError::NotMigrated(message)) = session.open(&copied, OpenSource::Select) else {
        panic!("opened an Electron vault no import brought over");
    };

    assert_eq!(message, RunError::ElectronNotImported.to_string());
    assert_eq!(session.status().error.as_deref(), Some(message.as_str()));
    assert!(
        crate::i18n::raw("en", &message).is_some(),
        "the renderer translates {message}"
    );
    assert!(!copied.join(".memry").join(vault_db::CORE_DIR).exists());
    assert_eq!(tree(&copied), before, "the Electron vault is untouched");
    assert!(w.marker().is_none());
    assert_eq!(telemetry.started(), 0);
}

/// A vault whose core is already there opens as before: one an import installed elsewhere and a
/// file-sync service carried here, or one already created over Electron's data (its recovery is
/// a separate decision).
#[test]
fn an_electron_vault_with_a_core_opens_without_a_profile() {
    let w = no_profile_world();
    drop(w.electron_vault("Copied", None));
    let copied = PathBuf::from(w.vault("Copied"));
    let config = Arc::new(AppConfig::load(w.data.join("bare-config.json")));
    let bare = Session::new(VaultRegistry::new(config));
    bare.open(&copied, OpenSource::Select).unwrap();
    bare.close();
    assert!(w.core_data("Copied").is_file());
    let (session, _) = session(&w, &Arc::new(Shared::default()));

    session.open(&copied, OpenSource::Select).unwrap();

    assert!(session.status().is_open);
}

/// A folder with no Electron data opens and gets its core, profile or not.
#[test]
fn a_plain_vault_opens_without_a_profile() {
    let w = no_profile_world();
    let plain = PathBuf::from(w.vault("Plain"));
    fs::create_dir_all(&plain).unwrap();
    fs::write(plain.join("note.md"), "# A note\n").unwrap();
    let (session, _) = session(&w, &Arc::new(Shared::default()));

    session.open(&plain, OpenSource::Select).unwrap();

    assert!(w.core_data("Plain").is_file());
}

//! A scripted first-launch migration (`crate::migration::Backend`) for the specs and the
//! live-app screenshots, chosen by `MEMRY_E2E_MIGRATION` in an e2e build with an open gate:
//!
//! - `done`: every phase over two vaults, then success.
//! - `kept`: as `done`, and the report it writes keeps the second vault (`VaultStatus::Kept`),
//!   so the completion message names it.
//! - `fail:<check>`: fails with `<check>` after the app state and writes a report; Try again
//!   or Sign in again then succeeds.
//! - `hold:<phase>:<current>:<total>`: stops in that phase until the app quits.
//! - `notice`: nothing to migrate; the change notice shows.
//!
//! The backup it names is `MEMRY_ELECTRON_PROFILE_DIR`, or `electron-profile` in the data dir.

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::Duration;

use memry_desktop::e2e::E2eGate;
use memry_desktop::electron_import::progress::{Phase, ProgressSink, ProgressUpdate};
use memry_desktop::electron_import::report::{
    REPORT_FILE, VaultSection, VaultStatus, VerificationReport,
};
use memry_desktop::electron_import::secrets_import::SecretsMode;
use memry_desktop::launch_env::LaunchEnv;
use memry_desktop::paths::AppPaths;
use memry_desktop::telemetry::service::Service;
use tauri::{AppHandle, Manager, Wry};

use crate::migration::{Backend, MigrationFailure, TelemetrySink};

pub const SCRIPT_VAR: &str = "MEMRY_E2E_MIGRATION";
const STEP: Duration = Duration::from_millis(400);

enum Script {
    Done,
    Kept,
    Fail(String),
    Hold(ProgressUpdate),
    Notice,
}

struct Scripted {
    script: Script,
    runs: AtomicU32,
    notice: AtomicBool,
    data_dir: PathBuf,
    backup: PathBuf,
}

pub fn scripted(app: &AppHandle<Wry>) -> Option<Arc<dyn Backend>> {
    let env = app.state::<LaunchEnv>();
    if !E2eGate::from_env(&env).is_open() {
        return None;
    }
    let script = parse(env.get(SCRIPT_VAR)?)?;
    let data_dir = app.state::<AppPaths>().data_dir.clone();
    let backup = env
        .get("MEMRY_ELECTRON_PROFILE_DIR")
        .map_or_else(|| data_dir.join("electron-profile"), PathBuf::from);
    Some(Arc::new(Scripted {
        notice: AtomicBool::new(matches!(script, Script::Notice)),
        script,
        runs: AtomicU32::new(0),
        data_dir,
        backup,
    }))
}

fn parse(value: &str) -> Option<Script> {
    let mut parts = value.split(':');
    match parts.next()? {
        "done" => Some(Script::Done),
        "kept" => Some(Script::Kept),
        "notice" => Some(Script::Notice),
        // The whole rest: a check such as `secrets:unreadable` holds a colon.
        "fail" => Some(Script::Fail(value.split_once(':')?.1.to_owned())),
        "hold" => {
            let phase = match parts.next()? {
                "app-state" => Phase::AppState,
                "secrets" => Phase::Secrets,
                "vault" => Phase::Vault,
                "finish" => Phase::Finish,
                _ => return None,
            };
            let current = parts.next()?.parse().ok()?;
            let total = parts.next()?.parse().ok()?;
            Some(Script::Hold(update(phase, current, total)))
        }
        _ => None,
    }
}

fn update(phase: Phase, current: u32, total: u32) -> ProgressUpdate {
    ProgressUpdate {
        phase,
        current,
        total,
        label: String::new(),
    }
}

fn walk(progress: &dyn ProgressSink, steps: &[ProgressUpdate]) {
    for step in steps {
        progress.update(step.clone());
        std::thread::sleep(STEP);
    }
}

impl Scripted {
    fn write_kept_report(&self) {
        let vault = |name: &str, status| {
            VaultSection::new(&self.data_dir.join(name).to_string_lossy(), status)
        };
        let report = VerificationReport {
            vaults: vec![
                vault("Home", VaultStatus::Imported),
                vault("Work", VaultStatus::Kept),
            ],
            ..VerificationReport::default()
        };
        let file = self.data_dir.join(REPORT_FILE);
        let written = serde_json::to_vec(&report)
            .map_err(std::io::Error::other)
            .and_then(|bytes| std::fs::write(&file, bytes));
        if let Err(error) = written {
            tracing::warn!(scope = "Migration", "scripted report not written: {error}");
        }
    }
}

impl Backend for Scripted {
    fn needed(&self) -> bool {
        !matches!(self.script, Script::Notice)
    }

    fn run(
        &self,
        _mode: SecretsMode,
        progress: &dyn ProgressSink,
        telemetry: &dyn TelemetrySink,
    ) -> Result<(), MigrationFailure> {
        let first_run = self.runs.fetch_add(1, Ordering::SeqCst) == 0;
        walk(progress, &[update(Phase::AppState, 1, 1)]);
        // After the app state, as Step 37e2's run: the opt-out is carried by then.
        telemetry.record(Service::event("migration_started", "app", "started"));
        match &self.script {
            Script::Fail(check) if first_run => {
                let mut event = Service::event("migration_failed", "app", "failed");
                event.error_code = Some(check.clone());
                telemetry.record(event);
                let report = serde_json::json!({"version": 1, "failure": {"check": check}});
                let _ = std::fs::write(self.data_dir.join(REPORT_FILE), report.to_string());
                Err(MigrationFailure {
                    check: check.clone(),
                    details: format!("scripted failure of {check}"),
                    day_files: Vec::new(),
                })
            }
            Script::Hold(at) => {
                progress.update(at.clone());
                loop {
                    std::thread::park();
                }
            }
            Script::Done | Script::Kept | Script::Fail(_) | Script::Notice => {
                walk(
                    progress,
                    &[
                        update(Phase::Secrets, 1, 1),
                        update(Phase::Vault, 1, 2),
                        update(Phase::Vault, 2, 2),
                        update(Phase::Finish, 0, 0),
                    ],
                );
                if matches!(self.script, Script::Kept) {
                    self.write_kept_report();
                }
                telemetry.record(Service::event("migration_completed", "app", "completed"));
                Ok(())
            }
        }
    }

    fn backup(&self) -> PathBuf {
        self.backup.clone()
    }

    fn take_change_notice(&self) -> Option<PathBuf> {
        self.notice
            .swap(false, Ordering::SeqCst)
            .then(|| self.backup.clone())
    }
}

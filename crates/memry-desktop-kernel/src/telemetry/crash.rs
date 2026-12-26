//! Unclean-shutdown detection: `session-marker.json` is written at launch, refreshed every
//! minute and removed on a clean quit. A marker found at the next launch means the previous
//! session died, and that launch reports it as `app_crashed`
//! (`apps/desktop/src/main/telemetry/crash-marker.ts`).

use std::fs;
use std::path::PathBuf;

use serde_json::{Map, Value};

use super::time::{iso, now_ms, parse_iso};

pub const FILE_NAME: &str = "session-marker.json";
/// How often the shell calls [`CrashMarker::refresh`].
pub const ALIVE_INTERVAL_MS: u64 = 60_000;

/// How the previous session terminated, carried as the `crash_kind` dimension on `app_crashed`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CrashKind {
    ConfirmedDump,
    UncleanShutdown,
    ShutdownTimeout,
    ShutdownCleanupFailed,
}

impl CrashKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::ConfirmedDump => "confirmed_dump",
            Self::UncleanShutdown => "unclean_shutdown",
            Self::ShutdownTimeout => "shutdown_timeout",
            Self::ShutdownCleanupFailed => "shutdown_cleanup_failed",
        }
    }
}

/// What the next launch learned from a leftover marker or confirmed crash dump.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CrashReport {
    pub error_code: String,
    pub message: String,
    pub duration_ms: Option<u64>,
    pub prior_app_version: Option<String>,
    pub crash_kind: CrashKind,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ShutdownFailure {
    Timeout,
    CleanupError,
}

impl ShutdownFailure {
    fn wire(self) -> &'static str {
        match self {
            Self::Timeout => "timeout",
            Self::CleanupError => "cleanup_error",
        }
    }
}

pub struct CrashMarker {
    path: PathBuf,
    session_id: String,
    app_version: String,
    started_at: String,
    installed: bool,
    failure_logged: bool,
}

/// `^[a-z][a-z0-9-]{0,39}$`
fn is_step_token(value: &str) -> bool {
    let b = value.as_bytes();
    (1..=40).contains(&b.len())
        && b[0].is_ascii_lowercase()
        && b.iter()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-')
}

/// `^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$`: what may appear in a shipped message.
fn is_field_token(value: &str) -> bool {
    let b = value.as_bytes();
    (1..=40).contains(&b.len())
        && b[0].is_ascii_alphanumeric()
        && b.iter()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'-'))
}

fn field(value: Option<&str>, fallback: &str) -> String {
    value
        .filter(|v| is_field_token(v))
        .unwrap_or(fallback)
        .to_owned()
}

impl CrashMarker {
    pub fn new(data_dir: &std::path::Path, session_id: &str, app_version: &str) -> Self {
        Self {
            path: data_dir.join(FILE_NAME),
            session_id: session_id.to_owned(),
            app_version: app_version.to_owned(),
            started_at: iso(now_ms()),
            installed: false,
            failure_logged: false,
        }
    }

    fn read(&self) -> Option<Map<String, Value>> {
        match serde_json::from_str(&fs::read_to_string(&self.path).ok()?) {
            Ok(Value::Object(map)) => Some(map),
            _ => None,
        }
    }

    /// The report for a marker left by the previous session, `None` when it quit cleanly. Call
    /// once per launch, before [`CrashMarker::install`].
    pub fn detect(&self) -> Option<CrashReport> {
        self.detect_with_dump(false)
    }

    /// Alias for [`CrashMarker::detect`].
    pub fn check_previous_crash(&self) -> Option<CrashReport> {
        self.detect_with_dump(false)
    }

    /// Alias for [`CrashMarker::detect_with_dump`].
    pub fn check_previous_crash_with_dump(&self, confirmed_dump: bool) -> Option<CrashReport> {
        self.detect_with_dump(confirmed_dump)
    }

    /// Detects a previous-session crash, combining the leftover `session-marker.json` with
    /// whether a new minidump was confirmed on disk (`confirmed_dump`).
    pub fn detect_with_dump(&self, confirmed_dump: bool) -> Option<CrashReport> {
        let Ok(raw) = fs::read_to_string(&self.path) else {
            return confirmed_dump.then(|| CrashReport {
                error_code: "CONFIRMED_CRASH_DUMP".to_owned(),
                message: "Confirmed crash dump [marker=missing] [dump=present]".to_owned(),
                duration_ms: None,
                prior_app_version: None,
                crash_kind: CrashKind::ConfirmedDump,
            });
        };
        let marker = match serde_json::from_str::<Value>(&raw) {
            Ok(Value::Object(map)) => Some(map),
            _ => None,
        };
        let text = |key: &str| {
            marker
                .as_ref()
                .and_then(|m| m.get(key))
                .and_then(Value::as_str)
        };
        let duration_ms = match (
            text("startedAt").and_then(parse_iso),
            text("lastAliveAt").and_then(parse_iso),
        ) {
            (Some(start), Some(alive)) => Some(alive.saturating_sub(start)),
            _ => None,
        };
        let step = text("shutdownStep");
        let (crash_kind, error_code) = match text("shutdownFailure") {
            Some("timeout") => (
                CrashKind::ShutdownTimeout,
                match step.filter(|s| is_step_token(s)) {
                    Some(step) => {
                        format!("SHUTDOWN_TIMEOUT_{}", step.replace('-', "_").to_uppercase())
                    }
                    None => "SHUTDOWN_TIMEOUT".to_owned(),
                },
            ),
            Some("cleanup_error") => (
                CrashKind::ShutdownCleanupFailed,
                "SHUTDOWN_CLEANUP_FAILED".to_owned(),
            ),
            _ if confirmed_dump => (CrashKind::ConfirmedDump, "CONFIRMED_CRASH_DUMP".to_owned()),
            _ => (CrashKind::UncleanShutdown, "UNCLEAN_SHUTDOWN".to_owned()),
        };
        let version = text("appVersion");
        let mut parts = vec![
            format!(
                "Unclean shutdown [failure={}]",
                field(text("shutdownFailure"), "none")
            ),
            format!("[step={}]", field(step, "unknown")),
            format!("[prior_version={}]", field(version, "unknown")),
            format!(
                "[uptime_ms={}]",
                duration_ms.map_or("unknown".to_owned(), |d| d.to_string())
            ),
            format!(
                "[marker={}]",
                if marker.is_some() {
                    "parsed"
                } else {
                    "unreadable"
                }
            ),
        ];
        if confirmed_dump {
            parts.push("[dump=present]".to_owned());
        }
        let message: String = parts.join(" ").chars().take(512).collect();
        Some(CrashReport {
            error_code,
            message,
            duration_ms,
            prior_app_version: version.map(str::to_owned),
            crash_kind,
        })
    }

    fn write(&self, mut marker: Map<String, Value>) -> std::io::Result<()> {
        marker.insert("lastAliveAt".into(), Value::String(iso(now_ms())));
        fs::write(&self.path, Value::Object(marker).to_string())
    }

    fn fresh(&self) -> Map<String, Value> {
        Map::from_iter([
            (
                "sessionId".to_owned(),
                Value::String(self.session_id.clone()),
            ),
            (
                "startedAt".to_owned(),
                Value::String(self.started_at.clone()),
            ),
            (
                "appVersion".to_owned(),
                Value::String(self.app_version.clone()),
            ),
        ])
    }

    /// Writes this session's marker. Never fails the launch: a read-only disk only loses detection.
    pub fn install(&mut self) {
        match self.write(self.fresh()) {
            Ok(()) => self.installed = true,
            Err(error) => tracing::warn!(
                scope = "CrashMarker",
                "failed to write crash marker; unclean shutdowns will go undetected: {error}"
            ),
        }
    }

    /// A write after install. Warns once per run of failures, so a marker that stops updating
    /// (disk full, an antivirus lock) explains the stale uptime or step the next launch reports.
    fn update(&mut self, marker: Map<String, Value>) {
        match self.write(marker) {
            Ok(()) => self.failure_logged = false,
            Err(error) if !self.failure_logged => {
                self.failure_logged = true;
                tracing::warn!(
                    scope = "CrashMarker",
                    "failed to update crash marker; a crash report would carry stale uptime and step: {error}"
                );
            }
            Err(_) => {}
        }
    }

    /// The alive tick. Keeps a shutdown stamp already on disk.
    pub fn refresh(&mut self) {
        if !self.installed {
            return;
        }
        let marker = self.read().unwrap_or_else(|| self.fresh());
        self.update(marker);
    }

    fn stamp(&mut self, update: impl FnOnce(&mut Map<String, Value>)) {
        if !self.installed {
            return;
        }
        let Some(mut marker) = self.read() else {
            return;
        };
        update(&mut marker);
        self.update(marker);
    }

    /// Records the shutdown step that is starting, before it runs.
    pub fn mark_shutdown_step(&mut self, step: &str) {
        self.stamp(|m| {
            m.insert("shutdownStep".into(), Value::String(step.to_owned()));
        });
    }

    pub fn mark_shutdown_failure(&mut self, reason: ShutdownFailure, step: Option<&str>) {
        self.stamp(|m| {
            m.insert(
                "shutdownFailure".into(),
                Value::String(reason.wire().to_owned()),
            );
            if let Some(step) = step {
                m.insert("shutdownStep".into(), Value::String(step.to_owned()));
            }
        });
    }

    /// Removes the marker on a clean quit. Only the process that wrote it may.
    pub fn clear(&mut self) {
        if !self.installed {
            return;
        }
        self.installed = false;
        if let Err(error) = fs::remove_file(&self.path) {
            tracing::warn!(
                scope = "CrashMarker",
                "failed to clear crash marker; next launch may report a false crash: {error}"
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_clean_quit_leaves_nothing_to_report() {
        let dir = tempfile::tempdir().expect("tmp");
        let mut marker = CrashMarker::new(dir.path(), "s1", "1.2.3");
        assert_eq!(marker.detect(), None);
        marker.install();
        marker.clear();
        assert_eq!(CrashMarker::new(dir.path(), "s2", "1.2.3").detect(), None);
    }

    #[test]
    fn a_leftover_marker_reports_the_crash_with_the_prior_version() {
        let dir = tempfile::tempdir().expect("tmp");
        let mut dead = CrashMarker::new(dir.path(), "s1", "1.2.3");
        dead.install();
        drop(dead);
        let report = CrashMarker::new(dir.path(), "s2", "1.2.4")
            .detect()
            .expect("report");
        assert_eq!(report.error_code, "UNCLEAN_SHUTDOWN");
        assert_eq!(report.crash_kind, CrashKind::UncleanShutdown);
        assert_eq!(report.prior_app_version.as_deref(), Some("1.2.3"));
        assert!(
            report.message.contains("[prior_version=1.2.3]")
                && report.message.contains("[marker=parsed]")
        );
    }

    #[test]
    fn confirmed_dump_classifies_crash_kind_with_or_without_marker() {
        let dir = tempfile::tempdir().expect("tmp");
        let without_marker = CrashMarker::new(dir.path(), "s2", "1.2.4")
            .check_previous_crash_with_dump(true)
            .expect("dump without marker");
        assert_eq!(without_marker.crash_kind, CrashKind::ConfirmedDump);
        assert_eq!(without_marker.error_code, "CONFIRMED_CRASH_DUMP");

        let mut dead = CrashMarker::new(dir.path(), "s1", "1.2.3");
        dead.install();
        let with_marker = CrashMarker::new(dir.path(), "s2", "1.2.4")
            .check_previous_crash_with_dump(true)
            .expect("dump with marker");
        assert_eq!(with_marker.crash_kind, CrashKind::ConfirmedDump);
        assert_eq!(with_marker.error_code, "CONFIRMED_CRASH_DUMP");
        assert_eq!(with_marker.prior_app_version.as_deref(), Some("1.2.3"));
        assert!(with_marker.message.contains("[dump=present]"));

        dead.mark_shutdown_failure(ShutdownFailure::CleanupError, Some("close-db"));
        let cleanup = CrashMarker::new(dir.path(), "s2", "1.2.4")
            .check_previous_crash_with_dump(false)
            .expect("cleanup failure");
        assert_eq!(cleanup.crash_kind, CrashKind::ShutdownCleanupFailed);
    }

    #[test]
    fn a_shutdown_stamp_names_the_step_and_survives_the_alive_tick() {
        let dir = tempfile::tempdir().expect("tmp");
        let mut dead = CrashMarker::new(dir.path(), "s1", "1.0.0");
        dead.install();
        dead.mark_shutdown_step("flush-sync");
        dead.mark_shutdown_failure(ShutdownFailure::Timeout, None);
        dead.refresh();
        let report = CrashMarker::new(dir.path(), "s2", "1.0.0")
            .detect()
            .expect("report");
        assert_eq!(report.error_code, "SHUTDOWN_TIMEOUT_FLUSH_SYNC");
        assert!(
            report
                .message
                .contains("[failure=timeout] [step=flush-sync]")
        );
    }

    #[test]
    fn a_hand_edited_marker_cannot_put_free_text_in_a_message() {
        let dir = tempfile::tempdir().expect("tmp");
        fs::write(
            dir.path().join(FILE_NAME),
            r#"{"shutdownFailure":"timeout","shutdownStep":"/Users/kaan/x","appVersion":"a b@c"}"#,
        )
        .expect("edit");
        let report = CrashMarker::new(dir.path(), "s", "1")
            .detect()
            .expect("report");
        assert_eq!(report.error_code, "SHUTDOWN_TIMEOUT");
        assert!(
            report
                .message
                .contains("[step=unknown] [prior_version=unknown]")
        );
        fs::write(dir.path().join(FILE_NAME), "not json").expect("tear");
        let torn = CrashMarker::new(dir.path(), "s", "1")
            .detect()
            .expect("still a crash");
        assert!(torn.message.contains("[marker=unreadable]"));
    }

    struct Capture(std::sync::Arc<std::sync::Mutex<Vec<u8>>>);

    impl std::io::Write for Capture {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.lock().expect("capture").extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    fn warnings(f: impl FnOnce()) -> usize {
        let written = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let subscriber = tracing_subscriber::fmt()
            .with_writer(std::sync::Mutex::new(Capture(written.clone())))
            .with_ansi(false)
            .finish();
        tracing::subscriber::with_default(subscriber, f);
        let log = String::from_utf8(written.lock().expect("capture").clone()).expect("utf8");
        log.matches("failed to update crash marker").count()
    }

    #[test]
    fn failed_tick_write_is_logged_once() {
        let dir = tempfile::tempdir().expect("tmp");
        let path = dir.path().join(FILE_NAME);
        let mut marker = CrashMarker::new(dir.path(), "s1", "1");
        marker.install();
        fs::remove_file(&path).expect("rm");
        fs::create_dir(&path).expect("block the marker path");
        assert_eq!(
            warnings(|| {
                marker.refresh();
                marker.refresh();
            }),
            1
        );
        fs::remove_dir(&path).expect("unblock");
        assert_eq!(warnings(|| marker.refresh()), 0);
        fs::remove_file(&path).expect("rm");
        fs::create_dir(&path).expect("block again");
        assert_eq!(
            warnings(|| marker.refresh()),
            1,
            "a success resets the latch"
        );
    }

    #[test]
    fn failed_shutdown_stamp_write_is_logged() {
        let dir = tempfile::tempdir().expect("tmp");
        let path = dir.path().join(FILE_NAME);
        let mut marker = CrashMarker::new(dir.path(), "s1", "1");
        marker.install();
        let mut perms = fs::metadata(&path).expect("meta").permissions();
        perms.set_readonly(true);
        fs::set_permissions(&path, perms.clone()).expect("read-only");
        let logged = warnings(|| {
            marker.mark_shutdown_step("flush-sync");
            marker.mark_shutdown_failure(ShutdownFailure::Timeout, None);
        });
        #[allow(clippy::permissions_set_readonly_false)]
        perms.set_readonly(false);
        fs::set_permissions(&path, perms).expect("writable");
        assert_eq!(logged, 1);
    }

    #[test]
    fn only_the_installing_process_removes_the_marker() {
        let dir = tempfile::tempdir().expect("tmp");
        let mut first = CrashMarker::new(dir.path(), "s1", "1");
        first.install();
        CrashMarker::new(dir.path(), "s2", "1").clear();
        assert!(dir.path().join(FILE_NAME).exists());
    }
}

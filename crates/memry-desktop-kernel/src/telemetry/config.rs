//! `telemetry.json` in the profile directory: install id, opt-out flags, last run version and
//! the diagnostics salt. Same keys and semantics as `apps/desktop/src/main/telemetry/config.ts`;
//! keys this build does not know survive every write.

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{Map, Value};

pub const FILE_NAME: &str = "telemetry.json";

pub struct TelemetryConfig {
    path: PathBuf,
}

enum ReadOutcome {
    Missing,
    Loaded(Map<String, Value>),
    CorruptOrUnreadable,
}

impl TelemetryConfig {
    pub fn new(data_dir: &Path) -> Self {
        Self {
            path: data_dir.join(FILE_NAME),
        }
    }

    fn read_outcome(&self) -> ReadOutcome {
        let raw = match fs::read_to_string(&self.path) {
            Ok(raw) => raw,
            Err(error) if error.kind() == ErrorKind::NotFound => return ReadOutcome::Missing,
            Err(error) => {
                tracing::warn!(
                    scope = "TelemetryConfig",
                    "telemetry config unreadable; failing closed: {error}"
                );
                return ReadOutcome::CorruptOrUnreadable;
            }
        };
        match serde_json::from_str::<Value>(&raw) {
            Ok(Value::Object(map)) => ReadOutcome::Loaded(map),
            _ => {
                tracing::warn!(
                    scope = "TelemetryConfig",
                    "telemetry config corrupt; failing closed"
                );
                ReadOutcome::CorruptOrUnreadable
            }
        }
    }

    /// Everything on disk, or an empty map when the file is missing or unreadable.
    pub fn read(&self) -> Map<String, Value> {
        match self.read_outcome() {
            ReadOutcome::Loaded(map) => map,
            ReadOutcome::Missing | ReadOutcome::CorruptOrUnreadable => Map::new(),
        }
    }

    /// The base a write merges over. A missing file is empty. A file that cannot be read is
    /// `None`, so the write is skipped and the opt-out, install id and salt survive. A file that
    /// is not a JSON object is copied aside to `telemetry.json.bad-<ms>` first, so its bytes survive.
    fn read_for_write(&self) -> Option<Map<String, Value>> {
        let raw = match fs::read(&self.path) {
            Ok(raw) => raw,
            Err(error) if error.kind() == ErrorKind::NotFound => return Some(Map::new()),
            Err(error) => {
                tracing::error!(
                    scope = "TelemetryConfig",
                    path = %self.path.display(),
                    "telemetry config unreadable; not writing: {error}"
                );
                return None;
            }
        };
        if let Ok(Value::Object(map)) = serde_json::from_slice::<Value>(&raw) {
            return Some(map);
        }
        let millis = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |elapsed| elapsed.as_millis());
        let bad = PathBuf::from(format!("{}.bad-{millis}", self.path.display()));
        if let Err(error) = fs::write(&bad, raw) {
            tracing::error!(
                scope = "TelemetryConfig",
                path = %self.path.display(),
                "telemetry config backup failed; not writing: {error}"
            );
            return None;
        }
        tracing::warn!(
            scope = "TelemetryConfig",
            "telemetry config is damaged; backed up and disabled automatic reporting"
        );
        // Keep the corrupt file in place until the atomic replacement succeeds.
        Some(Map::from_iter([
            ("enabled".into(), Value::Bool(false)),
            ("autoSendDiagnostics".into(), Value::Bool(false)),
        ]))
    }

    /// Merges `updates` over what is on disk (read, merge, write to a sibling, rename).
    pub fn merge(&self, updates: Map<String, Value>) {
        let Some(mut next) = self.read_for_write() else {
            return;
        };
        next.extend(updates);
        let write = || -> std::io::Result<()> {
            if let Some(parent) = self.path.parent() {
                fs::create_dir_all(parent)?;
            }
            let temp = self.path.with_extension("json.tmp");
            fs::write(
                &temp,
                serde_json::to_string_pretty(&Value::Object(next.clone()))?,
            )?;
            fs::rename(&temp, &self.path)
        };
        if let Err(error) = write() {
            tracing::error!(
                scope = "TelemetryConfig",
                "failed to persist telemetry config: {error}"
            );
        }
    }

    fn set(&self, key: &str, value: Value) {
        self.merge(Map::from_iter([(key.to_owned(), value)]));
    }

    /// `None` when the file or key is absent so the caller can apply its channel default. A
    /// present file that is corrupt, unreadable, or holds a non-boolean fails closed (`Some(false)`)
    /// so an opted-out user is never silently opted back in.
    pub fn enabled(&self) -> Option<bool> {
        match self.read_outcome() {
            ReadOutcome::Missing => None,
            ReadOutcome::CorruptOrUnreadable => Some(false),
            ReadOutcome::Loaded(map) => match map.get("enabled") {
                None => None,
                Some(Value::Bool(enabled)) => Some(*enabled),
                Some(_) => {
                    tracing::warn!(
                        scope = "TelemetryConfig",
                        "telemetry enabled flag is not a boolean; failing closed"
                    );
                    Some(false)
                }
            },
        }
    }

    pub fn set_enabled(&self, enabled: bool) {
        self.set("enabled", Value::Bool(enabled));
    }

    /// Absent means on; an explicit `false`, a non-boolean value, or a corrupt/unreadable file
    /// fails closed (`false`).
    pub fn auto_send_diagnostics(&self) -> bool {
        match self.read_outcome() {
            ReadOutcome::Missing => true,
            ReadOutcome::CorruptOrUnreadable => false,
            ReadOutcome::Loaded(map) => match map.get("autoSendDiagnostics") {
                None => true,
                Some(Value::Bool(enabled)) => *enabled,
                Some(_) => {
                    tracing::warn!(
                        scope = "TelemetryConfig",
                        "autoSendDiagnostics flag is not a boolean; failing closed"
                    );
                    false
                }
            },
        }
    }

    pub fn set_auto_send_diagnostics(&self, enabled: bool) {
        self.set("autoSendDiagnostics", Value::Bool(enabled));
    }

    pub fn last_run_version(&self) -> Option<String> {
        self.read()
            .get("lastRunVersion")
            .and_then(Value::as_str)
            .map(str::to_owned)
    }

    pub fn set_last_run_version(&self, version: &str) {
        self.set("lastRunVersion", Value::String(version.to_owned()));
    }

    /// The install id, minted and stored on first use. An id that is not a UUID is replaced.
    pub fn install_id(&self) -> String {
        if let Some(id) = self.read().get("installId").and_then(Value::as_str)
            && uuid::Uuid::parse_str(id).is_ok()
        {
            return id.to_owned();
        }
        let id = uuid::Uuid::new_v4().to_string();
        self.set("installId", Value::String(id.clone()));
        id
    }

    /// The salt of the diagnostics hasher: 32 lowercase hex characters, minted on first use.
    pub fn diagnostics_salt(&self) -> String {
        if let Some(salt) = self.read().get("diagnosticsSalt").and_then(Value::as_str)
            && salt.len() == 32
            && salt
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return salt.to_owned();
        }
        let salt = uuid::Uuid::new_v4().simple().to_string();
        self.set("diagnosticsSalt", Value::String(salt.clone()));
        salt
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_without_auto_send_reports_it_on_and_unknown_keys_survive_a_write() {
        let dir = tempfile::tempdir().expect("tmp");
        fs::write(
            dir.path().join(FILE_NAME),
            r#"{"installId":"x","future":{"a":1}}"#,
        )
        .expect("seed");
        let config = TelemetryConfig::new(dir.path());
        assert!(config.auto_send_diagnostics());
        config.set_auto_send_diagnostics(false);
        assert!(!config.auto_send_diagnostics());
        config.set_enabled(true);
        let on_disk = config.read();
        assert_eq!(on_disk["future"], serde_json::json!({"a": 1}));
        assert_eq!(on_disk["enabled"], Value::Bool(true));
    }

    #[test]
    fn the_install_id_and_salt_are_minted_once_and_replaced_when_malformed() {
        let dir = tempfile::tempdir().expect("tmp");
        let config = TelemetryConfig::new(dir.path());
        let id = config.install_id();
        assert_eq!(config.install_id(), id);
        assert!(uuid::Uuid::parse_str(&id).is_ok());
        let salt = config.diagnostics_salt();
        assert_eq!(salt.len(), 32);
        assert_eq!(config.diagnostics_salt(), salt);
        fs::write(
            dir.path().join(FILE_NAME),
            r#"{"installId":"not-a-uuid","diagnosticsSalt":"XYZ"}"#,
        )
        .expect("bad");
        assert_ne!(config.install_id(), "not-a-uuid");
        assert_eq!(config.diagnostics_salt().len(), 32);
    }

    #[test]
    fn a_damaged_file_reads_as_empty_and_fails_closed() {
        let dir = tempfile::tempdir().expect("tmp");
        let config = TelemetryConfig::new(dir.path());
        assert_eq!(config.enabled(), None, "missing file uses caller default");
        assert!(config.auto_send_diagnostics());

        fs::write(dir.path().join(FILE_NAME), "{oops").expect("bad");
        assert!(config.read().is_empty());
        assert_eq!(config.enabled(), Some(false));
        assert!(!config.auto_send_diagnostics());

        let id = config.install_id();
        config.diagnostics_salt();
        config.set_last_run_version("1.0.0");
        let restart = TelemetryConfig::new(dir.path());
        assert_eq!(restart.install_id(), id);
        assert_eq!(restart.enabled(), Some(false));
        assert!(!restart.auto_send_diagnostics());
        restart.set_enabled(true);
        assert_eq!(restart.enabled(), Some(true));
        assert!(!restart.auto_send_diagnostics());

        fs::write(dir.path().join(FILE_NAME), "[]").expect("non-object");
        assert_eq!(config.enabled(), Some(false));
        assert!(!config.auto_send_diagnostics());

        fs::write(
            dir.path().join(FILE_NAME),
            r#"{"enabled":"yes","autoSendDiagnostics":1}"#,
        )
        .expect("wrong types");
        assert_eq!(config.enabled(), Some(false));
        assert!(!config.auto_send_diagnostics());
    }

    #[cfg(unix)]
    #[test]
    fn an_unreadable_file_fails_closed() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().expect("tmp");
        let path = dir.path().join(FILE_NAME);
        fs::write(&path, r#"{"enabled":false}"#).expect("seed");
        fs::set_permissions(&path, fs::Permissions::from_mode(0o000)).expect("chmod");
        let config = TelemetryConfig::new(dir.path());
        let enabled = config.enabled();
        let auto_send = config.auto_send_diagnostics();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).expect("chmod back");
        assert_eq!(enabled, Some(false));
        assert!(!auto_send);
    }

    #[cfg(unix)]
    #[test]
    fn a_write_over_an_unreadable_file_leaves_its_bytes_untouched() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().expect("tmp");
        let path = dir.path().join(FILE_NAME);
        let original = r#"{"enabled":false,"installId":"x"}"#;
        fs::write(&path, original).expect("seed");
        fs::set_permissions(&path, fs::Permissions::from_mode(0o000)).expect("chmod");
        TelemetryConfig::new(dir.path()).set_auto_send_diagnostics(false);
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).expect("chmod back");
        assert_eq!(fs::read_to_string(&path).expect("read"), original);
    }

    #[test]
    fn a_write_over_torn_json_keeps_the_original_bytes_aside() {
        let dir = tempfile::tempdir().expect("tmp");
        let torn = r#"{"enabled":false,"installId":"x""#;
        fs::write(dir.path().join(FILE_NAME), torn).expect("seed");
        let config = TelemetryConfig::new(dir.path());
        config.set_auto_send_diagnostics(false);
        assert!(!config.auto_send_diagnostics());
        let aside: Vec<String> = fs::read_dir(dir.path())
            .expect("list")
            .map(|entry| {
                entry
                    .expect("entry")
                    .file_name()
                    .into_string()
                    .expect("utf8")
            })
            .filter(|name| name.starts_with("telemetry.json.bad-"))
            .collect();
        assert_eq!(aside.len(), 1, "{aside:?}");
        assert_eq!(
            fs::read_to_string(dir.path().join(&aside[0])).expect("read aside"),
            torn
        );
    }
}

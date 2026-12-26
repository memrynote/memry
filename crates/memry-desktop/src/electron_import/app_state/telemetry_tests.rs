//! Regression tests for Electron telemetry fail-closed carry and `lastRunVersion` upgrade
//! detection.

use std::fs;

use serde_json::{Value, json};
use tempfile::TempDir;

use super::{AppStateInput, import_app_state};
use crate::electron_import::profile::locate_profile;
use crate::electron_import::progress::{ProgressSink, ProgressUpdate};
use crate::electron_import::{HostOs, ProfileEnv, Scratch};
use crate::registry::AppConfig;
use crate::telemetry::config::FILE_NAME as TELEMETRY_FILE;
use crate::telemetry::lifecycle::{LaunchKind, app_started, launch_kind, version_check};
use crate::telemetry::service::{Context, Sender, Service};

struct NoProgress;

impl ProgressSink for NoProgress {
    fn update(&self, _: ProgressUpdate) {}
}

fn run_import(
    electron_telemetry: &str,
) -> (TempDir, crate::electron_import::report::AppStateReport) {
    let profile_dir = TempDir::new().expect("profile");
    fs::write(profile_dir.path().join(TELEMETRY_FILE), electron_telemetry).expect("seed");
    let scratch_dir = TempDir::new().expect("scratch");
    let tauri_dir = TempDir::new().expect("tauri");
    let profile = locate_profile(&ProfileEnv {
        app_data: profile_dir.path().to_path_buf(),
        override_dir: Some(profile_dir.path().to_path_buf()),
        host: HostOs::current(),
    })
    .expect("locate")
    .expect("profile");
    let scratch = Scratch::new(scratch_dir.path().to_path_buf()).expect("scratch");
    let config = AppConfig::load(tauri_dir.path().join("memry-config.json"));
    let report = import_app_state(&AppStateInput {
        profile: &profile,
        scratch: &scratch,
        tauri_data_dir: tauri_dir.path(),
        config: &config,
        progress: &NoProgress,
    })
    .expect("import");
    (tauri_dir, report)
}

#[test]
fn corrupt_electron_telemetry_json_fails_closed_and_opts_out_tauri() {
    for corrupt in ["{not valid json", "[]", r#"{"enabled":"yes"}"#] {
        let (tauri_dir, report) = run_import(corrupt);
        let written: Value = serde_json::from_str(
            &fs::read_to_string(tauri_dir.path().join(TELEMETRY_FILE)).expect("written"),
        )
        .expect("json");
        assert_eq!(written["enabled"], json!(false), "input={corrupt}");
        assert!(report.telemetry.opt_outs_carried >= 1, "input={corrupt}");
    }
}

#[test]
fn carried_last_run_version_drives_upgrade_launch_kind_and_update_installed() {
    let (tauri_dir, report) = run_import(
        r#"{"installId":"550e8400-e29b-41d4-a716-446655440000","enabled":true,"lastRunVersion":"2026.1015.1"}"#,
    );
    assert!(report.telemetry.last_run_version_carried);
    let context = Context {
        install_id: "550e8400-e29b-41d4-a716-446655440000".into(),
        session_id: "550e8400-e29b-41d4-a716-446655440001".into(),
        app_version: "2026.1101.1".into(),
        build_channel: "production".into(),
        platform: "darwin".into(),
        arch: "arm64".into(),
        locale: "en".into(),
        timezone_offset_minutes: 0,
    };
    let service = Service::start(
        tauri_dir.path(),
        context,
        Sender::new(
            "http://127.0.0.1:1/telemetry/batch",
            crate::seams::transport::NativeTransport::loopback(),
        ),
        true,
    );
    assert_eq!(launch_kind(&service, "2026.1101.1"), LaunchKind::Upgrade);
    app_started(&service);
    version_check(&service, "2026.1101.1");
    let queued = service.queued();
    assert_eq!(queued.len(), 2, "{queued:?}");
    assert_eq!(queued[0].name, "app_started");
    assert_eq!(
        queued[0].dimensions.as_ref().expect("d")["launch_kind"],
        "upgrade"
    );
    assert_eq!(queued[1].name, "app_update_installed");
    let dims = queued[1].dimensions.as_ref().expect("d");
    assert_eq!(dims["from_version"], "2026.1015.1");
    assert_eq!(dims["prior_app_version"], "2026.1015.1");
}

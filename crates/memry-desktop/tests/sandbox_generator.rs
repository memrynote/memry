//! The sandbox generator (`memry_desktop::sandbox::SandboxGenerator`, Electron
//! `ensureSandboxVault` / `prepareSandboxVault`) through a real session: it generates
//! `<userData>/Sandbox` from the committed template once per app version, regenerates on reset,
//! refuses while the sandbox is open, and never replaces a folder that is not a sandbox. The
//! session keeps the sandbox out of the vault list and out of "last vault".

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use memry_desktop::registry::{AppConfig, CONFIG_FILE, VaultRegistry};
use memry_desktop::sandbox::marker;
use memry_desktop::sandbox::{SandboxError, SandboxGenerator};
use memry_desktop::session::Session;

use crate::device_key;

fn crate_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn generator(user_data: &Path, version: &str) -> SandboxGenerator {
    SandboxGenerator::new(
        user_data.to_owned(),
        version.to_owned(),
        crate_dir().join("resources/sandbox"),
        crate_dir().join("../../apps/cli/src/sandbox/assets"),
        device_key::with_device_key(),
    )
}

fn session(user_data: &Path) -> Session {
    let config = AppConfig::load(user_data.join(CONFIG_FILE));
    Session::new(VaultRegistry::new(Arc::new(config)))
}

/// A file only a regeneration removes.
fn probe(sandbox: &Path) -> PathBuf {
    let probe = sandbox.join("probe.md");
    fs::write(&probe, "# probe\n").unwrap();
    probe
}

#[test]
fn prepare_generates_once_per_app_version_and_reset_regenerates() {
    let dir = tempfile::tempdir().unwrap();
    let session = session(dir.path());
    let path = generator(dir.path(), "1.0.0")
        .prepare(&session, false)
        .unwrap();
    assert_eq!(path, dir.path().join("Sandbox"));
    assert!(path.join(".memry/core/data.db").is_file());
    assert_eq!(
        fs::read_to_string(marker::marker_path(dir.path())).unwrap(),
        r#"{"appVersion":"1.0.0"}"#
    );

    let kept = probe(&path);
    generator(dir.path(), "1.0.0")
        .prepare(&session, false)
        .unwrap();
    assert!(kept.is_file(), "a current sandbox is left alone");

    generator(dir.path(), "1.1.0")
        .prepare(&session, false)
        .unwrap();
    assert!(!kept.exists(), "another app version regenerates");
    assert_eq!(
        marker::generated_version(dir.path()).as_deref(),
        Some("1.1.0")
    );

    let kept = probe(&path);
    generator(dir.path(), "1.1.0")
        .prepare(&session, true)
        .unwrap();
    assert!(!kept.exists(), "reset regenerates");
}

#[test]
fn the_open_sandbox_is_never_listed_and_refuses_a_reset() {
    let dir = tempfile::tempdir().unwrap();
    let session = session(dir.path());
    let sandbox = generator(dir.path(), "1.0.0");
    let path = sandbox.prepare(&session, false).unwrap();
    let opened = session.switch(&path).unwrap();
    assert!(opened.stored.is_none());
    assert_eq!(session.registry().current(), None);
    assert!(session.registry().stored().is_empty());

    let kept = probe(&path);
    assert_eq!(sandbox.prepare(&session, false).unwrap(), path);
    for refused in [
        sandbox.prepare(&session, true),
        generator(dir.path(), "1.1.0").prepare(&session, false),
    ] {
        assert!(
            matches!(refused, Err(SandboxError::SandboxOpen)),
            "{refused:?}"
        );
    }
    assert!(kept.is_file(), "the open sandbox is left as it was");

    drop(opened);
    session.close();
    sandbox.prepare(&session, true).unwrap();
    assert!(!kept.exists());
}

#[test]
fn a_folder_at_the_sandbox_path_that_is_not_a_sandbox_is_never_replaced() {
    let dir = tempfile::tempdir().unwrap();
    let mine = dir.path().join("Sandbox/Mine.md");
    fs::create_dir_all(mine.parent().unwrap()).unwrap();
    fs::write(&mine, "# mine\n").unwrap();
    let refused = generator(dir.path(), "1.0.0").prepare(&session(dir.path()), true);
    assert!(
        matches!(refused, Err(SandboxError::TargetNotEmpty(_))),
        "{refused:?}"
    );
    assert_eq!(fs::read_to_string(&mine).unwrap(), "# mine\n");
    assert_eq!(marker::generated_version(dir.path()), None);
}

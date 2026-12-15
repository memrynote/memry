//! The `memrynote` terminal command runs the app binary with `--cli` (#7590): installed as a user
//! installs it, the shim prints the version and the usage and exits, and the app data folder stays
//! untouched, so no window, lock, log or profile of the GUI started. The app data and Electron
//! profile folders are temp dirs; no real PATH directory is used.

use std::path::Path;
use std::process::{Command, Output};

use memry_desktop::e2e::E2E_VAR;
use memry_desktop::electron_import::profile::PROFILE_DIR_VAR;
use memry_desktop::paths::DATA_DIR_VAR;
use memrynote_cli::shim::{self, Launcher, Platform, ShimOptions};

/// Runs the installed shim as a terminal does: `cmd.exe` runs the `.cmd` file on Windows.
fn run_shim(shim: &Path, root: &Path, args: &[&str]) -> Output {
    let mut command = if cfg!(windows) {
        let mut cmd = Command::new(std::env::var_os("ComSpec").unwrap_or("cmd.exe".into()));
        cmd.args(["/d", "/c"]).arg(shim);
        cmd
    } else {
        Command::new(shim)
    };
    command
        .args(args)
        .env(DATA_DIR_VAR, root.join("appdata"))
        .env(PROFILE_DIR_VAR, root.join("electron"))
        .env_remove(E2E_VAR)
        .output()
        .expect("run the memrynote shim")
}

fn stdout(output: &Output) -> String {
    assert!(
        output.status.success(),
        "exit {:?}, stderr {}",
        output.status,
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout.clone()).expect("UTF-8 output")
}

#[test]
fn the_installed_memrynote_command_prints_its_version_and_usage_without_the_gui() {
    let root = tempfile::tempdir().expect("tempdir");
    let bin = root.path().join("bin");
    let app = std::path::PathBuf::from(env!("CARGO_BIN_EXE_memry-tauri"));
    #[cfg(windows)]
    let app = {
        let copy = root.path().join("Ö %TEMP% ! test.exe");
        std::fs::copy(app, &copy).unwrap();
        copy
    };
    let options = ShimOptions {
        platform: Platform::current(),
        launcher: Launcher(app),
        path_env: String::new(),
        bin_dirs: vec![bin.clone()],
    };
    let status = shim::install(&options).expect("install the shim");
    let conf: serde_json::Value =
        serde_json::from_str(include_str!("../tauri.conf.json")).expect("tauri.conf.json");

    let version = stdout(&run_shim(&status.shim_path, root.path(), &["--version"]));
    let help = stdout(&run_shim(&status.shim_path, root.path(), &["--help"]));

    assert_eq!(
        version.trim_end(),
        format!("memrynote {}", conf["version"].as_str().expect("version"))
    );
    assert!(
        help.starts_with("Usage: memrynote [--vault <path>] <vault|notes|"),
        "{help}"
    );
    assert!(
        !root.path().join("appdata").exists(),
        "the GUI's boot wrote its app data folder"
    );

    // 09f5db185 shipped a direct sidecar launch, not Electron's --cli template.
    let old = if cfg!(windows) {
        "@echo off\r\n@rem Memry terminal command shim\r\n\"C:\\Old\\memrynote-cli.exe\" %*\r\n"
    } else {
        "#!/bin/sh\n# Memry terminal command shim\nexec \"/old/memrynote-cli\" \"$@\"\n"
    };
    std::fs::write(&status.shim_path, old).unwrap();
    assert!(!shim::status(&options).unwrap().installed);
    assert!(shim::refresh(&options).is_empty());
    let failed = run_shim(
        &status.shim_path,
        root.path(),
        &["vault", "use", "Missing Vault"],
    );
    assert_eq!(failed.status.code(), Some(1));
    assert!(failed.stdout.is_empty());
    assert_eq!(
        String::from_utf8(failed.stderr).unwrap().trim(),
        "Unknown vault: Missing Vault"
    );
}

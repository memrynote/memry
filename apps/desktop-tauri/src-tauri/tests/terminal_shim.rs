//! The terminal command shim refresh after a vault opens (#3552): a legacy Electron `--cli` shim
//! is rewritten to the sidecar template, and a file the app did not create, or a symlink, at a
//! candidate path is left as it is. Every path is in a temp dir; no real PATH directory is used.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use memry_desktop::registry::{AppConfig, VaultRegistry};
use memry_desktop::session::{OpenSource, Session};
use memry_tauri::shell::terminal_shim;
use memrynote_cli::shim::{self, Launcher, Platform, SHIM_MARKER, ShimOptions};

const WAIT: Duration = Duration::from_secs(30);

fn legacy_shim() -> String {
    format!(
        "#!/bin/sh\n# {SHIM_MARKER}\nexec \"/Applications/MemryNote.app/Contents/MacOS/MemryNote\" --cli \"$@\"\n"
    )
}

fn session(root: &Path) -> (Session, PathBuf) {
    let vault = root.join("vault");
    fs::create_dir_all(&vault).unwrap();
    fs::create_dir_all(root.join("app")).unwrap();
    let config = AppConfig::load(root.join("app/memry-config.json"));
    (Session::new(VaultRegistry::new(Arc::new(config))), vault)
}

/// Waits for the file at `path` to hold `expected`. The refresh visits the candidate
/// directories in order, so once the last one is rewritten the earlier ones were visited.
fn wait_for(path: &Path, expected: &str) {
    let deadline = Instant::now() + WAIT;
    while fs::read_to_string(path).ok().as_deref() != Some(expected) {
        assert!(
            Instant::now() < deadline,
            "{} was not refreshed",
            path.display()
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[cfg(unix)]
#[test]
fn opening_a_vault_refreshes_a_legacy_shim_and_leaves_foreign_files_and_symlinks() {
    use std::os::unix::fs::{PermissionsExt, symlink};

    use memrynote_cli::shim::ShimError;

    const FOREIGN: &str = "#!/bin/sh\necho mine\n";

    let root = tempfile::tempdir().unwrap();
    let foreign_dir = root.path().join("foreign");
    let link_dir = root.path().join("link");
    let legacy_dir = root.path().join("legacy");
    let outside = root.path().join("outside");
    for dir in [&foreign_dir, &link_dir, &legacy_dir, &outside] {
        fs::create_dir_all(dir).unwrap();
    }
    fs::write(foreign_dir.join("memrynote"), FOREIGN).unwrap();
    // A marker file outside the PATH directory, reached only through a symlink in it.
    fs::write(outside.join("memrynote"), legacy_shim()).unwrap();
    symlink(outside.join("memrynote"), link_dir.join("memrynote")).unwrap();
    fs::write(legacy_dir.join("memrynote"), legacy_shim()).unwrap();
    fs::set_permissions(
        legacy_dir.join("memrynote"),
        fs::Permissions::from_mode(0o644),
    )
    .unwrap();
    let options = ShimOptions {
        platform: Platform::Darwin,
        launcher: Launcher::Sidecar(
            root.path()
                .join("MemryNote.app/Contents/MacOS/memrynote-cli"),
        ),
        path_env: String::new(),
        bin_dirs: vec![foreign_dir.clone(), link_dir.clone(), legacy_dir.clone()],
    };
    let expected = shim::render(Platform::Darwin, &options.launcher);
    let (session, vault) = session(root.path());
    let provided = options.clone();
    terminal_shim::register(&session, move || Ok(provided.clone()));

    session.open(&vault, OpenSource::Select).unwrap();

    wait_for(&legacy_dir.join("memrynote"), &expected);
    let mode = fs::metadata(legacy_dir.join("memrynote"))
        .unwrap()
        .permissions()
        .mode();
    assert_eq!(mode & 0o777, 0o755, "Electron's shim mode");
    assert_eq!(
        fs::read_to_string(foreign_dir.join("memrynote")).unwrap(),
        FOREIGN
    );
    assert!(
        fs::symlink_metadata(link_dir.join("memrynote"))
            .unwrap()
            .file_type()
            .is_symlink()
    );
    assert_eq!(
        fs::read_to_string(outside.join("memrynote")).unwrap(),
        legacy_shim(),
        "the refresh never follows a symlink out of the PATH directory"
    );
    // The foreign file stays the user's; installing over it gives Electron's refusal.
    let foreign_only = ShimOptions {
        bin_dirs: vec![foreign_dir.clone()],
        ..options
    };
    match shim::install(&foreign_only) {
        Err(error @ ShimError::NotOwned(_)) => assert_eq!(
            error.to_string(),
            format!(
                "{} already exists and was not created by memrynote",
                foreign_dir.join("memrynote").display()
            )
        ),
        other => panic!("expected NotOwned, got {other:?}"),
    }
    session.close();
}

/// A vault opened again in the same launch does not refresh again (#3552: once per launch).
#[test]
fn the_refresh_runs_once_per_launch() {
    let root = tempfile::tempdir().unwrap();
    let bin = root.path().join("bin");
    fs::create_dir_all(&bin).unwrap();
    let options = ShimOptions {
        platform: Platform::current(),
        launcher: Launcher::Sidecar(root.path().join("app-bin/memrynote-cli")),
        path_env: String::new(),
        bin_dirs: vec![bin.clone()],
    };
    let shim_path = bin.join(if cfg!(windows) {
        "memrynote.cmd"
    } else {
        "memrynote"
    });
    fs::write(&shim_path, legacy_shim()).unwrap();
    let expected = shim::render(options.platform, &options.launcher);
    let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let (session, vault) = session(root.path());
    let (counted, provided) = (calls.clone(), options.clone());
    terminal_shim::register(&session, move || {
        counted.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        Ok(provided.clone())
    });

    session.open(&vault, OpenSource::Select).unwrap();
    wait_for(&shim_path, &expected);
    session.close();
    fs::write(&shim_path, legacy_shim()).unwrap();
    session.open(&vault, OpenSource::Select).unwrap();
    // An absence check: give the second open's background hook time to start before close
    // cancels it, so a refresh without the guard would have called `options` again.
    std::thread::sleep(Duration::from_millis(500));
    session.close();

    assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 1);
    assert_eq!(fs::read_to_string(&shim_path).unwrap(), legacy_shim());
}

/// Only an installed release copy refreshes; a dev, e2e, DMG or translocated copy never repoints
/// the user's shim at itself.
#[test]
fn only_an_installed_release_copy_may_refresh() {
    let installed = Path::new("/Applications/MemryNote.app/Contents/MacOS/MemryNote");
    assert!(terminal_shim::refresh_allowed(true, false, installed));
    assert!(
        !terminal_shim::refresh_allowed(false, false, installed),
        "debug build"
    );
    assert!(
        !terminal_shim::refresh_allowed(true, true, installed),
        "MEMRY_E2E set"
    );
    for exe in [
        "/Volumes/MemryNote/MemryNote.app/Contents/MacOS/MemryNote",
        "/private/var/folders/x/T/AppTranslocation/1A2B/d/MemryNote.app/Contents/MacOS/MemryNote",
    ] {
        assert!(
            !terminal_shim::refresh_allowed(true, false, Path::new(exe)),
            "{exe}"
        );
    }
    for exe in [
        "/home/me/.local/share/memry/memry",
        r"C:\Users\me\AppData\Local\MemryNote\MemryNote.exe",
    ] {
        assert!(
            terminal_shim::refresh_allowed(true, false, Path::new(exe)),
            "{exe}"
        );
    }
}

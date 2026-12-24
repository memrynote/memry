//! `vault update-config` checks `defaultNoteFolder` and `journalFolder` with `vault_folder`
//! (`vaultFolder`, `apps/cli/src/app-core/paths.ts:71-104`), through `run_cli` over real
//! folders: a link anywhere on the walked path is refused, a regular file on it ends the walk,
//! `.` and `/` name the vault root, and on Windows a trailing dot or space is refused. A refused
//! value leaves `config.json` as it was and creates nothing. The cases follow
//! `apps/cli/src/run-vault-escape.test.ts` (:187, :326, :673).

use std::path::PathBuf;

use memry_desktop::electron_import::profile::{HostOs, ProfileEnv};
use memrynote_cli::{CliDeps, CliIo, run_cli};
use serde_json::Value;

#[derive(Default)]
struct Captured {
    out: String,
    err: String,
}

impl CliIo for Captured {
    fn out(&mut self, line: &str) {
        self.out.push_str(line);
        self.out.push('\n');
    }
    fn err(&mut self, line: &str) {
        self.err.push_str(line);
        self.err.push('\n');
    }
}

const CONFIG: &[u8] = b"{}";

/// `appdata`, `profile`, `outside` and `vault/.memry/config.json` holding `{}`, as
/// `tests/context.rs` builds them.
struct Rig {
    dir: tempfile::TempDir,
    deps: CliDeps,
}

impl Rig {
    fn new() -> Self {
        let dir = tempfile::tempdir().expect("tempdir");
        for sub in ["appdata", "profile", "outside", "vault/.memry"] {
            std::fs::create_dir_all(dir.path().join(sub)).expect("mkdir");
        }
        std::fs::write(dir.path().join("vault/.memry/config.json"), CONFIG).expect("config");
        let deps = CliDeps {
            data_dir: Some(dir.path().join("appdata")),
            cwd: dir.path().to_path_buf(),
            home: None,
            electron_profile: Some(ProfileEnv {
                app_data: dir.path().join("none"),
                override_dir: Some(dir.path().join("profile")),
                host: HostOs::current(),
            }),
            version: String::new(),
        };
        Self { dir, deps }
    }

    fn path(&self, rel: &str) -> PathBuf {
        // One component at a time, so the path has the separators the CLI's own joins give.
        rel.split('/')
            .fold(self.dir.path().to_path_buf(), |dir, part| dir.join(part))
    }

    fn update_config(&self, updates: &str) -> (i32, String) {
        let vault = self.path("vault");
        let args: Vec<String> = [
            "--vault",
            vault.to_str().expect("utf-8"),
            "vault",
            "update-config",
            updates,
        ]
        .iter()
        .map(|arg| (*arg).to_owned())
        .collect();
        let mut io = Captured::default();
        let code = run_cli(&args, &mut io, &self.deps);
        (code, io.err)
    }

    fn config_bytes(&self) -> Vec<u8> {
        std::fs::read(self.path("vault/.memry/config.json")).expect("config")
    }

    fn config(&self) -> Value {
        serde_json::from_slice(&self.config_bytes()).expect("json")
    }

    fn outside(&self) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(self.path("outside"))
            .expect("outside")
            .map(|entry| {
                entry
                    .expect("entry")
                    .file_name()
                    .to_string_lossy()
                    .into_owned()
            })
            .collect();
        names.sort();
        names
    }
}

/// The refusal `vaultFolder` gives for a path through a link, naming the walked prefix.
#[cfg(unix)]
fn through_link(key: &str, walked: &str) -> String {
    format!(
        "Refusing to set {key}: \"{walked}\" is a link, and a path through a link can lead outside the vault.\n"
    )
}

/// A link whose target is missing is still a link (`lstat`), so it is refused and the target is
/// never created.
#[cfg(unix)]
#[test]
fn a_dangling_link_is_refused() {
    let rig = Rig::new();
    std::os::unix::fs::symlink(rig.path("outside/gone"), rig.path("vault/link")).expect("link");

    let (code, err) = rig.update_config(r#"{"journalFolder":"link/daily"}"#);

    assert_eq!(code, 1);
    assert_eq!(err, through_link("journalFolder", "link"));
    assert_eq!(rig.config_bytes(), CONFIG);
    assert!(rig.outside().is_empty(), "created {:?}", rig.outside());
}

/// The walk checks every segment, so a link under a plain folder is refused by its full prefix.
#[cfg(unix)]
#[test]
fn a_link_at_the_second_segment_is_refused() {
    let rig = Rig::new();
    std::fs::create_dir(rig.path("vault/notes")).expect("notes");
    std::os::unix::fs::symlink(rig.path("outside"), rig.path("vault/notes/link")).expect("link");

    let (code, err) = rig.update_config(r#"{"defaultNoteFolder":"notes/link/sub"}"#);

    assert_eq!(code, 1);
    assert_eq!(err, through_link("defaultNoteFolder", "notes/link"));
    assert_eq!(rig.config_bytes(), CONFIG);
    assert!(rig.outside().is_empty(), "created {:?}", rig.outside());
}

/// A regular file on the path ends the walk (`ENOTDIR`, `paths.ts:95`) instead of refusing: the
/// config is saved as in `updateVaultConfig`, then making the folder fails and the file stays.
#[test]
fn a_file_at_the_first_segment_ends_the_walk() {
    let rig = Rig::new();
    std::fs::write(rig.path("vault/file"), b"kept").expect("file");

    let (code, err) = rig.update_config(r#"{"defaultNoteFolder":"file/sub"}"#);

    assert_eq!(code, 1);
    assert!(!err.starts_with("Refusing"), "{err}");
    assert_eq!(rig.config()["defaultNoteFolder"], "file/sub");
    assert_eq!(
        std::fs::read(rig.path("vault/file")).expect("file"),
        b"kept"
    );
}

/// `.` and `/` are the vault root (`allowRoot`), and empty and `.` segments drop out, so each is
/// saved as given and its folder made inside the vault.
#[test]
fn the_root_and_redundant_segments_are_accepted() {
    for (key, requested, made) in [
        ("defaultNoteFolder", ".", "vault"),
        ("journalFolder", "/", "vault"),
        ("defaultNoteFolder", "a//b/./c", "vault/a/b/c"),
    ] {
        let rig = Rig::new();

        let (code, err) = rig.update_config(&format!(r#"{{"{key}":"{requested}"}}"#));

        assert_eq!(code, 0, "{requested}: {err}");
        assert_eq!(rig.config()[key], requested);
        assert!(rig.path(made).is_dir(), "{requested}: {made} missing");
        assert!(
            rig.outside().is_empty(),
            "{requested}: created {:?}",
            rig.outside()
        );
    }
}

/// Win32 drops a trailing dot or space, so `daily.` and `daily ` would name `daily`
/// (`windowsTrimsFolderName`, `run-vault-escape.test.ts:187`).
#[cfg(windows)]
#[test]
fn a_trailing_dot_or_space_is_refused_on_windows() {
    for (key, requested) in [("journalFolder", "daily."), ("defaultNoteFolder", "daily ")] {
        let rig = Rig::new();

        let (code, err) = rig.update_config(&format!(r#"{{"{key}":"{requested}"}}"#));

        assert_eq!(code, 1);
        assert_eq!(
            err,
            format!(
                "Refusing to set {key}: \"{requested}\" ends in a dot or a space, which Windows drops, so it names another folder.\n"
            )
        );
        assert_eq!(rig.config_bytes(), CONFIG);
        assert!(
            !rig.path("vault/daily").exists(),
            "{requested}: created daily"
        );
    }
}

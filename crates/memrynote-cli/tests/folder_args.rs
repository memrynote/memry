//! Folder arguments reach the app as the TypeScript CLI read them, through
//! `parseVaultFolder(normalizePath(x))` (`apps/cli/src/app-core/paths.ts:71`): a backslash is a
//! separator, outer slashes are trimmed, and `/` names the vault root.

use std::path::Path;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use memry_core::crypto::sodium;
use memry_desktop::seams::secure_store::DEVICE_PUBLIC_FILE;
use memrynote_cli::{CliDeps, CliIo, run_cli};
use serde_json::Value;

#[derive(Default)]
struct Captured {
    out: Vec<String>,
    err: Vec<String>,
}

impl CliIo for Captured {
    fn out(&mut self, line: &str) {
        self.out.push(line.to_owned());
    }
    fn err(&mut self, line: &str) {
        self.err.push(line.to_owned());
    }
}

/// A vault whose default note folder is `Inbox`, and an app data folder that holds the
/// device's `device-id.pub`, so the writes run.
struct Rig {
    tmp: tempfile::TempDir,
}

impl Rig {
    fn new() -> Self {
        let tmp = tempfile::tempdir().unwrap();
        let app_data = tmp.path().join("appdata");
        std::fs::create_dir_all(&app_data).unwrap();
        let (public, _) = sodium::sign_seed_keypair(&[7u8; 32]).unwrap();
        std::fs::write(
            app_data.join(DEVICE_PUBLIC_FILE),
            format!("{}\n", STANDARD.encode(public)),
        )
        .unwrap();
        let memry = tmp.path().join("vault/.memry");
        std::fs::create_dir_all(&memry).unwrap();
        std::fs::write(
            memry.join("config.json"),
            r#"{"defaultNoteFolder":"Inbox"}"#,
        )
        .unwrap();
        Self { tmp }
    }

    fn vault(&self) -> std::path::PathBuf {
        self.tmp.path().join("vault")
    }

    /// The command's `--json` output; it must succeed.
    fn run(&self, args: &[&str]) -> Value {
        let deps = CliDeps {
            data_dir: Some(self.tmp.path().join("appdata")),
            cwd: self.tmp.path().to_path_buf(),
            home: Some(self.tmp.path().join("home")),
            electron_profile: None,
            version: String::new(),
        };
        let mut argv = vec![
            "--vault".to_owned(),
            self.vault().display().to_string(),
            "--json".to_owned(),
        ];
        argv.extend(args.iter().map(|arg| (*arg).to_owned()));
        let mut io = Captured::default();
        let exit = run_cli(&argv, &mut io, &deps);
        assert_eq!(exit, 0, "{args:?}: {:?}", io.err);
        serde_json::from_str(&io.out.join("\n")).expect("JSON output")
    }
}

fn names(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

/// `folders create 'A\B'` makes `B` inside `A`, not a folder named `A\B`, and prints `A/B`;
/// rename and delete read the backslash the same way.
#[test]
fn folders_read_a_backslash_as_a_separator() {
    let rig = Rig::new();
    let vault = rig.vault();
    assert_eq!(rig.run(&["folders", "create", r"A\B"])["path"], "A/B");
    assert!(vault.join("A/B").is_dir());
    assert!(!names(&vault).iter().any(|name| name.contains('\\')));

    assert_eq!(
        rig.run(&["folders", "rename", r"A\B", r"A\C"])["path"],
        "A/C"
    );
    assert!(vault.join("A/C").is_dir() && !vault.join("A/B").exists());

    assert_eq!(
        rig.run(&["folders", "delete", r"\A\C\", "--yes"])["success"],
        true
    );
    assert!(!vault.join("A/C").exists());
}

/// `--folder /Work` is the vault's `Work`, and `--folder /` and `./` the vault root, not the
/// default note folder; no `--folder` still lands in it.
#[test]
fn notes_create_reads_a_leading_slash_as_vault_relative() {
    let rig = Rig::new();
    assert_eq!(
        rig.run(&["notes", "create", "T", "--folder", "/Work"])["path"],
        "Work/T.md"
    );
    assert_eq!(
        rig.run(&["notes", "create", "T", "--folder", "/"])["path"],
        "T.md"
    );
    assert_eq!(
        rig.run(&["notes", "create", "U", "--folder", "./"])["path"],
        "U.md"
    );
    assert_eq!(
        rig.run(&["notes", "create", "V", "--folder", r"Work\Sub"])["path"],
        "Work/Sub/V.md"
    );
    assert_eq!(rig.run(&["notes", "create", "W"])["path"], "Inbox/W.md");
    assert!(
        !names(&rig.vault().join("Work"))
            .iter()
            .any(|name| name.contains('\\'))
    );
}

/// `notes move <id> 'Work\Sub'` moves the note into `Work/Sub`.
#[test]
fn notes_move_reads_a_backslash_as_a_separator() {
    let rig = Rig::new();
    let created = rig.run(&["notes", "create", "T"]);
    let id = created["id"].as_str().expect("note id");
    assert_eq!(
        rig.run(&["notes", "move", id, r"Work\Sub"])["path"],
        "Work/Sub/T.md"
    );
    assert!(rig.vault().join("Work/Sub/T.md").is_file());
}

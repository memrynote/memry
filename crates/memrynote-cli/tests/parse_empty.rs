//! `--flag ''` passes the empty string as the flag's value, as `parseCliArgs` does since #5723
//! (`apps/cli/src/cli-support.ts:95-97`, pinned by `apps/cli/src/run-vault-escape.test.ts:563-568`),
//! not the boolean `true`: an empty `--folder` is the default note folder and an empty
//! `--content` empties the body.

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

/// A fresh vault under `tmp` and an app data folder holding `device-id.pub`, as the app leaves it.
fn setup(tmp: &Path) -> (CliDeps, std::path::PathBuf) {
    let app_data = tmp.join("appdata");
    let (public, _) = sodium::sign_seed_keypair(&[7u8; 32]).unwrap();
    std::fs::create_dir_all(&app_data).unwrap();
    std::fs::write(
        app_data.join(DEVICE_PUBLIC_FILE),
        format!("{}\n", STANDARD.encode(public)),
    )
    .unwrap();
    let deps = CliDeps {
        data_dir: Some(app_data),
        cwd: tmp.to_path_buf(),
        home: Some(tmp.join("home")),
        electron_profile: None,
        version: String::new(),
    };
    (deps, tmp.join("vault"))
}

/// `run_cli` on `vault` with `--json`; the note it prints.
fn run(deps: &CliDeps, vault: &Path, args: &[&str]) -> Value {
    let mut argv = vec![
        "--vault".to_owned(),
        vault.display().to_string(),
        "--json".to_owned(),
    ];
    argv.extend(args.iter().map(|arg| (*arg).to_owned()));
    let mut io = Captured::default();
    let exit = run_cli(&argv, &mut io, deps);
    assert_eq!(exit, 0, "{args:?}: {:?}", io.err);
    serde_json::from_str(&io.out.join("\n")).expect("JSON output")
}

#[test]
fn notes_create_with_an_empty_folder_lands_in_the_default_note_folder() {
    let tmp = tempfile::tempdir().unwrap();
    let (deps, vault) = setup(tmp.path());
    let created = run(&deps, &vault, &["notes", "create", "T", "--folder", ""]);
    assert_eq!(created["path"], "T.md");
    assert!(vault.join("T.md").is_file());
    assert!(!vault.join("true").exists(), "no folder named true");
}

#[test]
fn notes_update_with_an_empty_content_empties_the_body() {
    let tmp = tempfile::tempdir().unwrap();
    let (deps, vault) = setup(tmp.path());
    let created = run(
        &deps,
        &vault,
        &["notes", "create", "T", "--content", "old body"],
    );
    let id = created["id"].as_str().expect("id");
    let updated = run(&deps, &vault, &["notes", "update", id, "--content", ""]);
    // The file ends its body with a line break, as every write does.
    assert_eq!(updated["content"], "\n");
    let file = std::fs::read_to_string(vault.join("T.md")).unwrap();
    assert!(!file.contains("old body"), "{file:?}");
    assert!(!file.ends_with("true\n"), "{file:?}");
}

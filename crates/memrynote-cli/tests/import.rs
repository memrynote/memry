//! `import` (#3552 OWNER-35-IMPORT) where it differs from the TypeScript CLI on purpose
//! (`tests/golden/deliberate-differences.json`), through the real binary.

use std::path::{Path, PathBuf};
use std::process::Command;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use memry_core::crypto::sodium;
use memry_desktop::import::MAX_SOURCE_BYTES;
use memry_desktop::seams::secure_store::DEVICE_PUBLIC_FILE;
use serde_json::{Value, json};

struct Rig {
    dir: tempfile::TempDir,
    app: PathBuf,
    vault: PathBuf,
}

/// A vault and an app data folder holding `device-id.pub`, as the app leaves it.
fn rig() -> Rig {
    let dir = tempfile::tempdir().unwrap();
    let (app, vault) = (dir.path().join("app"), dir.path().join("vault"));
    std::fs::create_dir_all(&app).unwrap();
    std::fs::create_dir_all(&vault).unwrap();
    let (public, _) = sodium::sign_seed_keypair(&[7u8; 32]).unwrap();
    let line = format!("{}\n", STANDARD.encode(public));
    std::fs::write(app.join(DEVICE_PUBLIC_FILE), line).unwrap();
    Rig { dir, app, vault }
}

fn json_of(rig: &Rig, args: &[&str]) -> Value {
    let out = Command::new(env!("CARGO_BIN_EXE_memrynote-cli"))
        .arg("--vault")
        .arg(&rig.vault)
        .arg("--json")
        .args(args)
        .env("MEMRY_APP_DATA_DIR", &rig.app)
        .env(
            "MEMRY_ELECTRON_PROFILE_DIR",
            rig.app.join("no-electron-profile"),
        )
        .output()
        .expect("run memrynote-cli");
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert_eq!(out.status.code(), Some(0), "{args:?} failed: {stderr}");
    serde_json::from_slice(&out.stdout).expect("JSON output")
}

fn write(path: &Path, text: &str) -> String {
    std::fs::write(path, text).unwrap();
    path.to_str().unwrap().to_owned()
}

/// A source file past `MAX_SOURCE_BYTES` fails its own item before it is read; the other
/// picked files still import. The TypeScript CLI read a file of any size into memory.
#[test]
fn a_source_file_past_the_cap_fails_its_item_and_the_rest_import() {
    let rig = rig();
    let big = rig.dir.path().join("big.csv");
    std::fs::File::create(&big)
        .unwrap()
        .set_len(MAX_SOURCE_BYTES + 1)
        .unwrap();
    let big = big.to_str().unwrap();
    let small = write(&rig.dir.path().join("small.csv"), "title\nKept\n");

    let summary = json_of(&rig, &["import", "start", "csv", big, &small]);

    assert_eq!(
        summary["failed"],
        json!([{ "item": big, "error": "File is larger than 100 MB" }])
    );
    assert_eq!(summary["imported"], 1);
    assert_eq!(summary["notes"][0]["path"], "CSV/Kept.md");
}

/// A preview counts each note under the picked path it came from: a folder picked with a
/// trailing slash keeps its notes. The TypeScript CLI matched note paths against
/// `<picked path>/` and counted none.
#[test]
fn a_preview_counts_a_folder_picked_with_a_trailing_slash() {
    let rig = rig();
    let folder = rig.dir.path().join("notes");
    std::fs::create_dir_all(&folder).unwrap();
    write(&folder.join("One.md"), "one");
    let picked = format!("{}/", folder.to_str().unwrap());

    let preview = json_of(&rig, &["import", "preview", "markdown", &picked]);

    assert_eq!(preview["groups"][0]["label"], "notes");
    assert_eq!(preview["groups"][0]["counts"][0]["value"], 1);
    assert_eq!(preview["groups"][0]["sampleTitles"], json!(["One"]));
}

/// A Roam file that is not JSON fails its item with `Invalid JSON`; Node's message named the
/// token. The other files still import.
#[test]
fn a_roam_file_that_is_not_json_fails_its_item() {
    let rig = rig();
    let broken = write(&rig.dir.path().join("broken.json"), "[{");
    let good = write(
        &rig.dir.path().join("good.json"),
        r#"[{"title":"Page","children":[{"string":"hi"}]}]"#,
    );

    let summary = json_of(&rig, &["import", "start", "roam", &broken, &good]);

    assert_eq!(
        summary["failed"],
        json!([{ "item": broken, "error": "Invalid JSON" }])
    );
    assert_eq!(summary["notes"][0]["path"], "Roam/Page.md");
}

/// A Roam page title with a `..` segment fails its item and writes nothing, as the app's Roam
/// importer refuses it; the TypeScript CLI wrote the note where the path led.
#[test]
fn a_roam_title_that_climbs_out_of_its_folder_fails_its_item() {
    let rig = rig();
    let graph = write(
        &rig.dir.path().join("graph.json"),
        r#"[{"title":"../Escape/Page"},{"title":"Kept"}]"#,
    );

    let summary = json_of(&rig, &["import", "start", "roam", &graph]);

    assert_eq!(
        summary["failed"],
        json!([{ "item": "Page", "error": "The page title names a folder outside the Roam folder" }])
    );
    assert_eq!(summary["notes"][0]["path"], "Roam/Kept.md");
    assert!(!rig.vault.join("Escape").exists());
}

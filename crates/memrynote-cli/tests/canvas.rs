//! The `canvas` commands of `memrynote-cli` (#3552) on the app's canvas owner: the real binary,
//! with the app closed, under the device `device-id.pub` names. Each test pins one entry of
//! `deliberate-differences.json` (the `canvas` entries); `tests/golden/scenarios/canvas.json`
//! holds the rest to the TypeScript output.

use std::path::{Path, PathBuf};
use std::process::{Command, Output};

use memry_desktop::canvas::scene_file::MAX_CANVAS_FILE_BYTES;
use serde_json::{Value, json};

/// The public half of the key `device-id.pub` names (the golden scenarios' device).
const DEVICE_PUBLIC: &str = "11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=\n";

const SCENE: &str = r#"{"type":"excalidraw","version":2,"source":"test","elements":[{"id":"r","type":"rectangle","x":1.5,"customData":{"entityType":"note","entityId":"n1"}}],"appState":{},"files":{}}"#;

fn run(app_data: &Path, vault: &Path, args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_memrynote-cli"))
        .arg("--vault")
        .arg(vault)
        .arg("--json")
        .args(args)
        .env("MEMRY_APP_DATA_DIR", app_data)
        .env(
            "MEMRY_ELECTRON_PROFILE_DIR",
            app_data.join("no-electron-profile"),
        )
        .output()
        .expect("run memrynote-cli")
}

fn cli(app_data: &Path, vault: &Path, args: &[&str]) -> Value {
    let out = run(app_data, vault, args);
    assert!(
        out.status.success(),
        "{args:?} failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    serde_json::from_slice(&out.stdout).expect("JSON output")
}

fn refused(app_data: &Path, vault: &Path, args: &[&str]) -> String {
    let out = run(app_data, vault, args);
    assert_eq!(out.status.code(), Some(1), "{args:?} succeeded");
    assert!(out.stdout.is_empty(), "{args:?} printed on stdout");
    String::from_utf8(out.stderr).expect("utf-8 stderr")
}

struct Rig {
    tmp: tempfile::TempDir,
    app_data: PathBuf,
    vault: PathBuf,
}

fn setup() -> Rig {
    let tmp = tempfile::tempdir().unwrap();
    let app_data = tmp.path().join("appdata");
    std::fs::create_dir_all(&app_data).unwrap();
    std::fs::write(app_data.join("device-id.pub"), DEVICE_PUBLIC).unwrap();
    let vault = tmp.path().join("vault");
    Rig {
        tmp,
        app_data,
        vault,
    }
}

impl Rig {
    fn cli(&self, args: &[&str]) -> Value {
        cli(&self.app_data, &self.vault, args)
    }

    fn refused(&self, args: &[&str]) -> String {
        refused(&self.app_data, &self.vault, args)
    }

    fn scene_file(&self, text: &str) -> String {
        let path = self.tmp.path().join("scene.json");
        std::fs::write(&path, text).unwrap();
        path.to_str().unwrap().to_owned()
    }

    fn canvas_files(&self) -> Vec<PathBuf> {
        let dir = self.vault.join("canvases");
        let Ok(entries) = std::fs::read_dir(dir) else {
            return Vec::new();
        };
        entries.map(|entry| entry.unwrap().path()).collect()
    }
}

/// Every canvas command opens through the canvas owner, which writes under a device, so the
/// reads too need `device-id.pub`; nothing is created without it.
#[test]
fn canvas_commands_need_device_id_pub_and_create_nothing_without_it() {
    let rig = setup();
    std::fs::remove_file(rig.app_data.join("device-id.pub")).unwrap();

    for args in [
        &["canvas", "list"][..],
        &["canvas", "get", "x"][..],
        &["canvas", "create"][..],
    ] {
        assert_eq!(
            rig.refused(args),
            "Open MemryNote once, then run this command again.\n",
            "{args:?}"
        );
    }
    assert!(!rig.vault.exists());
}

/// A canvas whose document is gone keeps its synced scene: `get`, `export` and `duplicate`
/// serve it (the TypeScript answered `unreadable` with an empty scene, refused the export and
/// the copy), while `list` still says the document is missing.
#[test]
fn a_canvas_whose_document_is_gone_serves_its_synced_scene() {
    let rig = setup();
    let scene_file = rig.scene_file(SCENE);
    let created = rig.cli(&[
        "canvas",
        "create",
        "--title",
        "Plan",
        "--scene-file",
        scene_file.as_str(),
    ]);
    let id = created["id"].as_str().unwrap();
    let [document] = rig.canvas_files().try_into().unwrap();
    std::fs::remove_file(document).unwrap();

    let list = rig.cli(&["canvas", "list"]);
    assert_eq!(list[0]["unreadable"], true, "{list}");
    let got = rig.cli(&["canvas", "get", id]);
    assert_eq!(got["scene"], created["scene"]);
    assert!(got.get("unreadable").is_none(), "{got}");
    let exported = rig.cli(&["canvas", "export", id]);
    assert_eq!(exported["elements"][0]["customData"]["entityId"], "n1");
    let copy = rig.cli(&["canvas", "duplicate", id]);
    assert_eq!(copy["scene"], created["scene"]);
}

/// A delete is the app's synced delete: the record is tombstoned and queued for peers at once,
/// so `syncPending` is always false, and the document leaves the vault for the OS trash.
#[test]
fn a_delete_is_a_synced_delete_and_the_document_leaves_the_vault() {
    let rig = setup();
    let id = rig.cli(&["canvas", "create", "--title", "Gone"])["id"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(rig.canvas_files().len(), 1);

    let deleted = rig.cli(&["canvas", "delete", id.as_str(), "--yes"]);

    assert_eq!(deleted, json!({ "deleted": true, "syncPending": false }));
    assert!(rig.canvas_files().is_empty());
    assert_eq!(rig.cli(&["canvas", "list"]), json!([]));
    let data = rusqlite::Connection::open(rig.vault.join(".memry/core/data.db")).unwrap();
    let tombstoned: bool = data
        .query_row(
            "SELECT deleted_at IS NOT NULL FROM sync_items WHERE item_id = ?1",
            [&id],
            |row| row.get(0),
        )
        .unwrap();
    assert!(tombstoned, "the delete reaches the sync record");
}

/// A scene that is JSON but not an object is refused before anything is written; the
/// TypeScript wrote it as an empty board.
#[test]
fn a_scene_that_is_not_a_json_object_is_refused() {
    let rig = setup();
    let scene_file = rig.scene_file("[1, 2]");

    let error = rig.refused(&["canvas", "create", "--scene-file", scene_file.as_str()]);

    assert_eq!(error, "Canvas scene is not a JSON object\n");
    assert!(rig.canvas_files().is_empty());
}

/// A `--scene-file` larger than a canvas document the app opens is refused before it is read.
#[test]
fn a_scene_file_over_the_document_cap_is_refused_before_it_is_read() {
    let rig = setup();
    let path = rig.tmp.path().join("huge.json");
    let file = std::fs::File::create(&path).unwrap();
    file.set_len(MAX_CANVAS_FILE_BYTES + 1).unwrap();

    let error = rig.refused(&["canvas", "create", "--scene-file", path.to_str().unwrap()]);

    assert!(
        error.starts_with(&format!(
            "scene file is larger than {MAX_CANVAS_FILE_BYTES} bytes"
        )),
        "{error}"
    );
    assert!(rig.canvas_files().is_empty());
}

/// The binary with `args`, killed and failed if it has not exited within a minute: a read that
/// never ends would otherwise hang the suite.
#[cfg(unix)]
fn exits_within_a_minute(rig: &Rig, args: &[&str]) -> Output {
    use std::process::Stdio;
    use std::time::{Duration, Instant};
    let mut child = Command::new(env!("CARGO_BIN_EXE_memrynote-cli"))
        .arg("--vault")
        .arg(&rig.vault)
        .arg("--json")
        .args(args)
        .env("MEMRY_APP_DATA_DIR", &rig.app_data)
        .env(
            "MEMRY_ELECTRON_PROFILE_DIR",
            rig.app_data.join("no-electron-profile"),
        )
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("run memrynote-cli");
    let deadline = Instant::now() + Duration::from_secs(60);
    while child.try_wait().unwrap().is_none() {
        if Instant::now() > deadline {
            child.kill().unwrap();
            child.wait().unwrap();
            panic!("{args:?} did not exit within a minute");
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    child.wait_with_output().unwrap()
}

/// A `--scene-file` that is not a regular file is refused before it is opened: `/dev/zero`
/// reports length 0 and never ends, and a FIFO blocks the open and can feed any length.
#[cfg(unix)]
#[test]
fn a_scene_file_that_is_not_a_regular_file_is_refused_unread() {
    let rig = setup();
    let fifo = rig.tmp.path().join("scene.fifo");
    let made = Command::new("mkfifo").arg(&fifo).status().unwrap();
    assert!(made.success());

    for source in ["/dev/zero", fifo.to_str().unwrap()] {
        let out = exits_within_a_minute(&rig, &["canvas", "create", "--scene-file", source]);

        assert_eq!(out.status.code(), Some(1), "{source}");
        assert_eq!(
            String::from_utf8(out.stderr).unwrap(),
            format!("scene file is not a regular file, open '{source}'\n")
        );
    }
    assert!(rig.canvas_files().is_empty());
}

/// The process cannot tell an open app of a canvas it made or deleted, so each such write says
/// on stderr that the app shows it only after a restart (#7524); stdout keeps the TypeScript's bytes. A scene over the sync
/// cap also says it stays on this device, as the app's `canvas:too-large` does.
#[test]
fn each_write_says_when_an_open_app_shows_it() {
    let rig = setup();
    let created = "If MemryNote is open, this canvas shows up there after you restart MemryNote.\n";
    let deleted = "If MemryNote is open, it keeps showing this canvas until you restart MemryNote, and anything drawn on it there meanwhile is lost (https://github.com/memrynote/memry/issues/7524).\n";
    let stderr = |args: &[&str]| {
        let out = run(&rig.app_data, &rig.vault, args);
        assert!(out.status.success(), "{args:?}");
        (
            serde_json::from_slice::<Value>(&out.stdout).unwrap(),
            String::from_utf8(out.stderr).unwrap(),
        )
    };

    let (made, said) = stderr(&["canvas", "create"]);
    assert_eq!(said, created);
    let id = made["id"].as_str().unwrap();
    let (copy, said) = stderr(&["canvas", "duplicate", id]);
    assert_eq!(said, created);
    let (_, said) = stderr(&["canvas", "delete", id, "--yes"]);
    assert_eq!(said, deleted);
    assert_eq!(stderr(&["canvas", "list"]).1, "");
    assert_eq!(
        stderr(&["canvas", "get", copy["id"].as_str().unwrap()]).1,
        ""
    );

    let padding = "x".repeat(memry_core::domain::canvas::CANVAS_SCENE_SYNC_CAP_BYTES);
    let big =
        rig.scene_file(&json!({ "elements": [], "appState": { "pad": padding } }).to_string());
    let (_, said) = stderr(&["canvas", "create", "--scene-file", big.as_str()]);
    let (held, rest) = said.split_once('\n').unwrap();
    assert!(
        held.starts_with("This canvas is ")
            && held.ends_with(" bytes, too large to sync: it stays on this device."),
        "{said}"
    );
    assert_eq!(rest, created);
}

/// `export --out` never replaces what is at the path, a link included.
#[cfg(unix)]
#[test]
fn an_export_never_replaces_what_is_at_the_path() {
    let rig = setup();
    let id = rig.cli(&["canvas", "create"])["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let kept = rig.tmp.path().join("kept.txt");
    std::fs::write(&kept, "mine").unwrap();
    let link = rig.tmp.path().join("link.excalidraw");
    std::os::unix::fs::symlink(&kept, &link).unwrap();
    let dangling = rig.tmp.path().join("dangling.excalidraw");
    std::os::unix::fs::symlink(rig.tmp.path().join("nowhere"), &dangling).unwrap();

    for target in [&kept, &link, &dangling] {
        let error = rig.refused(&[
            "canvas",
            "export",
            id.as_str(),
            "--out",
            target.to_str().unwrap(),
        ]);
        assert!(
            error.starts_with("Refusing to overwrite existing file: "),
            "{error}"
        );
    }
    assert_eq!(std::fs::read_to_string(&kept).unwrap(), "mine");
    assert!(!rig.tmp.path().join("nowhere").exists());
}

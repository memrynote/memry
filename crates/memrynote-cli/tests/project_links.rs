//! The link verbs of `projects` (#3552) on the app's project owner: the real binary, with the
//! app closed. A markdown note joins a project through its file, every write says on stderr how
//! an open app shows it, and the app's rules hold where the TypeScript CLI differed
//! (`deliberate-differences/projects.json`).

use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::{Command, Output, Stdio};

use serde_json::{Value, json};

/// The public half of the key `device-id.pub` names (the golden scenarios' device).
const DEVICE_PUBLIC: &str = "11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=\n";

const APP_NOTICE: &str =
    "If MemryNote is open, its project page shows this change once you open the project again.";

struct Rig {
    tmp: tempfile::TempDir,
    app_data: PathBuf,
    vault: PathBuf,
}

impl Rig {
    fn new() -> Self {
        let tmp = tempfile::tempdir().unwrap();
        let app_data = tmp.path().join("appdata");
        std::fs::create_dir_all(&app_data).unwrap();
        std::fs::write(app_data.join("device-id.pub"), DEVICE_PUBLIC).unwrap();
        let vault = tmp.path().join("vault");
        Self {
            tmp,
            app_data,
            vault,
        }
    }

    fn run(&self, args: &[&str]) -> Output {
        Command::new(env!("CARGO_BIN_EXE_memrynote-cli"))
            .arg("--vault")
            .arg(&self.vault)
            .arg("--json")
            .args(args)
            .env("MEMRY_APP_DATA_DIR", &self.app_data)
            .env(
                "MEMRY_ELECTRON_PROFILE_DIR",
                self.app_data.join("no-electron-profile"),
            )
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .output()
            .expect("run memrynote-cli")
    }

    fn ok(&self, args: &[&str]) -> Value {
        let out = self.run(args);
        assert!(
            out.status.success(),
            "{args:?} failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        serde_json::from_slice(&out.stdout).expect("JSON output")
    }

    fn id(&self, args: &[&str]) -> String {
        self.ok(args)["id"].as_str().unwrap().to_owned()
    }

    fn note_file(&self, id: &str) -> String {
        let note = self.ok(&["notes", "get", id]);
        std::fs::read_to_string(self.vault.join(note["path"].as_str().unwrap())).unwrap()
    }
}

/// A markdown note named with `--file` joins through its file's `project` property, as the
/// app's `linkProjectItem` decides by the note's type, and the link and unlink each tell an open
/// app's user to open the project again.
#[test]
fn a_link_writes_the_note_file_and_says_how_the_app_shows_it() {
    let rig = Rig::new();
    let project = rig.id(&["projects", "create", "Garden"]);
    let note = rig.id(&["notes", "create", "Plan"]);

    let linked = rig.run(&["projects", "link", &project, "--file", &note]);

    assert!(linked.status.success());
    assert_eq!(
        String::from_utf8_lossy(&linked.stderr).trim_end(),
        APP_NOTICE
    );
    assert!(rig.note_file(&note).contains("Garden"));
    let links = rig.ok(&["projects", "links", &project]);
    assert_eq!(links[0]["itemType"], "note");
    assert_eq!(links[0]["itemId"], note.as_str());

    let unlinked = rig.run(&["projects", "unlink", &project, "--note", &note]);

    assert!(unlinked.status.success());
    assert_eq!(
        String::from_utf8_lossy(&unlinked.stderr).trim_end(),
        APP_NOTICE
    );
    assert!(!rig.note_file(&note).contains("Garden"));
    assert_eq!(rig.ok(&["projects", "links", &project]), json!([]));
}

/// The TypeScript CLI listed a linked note whose file is gone. The app's contents leave out what
/// the vault cannot open, and the counts follow (`withoutMissingVaultItems`).
#[test]
fn contents_leave_out_a_note_whose_file_is_gone() {
    let rig = Rig::new();
    let project = rig.id(&["projects", "create", "Garden"]);
    let note = rig.ok(&["notes", "create", "Plan"]);
    let note_id = note["id"].as_str().unwrap();
    rig.ok(&["projects", "link", &project, "--note", note_id]);
    assert_eq!(
        rig.ok(&["projects", "contents", &project])["counts"]["notes"],
        1
    );

    std::fs::remove_file(rig.vault.join(note["path"].as_str().unwrap())).unwrap();

    let contents = rig.ok(&["projects", "contents", &project]);
    assert_eq!(contents["notes"], json!([]));
    assert_eq!(contents["counts"]["notes"], 0);
}

/// The TypeScript CLI read the page's `<title>` alone. The note takes the title the app's link
/// capture reads (`fetchUrlMetadata`), which prefers the page's `og:title`.
#[test]
fn a_captured_link_takes_the_title_the_app_reads() {
    let rig = Rig::new();
    let project = rig.id(&["projects", "create", "Garden"]);
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/page", listener.local_addr().unwrap());
    let server = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut request = [0u8; 4096];
        let _ = stream.read(&mut request).unwrap();
        let body = r#"<html><head><title>Plain</title><meta property="og:title" content="Rich page"></head><body></body></html>"#;
        let response = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        stream.write_all(response.as_bytes()).unwrap();
    });

    let captured = rig.ok(&["projects", "capture-url", &project, &url]);
    server.join().unwrap();

    let note = rig.ok(&["notes", "get", captured["noteId"].as_str().unwrap()]);
    assert_eq!(note["title"], "Rich page");
    assert_eq!(note["content"], format!("[Rich page]({url})\n"));
    assert_eq!(note["properties"]["project"], json!(["Garden"]));
}

/// A mistyped path fails as `notes import-files` says it, with the system's own reason.
#[test]
fn an_import_of_a_missing_path_says_there_is_no_such_file() {
    let rig = Rig::new();
    let project = rig.id(&["projects", "create", "Garden"]);
    let missing = rig.tmp.path().join("Missing.md");
    let reason = std::fs::canonicalize(&missing).unwrap_err().to_string();

    let out = rig.run(&[
        "projects",
        "import-files",
        &project,
        missing.to_str().unwrap(),
    ]);

    assert_eq!(out.status.code(), Some(1));
    let result: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(
        result["failed"],
        json!([{ "path": "", "error": format!("Failed to import Missing.md: {reason}") }])
    );
}

/// The TypeScript CLI indexed an imported markdown file itself and linked it at once. The app's
/// copy leaves the id to the app's indexer, so with the app closed the file is copied, waited
/// for, and named as not linked yet.
#[test]
fn an_import_with_the_app_closed_names_each_file_left_unlinked() {
    let rig = Rig::new();
    let project = rig.id(&["projects", "create", "Garden"]);
    let source = rig.tmp.path().join("Brief.md");
    std::fs::write(&source, "# Brief\n").unwrap();

    let out = rig.run(&[
        "projects",
        "import-files",
        &project,
        source.to_str().unwrap(),
    ]);

    assert_eq!(out.status.code(), Some(1));
    assert_eq!(
        String::from_utf8_lossy(&out.stderr).trim_end(),
        "Failed to link 1 file(s)"
    );
    let result: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(result["linked"], json!([]));
    let dest = result["failed"][0]["path"].as_str().unwrap();
    assert_eq!(std::fs::read_to_string(dest).unwrap(), "# Brief\n");
    assert!(
        result["failed"][0]["error"]
            .as_str()
            .unwrap()
            .starts_with("File was imported but has no id yet.")
    );
}

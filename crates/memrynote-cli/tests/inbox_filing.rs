//! The `inbox` captures, filings, conversions, bulk edits, undos and retries of `memrynote-cli`
//! (#3552 OWNER-35-INBOX-2) beyond the golden scenario `inbox-filing`: the real binary on the
//! app's owners. Each test pins one `inbox` entry of `deliberate-differences/`, or a file the
//! scenario cannot compare.

use std::path::{Path, PathBuf};
use std::process::{Command, Output};

use serde_json::{Value, json};

/// The public half of the key `device-id.pub` names (the golden scenarios' device).
const DEVICE_PUBLIC: &str = "11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=\n";
const FILING: &str = "MemryNote is filing this inbox item, or a filing of it did not finish. Open MemryNote and file, archive or delete it there.";
const INBOX_NOTICE: &str =
    "If MemryNote is open, its inbox shows this change after you restart MemryNote.";
const TASKS_NOTICE: &str =
    "If MemryNote is open, its Tasks page shows this change once you open the page again.";
const LINK_NOTICE: &str = "MemryNote fetches this link's preview the next time it opens this vault; if it is open now, restart it.";
const VOICE_NOTICE: &str = "MemryNote transcribes this voice memo the next time it opens this vault with voice transcription set up; if it is open now, restart it.";

struct Rig {
    _tmp: tempfile::TempDir,
    app_data: PathBuf,
    vault: PathBuf,
    home: PathBuf,
}

impl Rig {
    fn new() -> Self {
        let tmp = tempfile::tempdir().unwrap();
        let app_data = tmp.path().join("appdata");
        std::fs::create_dir_all(&app_data).unwrap();
        std::fs::write(app_data.join("device-id.pub"), DEVICE_PUBLIC).unwrap();
        let home = tmp.path().join("home");
        std::fs::create_dir_all(&home).unwrap();
        let vault = tmp.path().join("vault");
        Self {
            app_data,
            vault,
            home,
            _tmp: tmp,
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
            .output()
            .expect("run memrynote-cli")
    }

    /// The command's output and its stderr lines.
    fn cli_with_stderr(&self, args: &[&str]) -> (Value, String) {
        let out = self.run(args);
        let stderr = String::from_utf8_lossy(&out.stderr).into_owned();
        assert!(out.status.success(), "{args:?} failed: {stderr}");
        (
            serde_json::from_slice(&out.stdout).expect("JSON output"),
            stderr,
        )
    }

    fn cli(&self, args: &[&str]) -> Value {
        self.cli_with_stderr(args).0
    }

    /// The command's exit 1 and its stderr.
    fn refused(&self, args: &[&str]) -> String {
        let out = self.run(args);
        assert_eq!(out.status.code(), Some(1), "{args:?} did not fail");
        String::from_utf8_lossy(&out.stderr).trim_end().to_owned()
    }

    fn capture(&self, words: &str) -> String {
        text(&self.cli(&["inbox", "capture", words])["id"]).to_owned()
    }

    fn file(&self, name: &str, bytes: &[u8]) -> String {
        let path = self.home.join(name);
        std::fs::write(&path, bytes).unwrap();
        path.to_str().unwrap().to_owned()
    }

    fn read(&self, relative: &str) -> String {
        std::fs::read_to_string(self.vault.join(relative)).unwrap()
    }
}

fn text(value: &Value) -> &str {
    value
        .as_str()
        .unwrap_or_else(|| panic!("not a string: {value}"))
}

/// A captured file is stored as the app stores it: `<6 random>-<name>.<extension of its type>`
/// under `attachments/inbox/<id>/`, the app's type list, and a memo queued for transcription
/// only by `capture-voice`.
#[test]
fn captured_files_are_stored_as_the_app_stores_them() {
    let rig = Rig::new();
    let photo = rig.file("photo.png", b"not really a png");
    let (item, stderr) =
        rig.cli_with_stderr(&["inbox", "capture-file", &photo, "--title", "Holiday"]);
    let id = text(&item["id"]);
    let stored = text(&item["attachmentPath"]);
    let name = stored
        .strip_prefix(&format!("attachments/inbox/{id}/"))
        .unwrap_or_else(|| panic!("{stored}"));
    let (prefix, rest) = name.split_at(6);
    assert!(
        prefix
            .bytes()
            .all(|b| b.is_ascii_digit() || b.is_ascii_lowercase()),
        "{name}"
    );
    assert_eq!(rest, "-photo.png");
    assert_eq!(
        std::fs::read(rig.vault.join(stored)).unwrap(),
        b"not really a png"
    );
    assert_eq!(item["title"], "Holiday");
    assert_eq!(
        item["metadata"],
        json!({ "originalFilename": "photo.png", "fileSize": 16, "mimeType": "image/png" })
    );
    assert!(stderr.contains(INBOX_NOTICE), "{stderr}");

    assert_eq!(
        rig.refused(&["inbox", "capture-file", &photo, "--mime", "image/bmp"]),
        "Unsupported file type: image/bmp"
    );

    let audio = rig.file("memo.wav", b"not really audio");
    let filed_audio = rig.cli(&["inbox", "capture-file", &audio]);
    let jobs = |id: &str| rig.cli(&["inbox", "jobs", "--item", id])["jobs"].clone();
    assert_eq!(jobs(text(&filed_audio["id"])), json!([]));

    let (memo, stderr) = rig.cli_with_stderr(&["inbox", "capture-voice", &audio]);
    let memo_jobs = jobs(text(&memo["id"]));
    assert_eq!(memo_jobs[0]["type"], "transcription", "{memo_jobs}");
    assert_eq!(memo_jobs[0]["status"], "pending", "{memo_jobs}");
    assert!(stderr.contains(VOICE_NOTICE), "{stderr}");

    let silent = rig.cli(&["inbox", "capture-voice", &audio, "--transcribe", "false"]);
    assert_eq!(jobs(text(&silent["id"])), json!([]));
}

/// A link capture is the app's: a status URL on X is a `social` capture, complete, which no
/// job fetches; a page link waits for the app's fetch, and the command says when that runs.
#[test]
fn a_link_capture_is_the_apps() {
    let rig = Rig::new();
    let (post, stderr) = rig.cli_with_stderr(&[
        "inbox",
        "capture-link",
        "https://x.com/someone/status/12345",
    ]);
    assert_eq!(post["type"], "social");
    assert_eq!(post["processingStatus"], "complete");
    assert!(!stderr.contains(LINK_NOTICE), "{stderr}");

    let (page, stderr) =
        rig.cli_with_stderr(&["inbox", "capture-link", "https://example.com/a-page"]);
    assert_eq!(page["type"], "link");
    assert_eq!(page["processingStatus"], "pending");
    assert!(stderr.contains(LINK_NOTICE), "{stderr}");

    let memo = rig.cli(&["inbox", "capture-voice", &rig.file("m.mp3", b"mp3")]);
    let (retried, stderr) = rig.cli_with_stderr(&["inbox", "retry", text(&memo["id"])]);
    assert_eq!(retried, json!({ "success": true }));
    assert!(stderr.contains(VOICE_NOTICE), "{stderr}");
}

/// A filing makes the app's note: the app's body and `inbox` tag, and the `## Inbox Captures`
/// line a linked target gains; a converted task lands in the Inbox project.
#[test]
fn filings_make_the_apps_notes_and_tasks() {
    let rig = Rig::new();
    let filed = rig.capture("Filed thought");
    let error = rig.refused(&["inbox", "file", &filed, "--folder", "../outside"]);
    assert!(
        !rig.vault.parent().unwrap().join("outside").exists(),
        "{error}"
    );
    assert_eq!(rig.cli(&["inbox", "get", &filed])["filedAt"], Value::Null);
    let (answer, stderr) = rig.cli_with_stderr(&[
        "inbox", "file", &filed, "--folder", "Projects", "--tag", "x",
    ]);
    assert_eq!(answer["filedTo"], "Projects/Filed thought.md");
    assert!(stderr.contains(INBOX_NOTICE), "{stderr}");
    let note = rig.read("Projects/Filed thought.md");
    assert!(note.contains("Filed thought"), "{note}");
    // The app's date (`Jan 2, 2026`), where the TypeScript wrote `2026-01-02`.
    let date = note
        .split("*Filed from Inbox on ")
        .nth(1)
        .unwrap_or_else(|| panic!("{note}"));
    assert!(date.starts_with(|c: char| c.is_ascii_uppercase()), "{note}");
    assert!(note.contains("inbox"), "{note}");

    let target = rig.cli(&["notes", "create", "Target", "--content", "Body"]);
    let linked = rig.capture("Linked line");
    assert_eq!(
        rig.cli(&["inbox", "link-note", &linked, text(&target["id"])]),
        json!({ "success": true })
    );
    let body = rig.read("Target.md");
    assert!(
        body.contains("## Inbox Captures\n\n- [[Linked line]] - Linked line *("),
        "{body}"
    );

    let task = rig.capture("A task");
    let (converted, stderr) = rig.cli_with_stderr(&["inbox", "convert-task", &task]);
    assert!(stderr.contains(TASKS_NOTICE), "{stderr}");
    let tasks = rig.cli(&["tasks", "list"]);
    let task = tasks
        .as_array()
        .and_then(|tasks| tasks.iter().find(|task| task["id"] == converted["taskId"]))
        .unwrap_or_else(|| panic!("{tasks}"));
    assert_eq!(task["projectId"], "inbox", "{task}");
}

/// A file capture filed into a folder is moved there and makes no note; its file stays when the
/// capture is deleted, as it belongs to the folder now.
#[test]
fn a_filed_file_capture_keeps_its_file_in_the_folder() {
    let rig = Rig::new();
    let photo = rig.file("photo.png", b"pixels");
    let id = text(&rig.cli(&["inbox", "capture-file", &photo])["id"]).to_owned();
    let answer = rig.cli(&["inbox", "file", &id, "--folder", "Pictures"]);
    let filed_to = text(&answer["filedTo"]).to_owned();
    assert!(filed_to.starts_with("Pictures/"), "{answer}");
    assert_eq!(answer.get("noteId"), None, "{answer}");
    assert_eq!(std::fs::read(rig.vault.join(&filed_to)).unwrap(), b"pixels");
    assert!(!rig.vault.join("attachments/inbox").join(&id).exists());

    assert_eq!(
        rig.cli(&["inbox", "delete", &id, "--yes"]),
        json!({ "success": true })
    );
    assert_eq!(std::fs::read(rig.vault.join(&filed_to)).unwrap(), b"pixels");
}

/// The app's filing lock is per process: while a filing journal names a capture, every command
/// that files, converts or archives it refuses and changes nothing.
#[test]
fn filings_refuse_while_a_filing_journal_names_the_capture() {
    let rig = Rig::new();
    let id = rig.capture("being filed");
    let target = rig.cli(&["notes", "create", "Target"]);
    let journal = rig
        .vault
        .join(".memry/inbox-filing")
        .join(format!("{id}.json"));
    std::fs::create_dir_all(journal.parent().unwrap()).unwrap();
    std::fs::write(&journal, r#"{"noteId":"n","folder":"Projects"}"#).unwrap();

    let at = "2999-01-01T09:00:00.000Z";
    let target = text(&target["id"]);
    for args in [
        &["inbox", "file", &id, "--folder", "Projects"][..],
        &["inbox", "bulk-file", &id, "--folder", "Projects"],
        &["inbox", "file-all-stale", "--yes"],
        &["inbox", "convert-note", &id],
        &["inbox", "convert-task", &id],
        &["inbox", "convert-event", &id, "--start", at],
        &["inbox", "convert-reminder", &id, "--at", at],
        &["inbox", "link-note", &id, target],
        &["inbox", "bulk-archive", &id],
    ] {
        assert_eq!(rig.refused(args), FILING, "{args:?}");
    }
    let item = rig.cli(&["inbox", "get", &id]);
    assert_eq!(
        (&item["filedAt"], &item["archivedAt"]),
        (&Value::Null, &Value::Null)
    );
    assert!(journal.exists());
}

/// The bulk edits take the app's request limits: 1 to 100 ids, and 1 to 20 tags to add.
#[test]
fn bulk_edits_hold_the_apps_limits() {
    let rig = Rig::new();
    let id = rig.capture("one");
    assert_eq!(
        rig.refused(&["inbox", "bulk-tag", &id]),
        "tags must hold 1 to 20 tags"
    );
    assert_eq!(
        rig.refused(&["inbox", "bulk-archive"]),
        "itemIds must hold 1 to 100 ids"
    );
    assert_eq!(
        rig.refused(&["inbox", "bulk-snooze", "--until", "2999-01-01"]),
        "itemIds must hold 1 to 100 ids"
    );
}

/// A reminder's time is an ISO instant; anything else is refused before the capture is filed.
#[test]
fn a_reminder_time_is_an_iso_instant() {
    let rig = Rig::new();
    let id = rig.capture("remind me");
    assert_eq!(
        rig.refused(&["inbox", "convert-reminder", &id, "--at", "June 1, 2999"]),
        "Invalid reminder time"
    );
    assert_eq!(rig.cli(&["inbox", "get", &id])["filedAt"], Value::Null);
    assert!(!Path::new(&rig.vault.join("remind me.md")).exists());
}

/// An id the app mints can start with `--` (about 1 in 4096, #7530). It is read as an id, as a
/// positional and as a flag's value, never as a flag.
#[test]
fn an_id_that_starts_with_two_dashes_is_an_id() {
    let rig = Rig::new();
    let id = "--Ab3_def-ghIJ4klmnOP";
    assert_eq!(rig.cli(&["inbox", "get", id]), Value::Null);
    assert_eq!(
        rig.refused(&["inbox", "add-tag", id, "work"]),
        format!("Inbox item not found: {id}")
    );
    let item = rig.capture("Thought");
    assert_eq!(
        rig.cli(&["inbox", "update", &item, "--title", id])["title"],
        id
    );
}

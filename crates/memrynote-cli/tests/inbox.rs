//! The `inbox` commands of `memrynote-cli` (#3552 OWNER-35-INBOX-1) beyond the golden scenario:
//! the real binary on the domain open, under the device `device-id.pub` names. Each test pins one
//! `inbox` entry of `deliberate-differences.json`, or a read the scenario cannot reach because
//! filing a capture is not ported yet.

use std::path::{Path, PathBuf};
use std::process::{Command, Output};

use memry_desktop::seams::secure_store::read_device_public;
use memry_desktop::session::{HeadlessDomainOpen, open_headless_domain};
use serde_json::{Value, json};

/// The public half of the key `device-id.pub` names (the golden scenarios' device).
const DEVICE_PUBLIC: &str = "11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=\n";
const NO_DEVICE: &str = "Open MemryNote once, then run this command again.";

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

/// The command's exit 1 and its stderr line.
fn refused(app_data: &Path, vault: &Path, args: &[&str]) -> String {
    let out = run(app_data, vault, args);
    assert_eq!(out.status.code(), Some(1), "{args:?} did not fail");
    String::from_utf8_lossy(&out.stderr).trim_end().to_owned()
}

fn setup() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let app_data = tmp.path().join("appdata");
    std::fs::create_dir_all(&app_data).unwrap();
    std::fs::write(app_data.join("device-id.pub"), DEVICE_PUBLIC).unwrap();
    let vault = tmp.path().join("vault");
    (tmp, app_data, vault)
}

fn capture(app_data: &Path, vault: &Path, args: &[&str]) -> String {
    let args: Vec<&str> = ["inbox", "capture"]
        .into_iter()
        .chain(args.iter().copied())
        .collect();
    cli(app_data, vault, &args)["id"]
        .as_str()
        .unwrap()
        .to_owned()
}

/// Files capture `id` into `folder` as the app's filing marks it, the step the command line has
/// no port of yet (OWNER-35-INBOX-2).
fn mark_filed(app_data: &Path, vault: &Path, id: &str, note: &str) {
    let device = read_device_public(app_data).unwrap();
    let HeadlessDomainOpen::Opened(domain) = open_headless_domain(vault, device).unwrap() else {
        panic!("the vault did not open");
    };
    domain
        .open
        .vault
        .inbox_for(&domain.local_device)
        .mark_filed(id.to_owned(), note.to_owned(), "folder".to_owned())
        .unwrap();
}

/// Every inbox command, its reads too, runs on the domain open, which reads the device first
/// and creates nothing without it; an unported inbox command still says so.
#[test]
fn inbox_commands_need_device_id_pub() {
    let (_tmp, app_data, vault) = setup();
    std::fs::remove_file(app_data.join("device-id.pub")).unwrap();

    for args in [&["inbox", "list"][..], &["inbox", "capture", "x"]] {
        assert_eq!(refused(&app_data, &vault, args), NO_DEVICE, "{args:?}");
    }
    assert!(!vault.exists());
    assert_eq!(
        refused(&app_data, &vault, &["inbox", "file", "x"]),
        "`memrynote inbox file` is not available in this build yet."
    );
}

/// A capture's and an edit's tags take the app's rule: one tag per case-folded name, so a second
/// spelling is not added and a removal matches any case; a capture's own tags list by name. The
/// app's capture schema holds.
#[test]
fn tags_fold_case_and_the_capture_schema_holds() {
    let (_tmp, app_data, vault) = setup();
    let id = capture(
        &app_data,
        &vault,
        &["body", "--tag", "Work", "--tag", "work"],
    );
    let tags = |app_data: &Path| cli(app_data, &vault, &["inbox", "get", &id])["tags"].clone();
    assert_eq!(tags(&app_data), json!(["Work"]));

    assert_eq!(
        cli(&app_data, &vault, &["inbox", "add-tag", &id, "WORK"])["tags"],
        json!(["Work"])
    );
    assert_eq!(
        cli(&app_data, &vault, &["inbox", "remove-tag", &id, "wOrK"])["tags"],
        json!([])
    );

    let ordered = capture(
        &app_data,
        &vault,
        &["body", "--tag", "zeta", "--tag", "Alpha"],
    );
    assert_eq!(
        cli(&app_data, &vault, &["inbox", "get", &ordered])["tags"],
        json!(["Alpha", "zeta"])
    );

    let many: Vec<String> = (0..21).map(|n| format!("t{n}")).collect();
    let mut args = vec!["inbox", "capture", "body"];
    for tag in &many {
        args.extend(["--tag", tag.as_str()]);
    }
    assert_eq!(refused(&app_data, &vault, &args), "at most 20 tags");
    let long = "x".repeat(201);
    assert_eq!(
        refused(
            &app_data,
            &vault,
            &["inbox", "capture", "body", "--title", &long]
        ),
        "title must be 1 to 200 characters"
    );
    assert_eq!(
        refused(
            &app_data,
            &vault,
            &["inbox", "update", &id, "--title", &long]
        ),
        "title must be 1 to 200 characters"
    );
}

/// `--until` is an instant (RFC 3339) or a date, read as UTC midnight as JavaScript's `Date` reads
/// one; the capture prints the instant it is snoozed until. Other `Date` forms are refused, and
/// so is a filed capture.
#[test]
fn a_snooze_takes_an_instant_or_a_date_and_never_a_filed_capture() {
    let (_tmp, app_data, vault) = setup();
    let id = capture(&app_data, &vault, &["later"]);

    let snoozed = cli(
        &app_data,
        &vault,
        &["inbox", "snooze", &id, "--until", "2999-06-01"],
    );
    assert_eq!(snoozed["snoozedUntil"], "2999-06-01T00:00:00.000Z");
    assert_eq!(
        refused(
            &app_data,
            &vault,
            &["inbox", "snooze", &id, "--until", "June 1, 2999"]
        ),
        "Invalid snooze date"
    );

    let filed = capture(&app_data, &vault, &["filed"]);
    mark_filed(&app_data, &vault, &filed, "Projects/filed.md");
    assert_eq!(
        refused(
            &app_data,
            &vault,
            &["inbox", "snooze", &filed, "--until", "2999-06-01"]
        ),
        "Cannot snooze a filed item"
    );
}

/// `jobs --status` names a status the app knows.
#[test]
fn an_unknown_job_status_is_refused() {
    let (_tmp, app_data, vault) = setup();
    assert_eq!(
        cli(&app_data, &vault, &["inbox", "jobs", "--status", "failed"]),
        json!({ "jobs": [] })
    );
    assert_eq!(
        refused(&app_data, &vault, &["inbox", "jobs", "--status", "done"]),
        "`done` is not a job status"
    );
}

/// A filed capture stays in `list` as the TypeScript's table read kept it, leaves `stats`'
/// active count, and is in `filing-history`; `suggestions` ranks a new capture of the same type
/// with the app's filing signals.
#[test]
fn a_filed_capture_is_listed_counted_and_suggested_from() {
    let (_tmp, app_data, vault) = setup();
    let filed = capture(&app_data, &vault, &["filed", "--tag", "Work"]);
    mark_filed(&app_data, &vault, &filed, "Projects/filed.md");
    let fresh = capture(&app_data, &vault, &["fresh"]);

    let list = cli(&app_data, &vault, &["inbox", "list"]);
    let ids: Vec<&str> = list["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, [filed.as_str(), fresh.as_str()]);
    assert_eq!(list["items"][0]["filedTo"], "Projects/filed.md");
    assert_eq!(list["items"][0]["filedAction"], "folder");

    let stats = cli(&app_data, &vault, &["inbox", "stats"]);
    assert_eq!(stats["totalItems"], 1);
    assert_eq!(stats["itemsByType"], json!({ "note": 1 }));

    let history = cli(&app_data, &vault, &["inbox", "filing-history"]);
    assert_eq!(history["entries"][0]["itemId"], filed.as_str());
    assert_eq!(history["entries"][0]["filedTo"], "Projects/filed.md");
    assert_eq!(history["entries"][0]["tags"], json!(["Work"]));

    let suggestions = cli(&app_data, &vault, &["inbox", "suggestions", &fresh]);
    let first = &suggestions["suggestions"][0];
    assert_eq!(first["destination"]["type"], "folder", "{suggestions}");
    assert_eq!(first["destination"]["path"], "Projects", "{suggestions}");
}

/// A filed capture's files belong to the note filing made, which embeds them; deleting the
/// capture keeps them, and an unfiled capture's files go with it.
#[test]
fn deleting_a_filed_capture_keeps_the_files_its_note_embeds() {
    let (_tmp, app_data, vault) = setup();
    let filed = capture(&app_data, &vault, &["filed"]);
    let loose = capture(&app_data, &vault, &["loose"]);
    for id in [&filed, &loose] {
        let dir = vault.join("attachments/inbox").join(id);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("hero.png"), b"png").unwrap();
    }
    mark_filed(&app_data, &vault, &filed, "Projects/filed.md");

    for id in [&filed, &loose] {
        assert_eq!(
            cli(&app_data, &vault, &["inbox", "delete", id, "--yes"]),
            json!({ "success": true })
        );
        assert_eq!(cli(&app_data, &vault, &["inbox", "get", id]), Value::Null);
    }
    assert!(
        vault
            .join("attachments/inbox")
            .join(&filed)
            .join("hero.png")
            .exists()
    );
    assert!(!vault.join("attachments/inbox").join(&loose).exists());
}

/// The app's filing lock is per process: while a filing journal names a capture (a filing the
/// app runs, or one a crash cut, which the app keeps for its retry), archive and delete refuse
/// and change nothing.
#[test]
fn archive_and_delete_refuse_while_a_filing_journal_names_the_capture() {
    let (_tmp, app_data, vault) = setup();
    let id = capture(&app_data, &vault, &["being filed"]);
    let journal = vault.join(".memry/inbox-filing").join(format!("{id}.json"));
    std::fs::create_dir_all(journal.parent().unwrap()).unwrap();
    std::fs::write(&journal, r#"{"noteId":"n","folder":"Projects"}"#).unwrap();

    let filing = "MemryNote is filing this inbox item, or a filing of it did not finish. Open MemryNote and file, archive or delete it there.";
    assert_eq!(
        refused(&app_data, &vault, &["inbox", "archive", &id]),
        filing
    );
    assert_eq!(
        refused(&app_data, &vault, &["inbox", "delete", &id, "--yes"]),
        filing
    );
    assert!(journal.exists());
    assert_eq!(
        cli(&app_data, &vault, &["inbox", "get", &id])["archivedAt"],
        Value::Null
    );

    std::fs::remove_file(&journal).unwrap();
    assert_ne!(
        cli(&app_data, &vault, &["inbox", "archive", &id])["archivedAt"],
        Value::Null
    );
}

/// A stale threshold the vault refuses to save fails the command; the TypeScript threw too.
#[test]
fn a_stale_threshold_that_is_not_saved_fails_the_command() {
    let (_tmp, app_data, vault) = setup();
    cli(&app_data, &vault, &["inbox", "stale-threshold"]);
    let db = rusqlite::Connection::open(vault.join(".memry/core/data.db")).unwrap();
    db.execute_batch(
        "CREATE TRIGGER refuse BEFORE INSERT ON local_settings BEGIN SELECT RAISE(ABORT, 'refused'); END;",
    )
    .unwrap();
    drop(db);

    let error = refused(&app_data, &vault, &["inbox", "set-stale-threshold", "30"]);
    assert!(error.contains("refused"), "{error}");
    assert_eq!(cli(&app_data, &vault, &["inbox", "stale-threshold"]), 7);
}

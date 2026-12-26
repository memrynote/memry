//! The command line's writer (`session::open_headless_writer`, #3552 Q3 design PR 2) in a real
//! second process: this test binary run again as [`child_process`], writing the vault with the
//! app closed, beside the running app, or killed in the middle of a create. Its own target: it
//! re-runs its binary. [`headless_domain`] runs the domain open the same way.

mod device_key;
mod headless_domain;
mod vault_env;

use std::collections::BTreeSet;
use std::panic::{AssertUnwindSafe, catch_unwind, resume_unwind};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use memry_core::api::auth::LocalDevice;
use memry_core::crypto::sodium;
use memry_core::domain::tag_rename::RenameJob;
use memry_core::seams::secure_store::SecureStore;
use memry_desktop::notes::agent_update::BodyMerge;
use memry_desktop::notes::create::NewNoteFile;
use memry_desktop::notes::error::NotesError;
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::local_only;
use memry_desktop::notes::service::NotesService;
use memry_desktop::notes::update::{HeaderTagEditInput, NoteUpdateInput};
use memry_desktop::seams::secure_store::{DEVICE_PUBLIC_FILE, read_device_public};
use memry_desktop::session::{
    HeadlessWriter, HeadlessWriterError, HeadlessWriterOpen, open_headless,
    open_headless_writer_with_trash,
};
use memry_desktop::vault::app_edit::Kept;
use memry_desktop::vault::config::settings::update_vault_settings_checked;
use memry_desktop::vault::config::{VaultConfigPatch, config_path};
use memry_desktop::vault::consumer::identity::NoteIdentity;
use memry_desktop::vault::journal_rename::ChangeStep;

use device_key::with_device_key;
use vault_env::{Env, WAIT, env, indexed};

/// Set in the child: `<vault root>|<mode>`.
const CHILD: &str = "MEMRY_HEADLESS_WRITER_CHILD";
/// The exit code of a child cut off in the middle of a create, as a kill would.
const KILLED: i32 = 86;

fn identity(store: Arc<dyn SecureStore>) -> Option<Arc<dyn NoteIdentity>> {
    Some(NotesIdentity::new(store))
}

fn remove(path: &Path) -> Result<(), String> {
    std::fs::remove_file(path).map_err(|error| error.to_string())
}

fn note(title: &str, content: &str) -> NewNoteFile {
    NewNoteFile {
        title: title.into(),
        content: content.into(),
        ..NewNoteFile::default()
    }
}

/// The app's device, as `device-id.pub` names it.
fn app_device() -> LocalDevice {
    LocalDevice::from_store(with_device_key().as_ref()).unwrap()
}

/// The profile the child reads `device-id.pub` from, beside the vault.
fn profile_of(root: &Path) -> PathBuf {
    root.with_extension("profile")
}

/// Leaves `device-id.pub` as the app does: the public half of [`with_device_key`]'s key.
fn publish_device(root: &Path) {
    let (public, _) = sodium::sign_seed_keypair(&[7u8; 32]).unwrap();
    let profile = profile_of(root);
    std::fs::create_dir_all(&profile).unwrap();
    let text = format!("{}\n", STANDARD.encode(public));
    std::fs::write(profile.join(DEVICE_PUBLIC_FILE), text).unwrap();
}

/// The headless writer as the command line opens it: under the device `device-id.pub` names,
/// with no key in the process.
fn writer(root: &Path) -> HeadlessWriter {
    let device = read_device_public(&profile_of(root)).expect("device-id.pub");
    match open_headless_writer_with_trash(root, device, remove) {
        Ok(HeadlessWriterOpen::Opened(writer)) => writer,
        Ok(HeadlessWriterOpen::Refused(_)) => panic!("the open was refused"),
        Err(error) => panic!("the open failed: {error}"),
    }
}

fn set_body(id: &str, body: &str) -> NoteUpdateInput {
    NoteUpdateInput {
        id: id.into(),
        content: Some(body.into()),
        ..NoteUpdateInput::default()
    }
}

/// The child's side; does nothing in a normal run.
#[test]
fn child_process() {
    let Some(spec) = std::env::var_os(CHILD) else {
        return;
    };
    let spec = spec.into_string().expect("utf-8 spec");
    let (root, mode) = spec.split_once('|').expect("spec");
    let root = PathBuf::from(root);
    if mode == "domain" {
        return headless_domain::child(&root);
    }
    let w = writer(&root);
    let args: Vec<&str> = mode.split(':').collect();
    match args.as_slice() {
        // Every note and folder operation, with the app closed.
        ["ops", kept, gone] => {
            let a = w
                .notes
                .create(&w.open, note("Alpha", "alpha body\n"))
                .unwrap();
            let b = w
                .notes
                .create(&w.open, note("Beta", "beta body\n"))
                .unwrap();
            w.notes
                .update(&w.open, set_body(kept, "second body\n"))
                .unwrap();
            w.notes.rename(&w.open, &b.id, "Beta Two").unwrap();
            w.notes.create_folder(&w.open, "Proj").unwrap();
            w.notes.move_to_folder(&w.open, &a.id, "Proj").unwrap();
            local_only::set(&w.open, kept, true, None).unwrap();
            w.notes.delete(&w.open, gone, true).unwrap();
            assert!(!w.open.vault.has_editor(), "no editor is built");
            println!("\nIDS {} {}", a.id, b.id);
        }
        // A create and an update while the app runs.
        ["beside", kept] => {
            let a = w
                .notes
                .create(&w.open, note("Alpha", "alpha body\n"))
                .unwrap();
            w.notes
                .update(&w.open, set_body(kept, "second body\n"))
                .unwrap();
            println!("\nIDS {}", a.id);
        }
        // A create, then every edit of the note it made, with the app closed.
        ["created"] => {
            let made = w
                .notes
                .create(&w.open, note("Fresh", "fresh body\n"))
                .unwrap();
            w.notes
                .update(&w.open, set_body(&made.id, "updated body\n"))
                .unwrap();
            let status = [("status".to_owned(), serde_json::json!("done"))];
            w.notes
                .merge_properties(&w.open, &made.id, status.into_iter().collect())
                .unwrap();
            let tags = HeaderTagEditInput {
                add: Some(vec!["cli".into()]),
                ..HeaderTagEditInput::default()
            };
            let tagged = NoteUpdateInput {
                id: made.id.clone(),
                header_tags: Some(tags),
                ..NoteUpdateInput::default()
            };
            w.notes.update(&w.open, tagged).unwrap();
            w.notes
                .update_by_agent(
                    &w.open,
                    &made.id,
                    BodyMerge::Append,
                    "appended line\n".into(),
                )
                .unwrap();
            assert!(!w.open.vault.has_editor(), "no editor is built");
            println!("\nIDS {}", made.id);
        }
        // A create cut off before its file is written, or once it is.
        ["kill", at] => {
            let at = (*at).to_owned();
            let _ = w.notes.create_checked(
                &w.open,
                note("Crash", "crash body\n"),
                &mut || {
                    if at == "before" {
                        std::process::exit(KILLED);
                    }
                },
                &mut || std::process::exit(KILLED),
            );
            panic!("the create was not cut off");
        }
        other => panic!("unknown mode {other:?}"),
    }
}

fn run_child(root: &Path, mode: &str) -> Output {
    publish_device(root);
    Command::new(std::env::current_exe().expect("test binary"))
        .args([
            "--exact",
            "child_process",
            "--test-threads=1",
            "--nocapture",
        ])
        .env(CHILD, format!("{}|{mode}", root.display()))
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .expect("run the child")
}

/// The ids the child printed.
fn ids(out: &Output) -> Vec<String> {
    let text = String::from_utf8_lossy(&out.stdout);
    assert!(
        out.status.success(),
        "child failed: {}\n{text}\n{}",
        out.status,
        String::from_utf8_lossy(&out.stderr)
    );
    let line = text
        .lines()
        .find_map(|line| line.split_once("IDS ").map(|(_, ids)| ids.trim()))
        .unwrap_or_else(|| panic!("no ids from the child:\n{text}"));
    line.split(' ').map(str::to_owned).collect()
}

/// Every Yjs update and snapshot in the vault's core.
fn document_rows(root: &Path) -> i64 {
    let conn = rusqlite::Connection::open(root.join(".memry/core/data.db")).unwrap();
    conn.query_row(
        "SELECT (SELECT count(*) FROM yjs_updates) + (SELECT count(*) FROM yjs_snapshots)",
        [],
        |row| row.get(0),
    )
    .unwrap()
}

/// Every device a clock of these notes' records names.
fn clock_devices(root: &Path, ids: &[&str]) -> BTreeSet<String> {
    let conn = rusqlite::Connection::open(root.join(".memry/core/data.db")).unwrap();
    let mut devices = BTreeSet::new();
    for id in ids {
        let clock: String = conn
            .query_row(
                "SELECT clock FROM sync_items WHERE item_type = 'note' AND item_id = ?1",
                [id],
                |row| row.get(0),
            )
            .unwrap();
        let clock: serde_json::Map<String, serde_json::Value> =
            serde_json::from_str(&clock).unwrap();
        devices.extend(clock.keys().cloned());
    }
    devices
}

fn app_notes(e: &Env) -> Arc<NotesService> {
    NotesService::with_trash(e.tier.clone(), with_device_key(), remove)
}

fn opened() -> Env {
    let mut e = env(identity);
    e.open();
    e.after_reconcile();
    e
}

fn path_of(e: &Env, id: &str) -> String {
    let rows = e.rows();
    let named: Vec<_> = rows.iter().filter(|(row, _)| row == id).collect();
    assert_eq!(named.len(), 1, "one row for {id}: {rows:?}");
    named[0].1.clone()
}

/// With the app closed, the command line feeds no document: it writes no Yjs update at all, so
/// it never reuses a client id of the app's documents. The next open of the app takes each file
/// once: every note holds its file's text once, the update's replaced body is kept, and no
/// file becomes a second note.
#[test]
fn with_the_app_closed_the_cli_writes_files_only_and_the_app_takes_each_once() {
    let mut e = opened();
    let open = e.session.current().unwrap();
    let notes = app_notes(&e);
    let kept = notes
        .create(&open, note("Kept", "first body\n"))
        .unwrap()
        .id;
    let gone = notes.create(&open, note("Gone", "gone body\n")).unwrap().id;
    drop((open, notes));
    e.close();
    let before = document_rows(&e.vault);

    let out = run_child(&e.vault, &format!("ops:{kept}:{gone}"));

    let ids = ids(&out);
    assert_eq!(document_rows(&e.vault), before, "no document update");
    let written = clock_devices(&e.vault, &[&ids[0], &ids[1], &kept]);
    assert_eq!(written, [app_device().device_id().to_owned()].into());
    let (a, b) = (&ids[0], &ids[1]);
    e.open();
    e.after_reconcile();
    assert_eq!(e.body(a), "alpha body");
    assert_eq!(e.body(b), "beta body");
    assert_eq!(e.body(&kept), "second body");
    assert!(
        e.versions(&kept).iter().any(|v| v.contains("first body")),
        "the replaced body is kept: {:?}",
        e.versions(&kept)
    );
    assert!(path_of(&e, a).starts_with("Proj/"));
    assert!(path_of(&e, b).ends_with("Beta Two.md"));
    path_of(&e, &kept);
    assert_eq!(e.rows().len(), 3, "no second note: {:?}", e.rows());
    let open = e.session.current().unwrap();
    assert_eq!(local_only::count(&open).unwrap(), 1);
}

/// Beside the running app, the app's consumer feeds the command line's files at once: the new
/// note's body, and the update as an outside edit that keeps the body it replaced.
#[test]
fn beside_the_running_app_its_consumer_feeds_the_cli_files() {
    let e = opened();
    let open = e.session.current().unwrap();
    let kept = app_notes(&e)
        .create(&open, note("Kept", "first body\n"))
        .unwrap()
        .id;

    let out = run_child(&e.vault, &format!("beside:{kept}"));

    let a = ids(&out).remove(0);
    let fed = || e.body(&a) == "alpha body" && e.body(&kept) == "second body";
    let deadline = Instant::now() + WAIT;
    while !fed() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(50));
    }
    assert!(
        fed(),
        "a: {:?} kept: {:?} rows: {:?} file: {:?}",
        e.body(&a),
        e.body(&kept),
        e.rows(),
        e.read(&path_of(&e, &kept))
    );
    assert!(e.versions(&kept).iter().any(|v| v.contains("first body")));
    path_of(&e, &a);
    path_of(&e, &kept);
}

fn killed_create(at: &str) -> Env {
    let mut e = opened();
    e.close();
    let out = run_child(&e.vault, &format!("kill:{at}"));
    assert_eq!(
        out.status.code(),
        Some(KILLED),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    e.open();
    e.after_reconcile();
    e
}

/// A command line killed once the file is written leaves one note, which the app's open walk
/// fills from the file.
#[test]
fn a_cli_create_killed_after_its_file_is_one_note_filled_by_the_app() {
    let e = killed_create("after");
    let rows = e.rows();
    assert_eq!(rows.len(), 1, "{rows:?}");
    assert_eq!(e.body(&rows[0].0), "crash body");
}

/// Killed before the file is written: the row stays with no file, and nothing else is made.
#[test]
fn a_cli_create_killed_before_its_file_leaves_no_second_note() {
    let e = killed_create("before");
    let rows = e.rows();
    assert_eq!(rows.len(), 1, "{rows:?}");
    assert!(!e.vault.join(&rows[0].1).exists());
}

/// With the app closed, a note the command line created takes every later edit of it, as
/// Electron's command line does (`apps/cli/src/app-core/notes.ts:353`): its document is empty,
/// so the file is all of it. The next open fills the document from the file once.
#[test]
fn with_the_app_closed_the_cli_edits_a_note_it_created_and_the_app_takes_it_once() {
    let mut e = opened();
    e.close();
    let before = document_rows(&e.vault);

    let out = run_child(&e.vault, "created");

    let id = ids(&out).remove(0);
    assert_eq!(document_rows(&e.vault), before, "no document update");
    e.open();
    e.after_reconcile();
    let file = e.read(&path_of(&e, &id));
    for edit in ["updated body", "status: done", "cli", "appended line"] {
        assert!(file.contains(edit), "{edit} in {file:?}");
    }
    assert!(!file.contains("fresh body"), "{file:?}");
    assert_eq!(e.body(&id), "updated body\nappended line");
    assert_eq!(e.rows().len(), 1, "one note: {:?}", e.rows());
}

/// A note whose row has no hash while its document holds a body its file lacks (an app edit
/// the write-back has not written) is refused, its file left as it was: the app fills only an
/// empty document from a file, so the edit would never reach the note.
#[test]
fn an_edit_of_a_note_whose_document_holds_a_body_is_refused() {
    let mut e = opened();
    let open = e.session.current().unwrap();
    let id = app_notes(&e)
        .create(&open, note("Kept", "app body\n"))
        .unwrap()
        .id;
    let path = path_of(&e, &id);
    drop(open);
    e.close();
    let file = e.vault.join(&path);
    let older = std::fs::read_to_string(&file)
        .unwrap()
        .replace("app body", "file body");
    std::fs::write(&file, &older).unwrap();
    rusqlite::Connection::open(e.vault.join(".memry/core/data.db"))
        .unwrap()
        .execute(
            "UPDATE note_files SET content_hash = NULL WHERE note_id = ?1",
            [&id],
        )
        .unwrap();
    publish_device(&e.vault);
    let w = writer(&e.vault);

    let updated = w.notes.update(&w.open, set_body(&id, "other\n"));
    let appended = w
        .notes
        .update_by_agent(&w.open, &id, BodyMerge::Append, "more\n".into())
        .map(drop);

    for refused in [updated.map(drop), appended] {
        let Err(error) = refused else {
            panic!("the edit was made");
        };
        assert!(
            matches!(error, NotesError::EditKept(Kept::AppWriting)),
            "{error:?}"
        );
        assert!(
            error
                .to_string()
                .contains("open MemryNote, then run this command again"),
            "{error}"
        );
    }
    assert_eq!(std::fs::read_to_string(&file).unwrap(), older);
}

/// A vault whose rows cannot be locked (a volume without file locks) is never written: the app
/// beside the command line could not see the write.
#[test]
fn a_vault_whose_rows_cannot_be_locked_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    drop(open_headless(dir.path()).unwrap());
    std::fs::create_dir(dir.path().join(".memry/core/rows.lock")).unwrap();

    let opened = open_headless_writer_with_trash(dir.path(), app_device(), remove);

    assert!(matches!(
        opened,
        Err(HeadlessWriterError::Notes(NotesError::Unlockable))
    ));
}

/// A journal setting change a crash cut short, its day unable to go back (a folder took the
/// day's old path): the command line's folder delete and rename meet the change that waits as
/// the app's do, and the folder it holds stays with its day.
#[test]
fn a_journal_change_that_waits_holds_its_folder_against_the_cli() {
    let mut e = env(identity);
    std::fs::create_dir_all(e.vault.join(".memry")).unwrap();
    let config = r#"{"journalFolder":"journal","journalDateFormat":"YYYY-MM-DD"}"#;
    std::fs::write(config_path(&e.vault), config).unwrap();
    e.write("journal/2025-01-02.md", "A day\n");
    e.open();
    e.facts_until(indexed);
    let patch = VaultConfigPatch {
        journal_folder: Some("Box/Diary".into()),
        ..VaultConfigPatch::default()
    };
    let core = e.core();
    let killed = catch_unwind(AssertUnwindSafe(|| {
        let mut step = |step| {
            if step == ChangeStep::Moved {
                resume_unwind(Box::new(()));
            }
        };
        update_vault_settings_checked(&e.vault, Some((&core, &e.tier)), patch, |_| {}, &mut step)
    }));
    assert!(killed.is_err(), "the change was not cut short");
    e.close();
    std::fs::create_dir_all(e.vault.join("journal/2025-01-02.md")).unwrap();
    publish_device(&e.vault);
    let w = writer(&e.vault);

    let deleted = w.notes.delete_folder(&w.open, "Box/Diary");
    let moved = w
        .notes
        .rename_folder(&w.open, "Box/Diary", "Moved", |_| panic!("announced"))
        .map(|_| ());

    for refused in [deleted, moved] {
        assert!(
            matches!(refused, Err(NotesError::JournalChangeWaits)),
            "{refused:?}"
        );
    }
    assert!(e.vault.join("Box/Diary/2025-01-02.md").is_file());
}

/// A tag rename from the command line (#3552 Q4) writes its tag hub's records under the device
/// `device-id.pub` names, never the store the writer holds no key in: the file takes the new
/// tag, the note's clock names only that device, and no document is fed or built.
#[test]
fn a_tag_rename_from_the_cli_runs_under_the_public_device_and_feeds_no_document() {
    let mut e = opened();
    let open = e.session.current().unwrap();
    let held = NewNoteFile {
        tags: vec!["job".into()],
        ..note("Held", "Body #job.\n")
    };
    let id = app_notes(&e).create(&open, held).unwrap().id;
    let path = path_of(&e, &id);
    drop(open);
    e.close();
    let documents = document_rows(&e.vault);
    publish_device(&e.vault);
    let w = writer(&e.vault);
    let job = RenameJob {
        from: "job".into(),
        to: "career".into(),
        run_id: "run".into(),
    };

    let renamed = w
        .notes
        .rename_tag(&w.open, &job, &mut |_, _| {})
        .expect("the rename runs");

    assert_eq!(renamed.written, vec![id.clone()]);
    assert!(renamed.failed_note_ids.is_empty(), "{renamed:?}");
    let text = e.read(&path);
    assert!(text.contains("career") && !text.contains("job"), "{text}");
    assert_eq!(
        clock_devices(&e.vault, &[&id]),
        BTreeSet::from([app_device().device_id().to_owned()])
    );
    assert_eq!(document_rows(&e.vault), documents, "no document update");
    assert!(!w.open.vault.has_editor(), "no editor is built");
}

//! The row lane across processes (`rows::cross`, #3552): a second real process, this test
//! binary run again as [`child_process`], holds its own `RowOwner` on the fixture's vault and
//! races the app's row writes.

use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::Duration;

use memry_core::domain::notes::app_move::AppMoved;

use super::*;
use crate::error::CoreError;
use crate::notes::error::NotesError;
use crate::vault::app_move::finish_interrupted;
use crate::vault::consumer::rows::{Lane, RowError, Settle};
use crate::vault::path_key::folded_key;

/// Set in the child: `<vault root>|<mode>`.
const CHILD: &str = "MEMRY_ROWS_CHILD";
const RACED: usize = 40;

fn spawn(f: &Fixture, mode: &str) -> Child {
    Command::new(std::env::current_exe().expect("test binary"))
        .args([
            "--exact",
            "vault::consumer::tests::cross_process::child_process",
            "--test-threads=1",
            "--nocapture",
        ])
        .env(CHILD, format!("{}|{mode}", f.root.display()))
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn the child")
}

fn finished(child: Child) {
    let out = child.wait_with_output().expect("wait");
    assert!(
        out.status.success(),
        "child failed: {}\nstdout:\n{}\nstderr:\n{}",
        out.status,
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
}

/// A signal file beside the vault.
fn signal(root: &Path, name: &str) -> PathBuf {
    root.parent().expect("the fixture's dir").join(name)
}

fn wait_for(path: &Path) {
    for _ in 0..6000 {
        if path.exists() {
            return;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    panic!("{} never appeared", path.display());
}

fn send(root: &Path, name: &str) {
    std::fs::write(signal(root, name), b"").expect("signal");
}

/// Every row of the vault: `(note_id, path)`.
fn rows_of(f: &Fixture) -> Vec<(String, String)> {
    f.vault.note_files().list_paths().unwrap()
}

/// Counts the lane's catch-ups with another process.
fn count_catch_ups(f: &Fixture) -> Arc<AtomicUsize> {
    let count = Arc::new(AtomicUsize::new(0));
    let seen = count.clone();
    let settle: Settle = Arc::new(move |_: &mut Lane<'_>| {
        seen.fetch_add(1, Ordering::SeqCst);
    });
    f.rows.on_foreign_write(f.session(), settle);
    count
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
    let core = root.join(".memry/core");
    let vault = Arc::new(
        Vault::open_with(core.to_string_lossy().into_owned(), OpenOptions::default()).unwrap(),
    );
    let writer = vault.notes_writer(with_device_key()).unwrap();
    let rows = RowOwner::new();
    let session = rows.open(&root, vault.clone()).unwrap();
    let (mode, arg) = mode.split_once(':').unwrap_or((mode, ""));
    match mode {
        // Takes the lane, waits for the app to ask for it, then writes `Notes/Foo.md`.
        "twin" => {
            let id = writer.create("Foo".into(), None).unwrap();
            let mut lane = rows.lane_of(session).unwrap();
            send(&root, "held");
            wait_for(&signal(&root, "go"));
            std::thread::sleep(Duration::from_millis(500));
            lane.put(&id, "Notes/Foo.md", Fixture::stat(1)).unwrap();
        }
        "race" => {
            let ids: Vec<String> = (0..RACED)
                .map(|_| writer.create("Raced".into(), None).unwrap())
                .collect();
            send(&root, "ready");
            wait_for(&signal(&root, "go"));
            for (i, id) in ids.iter().enumerate() {
                match rows.reserve(session, id, &format!("N{i}.md"), Fixture::stat(1)) {
                    Ok(()) | Err(RowError::Collision(_)) => {}
                    Err(error) => panic!("{error}"),
                }
            }
        }
        // Holds the lane until told to let go, or until killed.
        "hold" => {
            let _lane = rows.lane_of(session).unwrap();
            send(&root, "held");
            wait_for(&signal(&root, "release"));
        }
        // Records the app move of `arg` from `a.md` to `b.md`, moves the file, and dies
        // before the move's transaction.
        "move" => {
            let mut lane = rows.lane_of(session).unwrap();
            let moved = AppMoved {
                old_path: "a.md",
                new_path: "b.md",
                title: None,
                keeps_kind: true,
            };
            lane.begin_move(&writer, arg, moved).unwrap();
            std::fs::rename(root.join("a.md"), root.join("b.md")).unwrap();
            std::process::exit(0);
        }
        // Creates a note as the command line will: record, row, then file.
        "create" => {
            let id = writer.create("c".into(), None).unwrap();
            rows.reserve(session, &id, "c.md", Fixture::stat(6))
                .unwrap();
            std::fs::write(root.join("c.md"), "hello\n").unwrap();
            std::fs::write(signal(&root, "created"), &id).unwrap();
        }
        other => panic!("unknown mode {other}"),
    }
}

/// The app asks for `notes/foo.md` while the other process holds the lane to write
/// `Notes/Foo.md`: it waits, sees that row, and is refused. One file, one row.
#[test]
fn a_case_twin_across_processes_is_refused() {
    let f = fixture();
    let id = f.note();
    let child = spawn(&f, "twin");
    wait_for(&signal(&f.root, "held"));
    send(&f.root, "go");
    let error = f
        .rows
        .reserve(f.session(), &id, "notes/foo.md", Fixture::stat(1))
        .expect_err("the child's row holds the file");
    assert!(matches!(error, RowError::Collision(_)), "{error}");
    finished(child);
    let twins: Vec<_> = rows_of(&f)
        .into_iter()
        .filter(|(_, path)| folded_key(path) == "notes/foo.md")
        .collect();
    assert_eq!(twins.len(), 1, "{twins:?}");
    assert_eq!(twins[0].1, "Notes/Foo.md");
}

/// Both processes write the same files under two spellings at once: each file ends with one
/// row, and every write that was not refused kept its row.
#[test]
fn processes_racing_case_twins_leave_one_row_per_file() {
    let f = fixture();
    let ids: Vec<String> = (0..RACED).map(|_| f.note()).collect();
    let child = spawn(&f, "race");
    wait_for(&signal(&f.root, "ready"));
    let session = f.session();
    send(&f.root, "go");
    let mut won = Vec::new();
    for (i, id) in ids.iter().enumerate() {
        match f
            .rows
            .reserve(session, id, &format!("n{i}.md"), Fixture::stat(1))
        {
            Ok(()) => won.push(id.clone()),
            Err(RowError::Collision(_)) => {}
            Err(error) => panic!("{error}"),
        }
    }
    finished(child);
    let rows = rows_of(&f);
    assert_eq!(rows.len(), RACED, "one row per file: {rows:?}");
    let mut keys: Vec<String> = rows.iter().map(|(_, path)| folded_key(path)).collect();
    keys.sort();
    keys.dedup();
    assert_eq!(keys.len(), RACED, "{rows:?}");
    for id in won {
        assert!(rows.iter().any(|(note_id, _)| *note_id == id), "{id} lost");
    }
}

/// A lane the other process does not let go of is `Busy` after the wait, for the app's
/// operation and the consumer alike; nothing is written, and the next try after it lets go
/// goes ahead.
#[test]
fn a_lane_held_past_the_wait_is_busy() {
    let f = fixture();
    let id = f.note();
    f.write("q.md", "q\n");
    let child = spawn(&f, "hold");
    wait_for(&signal(&f.root, "held"));
    f.rows.set_wait(Duration::from_millis(200));
    let error = f
        .rows
        .reserve(f.session(), &id, "busy.md", Fixture::stat(1))
        .expect_err("held by the child");
    assert!(matches!(error, RowError::Busy), "{error}");
    assert_eq!(NotesError::from(error).kind_and_code().1, "vault_busy");
    assert!(matches!(f.added("q.md"), Step::Retry(_)));
    assert!(rows_of(&f).is_empty());
    send(&f.root, "release");
    finished(child);
    f.rows
        .reserve(f.session(), &id, "busy.md", Fixture::stat(1))
        .unwrap();
}

/// The OS lets go of a dead holder's lock.
#[test]
fn the_lock_is_free_once_its_holder_died() {
    let f = fixture();
    let id = f.note();
    let mut child = spawn(&f, "hold");
    wait_for(&signal(&f.root, "held"));
    child.kill().unwrap();
    child.wait().unwrap();
    f.rows
        .reserve(f.session(), &id, "after.md", Fixture::stat(1))
        .unwrap();
}

/// A process that died between recording a note's move and moving its row leaves the file at
/// the new path: the app's next lane finishes the move, so the moved file is never a new note,
/// and tells its subscribers.
#[test]
fn a_move_another_process_left_cut_short_is_finished_by_the_next_lane() {
    let mut f = fixture();
    let (id, other) = (f.note(), f.note());
    f.write("a.md", "a\n");
    f.rows
        .reserve(f.session(), &id, "a.md", Fixture::stat(2))
        .unwrap();
    let (root, vault, search) = (f.root.clone(), f.vault.clone(), f.applier.search.clone());
    let (writer, identity) = (f.identity.writer.clone(), f.identity.clone());
    let settle: Settle = Arc::new(move |lane: &mut Lane<'_>| {
        let ctx = IdentityCtx {
            root: &root,
            vault: &vault,
            search: &search,
        };
        finish_interrupted(&ctx, &writer, lane, &*identity);
    });
    f.rows.on_foreign_write(f.session(), settle);
    f.facts();
    finished(spawn(&f, &format!("move:{id}")));
    f.rows
        .reserve(f.session(), &other, "x.md", Fixture::stat(1))
        .unwrap();
    assert_eq!(only_note(&f, "b.md"), id);
    assert!(f.row("a.md").is_none());
    assert_eq!(rows_of(&f).len(), 2);
    assert!(f.identity.writer.pending_app_moves().unwrap().is_empty());
    assert!(f.facts().contains(&Applied::Renamed {
        note_id: id,
        old_path: "a.md".into(),
        new_path: "b.md".into(),
        kind: super::super::MoveKind::Renamed,
    }));
}

/// A note the other process created, with its row and file, is one note here: the watcher's
/// report of its file finds the row and fills the note's body, and the lane told its
/// subscribers of the row first.
#[test]
fn a_note_another_process_created_is_one_note_with_its_body() {
    let mut f = fixture();
    finished(spawn(&f, "create"));
    let id = std::fs::read_to_string(signal(&f.root, "created")).unwrap();
    assert_eq!(f.added("c.md"), Step::Done);
    assert_eq!(only_note(&f, "c.md"), id);
    assert_eq!(rows_of(&f).len(), 1);
    assert_eq!(f.body(&id), "hello");
    let facts = f.facts();
    assert!(
        facts.iter().any(|fact| matches!(
            fact,
            Applied::Added { note_id, source: ChangeSource::OtherProcess, .. } if *note_id == id
        )),
        "{facts:?}"
    );
    assert!(f.identity.adopted.lock().unwrap().is_empty());
}

/// The app's own writes never look like another process's: alone, a lane never catches up.
#[test]
fn the_apps_own_writes_are_not_taken_for_another_process() {
    let mut f = fixture();
    let catch_ups = count_catch_ups(&f);
    let id = f.note();
    f.write("a.md", "a\n");
    assert_eq!(f.added("a.md"), Step::Done);
    let session = f.session();
    f.rows
        .reserve(session, &id, "r.md", Fixture::stat(1))
        .unwrap();
    f.rows
        .record_write(session, &id, "r.md", Fixture::stat(2))
        .unwrap();
    f.rows.rename(session, &id, "s.md").unwrap();
    f.rows.remove(session, &id).unwrap();
    assert_eq!(catch_ups.load(Ordering::SeqCst), 0);
    let facts = f.facts();
    assert!(
        !facts.iter().any(|fact| matches!(
            fact,
            Applied::Added {
                source: ChangeSource::OtherProcess,
                ..
            } | Applied::Removed {
                source: ChangeSource::OtherProcess,
                ..
            }
        )),
        "{facts:?}"
    );
    finished(spawn(&f, "create"));
    f.rows
        .reserve(session, &id, "t.md", Fixture::stat(1))
        .unwrap();
    assert_eq!(catch_ups.load(Ordering::SeqCst), 1);
}

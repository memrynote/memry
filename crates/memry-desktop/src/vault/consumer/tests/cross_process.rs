//! The row lane across processes (`rows::cross`, #3552): a second real process, this test
//! binary run again as [`child_process`], holds its own `RowOwner` on the fixture's vault and
//! races the app's row writes.

use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::Duration;

use memry_core::domain::notes::app_move::AppMoved;
use memry_core::domain::vault_locks::TargetKind;
use memry_core::sync::driver::{AppliedOutcome, AppliedRecord, ApplyObserver};

use super::late_close::{eventually, two_with};
use super::*;
use crate::error::CoreError;
use crate::notes::error::NotesError;
use crate::session::OpenSource;
use crate::sync::disk::DiskObserver;
use crate::vault::app_move::finish_interrupted;
use crate::vault::consumer::VaultTier;
use crate::vault::consumer::rows::{Lane, RowError, Settle};
use crate::vault::path_key::folded_key;

/// Set in the child: `<vault root>|<mode>`.
const CHILD: &str = "MEMRY_ROWS_CHILD";
const RACED: usize = 40;

fn spawn(f: &Fixture, mode: &str) -> Child {
    spawn_at(&f.root, mode)
}

fn spawn_at(root: &Path, mode: &str) -> Child {
    Command::new(std::env::current_exe().expect("test binary"))
        .args([
            "--exact",
            "vault::consumer::tests::cross_process::child_process",
            "--test-threads=1",
            "--nocapture",
        ])
        .env(CHILD, format!("{}|{mode}", root.display()))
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
        // before the move's transaction; `move-hold` holds the lane 600 ms first.
        "move" | "move-hold" => {
            let mut lane = rows.lane_of(session).unwrap();
            let moved = AppMoved {
                old_path: "a.md",
                new_path: "b.md",
                title: None,
                keeps_kind: true,
            };
            lane.begin_move(&writer, arg, moved).unwrap();
            std::fs::rename(root.join("a.md"), root.join("b.md")).unwrap();
            if mode == "move-hold" {
                send(&root, "held");
                std::thread::sleep(Duration::from_millis(600));
            }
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
/// goes ahead. The consumer retries a file at its path, which the watcher reports again, and
/// a removal, which it does not, waits for the lane.
#[test]
fn a_lane_held_past_the_wait_is_busy() {
    let f = fixture();
    let id = f.note();
    f.write("c.md", "c\n");
    f.write("r.md", "r\n");
    assert_eq!(f.added("c.md"), Step::Done);
    assert_eq!(f.added("r.md"), Step::Done);
    let (changed, removed) = (only_note(&f, "c.md"), only_note(&f, "r.md"));
    f.write("q.md", "q\n");
    f.write("c.md", "changed\n");
    std::fs::remove_file(f.root.join("r.md")).unwrap();
    let child = spawn(&f, "hold");
    wait_for(&signal(&f.root, "held"));
    f.rows.set_wait(Duration::from_millis(200));
    let error = f
        .rows
        .reserve(f.session(), &id, "busy.md", Fixture::stat(1))
        .expect_err("held by the child");
    assert!(matches!(error, RowError::Busy), "{error}");
    assert_eq!(NotesError::from(error).kind_and_code().1, "vault_busy");
    assert_eq!(f.added("q.md"), Step::Retry("q.md".into()));
    assert_eq!(f.changed(&changed, "c.md"), Step::Retry("c.md".into()));
    std::thread::scope(|scope| {
        let removal = scope.spawn(|| {
            f.applier.apply(VaultEvent::Removed {
                note_id: removed.clone(),
                path: "r.md".into(),
            })
        });
        std::thread::sleep(Duration::from_millis(700));
        assert!(!removal.is_finished(), "the removal did not wait");
        assert!(f.row("r.md").is_some());
        send(&f.root, "release");
        assert_eq!(removal.join().unwrap(), Step::Done);
    });
    finished(child);
    assert!(f.row("q.md").is_none());
    assert_eq!(f.added("q.md"), Step::Done);
    assert_eq!(f.changed(&changed, "c.md"), Step::Done);
    assert_eq!(f.body(&changed), "changed");
    assert!(f.row("q.md").is_some());
    assert!(f.row("r.md").is_none());
    f.rows
        .reserve(f.session(), &id, "busy.md", Fixture::stat(1))
        .unwrap();
}

/// A lane waiting for another process's lock holds none of the rows' state: an app operation's
/// session and a close go ahead during the wait, and the waiter, once it gets the lock, sees the
/// close. Red, `session_for` waits for the holder, which waits for this test's `release`, until
/// the child gives up on it and fails.
#[test]
fn a_lane_waiting_for_another_process_stalls_no_session_or_close() {
    let f = fixture();
    let child = spawn(&f, "hold");
    wait_for(&signal(&f.root, "held"));
    f.rows.set_wait(Duration::from_secs(3600));
    std::thread::scope(|scope| {
        let waiter = scope.spawn(|| f.rows.lane_for(&f.vault).map(drop));
        // Into the OS wait; a waiter not yet in it only makes this test pass vacuously.
        std::thread::sleep(Duration::from_millis(300));
        assert!(!waiter.is_finished(), "the lane did not wait for the child");
        let session = f.rows.session_for(&f.vault).expect("still open");
        f.rows.close_session(session);
        send(&f.root, "release");
        let waited = waiter.join().unwrap();
        assert!(matches!(waited, Err(RowError::Closed)), "{waited:?}");
    });
    finished(child);
}

/// A lock pulled while another process holds the rows: its reconcile waits past the app's wait
/// for the lane, never runs without it, and runs once that process lets go.
#[test]
fn a_pulled_lock_waits_for_the_other_process_then_reconciles_under_the_lane() {
    let f = fixture();
    let tier = VaultTier::new(f.store.clone());
    let rows = tier.rows();
    let session = rows.open(&f.root, f.vault.clone()).unwrap();
    rows.set_wait(Duration::from_millis(200));
    let id = f.note();
    f.write("p.md", "p\n");
    rows.reserve(session, &id, "p.md", Fixture::stat(2))
        .unwrap();
    let read_only = || {
        let meta = std::fs::metadata(f.root.join("p.md")).unwrap();
        meta.permissions().readonly()
    };
    let child = spawn(&f, "hold");
    wait_for(&signal(&f.root, "held"));
    f.vault
        .locks()
        .set(TargetKind::Note, &id, true, "device-b")
        .unwrap();
    let observer = DiskObserver::new(tier.clone(), f.root.clone(), f.vault.clone());
    let pull = std::thread::spawn(move || {
        observer.records_applied(&[AppliedRecord {
            item_type: "vault_lock".into(),
            item_id: id,
            outcome: AppliedOutcome::Updated,
            conflicts: Vec::new(),
            title_before: None,
        }]);
    });
    std::thread::sleep(Duration::from_millis(700));
    assert!(!pull.is_finished(), "the reconcile ran without the lane");
    assert!(!read_only());
    send(&f.root, "release");
    finished(child);
    pull.join().unwrap();
    assert!(read_only(), "the pulled lock was never reconciled");
}

/// A move another process left cut short while it still holds the rows for a moment: the open
/// waits it out and finishes the move before its walk, which then finds the moved file named.
#[test]
fn the_open_waits_out_another_process_and_finishes_its_cut_short_move_first() {
    let t = two_with(Duration::from_secs(5));
    std::fs::write(t.b.join("a.md"), "a\n").unwrap();
    let opened = t.session.open(&t.b, OpenSource::Select).unwrap();
    let files = opened.vault.vault.note_files();
    let id = eventually("a.md's note", || {
        let row = files.by_path("a.md").unwrap();
        row.filter(|row| row.content_hash.is_some())
            .map(|row| row.note_id)
    });
    drop((files, opened));
    t.session.close();
    let child = spawn_at(&t.b, &format!("move-hold:{id}"));
    wait_for(&signal(&t.b, "held"));
    t.tier.rows().set_wait(Duration::from_millis(500));
    let opened = t.session.open(&t.b, OpenSource::Select).unwrap();
    finished(child);
    let vault = opened.vault.vault.clone();
    eventually("the walk", || t.tier.rows().walked(&vault).then_some(()));
    let files = vault.note_files();
    assert_eq!(files.by_path("b.md").unwrap().expect("a row").note_id, id);
    assert!(files.by_path("a.md").unwrap().is_none());
    assert_eq!(files.list_paths().unwrap().len(), 2, "n.md and b.md");
    let writer = vault.notes_writer(t.store.clone()).unwrap();
    assert!(writer.pending_app_moves().unwrap().is_empty());
    t.session.close();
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

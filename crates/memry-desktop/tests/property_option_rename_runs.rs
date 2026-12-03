//! How a run of the option rename queue (`notes::option_rename`, #3517) meets the renames asked
//! while it runs, notes it cannot write, and the vault closing or switching under it. Each run
//! is driven through `run_queued` with the `stop` callback as the hook between notes: it runs
//! before every note, on the run's thread, so what it does lands while the run is mid-job.

use std::cell::Cell;
use std::fs;
use std::sync::{Arc, Mutex};

use memry_desktop::notes::error::NotesError;
use memry_desktop::notes::option_rename::{HOLDS, OptionRenameError, Unfinished, run_queued};
use memry_desktop::notes::property_definitions::PropertyDefinitions;
use memry_desktop::session::OpenSource;

use crate::index_support::until;
use crate::property_option_rename::{Device, device};

const PATHS: [&str; 3] = ["A.md", "B.md", "C.md"];

fn stage(label: &str) -> String {
    format!("---\nStage: {label}\n---\nBody\n")
}

fn three_drafts() -> Device {
    let draft = stage("Draft");
    device(&PATHS.map(|p| (p, draft.as_str())))
}

/// Runs the queue; `during` runs once, before the second note of the first job.
fn run_with_one_note_written(d: &Device, during: impl Fn()) {
    let calls = Cell::new(0);
    let finished = run_queued(&d.open(), &d.notes, &|| {
        calls.set(calls.get() + 1);
        // Calls: before the run, before the job, before the first note, before the second.
        if calls.get() == 4 {
            during();
        }
        false
    });
    finished.unwrap();
    assert!(calls.get() >= 4, "the run reached its second note");
}

fn every_note_holds(d: &Device, label: &str) {
    for path in PATHS {
        assert_eq!(d.e.read(path), stage(label), "{path}");
    }
}

#[test]
fn a_rename_back_while_the_first_runs_takes_every_note_back() {
    let d = three_drafts();
    d.definitions()
        .rename_option("Stage", "Draft", "Ready")
        .unwrap()
        .expect("queued");
    run_with_one_note_written(&d, || {
        d.definitions()
            .rename_option("Stage", "Ready", "Draft")
            .unwrap()
            .expect("queued behind the running job");
    });
    every_note_holds(&d, "Draft");
    assert_eq!(d.options("Stage"), ["Draft", "Done"]);
    assert_eq!(d.queued(), []);
}

#[test]
fn a_chain_asked_while_the_first_runs_takes_every_note_to_its_end() {
    let d = three_drafts();
    d.definitions()
        .rename_option("Stage", "Draft", "Ready")
        .unwrap()
        .expect("queued");
    run_with_one_note_written(&d, || {
        d.definitions()
            .rename_option("Stage", "Ready", "Final")
            .unwrap()
            .expect("queued behind the running job");
    });
    every_note_holds(&d, "Final");
    assert_eq!(d.queued(), []);
}

/// A to B runs; B to A, a note set to A, then A to B again. The last rename is queued even
/// though an equal job is running: that job has passed the note set to A.
#[test]
fn a_rename_there_and_back_and_there_again_while_the_first_runs_ends_on_the_last_label() {
    let d = three_drafts();
    let search = d.open().search;
    d.definitions()
        .rename_option("Stage", "Draft", "Ready")
        .unwrap()
        .expect("queued");
    run_with_one_note_written(&d, || {
        d.definitions()
            .rename_option("Stage", "Ready", "Draft")
            .unwrap()
            .expect("queued");
        d.e.write("Late.md", &stage("Draft"));
        until("the index read the late note", || {
            let late = d.e.rows().into_iter().find(|(_, p)| p == "Late.md");
            late.is_some_and(|(id, _)| {
                let values = search.property_values("Stage").unwrap();
                values.contains(&(id, "Draft".to_owned()))
            })
        });
        d.definitions()
            .rename_option("Stage", "Draft", "Ready")
            .unwrap()
            .expect("queued again");
    });
    every_note_holds(&d, "Ready");
    assert_eq!(d.e.read("Late.md"), stage("Ready"));
    assert_eq!(d.options("Stage"), ["Ready", "Done"]);
    assert_eq!(d.queued(), []);
}

/// The notes the shell tells the user of.
fn told(d: &Device) -> Arc<Mutex<Vec<Unfinished>>> {
    let told = Arc::new(Mutex::new(Vec::new()));
    let sink = told.clone();
    d.notes
        .on_option_rename_unfinished(Arc::new(move |u| sink.lock().unwrap().push(u)));
    told
}

#[test]
fn a_note_a_passing_failure_stops_holds_the_job_until_the_last_hold_and_then_is_told() {
    let d = three_drafts();
    let told = told(&d);
    let busy = d.id("B.md");
    d.notes
        .fail_in_option_rename(Some((&busy, || NotesError::Busy)));

    let job = d.rename("Stage", "Draft", "Ready").expect("queued");
    assert_eq!(d.e.read("A.md"), stage("Ready"));
    assert_eq!(d.e.read("B.md"), stage("Draft"));
    for hold in 2..HOLDS {
        assert_eq!(
            d.queued(),
            std::slice::from_ref(&job),
            "held after run {}",
            hold - 1
        );
        assert!(told.lock().unwrap().is_empty());
        assert!(
            run_queued(&d.open(), &d.notes, &|| false)
                .unwrap()
                .is_empty()
        );
    }
    assert_eq!(d.queued(), std::slice::from_ref(&job));

    // A run that writes it clears the job with nothing to tell.
    d.notes.fail_in_option_rename(None);
    let finished = run_queued(&d.open(), &d.notes, &|| false).unwrap();
    assert_eq!(finished.len(), 1);
    assert_eq!(finished[0].1.failed, 0);
    every_note_holds(&d, "Ready");
    assert!(told.lock().unwrap().is_empty());

    // Held on every run, the job is cleared on the last hold and the user told.
    d.notes
        .fail_in_option_rename(Some((&busy, || NotesError::Busy)));
    let again = d.rename("Stage", "Ready", "Final").expect("queued");
    for _ in 1..HOLDS {
        assert_eq!(d.queued(), std::slice::from_ref(&again));
        run_queued(&d.open(), &d.notes, &|| false).unwrap();
    }
    assert_eq!(d.queued(), []);
    assert_eq!(d.e.read("B.md"), stage("Ready"));
    assert_eq!(
        *told.lock().unwrap(),
        [Unfinished {
            job: again,
            notes: 1
        }]
    );
}

/// A note an earlier rename wrote and the user then deleted is nothing to change: the next
/// rename tells the user of no note.
#[test]
fn a_note_deleted_after_a_rename_is_nothing_to_change_for_the_next() {
    let d = three_drafts();
    let told = told(&d);
    d.rename("Stage", "Draft", "Ready").expect("queued");
    every_note_holds(&d, "Ready");
    let gone = d.id("B.md");
    d.notes.delete(&d.open(), &gone, false).unwrap();
    assert!(!d.e.vault.join("B.md").exists());

    d.rename("Stage", "Ready", "Final").expect("queued");
    assert_eq!(d.queued(), []);
    assert_eq!(d.e.read("A.md"), stage("Final"));
    assert_eq!(d.e.read("C.md"), stage("Final"));
    assert!(
        told.lock().unwrap().is_empty(),
        "{:?}",
        told.lock().unwrap()
    );
}

/// iCloud before macOS 14 swaps an evicted `B.md` for `.B.md.icloud` and the watcher keeps its
/// row (#3004): the note is not gone, so it holds the job, and after the last hold the user is
/// told, since it keeps the old label once it downloads.
#[test]
fn an_icloud_evicted_note_holds_the_job_and_is_told_after_the_last_hold() {
    let mut d = three_drafts();
    let told = told(&d);
    let evicted = d.id("B.md");
    fs::write(d.e.vault.join(".B.md.icloud"), "placeholder").unwrap();
    fs::remove_file(d.e.vault.join("B.md")).unwrap();
    d.e.watcher_live();
    assert!(
        d.e.rows().iter().any(|(id, _)| *id == evicted),
        "the evicted note keeps its row"
    );

    let job = d.rename("Stage", "Draft", "Ready").expect("queued");
    assert_eq!(d.e.read("A.md"), stage("Ready"));
    for _ in 1..HOLDS {
        assert_eq!(d.queued(), std::slice::from_ref(&job));
        assert!(told.lock().unwrap().is_empty());
        run_queued(&d.open(), &d.notes, &|| false).unwrap();
    }
    assert_eq!(d.queued(), []);
    assert_eq!(*told.lock().unwrap(), [Unfinished { job, notes: 1 }]);
}

#[test]
fn a_note_that_cannot_be_written_clears_the_job_and_is_told() {
    let d = three_drafts();
    let told = told(&d);
    let broken = d.id("C.md");
    d.notes
        .fail_in_option_rename(Some((&broken, || NotesError::FrontmatterUnreadable)));
    let job = d.rename("Stage", "Draft", "Ready").expect("queued");
    assert_eq!(d.queued(), []);
    assert_eq!(d.e.read("C.md"), stage("Draft"));
    assert_eq!(*told.lock().unwrap(), [Unfinished { job, notes: 1 }]);
}

/// The switch lands between two jobs: a run that went on would read the first vault's
/// definitions file, which the test makes unreadable once the vault is closed.
#[test]
fn a_vault_switch_stops_the_run_before_its_next_job_and_leaves_both_vaults_alone() {
    let mut d = three_drafts();
    let other = d.e._dir.path().join("other");
    fs::create_dir_all(&other).unwrap();
    let first = d.open();
    for (from, to) in [("Draft", "Ready"), ("Ready", "Final")] {
        let queued = d.definitions().rename_option("Stage", from, to).unwrap();
        assert!(queued.is_some());
    }
    let file = d.e.vault.join(".memry/properties.md");
    let bytes = fs::read(&file).unwrap();

    let switched = Cell::new(false);
    let stopped = run_queued(&first, &d.notes, &|| {
        if !switched.get() && PATHS.iter().all(|p| d.e.read(p) == stage("Ready")) {
            switched.set(true);
            d.e.session.close();
            d.e.session.open(&other, OpenSource::Select).unwrap();
            fs::remove_file(&file).unwrap();
            fs::create_dir(&file).unwrap();
        }
        false
    });
    assert!(switched.get(), "the first job ran to its end");
    assert!(
        matches!(stopped, Err(OptionRenameError::Stopped)),
        "{stopped:?}"
    );
    every_note_holds(&d, "Ready");

    // The other vault holds no job and no definition of the property.
    let second = d.open();
    assert_ne!(second.vault_id, first.vault_id);
    let theirs = PropertyDefinitions::open(&second, d.store.clone()).unwrap();
    assert_eq!(theirs.option_renames().unwrap(), []);
    let held = fs::read_to_string(other.join(".memry/properties.md")).unwrap_or_default();
    assert!(!held.contains("Stage"), "{held}");
    // A run started in the first vault does nothing while the other is open, or none is.
    let again = run_queued(&first, &d.notes, &|| false);
    assert!(
        matches!(again, Err(OptionRenameError::Stopped)),
        "{again:?}"
    );
    d.e.close();
    let again = run_queued(&first, &d.notes, &|| false);
    assert!(
        matches!(again, Err(OptionRenameError::Stopped)),
        "{again:?}"
    );
    drop((first, second, theirs));

    // The second job stayed in the first vault, and its next open finishes it.
    fs::remove_dir(&file).unwrap();
    fs::write(&file, bytes).unwrap();
    d.e.open();
    until("the next open finished the rename", || {
        d.queued().is_empty()
    });
    every_note_holds(&d, "Final");
}

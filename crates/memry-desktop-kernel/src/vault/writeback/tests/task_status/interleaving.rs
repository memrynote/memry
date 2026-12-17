use std::sync::{Mutex, mpsc};

use serde_json::json;

use super::{OLD, Outcome, WAIT, content_hash, file_baseline, pending, pull_note};

#[test]
fn a_removal_during_placement_never_writes_the_earlier_excluded_status() {
    let (f, id, _, _) = pending();
    let files = f.vault.note_files();
    pull_note(
        &f,
        &id,
        "Renamed",
        &json!({"Status": "Done", "Extra": "first"}),
    );
    assert_eq!(
        files
            .owed_task_status(&id)
            .unwrap()
            .unwrap()
            .value
            .as_deref(),
        Some("Done")
    );
    let first = files.pulled_mark(&id).unwrap().unwrap();

    // The attempted rename asks the real exclusion rule under the row lane, after
    // reading the pulled place. Keep refusing Plan.md for the entire pass.
    let (entered, placing) = mpsc::channel();
    let (resume, committed) = mpsc::channel();
    let once = Mutex::new(Some(committed));
    f.vault.excluded().set(move |path| {
        if path != "Plan.md" {
            return false;
        }
        if let Some(wait) = once.lock().unwrap().take() {
            entered.send(()).unwrap();
            wait.recv_timeout(WAIT)
                .expect("pull committed during placement");
        }
        true
    });
    let removal = json!({"Extra": "second"});
    let outcome = std::thread::scope(|scope| {
        let pass = scope.spawn(|| f.pass.run(&id));
        placing
            .recv_timeout(WAIT)
            .expect("rename checked the excluded source");
        pull_note(&f, &id, "Renamed", &removal);
        assert_eq!(files.owed_task_status(&id).unwrap().unwrap().value, None);
        assert_eq!(
            files.pulled_mark(&id).unwrap().unwrap().pulls,
            first.pulls + 1
        );
        resume.send(()).unwrap();
        pass.join().unwrap()
    });

    // No follower is running. Inspect the only rename before a later pass can repair it.
    let written = f.read("Plan.md");
    assert!(
        !written.contains("Status: Done"),
        "forbidden first write: {written}"
    );
    assert!(matches!(outcome, Outcome::Wrote { .. }), "{outcome:?}");
    let intermediate = OLD.replace("Not started", "Not started\nExtra: first");
    assert_eq!(written, intermediate);
    assert_eq!(f.hash_of("Plan.md"), Some(content_hash(&intermediate)));
    assert_eq!(
        file_baseline(&f, &id),
        json!({"Status": "Not started", "Extra": "first"})
    );
    assert!(files.pulled_mark(&id).unwrap().is_some());
    assert!(files.owes_task_status(&id).unwrap());
    assert!(matches!(f.run(&id), Outcome::Wrote { .. }));
    assert_eq!(
        f.read("Plan.md"),
        OLD.replace("Status: Not started", "Extra: second")
    );
    assert_eq!(file_baseline(&f, &id), removal);
    assert!(files.pulled_mark(&id).unwrap().is_none());
    assert!(files.owes_task_status(&id).unwrap());

    f.vault.excluded().set(|_| false);
    assert_eq!(f.run(&id), Outcome::Unchanged);
    assert!(!files.owes_task_status(&id).unwrap());
    let f = f.restart();
    assert_eq!(f.run(&id), Outcome::Unchanged);
    assert_eq!(file_baseline(&f, &id), removal);
    assert_eq!(
        f.read("Plan.md"),
        OLD.replace("Status: Not started", "Extra: second")
    );
}

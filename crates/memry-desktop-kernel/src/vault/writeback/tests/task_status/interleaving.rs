use std::sync::{Mutex, mpsc};

use serde_json::json;

use super::{
    EnsuredType, Fixture, OLD, Outcome, PropertyDefinitions, WAIT, content_hash, file_baseline,
    pending, pull_note, real, reconcile,
};

fn during_excluded_rename(change: impl FnOnce(&Fixture, &str, i64)) -> (Fixture, String) {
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
                .expect("change committed during placement");
        }
        true
    });
    let outcome = std::thread::scope(|scope| {
        let pass = scope.spawn(|| f.pass.run(&id));
        placing
            .recv_timeout(WAIT)
            .expect("rename checked the excluded source");
        change(&f, &id, first.pulls);
        assert_eq!(files.owed_task_status(&id).unwrap().unwrap().value, None);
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
    (f, id)
}

#[test]
fn a_removal_during_placement_never_writes_the_earlier_excluded_status() {
    let removal = json!({"Extra": "second"});
    let (f, id) = during_excluded_rename(|f, id, pulls| {
        pull_note(f, id, "Renamed", &removal);
        let mark = f.vault.note_files().pulled_mark(id).unwrap().unwrap();
        assert_eq!(mark.pulls, pulls + 1);
    });
    let files = f.vault.note_files();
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

#[test]
fn a_definition_only_retype_during_placement_reaches_the_file_after_readmission() {
    let properties = json!({"Status": "Done", "Extra": "first"});
    let (mut f, id) = during_excluded_rename(|f, id, pulls| {
        let records = f
            .vault
            .property_definition_records(f.store.clone())
            .unwrap();
        PropertyDefinitions::new(f.root.clone(), records, None)
            .ensure("Status", EnsuredType::Select)
            .unwrap();
        let files = f.vault.note_files();
        assert_eq!(files.pulled_mark(id).unwrap().unwrap().pulls, pulls);
        assert_eq!(
            json!(files.placed(id).unwrap().unwrap().properties),
            properties
        );
    });
    assert!(f.vault.note_files().owes_task_status(&id).unwrap());

    // Rewatch and reopen both reconcile durable work. Neither gets another note pull.
    let reconcile_header = |f: &mut Fixture| {
        let (writeback, mut failures) = real(f);
        reconcile(&f.pass, &writeback, &Default::default(), &|| false);
        assert!(writeback.flush(WAIT));
        writeback.stop();
        assert!(failures.try_recv().is_err());
        let files = f.vault.note_files();
        let path = files.by_id(&id).unwrap().unwrap().path;
        let text = f.read(&path);
        assert_eq!(f.hash_of(&path), Some(content_hash(&text)));
        assert_eq!(
            json!(files.placed(&id).unwrap().unwrap().properties),
            properties
        );
        assert!(files.pulled_mark(&id).unwrap().is_none());
        assert!(!files.owes_task_status(&id).unwrap());
        (text, file_baseline(f, &id))
    };
    f.vault.excluded().set(|_| false);
    let readmitted = reconcile_header(&mut f);
    let mut reopened = f.restart();
    let after_reopen = reconcile_header(&mut reopened);
    let expected = (OLD.replace("Not started", "Done\nExtra: first"), properties);
    assert_eq!((&readmitted, &after_reopen), (&expected, &expected));
    assert!(reopened.facts().is_empty());
}

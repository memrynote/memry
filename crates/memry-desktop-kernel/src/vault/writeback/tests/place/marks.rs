//! The pulled mark in `data.db` (`note_pulled_marks`, #5309): a pulled place outlives a quit
//! before its pass, a pass settles only the pull it read, and a mark whose tries are spent keeps
//! the title its file carries until the next pull.

use memry_core::sync::attachments::store::{files, upload_queue};

use super::*;

/// A pulled rename outlives a quit before its pass (#5309): the next run's reconcile lists the
/// note and its pass moves the file. Red with the mark in memory.
#[test]
fn a_pulled_rename_reaches_the_file_after_a_restart() {
    let mut f = fixture();
    let id = note(&mut f, "first words\n");
    pulled_rename(&f, &id, "Renamed");
    let mut f = f.restart();
    assert_eq!(marked(&f), std::slice::from_ref(&id));
    assert_eq!(f.run(&id), Outcome::Unchanged);
    assert!(!f.root.join("n.md").exists());
    assert_eq!(f.read("Renamed.md"), "first words\n");
    assert_eq!(row_path(&f, &id), "Renamed.md");
    assert_eq!(renamed_facts(&mut f), 1);
    assert!(marked(&f).is_empty(), "the pass settled the mark");
}

/// The failed tries of a pulled move outlive a quit: the restarted run tries only what is left
/// of `PLACE_TRIES`, then parks the mark.
#[cfg(unix)]
#[test]
fn the_failed_tries_survive_a_restart() {
    use std::os::unix::fs::PermissionsExt;

    let mut f = fixture();
    let id = note(&mut f, "first words\n");
    std::fs::create_dir(f.root.join("Work")).unwrap();
    let locked = std::fs::Permissions::from_mode(0o555);
    std::fs::set_permissions(f.root.join("Work"), locked).unwrap();
    pulled_folder(&f, &id, "Work");
    assert_eq!(f.run(&id), Outcome::Unchanged);
    let f = f.restart();
    assert_eq!(
        marked(&f),
        std::slice::from_ref(&id),
        "one try failed, the mark waits"
    );
    for _ in 1..PLACE_TRIES {
        assert_eq!(f.run(&id), Outcome::Unchanged);
    }
    assert!(
        marked(&f).is_empty(),
        "the tries are spent across both runs"
    );
    let open = std::fs::Permissions::from_mode(0o755);
    std::fs::set_permissions(f.root.join("Work"), open).unwrap();
    assert_eq!(f.run(&id), Outcome::Unchanged);
    assert_eq!(row_path(&f, &id), "n.md", "a parked mark moves nothing");
}

/// A second pull before the pass keeps the first pull's title: the file still carries it, so
/// the pulled rename is not lost to a later tag pull (`mark_pulled`).
#[test]
fn two_pulls_before_a_pass_keep_the_first_title() {
    let mut f = fixture();
    let id = note(&mut f, "first words\n");
    pulled_rename(&f, &id, "Plan");
    pulled_tags(&f, &id, &["remote"]);
    let outcome = f.run(&id);
    assert!(matches!(outcome, Outcome::Wrote { .. }), "{outcome:?}");
    assert!(!f.root.join("n.md").exists());
    assert_eq!(
        f.read("Plan.md"),
        "---\ntags:\n  - remote\n---\nfirst words\n"
    );
}

/// After the tries are spent, the next pull places the name as well as the folder: the parked
/// mark keeps the title the file carries (VERIFY-5316B Low 3).
#[cfg(unix)]
#[test]
fn the_next_pull_after_the_tries_renames_the_file_too() {
    use std::os::unix::fs::PermissionsExt;

    let mut f = fixture();
    let id = note(&mut f, "first words\n");
    std::fs::create_dir(f.root.join("Work")).unwrap();
    let locked = std::fs::Permissions::from_mode(0o555);
    std::fs::set_permissions(f.root.join("Work"), locked).unwrap();
    pulled(&f, &id, |w| {
        w.rename(id.clone(), "Plan".into()).unwrap();
        w.move_to_folder(id.clone(), Some("Work".into())).unwrap();
    });
    for _ in 0..PLACE_TRIES {
        assert_eq!(f.run(&id), Outcome::Unchanged);
    }
    let open = std::fs::Permissions::from_mode(0o755);
    std::fs::set_permissions(f.root.join("Work"), open).unwrap();
    pulled_tags(&f, &id, &["remote"]);
    let outcome = f.run(&id);
    assert!(matches!(outcome, Outcome::Wrote { .. }), "{outcome:?}");
    assert_eq!(row_path(&f, &id), "Work/Plan.md");
    assert!(f.read("Work/Plan.md").contains("  - remote\n"));
}

/// A pass that stops after it read the mark (an outside write under its own) leaves the mark:
/// the next pass gives the file the pulled tags (VERIFY-5316B Low 4).
#[test]
fn a_pass_stopped_under_its_write_keeps_the_mark() {
    let mut f = fixture();
    let text = "first words\n";
    let id = note(&mut f, text);
    pulled_tags(&f, &id, &["remote"]);
    let path = f.root.join("n.md");
    let outcome = f.pass.run_checked(&id, &mut || {
        std::fs::write(&path, "written outside\n").unwrap();
    });
    assert_eq!(outcome, Outcome::Kept(Keep::FileChanged));
    f.write("n.md", text);
    let outcome = f.run(&id);
    assert!(matches!(outcome, Outcome::Wrote { .. }), "{outcome:?}");
    assert_eq!(f.read("n.md"), "---\ntags:\n  - remote\n---\nfirst words\n");
}

/// A pull that lands while a pass runs keeps its mark: the pass settles only the pull it read,
/// and the next pass gives the file the later one.
#[test]
fn a_pull_during_a_pass_keeps_its_mark() {
    let mut f = fixture();
    let id = note(&mut f, "first words\n");
    pulled_tags(&f, &id, &["early"]);
    let outcome = f
        .pass
        .run_checked(&id, &mut || pulled_tags(&f, &id, &["late"]));
    assert!(matches!(outcome, Outcome::Wrote { .. }), "{outcome:?}");
    assert_eq!(marked(&f), std::slice::from_ref(&id));
    let outcome = f.run(&id);
    assert!(matches!(outcome, Outcome::Wrote { .. }), "{outcome:?}");
    assert!(f.read("n.md").contains("  - late\n"));
    assert!(marked(&f).is_empty());
}

/// The sync observer marks a pulled note with the title it had before, through the real
/// observer: a pulled tag change keeps a numbered name (VERIFY-5316B Low 1).
#[test]
fn the_observer_marks_the_title_before_the_pull() {
    use memry_core::sync::driver::{AppliedOutcome, AppliedRecord, ApplyObserver};

    use crate::sync::disk::DiskObserver;
    use crate::vault::consumer::VaultTier;

    let mut f = fixture();
    let id = f.writer.create("Untitled".into(), None).unwrap();
    f.seed(&id, "Untitled 1.md", "first words\n");
    f.writer
        .set_tags(id.clone(), vec!["remote".into()])
        .unwrap();
    let tier = VaultTier::new(f.store.clone());
    let observer = DiskObserver::new(tier, f.root.clone(), f.vault.clone());
    observer.records_applied(&[AppliedRecord {
        item_type: "note".into(),
        item_id: id.clone(),
        outcome: AppliedOutcome::Updated,
        conflicts: Vec::new(),
        title_before: Some("Untitled".into()),
    }]);
    let outcome = f.run(&id);
    assert!(matches!(outcome, Outcome::Wrote { .. }), "{outcome:?}");
    assert_eq!(row_path(&f, &id), "Untitled 1.md");
    assert!(f.read("Untitled 1.md").contains("  - remote\n"));
}

/// The consumer's open walk ended: a note no row names gets its first file.
fn walked(f: &Fixture) {
    f.rows.lane_of(f.pass.session).unwrap().set_walked(true);
}

/// A row of another kind has no file to place: its pass drops the mark (#5357 Low 1).
#[test]
fn a_row_of_another_kind_drops_the_mark() {
    let f = fixture();
    let id = f.writer.create("Picture".into(), None).unwrap();
    f.write("p.png", "not a note");
    f.record_as(&id, "p.png", FileType::Image, None);
    mark(&f, &id, Some("Picture"));
    assert_eq!(f.run(&id), Outcome::Kept(Keep::NotMarkdown));
    assert!(marked(&f).is_empty());
}

fn pulled_pdf() -> (Fixture, String) {
    let f = fixture();
    let id = f.writer.create("Receipt".into(), None).unwrap();
    f.write("Scan.pdf", "%PDF-1.4\n");
    f.record_as(&id, "Scan.pdf", FileType::Pdf, None);
    f.sql(
        "UPDATE notes SET file_type = 'pdf', attachment_id = 'own' WHERE id = ?1",
        &id,
    );
    let metadata = std::fs::metadata(f.root.join("Scan.pdf")).unwrap();
    let stamp = files::stamp(&metadata).unwrap();
    f.vault
        .db_handle()
        .call_blocking(|conn| files::record(conn, &id, "Scan.pdf", "own", Some(&stamp), 1))
        .unwrap();
    mark(&f, &id, Some("Scan"));
    (f, id)
}

#[test]
fn a_matching_upload_holds_even_an_unchanged_binary_at_its_path() {
    for absolute in [false, true] {
        let (f, id) = pulled_pdf();
        let path = if absolute {
            f.root.join("Scan.pdf").to_string_lossy().into_owned()
        } else {
            "Scan.pdf".to_owned()
        };
        let db = f.vault.db_handle();
        db.call_blocking(|conn| upload_queue::enqueue(conn, &id, &path, 1))
            .unwrap();
        assert_eq!(f.run(&id), Outcome::Kept(Keep::FileAhead));
        assert_eq!(row_path(&f, &id), "Scan.pdf");
        assert_eq!(f.read("Scan.pdf"), "%PDF-1.4\n");
        assert_eq!(marked(&f), std::slice::from_ref(&id));
        assert_eq!(
            db.read_blocking(upload_queue::list_all).unwrap(),
            [(id, path)]
        );
    }
}

fn check_pdf(f: &Fixture, id: &str, path: &str) {
    assert_eq!(row_path(f, id), path);
    assert_eq!(f.read(path), "%PDF-1.4\n");
    let current = std::fs::metadata(f.root.join(path)).unwrap();
    f.vault
        .db_handle()
        .read_blocking(|conn| {
            let own = memry_core::domain::notes::own_file(conn, id)?;
            assert_eq!(own.as_deref(), Some("own"));
            assert_eq!(files::path_of(conn, id, "own")?.as_deref(), Some(path));
            assert_eq!(
                files::holds_recorded(conn, id, path, Some(&current))?,
                Some(true)
            );
            Ok(())
        })
        .unwrap();
    assert!(f.writer.pending_app_moves().unwrap().is_empty());
}

#[test]
fn a_second_pull_back_to_scan_during_binary_placement_wins() {
    let (f, id) = pulled_pdf();
    // The binary pass has already selected Receipt when it journals the move.
    // Commit the second pull's title and mark with that intent, before the row follows.
    let key = memry_core::domain::notes::app_move::record_key(&id);
    f.vault
        .db_handle()
        .call_blocking(|conn| {
            conn.execute_batch(&format!(
                "CREATE TEMP TRIGGER second_pull AFTER INSERT ON meta
                 WHEN NEW.key = '{key}'
                 BEGIN
                    UPDATE notes SET title = 'Scan' WHERE id = '{id}' AND title = 'Receipt';
                    UPDATE note_pulled_marks SET pulls = pulls + 1 WHERE note_id = '{id}';
                 END"
            ))
            .unwrap();
            Ok(())
        })
        .unwrap();

    f.run(&id);
    assert_eq!(marked(&f), std::slice::from_ref(&id));
    check_pdf(&f, &id, "Scan.pdf");
    let f = f.restart();
    f.run(&id);
    assert_eq!(
        f.vault.write_back().title(&id).unwrap().as_deref(),
        Some("Scan")
    );
    check_pdf(&f, &id, "Scan.pdf");
    assert!(!f.root.join("Receipt.pdf").try_exists().unwrap());
    assert!(marked(&f).is_empty());
}

#[test]
fn a_locked_binary_retries_the_same_pulled_rename_after_unlock() {
    use memry_core::domain::vault_locks::TargetKind;

    let (f, id) = pulled_pdf();
    let locks = f.vault.locks();
    locks.set(TargetKind::Note, &id, true, "device-a").unwrap();
    f.run(&id);
    check_pdf(&f, &id, "Scan.pdf");
    assert!(!f.root.join("Receipt.pdf").try_exists().unwrap());
    assert_eq!(marked(&f), std::slice::from_ref(&id));

    locks.set(TargetKind::Note, &id, false, "device-a").unwrap();
    f.run(&id);
    check_pdf(&f, &id, "Receipt.pdf");
    assert!(!f.root.join("Scan.pdf").try_exists().unwrap());
    assert!(marked(&f).is_empty());
}

/// A stamp failure happens after the disk rename and both path updates. The
/// transaction rolls back and the original pull still places the file on reopen.
#[test]
fn a_failed_binary_stamp_move_rolls_back_and_replays() {
    let (f, id) = pulled_pdf();
    f.exec(
        "CREATE TEMP TRIGGER fail_stamp AFTER UPDATE OF path ON attachment_file_stamps
            BEGIN SELECT RAISE(ABORT, 'stamp move refused'); END",
    );

    let outcome = f.run(&id);
    assert!(
        matches!(&outcome, Outcome::Failed(why) if why.contains("stamp move refused")),
        "{outcome:?}"
    );
    check_pdf(&f, &id, "Scan.pdf");
    assert!(!f.root.join("Receipt.pdf").try_exists().unwrap());
    assert_eq!(marked(&f), std::slice::from_ref(&id));

    let f = f.restart();
    f.run(&id);
    check_pdf(&f, &id, "Receipt.pdf");
    assert!(!f.root.join("Scan.pdf").try_exists().unwrap());
    assert!(marked(&f).is_empty());
}

#[test]
fn a_free_disk_path_does_not_let_a_move_replace_another_attachment_record() {
    let (f, id) = pulled_pdf();
    f.vault
        .db_handle()
        .call_blocking(|conn| files::record(conn, &id, "Receipt.pdf", "unrelated", None, 2))
        .unwrap();
    assert!(matches!(f.run(&id), Outcome::Failed(_)));
    assert_eq!(row_path(&f, &id), "Scan.pdf");
    assert_eq!(f.read("Scan.pdf"), "%PDF-1.4\n");
    assert!(!f.root.join("Receipt.pdf").try_exists().unwrap());
    assert_eq!(
        f.vault
            .db_handle()
            .read_blocking(|conn| files::path_of(conn, &id, "unrelated"))
            .unwrap()
            .as_deref(),
        Some("Receipt.pdf")
    );
    assert_eq!(marked(&f), std::slice::from_ref(&id));
}

/// A pulled note's first file takes the record's place: its pass drops the mark (#5357 Low 1).
#[test]
fn the_first_file_drops_the_mark() {
    let f = fixture();
    let id = f.writer.create("Plan".into(), None).unwrap();
    mark(&f, &id, None);
    walked(&f);
    let outcome = f.run(&id);
    assert!(matches!(outcome, Outcome::Wrote { .. }), "{outcome:?}");
    assert!(marked(&f).is_empty());
}

/// A pull that lands while a note's first file is written keeps its mark: the file holds the
/// record as read before it, and the next pass gives the file the later pull (#5357 Low 4).
#[test]
fn a_pull_during_the_first_file_keeps_its_mark() {
    let f = fixture();
    let id = f.writer.create("Plan".into(), None).unwrap();
    mark(&f, &id, None);
    walked(&f);
    let outcome = f
        .pass
        .run_checked(&id, &mut || pulled_tags(&f, &id, &["late"]));
    assert!(matches!(outcome, Outcome::Wrote { .. }), "{outcome:?}");
    assert!(!f.read("Plan.md").contains("late"));
    assert_eq!(marked(&f), std::slice::from_ref(&id));
    let outcome = f.run(&id);
    assert!(matches!(outcome, Outcome::Wrote { .. }), "{outcome:?}");
    assert!(f.read("Plan.md").contains("  - late\n"));
    assert!(marked(&f).is_empty());
}

/// A pulled delete of a note that never had a file here leaves no mark, through the real
/// observer: the mark is cleared with the note (#5357 Low 2).
#[test]
fn a_pulled_delete_of_a_note_with_no_file_leaves_no_mark() {
    use memry_core::sync::driver::{AppliedOutcome, AppliedRecord, ApplyObserver};

    use crate::sync::disk::DiskObserver;
    use crate::vault::consumer::VaultTier;

    let f = fixture();
    let id = f.writer.create("Plan".into(), None).unwrap();
    mark(&f, &id, None);
    f.writer.delete(id.clone()).unwrap();
    let tier = VaultTier::new(f.store.clone());
    let observer = DiskObserver::new(tier, f.root.clone(), f.vault.clone());
    observer.records_applied(&[AppliedRecord {
        item_type: "note".into(),
        item_id: id.clone(),
        outcome: AppliedOutcome::Deleted,
        conflicts: Vec::new(),
        title_before: Some("Plan".into()),
    }]);
    walked(&f);
    f.run(&id);
    assert_eq!(f.vault.note_files().pulled_mark(&id).unwrap(), None);
}

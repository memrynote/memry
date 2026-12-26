use std::sync::atomic::Ordering;

use super::*;

#[test]
fn a_new_file_gets_a_note_seeded_with_its_text_and_a_row_naming_that_text() {
    let mut f = fixture();
    f.write("a.md", "hello from outside\n");
    assert_eq!(f.added("a.md"), Step::Done);
    let id = only_note(&f, "a.md");
    assert!(
        f.body(&id).contains("hello from outside"),
        "{}",
        f.body(&id)
    );
    assert_eq!(
        f.hash_of("a.md"),
        Some(content_hash("hello from outside\n"))
    );
    assert_eq!(
        f.facts(),
        vec![Applied::Added {
            note_id: id,
            path: "a.md".into(),
            created: true,
            source: ChangeSource::Watcher,
        }]
    );
}

#[test]
fn a_file_the_walk_and_a_watcher_report_both_offer_gets_one_note() {
    let f = fixture();
    f.write("a.md", "one note\n");
    assert_eq!(f.walked("a.md"), Step::Done);
    let id = only_note(&f, "a.md");
    // The watcher's `Added` was queued before the walk recorded the row.
    assert_eq!(f.added("a.md"), Step::Done);
    assert_eq!(f.walked("a.md"), Step::Done);
    assert_eq!(
        f.adopted(),
        vec!["a.md".to_owned()],
        "a second note was made"
    );
    assert_eq!(only_note(&f, "a.md"), id);
    assert_eq!(
        f.body(&id).matches("one note").count(),
        1,
        "{}",
        f.body(&id)
    );
}

/// A file the walk recorded and a writer then rewrote is reported `Added` after the walk
/// (its grace restarted): that is a change of the walked file's note, not a file to drop.
#[test]
fn a_late_added_for_a_file_that_has_a_row_is_a_change_of_its_note() {
    let f = fixture();
    f.write("a.md", "walked\n");
    assert_eq!(f.walked("a.md"), Step::Done);
    let id = only_note(&f, "a.md");
    f.write("a.md", "rewritten after the walk\n");
    assert_eq!(f.added("a.md"), Step::Done);
    assert!(
        f.body(&id).contains("rewritten after the walk"),
        "{}",
        f.body(&id)
    );
    assert_eq!(
        f.hash_of("a.md"),
        Some(content_hash("rewritten after the walk\n"))
    );
    assert_eq!(f.adopted().len(), 1);
}

#[test]
fn a_row_the_app_reserved_makes_the_watchers_added_a_change_of_that_note() {
    let mut f = fixture();
    let id = f.note();
    f.rows
        .reserve(f.session(), &id, "made-in-app.md", Fixture::stat(0))
        .unwrap();
    f.write("made-in-app.md", "written by the app\n");
    assert_eq!(f.added("made-in-app.md"), Step::Done);
    assert!(f.adopted().is_empty(), "the app's file got a second note");
    assert_eq!(only_note(&f, "made-in-app.md"), id);
    // The reserved row had no hash, so the file seeded the note's empty body: a change of
    // that note, never a second one.
    let hash = content_hash("written by the app\n");
    assert_eq!(
        f.facts(),
        vec![
            Applied::Added {
                note_id: id.clone(),
                path: "made-in-app.md".into(),
                created: true,
                source: ChangeSource::App,
            },
            Applied::Changed {
                note_id: id,
                path: "made-in-app.md".into(),
                content_hash: Some(hash),
                source: ChangeSource::Watcher
            }
        ]
    );
}

#[test]
fn a_note_whose_server_body_is_owed_gets_a_row_without_a_hash() {
    let f = fixture();
    let id = f.note();
    f.owe_server_body(&id);
    *f.identity.next.lock().unwrap() = Some(Adoption::Existing(id.clone()));
    f.write("synced.md", "an older copy of the file\n");
    assert_eq!(f.added("synced.md"), Step::Done);
    assert_eq!(only_note(&f, "synced.md"), id);
    assert_eq!(
        f.hash_of("synced.md"),
        None,
        "an owed note's file was taken as read"
    );
    assert!(f.vault.note_files().owes_file_body(&id).unwrap());
    assert!(!f.body(&id).contains("older copy"), "{}", f.body(&id));
}

/// An adopted note whose body already is the file's text holds the file: its row records the
/// hash, which a move of the file is paired by, and nothing is written.
#[test]
fn an_adopted_body_that_is_the_files_text_gives_the_row_its_hash() {
    let f = fixture();
    let id = f.note();
    f.give_body(&id, "what the file says");
    *f.identity.next.lock().unwrap() = Some(Adoption::Existing(id.clone()));
    f.write("synced.md", "what the file says\n");
    assert_eq!(f.added("synced.md"), Step::Done);
    assert_eq!(
        f.hash_of("synced.md"),
        Some(content_hash("what the file says\n"))
    );
}

#[test]
fn a_body_that_arrived_before_the_file_is_not_taken_for_the_files_text() {
    let f = fixture();
    let id = f.note();
    f.give_body(&id, "the synced body");
    *f.identity.next.lock().unwrap() = Some(Adoption::Existing(id.clone()));
    f.write("synced.md", "what the file says\n");
    assert_eq!(f.added("synced.md"), Step::Done);
    assert_eq!(
        f.hash_of("synced.md"),
        None,
        "a body left alone was recorded as holding the file"
    );
    assert!(f.body(&id).contains("the synced body"));
}

#[test]
fn a_crash_between_create_and_seed_is_seeded_when_the_note_is_adopted_again() {
    let f = fixture();
    let id = f.note();
    *f.identity.next.lock().unwrap() = Some(Adoption::Existing(id.clone()));
    f.write("a.md", "seeded late\n");
    assert_eq!(f.added("a.md"), Step::Done);
    assert!(f.body(&id).contains("seeded late"));
    assert_eq!(f.hash_of("a.md"), Some(content_hash("seeded late\n")));
}

/// An outside edit replaces the body, which is kept as a version first.
#[test]
fn a_changed_file_is_fed_its_hash_recorded_and_the_replaced_body_kept() {
    let mut f = fixture();
    f.write("a.md", "first\n");
    f.added("a.md");
    let id = only_note(&f, "a.md");
    f.facts();
    f.write("a.md", "edited outside\n");
    assert_eq!(f.changed(&id, "a.md"), Step::Done);
    assert!(f.body(&id).contains("edited outside"));
    let kept = f.versions(&id);
    assert!(kept.iter().any(|body| body.contains("first")), "{kept:?}");
    let hash = content_hash("edited outside\n");
    assert_eq!(f.hash_of("a.md"), Some(hash.clone()));
    assert_eq!(
        f.facts(),
        vec![Applied::Changed {
            note_id: id,
            path: "a.md".into(),
            content_hash: Some(hash),
            source: ChangeSource::Watcher
        }]
    );
}

#[test]
fn a_changed_file_whose_note_owes_its_body_keeps_the_hash_the_document_holds() {
    let f = fixture();
    f.write("a.md", "first\n");
    f.added("a.md");
    let id = only_note(&f, "a.md");
    f.owe_server_body(&id);
    f.write("a.md", "edited outside\n");
    assert_eq!(f.changed(&id, "a.md"), Step::Done);
    assert_eq!(f.hash_of("a.md"), Some(content_hash("first\n")));
    // The walk at the next open does not take it for read either.
    assert_eq!(f.walked("a.md"), Step::Done);
    assert_eq!(f.hash_of("a.md"), Some(content_hash("first\n")));
}

/// A file whose text did not reach its note (here: the server body was owed) is read again by
/// the next open's walk, although its size and time say nothing changed.
#[test]
fn the_walk_reads_again_a_file_whose_text_never_reached_its_note() {
    let f = fixture();
    let id = f.note();
    f.owe_server_body(&id);
    *f.identity.next.lock().unwrap() = Some(Adoption::Existing(id.clone()));
    f.write("a.md", "the file\n");
    assert_eq!(f.added("a.md"), Step::Done);
    assert_eq!(f.hash_of("a.md"), None);
    let key = format!("sync.body_owed:{id}");
    f.vault
        .db_handle()
        .call_blocking(move |conn| {
            conn.execute("DELETE FROM meta WHERE key = ?1", [key])
                .unwrap();
            Ok(())
        })
        .unwrap();
    assert_eq!(f.walked("a.md"), Step::Done);
    assert_eq!(f.hash_of("a.md"), Some(content_hash("the file\n")));
    assert!(f.body(&id).contains("the file"));
}

#[test]
fn a_file_that_is_another_notes_file_on_a_case_insensitive_volume_gets_no_note() {
    let f = fixture();
    f.write("Note.md", "mine\n");
    f.added("Note.md");
    let id = only_note(&f, "Note.md");
    // `NOTE.md` names the same file on APFS and NTFS; on a case-sensitive volume it is a
    // second file, which is refused rather than risk a write-back over the first.
    f.write("NOTE.md", "mine\n");
    assert_eq!(f.added("NOTE.md"), Step::Done);
    assert_eq!(f.adopted(), vec!["Note.md".to_owned()]);
    assert_eq!(f.vault.note_files().list_paths().unwrap().len(), 1);
    assert_eq!(only_note(&f, "Note.md"), id);
}

#[test]
fn a_removed_files_row_goes_only_after_its_record_was_deleted() {
    let mut f = fixture();
    f.write("a.md", "x\n");
    f.added("a.md");
    let id = only_note(&f, "a.md");
    f.facts();
    *f.identity.removal.lock().unwrap() = Removal::Kept;
    let removed = VaultEvent::Removed {
        note_id: id.clone(),
        path: "a.md".into(),
    };
    assert_eq!(f.applier.apply(removed.clone()), Step::Done);
    assert!(f.row("a.md").is_some(), "a kept note lost its row");
    assert!(f.facts().is_empty());

    *f.identity.removal.lock().unwrap() = Removal::Deleted;
    assert_eq!(f.applier.apply(removed.clone()), Step::Done);
    assert_eq!(*f.identity.row_at_delete.lock().unwrap(), vec![true, true]);
    assert!(f.row("a.md").is_none());
    assert_eq!(
        f.facts(),
        vec![Applied::Removed {
            note_id: id,
            path: "a.md".into(),
            source: ChangeSource::Watcher,
        }]
    );
    // Applied again (a repeated report), it asks nothing.
    assert_eq!(f.applier.apply(removed), Step::Done);
    assert_eq!(f.identity.row_at_delete.lock().unwrap().len(), 2);
}

#[test]
fn a_moved_files_record_is_told_before_its_row_moves() {
    let mut f = fixture();
    f.write("a.md", "x\n");
    f.added("a.md");
    let id = only_note(&f, "a.md");
    f.facts();
    let renamed = VaultEvent::Renamed {
        note_id: id.clone(),
        old_path: "a.md".into(),
        new_path: "dir/b.md".into(),
        content_hash: None,
    };
    assert_eq!(f.applier.apply(renamed.clone()), Step::Done);
    assert_eq!(only_note(&f, "dir/b.md"), id);
    assert_eq!(
        *f.identity.row_at_rename.lock().unwrap(),
        vec!["a.md".to_owned()]
    );
    assert_eq!(f.facts().len(), 1);
    assert_eq!(f.applier.apply(renamed), Step::Done);
    assert_eq!(
        f.identity.row_at_rename.lock().unwrap().len(),
        1,
        "a repeat told it twice"
    );
}

/// A move the watcher paired with a note whose row went meanwhile: a folder the app deleted,
/// its going seen before its rows went, and put back from the trash inside the rename window.
/// The file is no note's now, so it is a new one.
#[test]
fn a_move_paired_with_a_note_whose_row_went_makes_the_file_a_note() {
    let mut f = fixture();
    f.write("f/a.md", "x\n");
    f.added("f/a.md");
    let id = only_note(&f, "f/a.md");
    std::fs::remove_file(f.root.join("f/a.md")).unwrap();
    let removed = VaultEvent::Removed {
        note_id: id.clone(),
        path: "f/a.md".into(),
    };
    assert_eq!(f.applier.apply(removed), Step::Done);
    assert!(f.row("f/a.md").is_none());
    f.write("f/a.md", "x\n");
    f.facts();

    let renamed = VaultEvent::Renamed {
        note_id: id,
        old_path: "f/a.md".into(),
        new_path: "f/a.md".into(),
        content_hash: None,
    };
    assert_eq!(f.applier.apply(renamed), Step::Done);
    assert!(f.row("f/a.md").is_some(), "the file has no row");
    let facts = f.facts();
    assert!(
        matches!(facts.as_slice(), [Applied::Added { path, .. }] if path == "f/a.md"),
        "{facts:?}"
    );
}

#[test]
fn a_file_whose_note_could_not_be_named_is_retried_and_then_gets_one_note() {
    let f = fixture();
    f.write("a.md", "x\n");
    f.identity.fail.store(true, Ordering::SeqCst);
    assert_eq!(f.added("a.md"), Step::Retry("a.md".into()));
    assert!(f.row("a.md").is_none());
    f.identity.fail.store(false, Ordering::SeqCst);
    assert_eq!(f.added("a.md"), Step::Done);
    assert!(f.row("a.md").is_some());
}

/// A note's file missing when it is read (a save that left its name missing, #3736) is read
/// again, not taken as done: the miss leaves the row as it was, and once the file is back the
/// retry takes the save.
#[test]
fn a_notes_file_missing_when_it_is_read_is_retried_and_the_retry_takes_the_save() {
    let f = fixture();
    f.write("n.md", "first words\n");
    assert_eq!(f.added("n.md"), Step::Done);
    let id = only_note(&f, "n.md");
    let changed = || VaultEvent::Changed {
        note_id: id.clone(),
        path: "n.md".into(),
        content_hash: None,
        size: 0,
        modified_ms: i64::MAX,
    };
    std::fs::remove_file(f.root.join("n.md")).unwrap();
    assert_eq!(f.applier.apply(changed()), Step::Retry("n.md".into()));
    assert_eq!(f.hash_of("n.md"), Some(content_hash("first words\n")));
    f.write("n.md", "saved outside\n");
    assert_eq!(f.applier.apply(changed()), Step::Done);
    assert_eq!(f.hash_of("n.md"), Some(content_hash("saved outside\n")));
    assert!(f.body(&id).contains("saved outside"), "{}", f.body(&id));
}

/// A new file missing when it is read (a save that left its name missing, #3736) is read again,
/// not dropped: the watcher looks once more and reports it if it is back.
#[test]
fn a_new_file_missing_when_it_is_read_is_retried() {
    let f = fixture();
    let step = f.applier.apply(VaultEvent::Added {
        path: "a.md".into(),
        file_type: FileType::Markdown,
        size: 2,
        modified_ms: 0,
        content_hash: None,
    });
    assert_eq!(step, Step::Retry("a.md".into()));
    assert!(f.adopted().is_empty());
    assert!(f.row("a.md").is_none());
}

/// A new file of another kind is looked at too: a fact about a file gone since it was reported
/// (a folder moved and moved back while the lane was held) gives it no note.
#[test]
fn a_new_pdf_gone_when_it_is_applied_gets_no_note() {
    let f = fixture();
    let added = || {
        f.applier.apply(VaultEvent::Added {
            path: "Moved/doc.pdf".into(),
            file_type: FileType::Pdf,
            size: 3,
            modified_ms: 0,
            content_hash: None,
        })
    };
    assert_eq!(added(), Step::Retry("Moved/doc.pdf".into()));
    assert!(f.adopted().is_empty());
    assert!(f.row("Moved/doc.pdf").is_none());
    f.write("Moved/doc.pdf", "pdf");
    assert_eq!(added(), Step::Done);
    assert!(f.row("Moved/doc.pdf").is_some());
}

#[test]
fn a_deferred_file_gets_no_row_and_no_retry() {
    let mut f = fixture();
    *f.identity.next.lock().unwrap() = Some(Adoption::Defer);
    f.write("a.md", "x\n");
    assert_eq!(f.added("a.md"), Step::Done);
    assert!(f.row("a.md").is_none());
    assert!(f.facts().is_empty());
}

#[test]
fn nothing_is_applied_once_the_vault_closed() {
    let f = fixture();
    f.rows.close_session(f.applier.session);
    f.write("a.md", "x\n");
    assert_eq!(f.added("a.md"), Step::Done);
    assert!(f.adopted().is_empty());
    assert!(f.row("a.md").is_none());
}

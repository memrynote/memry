use super::*;

/// A read begun now.
fn sees(echo: &EchoGuard, path: &str, observed: &str) -> bool {
    echo.sighting(path, observed, echo.reading()) == Sighting::Own
}

#[test]
fn an_own_write_is_absorbed_until_the_content_differs() {
    let echo = EchoGuard::default();
    echo.will_write("a.md", "h1");
    assert!(sees(&echo, "a.md", "h1"));
    assert!(sees(&echo, "a.md", "h1"), "several events of one write");
    assert!(!sees(&echo, "a.md", "h2"), "an outside edit passes");
    assert!(!sees(&echo, "a.md", "h1"), "and clears the record");
    assert!(!sees(&echo, "b.md", "h1"), "another path is never absorbed");
}

fn on_disk(path: &str) -> bool {
    !path.ends_with("gone")
}

#[test]
fn an_own_removal_is_absorbed_and_a_recreated_file_is_not() {
    let echo = EchoGuard::default();
    echo.will_remove("a.md");
    assert!(echo.absorbs_removal("a.md"));
    echo.seen_file("a.md", on_disk);
    assert!(
        !sees(&echo, "a.md", "h"),
        "back with content: an outside create"
    );
    assert!(!echo.absorbs_removal("a.md"));
}

#[test]
fn a_removal_record_is_spent_once_the_file_is_seen_back() {
    let echo = EchoGuard::default();
    echo.will_remove("a.pdf");
    echo.seen_file("a.pdf", on_disk);
    assert!(!echo.absorbs_removal("a.pdf"));
    echo.will_write("a.md", "h");
    echo.seen_file("a.md", on_disk);
    assert!(sees(&echo, "a.md", "h"), "a write record is not touched");
}

/// The watcher looked, then the app removed the path: the look is stale, and the disk,
/// looked at again, says so.
#[test]
fn a_removal_outlives_a_look_that_the_disk_no_longer_bears_out() {
    let echo = EchoGuard::default();
    echo.will_remove("a.gone");
    echo.seen_file("a.gone", on_disk);
    echo.seen_folder("a.gone", on_disk);
    assert!(!sees(&echo, "a.gone", "h"));
    assert!(echo.absorbs_removal("a.gone"));
}

#[test]
fn a_folder_seen_ends_the_removals_below_it_that_are_back() {
    let echo = EchoGuard::default();
    for path in ["j/2025", "j/2025/Jan", "j/2025/Feb.gone", "j/20255", "j"] {
        echo.will_remove(path);
    }
    echo.seen_folder("j/2025", on_disk);
    let kept = [
        ("j/2025", false),
        ("j/2025/Jan", false),
        ("j/2025/Feb.gone", true),
        ("j/20255", true),
        ("j", true),
    ];
    for (path, kept) in kept {
        assert_eq!(echo.absorbs_removal(path), kept, "{path}");
    }
}

#[test]
fn a_rescan_ends_every_removal_that_is_back() {
    let echo = EchoGuard::default();
    for path in ["j/2025", "j/2025/Jan", "a.md", "b.gone"] {
        echo.will_remove(path);
    }
    echo.seen_all(on_disk);
    let kept = [
        ("j/2025", false),
        ("j/2025/Jan", false),
        ("a.md", false),
        ("b.gone", true),
    ];
    for (path, kept) in kept {
        assert_eq!(echo.absorbs_removal(path), kept, "{path}");
    }
}

#[test]
fn a_tree_record_absorbs_everything_below_it_and_no_sighting_ends_it_mid_move() {
    let echo = EchoGuard::default();
    echo.will_remove_tree("Work");
    for path in ["Work", "Work/Plan.md", "Work/Sub/Deep.md"] {
        assert!(echo.absorbs_removal(path), "{path}");
    }
    assert!(!echo.absorbs_removal("Workshop/a.md"));
    // The folder is still there while its entries leave: neither a rescan nor its sighting
    // ends the record before the mover says it is gone.
    echo.seen_all(on_disk);
    echo.seen_folder("Work", on_disk);
    echo.seen_file("Work", on_disk);
    assert!(echo.absorbs_removal("Work/Plan.md"));

    echo.removed_tree("Work");
    echo.seen_folder("Work", on_disk);
    assert!(!echo.absorbs_removal("Work/Plan.md"), "the folder is back");
    assert!(!echo.absorbs_removal("Work"));
}

#[test]
fn a_narrowed_tree_record_keeps_only_what_is_still_gone() {
    let echo = EchoGuard::default();
    echo.will_remove_tree("Work");
    echo.narrow_tree("Work", ["Work/Staged.md".to_owned()]);
    assert!(echo.absorbs_removal("Work/Staged.md"));
    assert!(!echo.absorbs_removal("Work/Plan.md"));
    assert!(!echo.absorbs_removal("Work"));
}

#[test]
fn a_removal_that_fails_leaves_the_record_as_it_was() {
    let echo = EchoGuard::default();
    let failed = || Err::<(), _>(io::ErrorKind::Other.into());
    assert!(echo.removing("a.md", failed).is_err());
    assert!(!echo.absorbs_removal("a.md"));
    echo.will_write("c.md", "h");
    assert!(echo.removing("c.md", failed).is_err());
    assert!(sees(&echo, "c.md", "h"), "the own write was forgotten");
    echo.removing("b.md", || Ok(())).unwrap();
    assert!(echo.absorbs_removal("b.md"));
}

#[test]
fn every_write_recorded_before_the_file_is_seen_is_absorbed_in_turn() {
    let echo = EchoGuard::default();
    echo.will_write("a.md", "h1");
    echo.will_write("a.md", "h2");
    assert!(sees(&echo, "a.md", "h1"), "the first save's file");
    assert!(sees(&echo, "a.md", "h2"), "the second save's file");
    assert!(
        !sees(&echo, "a.md", "h1"),
        "the first save's bytes back after the second's are an edit"
    );
}

#[test]
fn a_cancelled_write_keeps_the_writes_recorded_before_it() {
    let echo = EchoGuard::default();
    echo.will_write("a.md", "h1");
    echo.will_write("a.md", "h2");
    echo.cancel_write("a.md");
    assert_eq!(echo.expected_hash("a.md").as_deref(), Some("h1"));
    echo.cancel_write("a.md");
    assert!(!sees(&echo, "a.md", "h1"));
}

/// A write the app leaves for the watcher to report (`AppEdit`, a feed that did not take
/// the text) toggles back to an earlier save still pending: only that save's hash goes.
#[test]
fn a_disowned_write_ends_only_its_own_hash() {
    let echo = EchoGuard::default();
    echo.will_write("a.md", "h0");
    echo.will_write("a.md", "h1");
    echo.disown("a.md", "h0");
    assert!(!sees(&echo, "a.md", "h0"), "the disowned bytes pass");
    echo.will_write("a.md", "h0");
    echo.will_write("a.md", "h1");
    echo.disown("a.md", "h2");
    assert!(sees(&echo, "a.md", "h0"), "a hash never recorded");
    echo.disown("a.md", "h0");
    assert!(sees(&echo, "a.md", "h1"), "a later save stays");
    echo.disown("a.md", "h1");
    assert_eq!(echo.expected_hash("a.md"), None);
}

#[test]
fn the_writes_pending_at_one_path_are_bounded() {
    let echo = EchoGuard::default();
    for n in 0..=PENDING_PER_PATH {
        echo.will_write("a.md", &format!("h{n}"));
    }
    assert!(!sees(&echo, "a.md", "h0"), "the oldest went");
    for n in 0..=PENDING_PER_PATH {
        echo.will_write("a.md", &format!("h{n}"));
    }
    assert!(sees(&echo, "a.md", "h1"));
}

#[test]
fn the_record_is_bounded_and_drops_the_oldest() {
    let echo = EchoGuard::default();
    for n in 0..CAPACITY + 10 {
        echo.will_write(&format!("{n}.md"), "h");
    }
    assert!(!sees(&echo, "0.md", "h"));
    assert!(sees(&echo, &format!("{}.md", CAPACITY + 9), "h"));
    assert_eq!(echo.lock().by_path.len(), CAPACITY);
}

/// The app writes `hash` to `a.md` and the write lands.
fn wrote(echo: &EchoGuard, hash: &str) {
    let landed: Result<(), ()> = echo.writing("a.md", hash, || Ok(()));
    landed.unwrap();
}

/// #5707: an outside edit that puts back the save before the last one, before the watcher saw
/// the last one, is an edit.
#[test]
fn bytes_the_app_replaced_put_back_after_the_next_write_landed_are_an_edit() {
    let echo = EchoGuard::default();
    wrote(&echo, "A");
    assert!(sees(&echo, "a.md", "A"));
    wrote(&echo, "B");
    assert!(!sees(&echo, "a.md", "A"), "the revert passes");
    assert!(!sees(&echo, "a.md", "B"), "and ends the record");
}

#[test]
fn owns_the_bytes_still_in_the_file_while_the_next_write_is_in_flight() {
    let echo = EchoGuard::default();
    wrote(&echo, "A");
    let written: Result<(), ()> = echo.writing("a.md", "B", || {
        assert!(sees(&echo, "a.md", "A"), "the file before the rename");
        assert!(sees(&echo, "a.md", "B"), "the file after it");
        Ok(())
    });
    written.unwrap();
    assert!(!sees(&echo, "a.md", "A"), "replaced bytes put back");
}

#[test]
fn takes_the_app_bytes_put_back_after_an_outside_edit_as_an_edit_too() {
    let echo = EchoGuard::default();
    wrote(&echo, "A");
    assert!(!sees(&echo, "a.md", "Outside"));
    assert!(!sees(&echo, "a.md", "A"));
}

#[test]
fn keeps_a_write_that_lands_during_a_read_of_other_bytes_as_the_apps() {
    let echo = EchoGuard::default();
    wrote(&echo, "A");
    let read: Result<Reading, ()> = echo.writing("a.md", "B", || Ok(echo.reading()));
    assert_eq!(
        echo.sighting("a.md", "Outside", read.unwrap()),
        Sighting::AfterOwn
    );
    assert!(sees(&echo, "a.md", "B"));
}

/// #4222 with landings: a save the next one superseded while a read ran is the app's to that
/// read, and to no later one.
#[test]
fn a_save_superseded_after_a_read_began_stays_the_apps_to_that_read() {
    let echo = EchoGuard::default();
    wrote(&echo, "A");
    let read = echo.reading();
    wrote(&echo, "B");
    assert_eq!(echo.sighting("a.md", "A", read), Sighting::Own);
    assert!(sees(&echo, "a.md", "B"));
    assert!(!sees(&echo, "a.md", "A"));
}

#[test]
fn a_write_that_fails_leaves_its_bytes_not_the_apps() {
    let echo = EchoGuard::default();
    wrote(&echo, "A");
    let failed: Result<(), ()> = echo.writing("a.md", "B", || Err(()));
    assert!(failed.is_err());
    assert_eq!(echo.expected_hash("a.md").as_deref(), Some("A"));
    assert!(!sees(&echo, "a.md", "B"));
}

/// The watcher read an outside edit, then the app's write replaced it: its bytes are the app's.
#[test]
fn a_write_that_lands_after_its_record_ended_is_the_apps_again() {
    let echo = EchoGuard::default();
    let written: Result<(), ()> = echo.writing("a.md", "B", || {
        assert!(!sees(&echo, "a.md", "Outside"));
        Ok(())
    });
    written.unwrap();
    assert!(sees(&echo, "a.md", "B"));
}

/// Another writer records a write at the path while a write is in flight, and the first one
/// fails: only the failed write's record goes.
#[test]
fn a_write_that_fails_ends_its_own_record_not_one_recorded_during_it() {
    let echo = EchoGuard::default();
    let failed: Result<(), ()> = echo.writing("a.md", "B", || {
        echo.will_write("a.md", "C");
        Err(())
    });
    assert!(failed.is_err());
    assert!(sees(&echo, "a.md", "C"), "the other writer's echo");
    assert!(!sees(&echo, "a.md", "B"), "the failed write's bytes");
}

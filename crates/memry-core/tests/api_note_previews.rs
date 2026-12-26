//! `Notes::list_details`: the detailed browse row's preview and tags (#6317),
//! filled by the real search reindex from a real body document.

use memry_core::api::vault::Vault;
use memry_core::crdt::{epoch::HeldBody, update_log};
use memry_core::domain::{
    journal,
    notes::{self, NewNote},
};
use memry_core::storage::{Db, open_data};
use memry_core::sync::{apply::apply_pulled_delete, clock::VectorClock, delete_keep::VaultFiles};
use rusqlite::Connection;
use yrs::{
    Doc, ReadTxn as _, StateVector, Text as _, Transact as _, Xml as _, XmlElementPrelim,
    XmlFragment as _, XmlTextPrelim, XmlTextRef,
};

const NOW: i64 = 1_760_000_000_000;

fn vault(dir: &tempfile::TempDir) -> (Db, Vault) {
    let opened =
        Vault::open("vault-1".to_string(), dir.path().display().to_string()).expect("open");
    (
        open_data(&dir.path().join("data.db")).expect("second open"),
        opened,
    )
}

fn create(db: &Db, id: &str, tags: &[String]) {
    db.call_blocking(|conn: &mut Connection| {
        let note = NewNote {
            id,
            title: "Plan",
            folder_path: None,
            content: "",
            tags,
            properties: None,
            emoji: None,
        };
        notes::create(conn, &note, "device-a", NOW).map(|_| ())
    })
    .expect("the note");
}

fn append(db: &Db, id: &str, sequence: i64, update: &[u8]) {
    db.call_blocking(|conn: &mut Connection| {
        HeldBody::never_purged(conn, id)
            .and_then(|held| held.append_server_update(sequence, update, NOW))
            .expect("the body update");
        Ok(())
    })
    .expect("the write");
}

/// A peer's document holding one paragraph, `ship today` with `today` bold.
fn authored() -> (Doc, XmlTextRef) {
    let author = Doc::with_client_id(7);
    let fragment = author.get_or_insert_xml_fragment("prosemirror");
    let text = {
        let mut txn = author.transact_mut();
        let group = fragment.push_back(&mut txn, XmlElementPrelim::empty("blockGroup"));
        let container = group.push_back(&mut txn, XmlElementPrelim::empty("blockContainer"));
        let paragraph = container.push_back(&mut txn, XmlElementPrelim::empty("paragraph"));
        let text = paragraph.push_back(&mut txn, XmlTextPrelim::new("ship today"));
        text.format(&mut txn, 5, 5, [("bold".into(), true.into())].into());
        text
    };
    (author, text)
}

fn preview(vault: &Vault, id: &str) -> Vec<(String, Vec<String>)> {
    vault
        .search(None)
        .expect("the index")
        .reindex()
        .expect("the reindex");
    listed_preview(vault, id)
}

fn listed_preview(vault: &Vault, id: &str) -> Vec<(String, Vec<String>)> {
    vault
        .notes()
        .list_details()
        .expect("details")
        .into_iter()
        .find(|detail| detail.note_id == id)
        .map(|detail| {
            detail
                .preview
                .into_iter()
                .map(|run| (run.text, run.marks))
                .collect()
        })
        .unwrap_or_default()
}

#[test]
fn the_preview_keeps_marks_and_follows_an_edit() {
    let scratch = tempfile::tempdir().expect("scratch vault");
    let (db, vault) = vault(&scratch);
    create(&db, "n1", &[]);
    let (author, text) = authored();
    let first = author
        .transact()
        .encode_state_as_update_v1(&StateVector::default());
    append(&db, "n1", 1, &first);

    assert_eq!(
        preview(&vault, "n1"),
        [
            ("ship ".to_owned(), Vec::new()),
            ("today".to_owned(), vec!["bold".to_owned()]),
        ]
    );

    let before = author.transact().state_vector();
    text.insert(&mut author.transact_mut(), 0, "we ");
    let edit = author.transact().encode_state_as_update_v1(&before);
    append(&db, "n1", 2, &edit);

    assert_eq!(
        preview(&vault, "n1"),
        [
            ("we ship ".to_owned(), Vec::new()),
            ("today".to_owned(), vec!["bold".to_owned()]),
        ]
    );
}

#[test]
fn tags_follow_fold_order_and_an_empty_note_is_absent() {
    let scratch = tempfile::tempdir().expect("scratch vault");
    let (db, vault) = vault(&scratch);
    create(&db, "tagged", &["Work".to_owned(), "ideas".to_owned()]);
    create(&db, "bare", &[]);
    vault
        .search(None)
        .expect("the index")
        .reindex()
        .expect("the reindex");

    let details = vault.notes().list_details().expect("details");
    assert_eq!(
        details.len(),
        1,
        "a note with no preview and no tag is left out"
    );
    assert_eq!(details[0].note_id, "tagged");
    assert_eq!(details[0].tags, ["ideas", "Work"]);
    assert!(details[0].preview.is_empty());
}

#[test]
fn deleted_notes_and_journal_days_show_no_preview() {
    let scratch = tempfile::tempdir().expect("scratch vault");
    let (db, vault) = vault(&scratch);
    create(&db, "kept", &[]);
    create(&db, "gone", &[]);
    // Legacy journal days can carry a note projection and body.
    create(&db, "j2026-01-01", &[]);
    let (author, _) = authored();
    let body = author
        .transact()
        .encode_state_as_update_v1(&StateVector::default());
    append(&db, "kept", 1, &body);
    append(&db, "gone", 1, &body);
    append(&db, "j2026-01-01", 1, &body);
    vault
        .search(None)
        .expect("the index")
        .reindex()
        .expect("the reindex");

    db.call_blocking(|conn: &mut Connection| {
        conn.execute("UPDATE notes SET deleted_at = 1 WHERE id = 'gone'", [])
            .expect("the delete");
        Ok(())
    })
    .expect("the writes");

    let details = vault.notes().list_details().expect("details");
    assert_eq!(
        details
            .iter()
            .map(|detail| detail.note_id.as_str())
            .collect::<Vec<_>>(),
        ["kept"]
    );
}

#[test]
fn list_recovers_deleted_corrupt_and_stale_cache_rows_without_reindexing() {
    let scratch = tempfile::tempdir().expect("scratch vault");
    let (db, vault) = vault(&scratch);
    let (author, text) = authored();
    let body = author
        .transact()
        .encode_state_as_update_v1(&StateVector::default());
    for id in ["missing", "corrupt", "stale", "legacy"] {
        create(&db, id, &[]);
        append(&db, id, 1, &body);
    }
    let index = vault.search(None).expect("index");
    index.reindex().expect("initial reindex");
    db.call_blocking(|conn| {
        assert_eq!(conn.execute("DELETE FROM note_previews WHERE note_id = 'missing'", []).unwrap(), 1);
        assert_eq!(conn.execute("UPDATE note_previews SET runs = 'not json' WHERE note_id = 'corrupt'", []).unwrap(), 1);
        assert_eq!(conn.execute(r#"UPDATE note_previews SET runs = '[{"text":"old projection"}]' WHERE note_id = 'legacy'"#, []).unwrap(), 1);
        Ok(())
    }).expect("damage derived rows only");

    let before = author.transact().state_vector();
    text.insert(&mut author.transact_mut(), 0, "we ");
    append(
        &db,
        "stale",
        2,
        &author.transact().encode_state_as_update_v1(&before),
    );

    for (id, first) in [
        ("missing", "ship "),
        ("corrupt", "ship "),
        ("legacy", "ship "),
        ("stale", "we ship "),
    ] {
        assert_eq!(
            listed_preview(&vault, id),
            [
                (first.to_owned(), vec![]),
                ("today".to_owned(), vec!["bold".to_owned()])
            ],
            "{id}"
        );
    }
    db.read_blocking(|conn| {
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM note_previews WHERE json_valid(runs)",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 4, "recovery persists new cache rows");
        Ok(())
    })
    .expect("repaired cache");
}

#[test]
fn body_purge_removes_only_its_plaintext_preview_before_reindex() {
    let scratch = tempfile::tempdir().expect("scratch vault");
    let (db, vault) = vault(&scratch);
    let journal_id = db
        .call_blocking(|conn| {
            journal::open_day(conn, "2026-01-01", "device-a", NOW).map(|day| day.id)
        })
        .expect("journal day");
    for id in ["gone", "kept"] {
        create(&db, id, &[]);
    }
    let (author, _) = authored();
    let body = author
        .transact()
        .encode_state_as_update_v1(&StateVector::default());
    for id in ["gone", "kept", &journal_id] {
        append(&db, id, 1, &body);
    }
    vault.search(None).unwrap().reindex().unwrap();

    db.call_blocking(|conn| {
        let cached = |id: &str| {
            conn.query_row(
                "SELECT runs FROM note_previews WHERE note_id = ?1",
                [id],
                |row| row.get::<_, String>(0),
            )
        };
        let neighbor = cached("kept").unwrap();
        for (kind, id) in [("note", "gone"), ("journal", journal_id.as_str())] {
            assert!(cached(id).unwrap().contains("ship "), "fixture for {id}");
            let files = VaultFiles {
                root: scratch.path().to_owned(),
                own_writes: None,
            };
            apply_pulled_delete(
                conn,
                kind,
                id,
                NOW + 1,
                &VectorClock::new(),
                NOW + 1,
                "device-a",
                files,
            )?;
            assert!(!update_log::has_rows(conn, id)?);
            assert!(
                matches!(cached(id), Err(rusqlite::Error::QueryReturnedNoRows)),
                "purged body {id} still owns plaintext"
            );
        }
        assert_eq!(cached("kept").unwrap(), neighbor);
        assert!(update_log::has_rows(conn, "kept")?);
        Ok(())
    })
    .unwrap();
}

fn inline_body(kind: &str, attrs: &[(&str, &str)], text: &str) -> Vec<u8> {
    let author = Doc::new();
    let fragment = author.get_or_insert_xml_fragment("prosemirror");
    {
        let mut txn = author.transact_mut();
        let group = fragment.push_back(&mut txn, XmlElementPrelim::empty("blockGroup"));
        let container = group.push_back(&mut txn, XmlElementPrelim::empty("blockContainer"));
        let paragraph = container.push_back(&mut txn, XmlElementPrelim::empty("paragraph"));
        let node = paragraph.push_back(&mut txn, XmlElementPrelim::empty(kind));
        for &(key, value) in attrs {
            node.insert_attribute(&mut txn, key, value);
        }
        if !text.is_empty() {
            node.push_back(&mut txn, XmlTextPrelim::new(text));
        }
    }
    author
        .transact()
        .encode_state_as_update_v1(&StateVector::default())
}

#[test]
fn date_only_body_retains_the_shipped_date_node() {
    let scratch = tempfile::tempdir().unwrap();
    let (db, vault) = vault(&scratch);
    create(&db, "dated", &[]);
    let date = "2099-07-15T12:00:00.000Z";
    append(
        &db,
        "dated",
        1,
        &inline_body(
            "dateMention",
            &[("dateISO", date), ("hasTime", "false")],
            "",
        ),
    );
    vault.search(None).unwrap().reindex().unwrap();
    let details = vault.notes().list_details().unwrap();
    assert_eq!(details.len(), 1, "a date-only note has a visible preview");
    let run = &details[0].preview[0];
    assert!(run.text.is_empty());
    assert_eq!(run.marks, ["dateMention"]);
    assert_eq!(run.target, None);
    assert_eq!(run.mark_attrs["dateMention.dateISO"], date);
}

#[test]
fn empty_link_mentions_keep_bounded_labels_without_the_oversized_destination() {
    let scratch = tempfile::tempdir().unwrap();
    let (db, vault) = vault(&scratch);
    let url = format!("https://example.test/{}", "a".repeat(1_024));
    let cases = [
        ("titled", "Launch notes", "Launch notes"),
        ("domain", "", "example.test"),
    ];
    let mut bodies = Vec::new();
    for (id, title, _) in cases {
        let body = inline_body(
            "linkMention",
            &[
                ("url", &url),
                ("domain", "example.test"),
                ("title", title),
                ("siteName", ""),
                ("favicon", ""),
            ],
            "",
        );
        create(&db, id, &[]);
        append(&db, id, 1, &body);
        bodies.push(body);
    }
    vault.search(None).unwrap().reindex().unwrap();
    db.read_blocking(|conn| {
        for ((id, _, label), body) in cases.into_iter().zip(&bodies) {
            let json: String = conn
                .query_row(
                    "SELECT runs FROM note_previews WHERE note_id = ?1",
                    [id],
                    |row| row.get(0),
                )
                .unwrap();
            assert!(json.contains(label), "reindex dropped the label for {id}");
            assert!(!json.contains(&url));
            assert!(json.len() <= 16_384);
            let stored =
                update_log::updates_after(conn, update_log::Namespace::Server, id, 0).unwrap();
            assert_eq!(&stored[0].update_blob, body);
        }
        Ok(())
    })
    .unwrap();
    let details = vault.notes().list_details().unwrap();
    for (id, title, _) in cases {
        let detail = details.iter().find(|detail| detail.note_id == id).unwrap();
        let [run] = detail.preview.as_slice() else {
            panic!("expected one mention in {id}")
        };
        assert!(run.text.is_empty());
        assert_eq!(run.marks, ["linkMention"]);
        assert_eq!(run.mark_attrs["linkMention.title"], title);
        assert_eq!(run.mark_attrs["linkMention.domain"], "example.test");
        assert!(!run.mark_attrs.contains_key("linkMention.url"));
        assert_eq!(run.target, None);
    }
}

#[test]
fn preview_bounds_metadata_without_losing_visible_text() {
    let scratch = tempfile::tempdir().unwrap();
    let (db, vault) = vault(&scratch);
    let oversized = "é".repeat(32_768);
    let body = inline_body(
        "wikiLink",
        &[("target", &oversized), ("alias", "visible alias")],
        "visible alias",
    );
    create(&db, "large", &[]);
    append(&db, "large", 1, &body);
    vault.search(None).unwrap().reindex().unwrap();
    db.read_blocking(|conn| {
        let size: i64 = conn
            .query_row(
                "SELECT octet_length(runs) FROM note_previews WHERE note_id = 'large'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(size <= 16_384, "reindex wrote {size} preview bytes");
        Ok(())
    })
    .unwrap();
    let details = vault.notes().list_details().unwrap();
    assert_eq!(details[0].preview[0].text, "visible alias");
    assert_eq!(details[0].preview[0].target, None);
}

#[test]
fn list_repairs_oversized_current_cache_rows_across_batches() {
    let scratch = tempfile::tempdir().unwrap();
    let (db, vault) = vault(&scratch);
    let (author, _) = authored();
    let body = author
        .transact()
        .encode_state_as_update_v1(&StateVector::default());
    for i in 0..70 {
        let id = format!("note-{i:03}");
        create(&db, &id, &[]);
        append(&db, &id, 1, &body);
    }
    vault.search(None).unwrap().reindex().unwrap();
    let oversized = "é".repeat(32_768);
    db.call_blocking(|conn| {
        assert_eq!(conn.execute(
            "UPDATE note_previews SET runs = json_set(runs, '$[0].text', ?1) WHERE note_id = 'note-069'",
            [&oversized],
        ).unwrap(), 1);
        Ok(())
    }).unwrap();

    let details = vault.notes().list_details().unwrap();
    assert_eq!(details.len(), 70, "previews on both sides of a read batch");
    for detail in details {
        assert_eq!(detail.preview[0].text, "ship ", "{}", detail.note_id);
        assert_eq!(detail.preview[0].target, None);
    }
    db.read_blocking(|conn| {
        let size: i64 = conn
            .query_row(
                "SELECT octet_length(runs) FROM note_previews WHERE note_id = 'note-069'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(size <= 16_384, "read repaired the oversized row");
        assert_eq!(
            update_log::updates_after(conn, update_log::Namespace::Server, "note-069", 0).unwrap()
                [0]
            .update_blob,
            body
        );
        Ok(())
    })
    .unwrap();
}

#[test]
fn warm_list_details_runs_in_constant_sql_statements_and_tracks_updates_and_deletes() {
    use rusqlite::trace::{TraceEvent, TraceEventCodes};
    use std::cell::Cell;

    thread_local! {
        static READER_STMTS: Cell<usize> = const { Cell::new(0) };
        static WRITER_STMTS: Cell<usize> = const { Cell::new(0) };
    }
    fn count_reader(event: TraceEvent<'_>) {
        if matches!(event, TraceEvent::Stmt(_, _)) {
            READER_STMTS.with(|c| c.set(c.get() + 1));
        }
    }
    fn count_writer(event: TraceEvent<'_>) {
        if matches!(event, TraceEvent::Stmt(_, _)) {
            WRITER_STMTS.with(|c| c.set(c.get() + 1));
        }
    }

    let scratch = tempfile::tempdir().unwrap();
    let (db, vault) = vault(&scratch);
    let (author, text) = authored();
    let body = author
        .transact()
        .encode_state_as_update_v1(&StateVector::default());

    const NOTE_COUNT: usize = 200;
    for i in 0..NOTE_COUNT {
        let id = format!("note-{i:03}");
        create(&db, &id, &[format!("Tag-{}", i % 10), "Shared".to_owned()]);
        append(&db, &id, 1, &body);
    }
    // Warm the preview cache with one initial call.
    let initial = vault.notes().list_details().unwrap();
    assert_eq!(initial.len(), NOTE_COUNT);

    let vault_db = vault.db_handle();
    READER_STMTS.with(|c| c.set(0));
    WRITER_STMTS.with(|c| c.set(0));
    vault_db
        .read_blocking(|conn| {
            conn.trace_v2(TraceEventCodes::SQLITE_TRACE_STMT, Some(count_reader));
            Ok(())
        })
        .unwrap();
    vault_db
        .call_blocking(|conn| {
            conn.trace_v2(TraceEventCodes::SQLITE_TRACE_STMT, Some(count_writer));
            Ok(())
        })
        .unwrap();

    let warm = vault.notes().list_details().unwrap();

    vault_db
        .read_blocking(|conn| {
            conn.trace_v2(TraceEventCodes::empty(), None);
            Ok(())
        })
        .unwrap();
    vault_db
        .call_blocking(|conn| {
            conn.trace_v2(TraceEventCodes::empty(), None);
            Ok(())
        })
        .unwrap();

    assert_eq!(warm, initial, "warm read matches repaired output");
    let reader_stmts = READER_STMTS.with(Cell::get);
    let writer_stmts = WRITER_STMTS.with(Cell::get);
    assert_eq!(
        writer_stmts, 0,
        "warm list_details must not touch the writer"
    );
    assert!(
        reader_stmts <= 10,
        "warm list_details must execute O(1) statements, not O(N) per note: ran {reader_stmts} for {NOTE_COUNT} notes"
    );

    // Update one note's body and delete another; verify exact parity.
    let before = author.transact().state_vector();
    text.insert(&mut author.transact_mut(), 0, "fresh ");
    let edit = author.transact().encode_state_as_update_v1(&before);
    append(&db, "note-005", 2, &edit);
    db.call_blocking(|conn| {
        conn.execute("UPDATE notes SET deleted_at = 1 WHERE id = 'note-010'", [])
            .unwrap();
        Ok(())
    })
    .unwrap();

    let after = vault.notes().list_details().unwrap();
    assert_eq!(after.len(), NOTE_COUNT - 1);
    assert!(after.iter().all(|d| d.note_id != "note-010"));
    let updated = after.iter().find(|d| d.note_id == "note-005").unwrap();
    assert_eq!(updated.preview[0].text, "fresh ship ");
}

#[test]
fn warm_list_details_does_not_block_on_an_active_writer() {
    use std::sync::{Arc, Barrier, mpsc};
    use std::thread;
    use std::time::Duration;

    let scratch = tempfile::tempdir().unwrap();
    let (db, vault) = vault(&scratch);
    let (author, _) = authored();
    let body = author
        .transact()
        .encode_state_as_update_v1(&StateVector::default());
    for i in 0..20 {
        let id = format!("n-{i:02}");
        create(&db, &id, &["alpha".to_owned()]);
        append(&db, &id, 1, &body);
    }
    let expected = vault.notes().list_details().unwrap();
    assert_eq!(expected.len(), 20);

    let vault_db = vault.db_handle();
    let entered_write = Arc::new(Barrier::new(2));
    let (done_tx, done_rx) = mpsc::channel::<()>();

    let writer_barrier = entered_write.clone();
    let writer_db = vault_db.clone();
    let writer = thread::spawn(move || {
        writer_db
            .call_blocking(|conn| {
                conn.execute_batch("BEGIN IMMEDIATE").unwrap();
                writer_barrier.wait();
                // Wait until the reader finishes; if list_details tried to
                // acquire the writer mutex, this would time out instead.
                let unblocked = done_rx.recv_timeout(Duration::from_secs(10)).is_ok();
                conn.execute_batch("COMMIT").unwrap();
                assert!(unblocked, "list_details blocked on the writer mutex");
                Ok(())
            })
            .unwrap();
    });

    entered_write.wait();
    let during_write = vault.notes().list_details().unwrap();
    done_tx.send(()).unwrap();
    writer.join().unwrap();
    assert_eq!(during_write, expected);
}

#[test]
fn failed_repair_rolls_back_atomically_and_next_call_converges() {
    let scratch = tempfile::tempdir().unwrap();
    let (db, vault) = vault(&scratch);
    let (author, _) = authored();
    let body = author
        .transact()
        .encode_state_as_update_v1(&StateVector::default());
    for id in ["r1", "r2", "r3"] {
        create(&db, id, &[]);
        append(&db, id, 1, &body);
    }

    // Install a temporary trigger that aborts the repair mid-batch on `r2`.
    db.call_blocking(|conn| {
        conn.execute_batch(
            "CREATE TRIGGER fail_r2 BEFORE INSERT ON note_previews
             WHEN NEW.note_id = 'r2'
             BEGIN SELECT RAISE(ABORT, 'simulated mid-repair crash'); END;",
        )
        .unwrap();
        Ok(())
    })
    .unwrap();

    let err = vault.notes().list_details();
    assert!(err.is_err(), "mid-repair abort surfaces as an error");

    // Because repair runs in one transaction, `r1` was rolled back too.
    db.read_blocking(|conn| {
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM note_previews", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 0, "aborted repair leaves no partial cache rows");
        Ok(())
    })
    .unwrap();

    // Removing the fault lets the next call converge completely.
    db.call_blocking(|conn| {
        conn.execute_batch("DROP TRIGGER fail_r2;").unwrap();
        Ok(())
    })
    .unwrap();

    let details = vault.notes().list_details().unwrap();
    assert_eq!(details.len(), 3);
    assert_eq!(details[0].preview[0].text, "ship ");
}

//! Regression tests for batched Journal, Bookmarks, Inbox, and Folder-Prefix reads.
//!
//! Each test counts SQLite statements or fullscan steps directly (never wall-clock
//! time) and verifies differential parity across adverse edge cases.

use std::cell::Cell;
use std::sync::{Arc, Mutex};

use memry_core::crdt::epoch::HeldBody;
use memry_core::crdt::registry::UpdateSink;
use memry_core::crdt::{DocumentRegistry, update_log};
use memry_core::domain::bookmarks::{
    self, PageQuery as BookmarkPageQuery, SortBy as BookmarkSortBy,
};
use memry_core::domain::calendar::CivilDate;
use memry_core::domain::inbox;
use memry_core::domain::journal_ops::reads::{self as journal_reads, JournalBodyState};
use memry_core::domain::note_list::{self, NoteListQuery, NoteSort};
use memry_core::domain::search;
use memry_core::storage::migrations::{self, DATA_MIGRATIONS, INDEX_MIGRATIONS};
use memry_core::storage::repositories::instants;
use memry_core::storage::repositories::sync_items::{self, InboundRecord};
use rusqlite::trace::{TraceEvent, TraceEventCodes};
use rusqlite::{Connection, StatementStatus, params};
use serde_json::{Value, json};
use yrs::{ReadTxn as _, XmlElementPrelim, XmlFragment as _, XmlTextPrelim};

const NOW: i64 = 1_796_000_000_000;
const DEVICE: &str = "device-reg";

thread_local! {
    static STMT_COUNT: Cell<usize> = const { Cell::new(0) };
    static FULLSCAN_STEPS: Cell<i64> = const { Cell::new(0) };
}

fn on_trace(event: TraceEvent<'_>) {
    if let TraceEvent::Profile(stmt, _) = event {
        STMT_COUNT.with(|c| c.set(c.get() + 1));
        let fs = i64::from(stmt.get_status(StatementStatus::FullscanStep));
        FULLSCAN_STEPS.with(|c| c.set(c.get() + fs));
    }
}

fn trace_sql<T>(conn: &Connection, work: impl FnOnce() -> T) -> (T, usize, i64) {
    conn.trace_v2(TraceEventCodes::SQLITE_TRACE_PROFILE, Some(on_trace));
    STMT_COUNT.with(|c| c.set(0));
    FULLSCAN_STEPS.with(|c| c.set(0));
    let out = work();
    conn.trace_v2(TraceEventCodes::empty(), None);
    let stmts = STMT_COUNT.with(Cell::get);
    let fullscans = FULLSCAN_STEPS.with(Cell::get);
    (out, stmts, fullscans)
}

fn open_mem_data() -> Connection {
    let mut conn = Connection::open_in_memory().expect("data.db");
    migrations::run(&mut conn, DATA_MIGRATIONS).expect("data migrations");
    conn
}

fn apply_record(conn: &Connection, item_type: &str, item_id: &str, payload: Value) {
    let rec = InboundRecord {
        item_type: item_type.to_owned(),
        item_id: item_id.to_owned(),
        payload_json: payload.to_string(),
        server_cursor: None,
        signer_device_id: Some(DEVICE.to_owned()),
        updated_at: NOW,
        deleted_at: None,
    };
    sync_items::apply_remote_in(conn, &rec, NOW).expect("apply");
}

fn apply_tombstone(conn: &Connection, item_type: &str, item_id: &str) {
    let rec = InboundRecord {
        item_type: item_type.to_owned(),
        item_id: item_id.to_owned(),
        payload_json: "{}".to_owned(),
        server_cursor: None,
        signer_device_id: Some(DEVICE.to_owned()),
        updated_at: NOW + 1,
        deleted_at: Some(NOW + 1),
    };
    sync_items::apply_remote_in(conn, &rec, NOW + 1).expect("tombstone");
}

fn paragraph_update(device: &str, doc_id: &str, text: &str) -> Vec<u8> {
    let captured: Arc<Mutex<Vec<Vec<u8>>>> = Arc::new(Mutex::new(Vec::new()));
    let sink: UpdateSink = {
        let captured = Arc::clone(&captured);
        Arc::new(move |_, bytes: &[u8]| captured.lock().expect("lock").push(bytes.to_vec()))
    };
    let document = DocumentRegistry::new(device, sink)
        .get_or_open(doc_id)
        .expect("open");
    document
        .write(|txn| {
            let fragment = txn.get_xml_fragment("prosemirror").expect("root");
            let group = fragment.push_back(txn, XmlElementPrelim::empty("blockGroup"));
            let container = group.push_back(txn, XmlElementPrelim::empty("blockContainer"));
            let paragraph = container.push_back(txn, XmlElementPrelim::empty("paragraph"));
            paragraph.push_back(txn, XmlTextPrelim::new(text));
        })
        .expect("write");
    let updates = captured.lock().expect("lock").clone();
    updates.into_iter().next().expect("one update")
}

#[test]
fn journal_year_heatmap_and_month_batch_range_reads_with_stale_and_unpulled_parity() {
    let conn = open_mem_data();
    let mut index = Connection::open_in_memory().expect("index.db");
    migrations::run(&mut index, INDEX_MIGRATIONS).expect("index migrations");

    // 50 cached days in 2098 (Jan..Feb) for strict statement-count bounds.
    let start_2098 = CivilDate::parse_key("2098-01-01").expect("date");
    for i in 0..50 {
        let key = start_2098.add_days(i).key();
        let id = format!("j{key}");
        apply_record(&conn, "journal", &id, json!({ "date": key }));
        let upd = paragraph_update(DEVICE, &id, &format!("Entry {i} text"));
        HeldBody::never_purged(&conn, &id)
            .and_then(|h| h.append_server_update(1, &upd, NOW))
            .expect("append");
    }

    // Adverse 2099-06 days: cached, stale, not-pulled, empty, snapshot-only, tombstoned.
    for d in [
        "2099-06-01",
        "2099-06-02",
        "2099-06-03",
        "2099-06-04",
        "2099-06-05",
        "2099-06-06",
    ] {
        apply_record(&conn, "journal", &format!("j{d}"), json!({ "date": d }));
    }
    let cached_upd = paragraph_update(DEVICE, "j2099-06-01", "fresh body");
    HeldBody::never_purged(&conn, "j2099-06-01")
        .and_then(|h| h.append_server_update(1, &cached_upd, NOW))
        .expect("append");
    let stale_base = paragraph_update(DEVICE, "j2099-06-02", "before");
    HeldBody::never_purged(&conn, "j2099-06-02")
        .and_then(|h| h.append_server_update(1, &stale_base, NOW))
        .expect("append");
    // 2099-06-03: not pulled (no updates, no snapshot).
    let empty_upd = paragraph_update(DEVICE, "j2099-06-04", "");
    HeldBody::never_purged(&conn, "j2099-06-04")
        .and_then(|h| h.append_server_update(1, &empty_upd, NOW))
        .expect("append");
    // 2099-06-05: snapshot-only (0 rows in yjs_updates, 1 row in yjs_snapshots).
    let snap_upd = paragraph_update(DEVICE, "j2099-06-05", "snapshot only text");
    conn.execute(
        "INSERT INTO yjs_snapshots (doc_id, snapshot, last_seq, compacted_at) VALUES (?1, ?2, 1, ?3)",
        params!["j2099-06-05", snap_upd, NOW],
    )
    .expect("snapshot");
    // 2099-06-06: tombstoned.
    let del_upd = paragraph_update(DEVICE, "j2099-06-06", "deleted body");
    HeldBody::never_purged(&conn, "j2099-06-06")
        .and_then(|h| h.append_server_update(1, &del_upd, NOW))
        .expect("append");
    apply_tombstone(&conn, "journal", "j2099-06-06");

    search::reindex(&conn, &index, NOW).expect("reindex");

    // Make 2099-06-02 stale after reindex.
    let stale_edit = paragraph_update("device-local", "j2099-06-02", "after");
    update_log::append_local_update(&conn, "j2099-06-02", &stale_edit, NOW + 10)
        .expect("local update");

    let (hm_2098, hm_stmts, _) =
        trace_sql(&conn, || journal_reads::heatmap(&conn, 2098).expect("hm"));
    assert_eq!(hm_2098.len(), 50);
    assert!(
        hm_stmts <= 2,
        "expected <= 2 stmts for 50-day heatmap, got {hm_stmts}"
    );

    let (yr_2098, yr_stmts, _) = trace_sql(&conn, || {
        journal_reads::year(&conn, 2098, "2098-12-31").expect("year")
    });
    assert_eq!(yr_2098.days_with_entries, 50);
    assert!(
        yr_stmts <= 3,
        "expected <= 3 stmts for 50-day year, got {yr_stmts}"
    );

    let (mo_2098, mo_stmts, _) = trace_sql(&conn, || {
        journal_reads::month(&conn, 2098, 1, "2098-01-31").expect("month")
    });
    assert_eq!(mo_2098.entry_count, 31);
    assert!(
        mo_stmts <= 3,
        "expected <= 3 stmts for 31-day month, got {mo_stmts}"
    );

    // Differential parity for every 2099-06 adverse day against single-day `reads::day`.
    let mo_2099 = journal_reads::month(&conn, 2099, 6, "2099-06-15").expect("mo 2099");
    let hm_2099 = journal_reads::heatmap(&conn, 2099).expect("hm 2099");
    assert_eq!(mo_2099.entry_count, 5, "tombstoned day excluded");
    assert_eq!(hm_2099.len(), 5);

    for date in [
        "2099-06-01",
        "2099-06-02",
        "2099-06-03",
        "2099-06-04",
        "2099-06-05",
    ] {
        let single = journal_reads::day(&conn, date).expect("day").expect("live");
        let mo_entry = mo_2099
            .days
            .iter()
            .find(|d| d.date == date)
            .expect("month day");
        let hm_entry = hm_2099.iter().find(|d| d.date == date).expect("hm day");
        assert_eq!(mo_entry.character_count, single.character_count, "{date}");
        assert_eq!(mo_entry.body_state, Some(single.body_state), "{date}");
        assert_eq!(hm_entry.character_count, single.character_count, "{date}");
    }
    assert_eq!(
        journal_reads::day(&conn, "2099-06-02")
            .unwrap()
            .unwrap()
            .character_count,
        12,
        "stale day replays local update"
    );
    assert_eq!(
        journal_reads::day(&conn, "2099-06-03")
            .unwrap()
            .unwrap()
            .body_state,
        JournalBodyState::NotPulled
    );
    assert_eq!(
        journal_reads::day(&conn, "2099-06-04")
            .unwrap()
            .unwrap()
            .body_state,
        JournalBodyState::Empty
    );
    assert_eq!(
        journal_reads::day(&conn, "2099-06-05")
            .unwrap()
            .unwrap()
            .character_count,
        "snapshot only text".len() as u64
    );
}

#[test]
fn bookmarks_page_batches_targets_and_tags_across_chunk_boundary() {
    let conn = open_mem_data();
    // Seed 520 notes (> TAG_BATCH_CHUNK = 500) + journal + task + deleted + missing + folder + tag + canvas.
    for i in 0..520 {
        let id = format!("n-{i}");
        conn.execute(
            "INSERT INTO notes (id, title, emoji) VALUES (?1, ?2, ?3)",
            params![
                id,
                format!("Title {i}"),
                if i % 2 == 0 { Some("⭐") } else { None }
            ],
        )
        .expect("note");
        conn.execute(
            "INSERT INTO note_files (note_id, path, indexed_at) VALUES (?1, ?2, ?3)",
            params![id, format!("dir/Title {i}.md"), NOW],
        )
        .expect("file");
        conn.execute(
            "INSERT INTO note_tags (note_id, tag, position) VALUES (?1, 'zebra', 0), (?1, 'alpha', 1)",
            params![id],
        )
        .expect("tags");
        if i % 3 == 0 {
            conn.execute(
                "INSERT INTO item_icon_colors (item_type, item_id, icon_color) VALUES ('note', ?1, 'rose')",
                params![id],
            )
            .expect("color");
        }
        bookmarks::create(&conn, "note", &id, DEVICE, NOW + i).expect("bmk");
    }
    conn.execute(
        "INSERT INTO notes (id, title, deleted_at) VALUES ('n-del', 'Gone', ?1)",
        params![NOW],
    )
    .expect("del note");
    conn.execute(
        "INSERT INTO journal_entries (id, date) VALUES ('j2099-01-01', '2099-01-01')",
        [],
    )
    .expect("journal");
    conn.execute(
        "INSERT INTO note_tags (note_id, tag, position) VALUES ('j2099-01-01', 'daily', 0)",
        [],
    )
    .expect("jtag");
    conn.execute(
        "INSERT INTO tasks (id, title, project_id, tags) VALUES ('t-1', 'Ship', 'p1', '[\"urgent\"]')",
        [],
    )
    .expect("task");

    for (ty, id) in [
        ("journal", "j2099-01-01"),
        ("task", "t-1"),
        ("folder", "work/q1"),
        ("tag", "focus"),
        ("note", "n-del"),
        ("note", "n-missing"),
        ("canvas", "c-1"),
    ] {
        bookmarks::create(&conn, ty, id, DEVICE, NOW + 1000).expect("extra bmk");
    }
    // Legacy duplicate bookmark pointing at the same note n-0.
    conn.execute(
        "INSERT INTO bookmarks (id, item_type, item_id, position, created_at) VALUES ('legacy-dup', 'note', 'n-0', 999, ?1)",
        params![NOW + 2000],
    )
    .expect("dup");

    let query = BookmarkPageQuery {
        item_type: None,
        sort_by: BookmarkSortBy::Position,
        descending: false,
        limit: 600,
        offset: 0,
    };
    let (page, stmts, _) = trace_sql(&conn, || bookmarks::page(&conn, &query).expect("page"));
    assert_eq!(page.total, 528);
    assert_eq!(page.bookmarks.len(), 528);
    assert!(
        stmts <= 4,
        "expected <= 4 statements (1 JOIN + 1 count + 2 tag chunks), got {stmts}"
    );
    for (bmk, resolved) in &page.bookmarks {
        let expected = bookmarks::resolve(&conn, &bmk.item_type, &bmk.item_id).expect("resolve");
        assert_eq!(
            resolved, &expected,
            "mismatch for {} {}",
            bmk.item_type, bmk.item_id
        );
    }
}

#[test]
fn inbox_list_archived_and_duplicate_batch_tags_past_sqlite_bind_limit() {
    let conn = open_mem_data();
    // 1,050 active items (> SQLite's 999 bind parameter limit) + 60 archived items.
    for i in 0..1_050 {
        let id = format!("act-{i}");
        let ts = NOW - i * 1_000;
        apply_record(
            &conn,
            "inbox",
            &id,
            json!({
                "type": "note",
                "title": format!("Active {i}"),
                "content": format!("Unique capture body number {i} with enough length."),
                "clock": { DEVICE: 1 },
                "createdAt": instants::to_iso8601(ts).unwrap(),
            }),
        );
        conn.execute(
            "INSERT INTO inbox_item_tags (item_id, tag, created_at) VALUES (?1, 'second', 2), (?1, 'first', 1)",
            params![id],
        )
        .expect("tags");
    }
    for i in 0..60 {
        let id = format!("arch-{i}");
        let ts = NOW - i * 1_000;
        apply_record(
            &conn,
            "inbox",
            &id,
            json!({
                "type": "note",
                "title": format!("Archived item {i}"),
                "content": "Archived body",
                "archivedAt": instants::to_iso8601(ts).unwrap(),
                "clock": { DEVICE: 1 },
                "createdAt": instants::to_iso8601(ts).unwrap(),
            }),
        );
        conn.execute(
            "INSERT INTO inbox_item_tags (item_id, tag, created_at) VALUES (?1, 'old', 1)",
            params![id],
        )
        .expect("arch tag");
    }

    let (active, active_stmts, _) =
        trace_sql(&conn, || inbox::list_active(&conn, false).expect("list"));
    assert_eq!(active.len(), 1_050);
    assert!(
        active_stmts <= 2,
        "expected <= 2 stmts for 1,050 items (1 select + 1 cached json_each tag batch), got {active_stmts}"
    );
    for item in [&active[0], &active[500], &active[1_049]] {
        assert_eq!(item.tags, vec!["first".to_owned(), "second".to_owned()]);
    }

    let (arch, arch_stmts, _) = trace_sql(&conn, || {
        inbox::archived(&conn, Some("Archived"), 50, 0).expect("archived")
    });
    assert_eq!(arch.len(), 50);
    assert!(
        arch_stmts <= 2,
        "expected <= 2 stmts for archived page, got {arch_stmts}"
    );
    assert_eq!(arch[0].tags, vec!["old".to_owned()]);

    let (miss, miss_stmts, _) = trace_sql(&conn, || {
        inbox::duplicate_by_content(&conn, "Completely unseen capture body longer than twenty.")
            .expect("miss")
    });
    assert!(miss.is_none());
    assert_eq!(miss_stmts, 1, "duplicate miss must run 1 statement");

    let hit =
        inbox::duplicate_by_content(&conn, "Unique capture body number 42 with enough length.")
            .expect("hit")
            .expect("matched item");
    assert_eq!(hit.id, "act-42");
    assert_eq!(hit.tags, vec!["first".to_owned(), "second".to_owned()]);

    // Corrupt JSON payload row must be skipped by both list_active and duplicate_by_content,
    // matching `inbox_view`'s `WHERE json_valid(s.payload)`.
    conn.execute(
        "UPDATE sync_items SET payload = '{not-json' WHERE item_type = 'inbox' AND item_id = 'act-42'",
        [],
    )
    .expect("corrupt");
    assert!(
        inbox::duplicate_by_content(&conn, "Unique capture body number 42 with enough length.")
            .expect("corrupt dup")
            .is_none()
    );
    assert_eq!(
        inbox::list_active(&conn, false)
            .expect("list after corrupt")
            .len(),
        1_049
    );
}

#[test]
fn note_list_folder_prefix_uses_path_index_and_isolates_siblings_and_unicode() {
    let db = memry_core::storage::Db::open_in_memory().expect("open");
    db.call_blocking(|conn| {
        migrations::run(conn, DATA_MIGRATIONS).expect("data migrations");
        for i in 0..100 {
            let id = format!("n-{i}");
            let path = format!("folder-{}/Note {i}.md", i % 10);
            conn.execute(
                "INSERT INTO notes (id, title, modified_at) VALUES (?1, ?2, ?3)",
                params![id, format!("Note {i}"), NOW - i],
            )
            .expect("note");
            conn.execute(
                "INSERT INTO note_files (note_id, path, indexed_at) VALUES (?1, ?2, ?3)",
                params![id, path, NOW],
            )
            .expect("file");
        }
        for (id, path) in [
            ("f-1", "foo/One.md"),
            ("f-2", "foo/sub/Deep.md"),
            ("f-own", "foo.md"),
            ("f-dash", "foo-bar/Dash.md"),
            ("f-under", "foo_bar/Under.md"),
            ("f-zero", "foo0/Zero.md"),
            ("u-1", "日本語/メモ.md"),
            ("u-sib", "日本語-別/他.md"),
            ("p-1", "a%b/Pct.md"),
            ("p-sib", "aXb/Wild.md"),
            ("root", "Root.md"),
        ] {
            conn.execute(
                "INSERT INTO notes (id, title, modified_at) VALUES (?1, ?1, ?2)",
                params![id, NOW],
            )
            .expect("note");
            conn.execute(
                "INSERT INTO note_files (note_id, path, indexed_at) VALUES (?1, ?2, ?3)",
                params![id, path, NOW],
            )
            .expect("file");
        }

        let query = NoteListQuery {
            folder: Some("folder-0".to_owned()),
            sort: NoteSort::Modified,
            ascending: false,
            limit: 50,
            offset: 0,
            ..NoteListQuery::default()
        };
        let (page, _, fullscans) = trace_sql(conn, || note_list::list(conn, &query).expect("list"));
        assert_eq!(page.total, 10);
        assert_eq!(
            fullscans, 0,
            "folder prefix query must use note_files(path) index"
        );

        let (_, _, id_fullscans) = trace_sql(conn, || {
            note_list::ids(conn, Some("folder-0")).expect("ids")
        });
        assert_eq!(
            id_fullscans, 0,
            "note_list::ids must use note_files(path) index"
        );

        let ids_for = |folder: Option<&str>| {
            let mut ids = note_list::ids(conn, folder).expect("ids");
            ids.sort();
            ids
        };
        assert_eq!(ids_for(Some("foo")), vec!["f-1", "f-2"]);
        assert_eq!(ids_for(Some("foo/sub")), vec!["f-2"]);
        assert_eq!(ids_for(Some("日本語")), vec!["u-1"]);
        assert_eq!(ids_for(Some("a%b")), vec!["p-1"]);
        assert_eq!(ids_for(Some("")).len(), 111);
        Ok(())
    })
    .expect("folder prefix test");
}

#[cfg(feature = "markdown")]
#[test]
fn folder_view_rows_isolates_siblings_and_unicode_with_paired_folder_note() {
    let dir = tempfile::Builder::new()
        .prefix("memry-n1-folder-")
        .tempdir()
        .expect("dir");
    let vault = memry_core::api::vault::Vault::open(
        "vault-reg".to_owned(),
        dir.path().display().to_string(),
    )
    .expect("open");
    let search = vault.search(None).expect("search");
    vault
        .db_handle()
        .call_blocking(|conn| {
            for (id, path) in [
                ("f-1", "foo/One.md"),
                ("f-own", "foo.md"),
                ("f-dash", "foo-bar/Dash.md"),
                ("f-zero", "foo0/Zero.md"),
                ("u-1", "日本語/メモ.md"),
                ("u-own", "日本語.md"),
                ("u-sib", "日本語-別/他.md"),
                ("p-1", "a%b/Pct.md"),
                ("p-sib", "aXb/Wild.md"),
            ] {
                apply_record(
                    conn,
                    "note",
                    id,
                    json!({
                        "title": id,
                        "clock": { DEVICE: 1 },
                        "modifiedAt": "2026-01-01T00:00:00.000Z",
                    }),
                );
                conn.execute(
                    "INSERT INTO note_files (note_id, path, indexed_at) VALUES (?1, ?2, ?3)",
                    params![id, path, NOW],
                )
                .unwrap();
            }
            Ok(())
        })
        .expect("seed");

    let mut foo_ids = search.folder_note_ids("foo").expect("foo ids");
    foo_ids.sort();
    assert_eq!(foo_ids, vec!["f-1", "f-own"]);
    let foo_rows = search.folder_rows("foo", 50, 0).expect("foo rows");
    assert_eq!(foo_rows.total, 2);

    let mut uni_ids = search.folder_note_ids("日本語").expect("uni ids");
    uni_ids.sort();
    assert_eq!(uni_ids, vec!["u-1", "u-own"]);

    let pct_ids = search.folder_note_ids("a%b").expect("pct ids");
    assert_eq!(pct_ids, vec!["p-1"]);
}

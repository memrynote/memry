//! 36F-READWISE: `readwise_links`, `readwise_highlights` and the `readwise.*` run state from a
//! real Electron pair, read back through the core store and the desktop run state the next
//! Readwise run reads.

use memry_core::api::vault::Vault as CoreVault;
use memry_core::domain::readwise::LinkState;
use memry_core::storage::import::DATA_FILE;
use memry_core::storage::repositories::instants::to_epoch_ms;
use memry_desktop::readwise::run_state::{LastRun, RetryEntry, RunState};
use rusqlite::Connection;
use rusqlite::types::Value;

use super::inbox_calendar::int;
use super::queue::text;
use super::settings::seed as setting;
use super::{NOW_MS, Vault, electron_db, import};

const UPDATED: &str = "2026-01-02T03:04:05.123Z";
const CURSOR: &str = "2026-01-02T03:04:04.000Z";

fn link(conn: &Connection, id: i64, book: Value, document: Value, note: Value, state: &str) {
    electron_db::seed(
        conn,
        "readwise_links",
        &[
            ("id", int(id)),
            ("readwise_book_id", book),
            ("reader_document_id", document),
            ("note_id", note),
            ("state", text(state)),
            ("updated_at", text(UPDATED)),
        ],
    );
}

fn highlight(conn: &Connection, id: i64, book: Value, highlighted: Value, deleted: i64) {
    electron_db::seed(
        conn,
        "readwise_highlights",
        &[
            ("highlight_id", int(id)),
            ("book_id", book),
            ("highlighted_at", highlighted),
            ("created_at", text("2026-01-01T09:00:00.000Z")),
            ("deleted", int(deleted)),
        ],
    );
}

/// The links keep their ids, notes and states, so a book whose note the user deleted still makes
/// no new note; the highlight index and the run state read back as Electron left them, so the
/// first run reads from the cursor and counts new highlights as arrivals (`engine.rs`
/// `count_arrivals`) instead of reading the whole export again.
#[test]
fn links_highlights_and_run_state_read_back_as_the_next_run_reads_them() {
    let vault = Vault::new();
    let data = vault.data_conn();
    link(&data, 3, int(7), Value::Null, text("note-7"), "linked");
    link(
        &data,
        5,
        Value::Null,
        text("doc-1"),
        text("note-d"),
        "linked",
    );
    link(
        &data,
        8,
        int(9),
        Value::Null,
        text("note-9"),
        "note-deleted",
    );
    highlight(&data, 11, int(7), text("2026-01-02T08:00:00.000Z"), 0);
    highlight(&data, 12, int(7), Value::Null, 0);
    highlight(&data, 13, int(7), text("2026-01-02T09:00:00.000Z"), 1);
    let retry = r#"[{"readwiseBookId":9,"reason":"http 500","attempts":2}]"#;
    let last_run = r#"{"at":"2026-01-02T03:04:05.000Z","needsAttention":false}"#;
    for (key, value) in [
        ("cursor", CURSOR),
        ("highlightIndex", "ready"),
        ("journalPending", r#"{"2026-01-02":{"7":1}}"#),
        ("retryList", retry),
        ("lastRun", last_run),
    ] {
        setting(&data, &format!("readwise.{key}"), value);
    }
    drop(data);

    let report = import(&vault);
    assert!(report.dropped.is_empty(), "{:?}", report.dropped);
    assert!(report.notices.is_empty(), "{:?}", report.notices);

    let core = CoreVault::open("vault-1".into(), vault.core().display().to_string()).unwrap();
    let store = core.readwise();
    let links = store.links(None).unwrap();
    let book = links
        .iter()
        .find(|l| l.readwise_book_id == Some(7))
        .unwrap();
    assert_eq!((book.id, book.note_id.as_str()), (3, "note-7"));
    assert_eq!(book.updated_at, to_epoch_ms(UPDATED).unwrap());
    let document = store.link_by_reader_document("doc-1").unwrap().unwrap();
    assert_eq!((document.id, document.readwise_book_id), (5, None));
    let deleted = store.link_by_note("note-9").unwrap().unwrap();
    assert_eq!((deleted.id, deleted.state), (8, LinkState::NoteDeleted));

    let live: Vec<(i64, String)> = store
        .highlights_between("2026-01-01T00:00:00.000Z", "2026-01-03T00:00:00.000Z")
        .unwrap()
        .into_iter()
        .map(|h| (h.highlight_id, h.at))
        .collect();
    assert_eq!(
        live,
        [
            (11, "2026-01-02T08:00:00.000Z".into()),
            (12, "2026-01-01T09:00:00.000Z".into())
        ]
    );

    let run = RunState::new(core.readwise());
    assert_eq!(run.cursor().unwrap().as_deref(), Some(CURSOR));
    assert!(run.highlight_index_ready().unwrap());
    assert!(!run.full_pass_pending().unwrap());
    assert_eq!(run.journal_pending().unwrap()["2026-01-02"]["7"], 1);
    assert_eq!(
        run.retry_list().unwrap(),
        [RetryEntry {
            readwise_book_id: 9,
            reason: "http 500".into(),
            attempts: 2,
        }]
    );
    let last: LastRun = serde_json::from_str(last_run).unwrap();
    assert_eq!(run.last_run().unwrap(), Some(last));
}

/// A link with an unreadable time keeps its row under the import's time; a row whose values no
/// core reader can read is dropped and counted.
#[test]
fn unreadable_rows_are_dropped_and_counted_and_a_link_outlives_its_time() {
    let vault = Vault::new();
    let data = vault.data_conn();
    link(&data, 1, int(1), Value::Null, text("note-1"), "linked");
    data.execute(
        "UPDATE readwise_links SET updated_at = 'yesterday' WHERE id = 1",
        [],
    )
    .unwrap();
    link(
        &data,
        2,
        int(2),
        Value::Null,
        Value::Blob(vec![1]),
        "linked",
    );
    link(
        &data,
        3,
        text("book"),
        Value::Null,
        text("note-3"),
        "linked",
    );
    highlight(&data, 21, int(1), Value::Null, 0);
    highlight(&data, 22, text("book"), Value::Null, 0);
    highlight(&data, 23, int(1), Value::Blob(vec![5]), 0);
    drop(data);

    let report = import(&vault);
    assert_eq!(report.dropped["unreadableReadwiseLinks"], 2);
    assert_eq!(report.dropped["unreadableReadwiseHighlights"], 2);
    assert_eq!(report.notices["readwiseLinkTimesReplaced"], 1);

    let core = Connection::open(vault.core().join(DATA_FILE)).unwrap();
    let links: Vec<(i64, String, i64)> = core
        .prepare("SELECT id, note_id, updated_at FROM readwise_links")
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(links, [(1, "note-1".into(), NOW_MS)]);
    let highlights: Vec<i64> = core
        .prepare("SELECT highlight_id FROM readwise_highlights")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(highlights, [21]);
}

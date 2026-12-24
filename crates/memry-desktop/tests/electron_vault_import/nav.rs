//! Stage 36f navigation state: `recently_opened`, `search_reasons` and `graph_layouts` from a real
//! Electron pair, read back through their core owners after the install.

use memry_core::domain::graph::layouts;
use memry_core::domain::recently_opened;
use memry_core::domain::search::recents;
use memry_core::storage::import::DATA_FILE;
use memry_core::storage::repositories::instants::to_epoch_ms;
use rusqlite::Connection;
use rusqlite::types::Value;

use super::queue::{seed_note, text};
use super::{NOW_MS, Vault, electron_db, import};

const PINNED: &str =
    r#"{"version":1,"nodes":{"n1":{"x":1.5,"y":-2,"pinned":true},"n2":{"x":0,"y":0}}}"#;

fn at(second: u32) -> String {
    format!("2026-01-02T03:{:02}:{:02}.123Z", second / 60, second % 60)
}

fn ms(second: u32) -> i64 {
    to_epoch_ms(&at(second)).unwrap()
}

fn opened(conn: &Connection, item_type: Value, item_id: &str, opened_at: Value) {
    electron_db::seed(
        conn,
        "recently_opened",
        &[
            ("item_type", item_type),
            ("item_id", text(item_id)),
            ("opened_at", opened_at),
        ],
    );
}

fn reason(conn: &Connection, item_type: &str, item_id: &str, icon: Value, visited_at: Value) {
    electron_db::seed(
        conn,
        "search_reasons",
        &[
            ("item_type", text(item_type)),
            ("item_id", text(item_id)),
            ("item_title", text(&format!("Title {item_id}"))),
            ("item_icon", icon),
            ("search_query", text(&format!("query {item_id}"))),
            ("visited_at", visited_at),
        ],
    );
}

fn layout(vault: &Vault, view_key: &str, positions: &str, updated_at: &str) {
    electron_db::seed(
        &Connection::open(&vault.pair.index).unwrap(),
        "graph_layouts",
        &[
            ("view_key", text(view_key)),
            ("positions", text(positions)),
            ("updated_at", text(updated_at)),
        ],
    );
}

fn installed(vault: &Vault) -> Connection {
    Connection::open(vault.core().join(DATA_FILE)).unwrap()
}

#[test]
fn recents_and_a_pinned_layout_read_back_through_their_owners() {
    let vault = Vault::new();
    seed_note(&vault, "n1", "n1.md", None, false);
    seed_note(&vault, "n2", "n2.md", None, false);
    seed_note(
        &vault,
        "j1",
        "journal/2026-01-05.md",
        Some("2026-01-05"),
        false,
    );
    let data = vault.data_conn();
    // Newest first in rowid order: the import orders by time, not by row.
    opened(&data, text("note"), "n2", text(&at(9)));
    opened(&data, text("note"), "n1", text(&at(3)));
    reason(&data, "journal", "j1", Value::Null, text(&at(8)));
    reason(&data, "note", "n1", text("icon:star"), text(&at(4)));
    layout(&vault, "global", PINNED, &at(5));

    let report = import(&vault);
    assert!(report.dropped.is_empty(), "{:?}", report.dropped);
    let core = installed(&vault);

    let trail: Vec<_> = recently_opened::list(&core, 50)
        .unwrap()
        .into_iter()
        .map(|item| (item.item_id, item.opened_at))
        .collect();
    assert_eq!(trail, [("n2".into(), ms(9)), ("n1".into(), ms(3))]);

    let found: Vec<_> = recents::list(&core, 20)
        .unwrap()
        .into_iter()
        .map(|r| (r.hit.id, r.hit.title, r.query, r.icon, r.visited_at))
        .collect();
    assert_eq!(
        found,
        [
            (
                "j1".into(),
                "Title j1".into(),
                "query j1".into(),
                None,
                ms(8)
            ),
            (
                "n1".into(),
                "Title n1".into(),
                "query n1".into(),
                Some("icon:star".into()),
                ms(4)
            ),
        ]
    );

    let saved = layouts::get(&core, "global").unwrap().expect("layout");
    assert_eq!(saved.nodes["n1"].pinned, Some(true));
    assert_eq!((saved.nodes["n1"].x, saved.nodes["n1"].y), (1.5, -2.0));
    assert_eq!(saved.nodes["n2"].pinned, None);
    let stored: (String, i64) = core
        .query_row(
            "SELECT layout_json, updated_at FROM graph_layouts WHERE view_key = 'global'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(stored, (PINNED.to_owned(), ms(5)));
}

#[test]
fn trails_past_their_caps_keep_the_newest_and_count_the_rest() {
    let vault = Vault::new();
    let data = vault.data_conn();
    for n in 0..52 {
        opened(&data, text("note"), &format!("o{n:02}"), text(&at(n)));
    }
    for n in 0..22 {
        reason(
            &data,
            "task",
            &format!("r{n:02}"),
            Value::Null,
            text(&at(n)),
        );
    }

    let report = import(&vault);
    assert_eq!(report.dropped["recentlyOpenedBeyond50"], 2);
    assert_eq!(report.dropped["searchReasonsBeyond20"], 2);
    assert_eq!(report.tables["data.db/recently_opened"].target_count, 50);
    assert_eq!(report.tables["data.db/search_reasons"].target_count, 20);

    let core = installed(&vault);
    let oldest = |table: &str, column: &str| -> (String, i64) {
        core.query_row(
            &format!("SELECT item_id, {column} FROM {table} ORDER BY {column} LIMIT 1"),
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap()
    };
    assert_eq!(
        oldest("recently_opened", "opened_at"),
        ("o02".into(), ms(2))
    );
    assert_eq!(
        oldest("search_recents", "visited_at"),
        ("r02".into(), ms(2))
    );
}

#[test]
fn unreadable_rows_are_dropped_and_counted_and_a_malformed_layout_copies_as_is() {
    let vault = Vault::new();
    let data = vault.data_conn();
    opened(&data, text("journal"), "j1", text(&at(1)));
    opened(&data, text("note"), "n1", text("yesterday"));
    opened(&data, Value::Blob(vec![1]), "n2", text(&at(2)));
    opened(&data, text("canvas"), "c1", text(&at(3)));
    opened(&data, text("note"), "", text(&at(4)));
    reason(&data, "canvas", "c1", Value::Null, text(&at(1)));
    reason(&data, "note", "n1", Value::Blob(vec![7]), text(&at(2)));
    reason(&data, "inbox", "i1", Value::Null, text(&at(3)));
    layout(&vault, &"k".repeat(201), PINNED, &at(1));
    layout(&vault, "local:n1", "not json", "garbage");

    let report = import(&vault);
    assert_eq!(report.dropped["unreadableRecentlyOpenedRows"], 4);
    assert_eq!(report.dropped["unreadableSearchReasonRows"], 2);
    assert_eq!(report.dropped["unreadableGraphLayouts"], 1);
    assert_eq!(report.notices["graphLayoutTimesReplaced"], 1);

    let core = installed(&vault);
    let kept: (String, i64) = core
        .query_row(
            "SELECT item_id, opened_at FROM recently_opened",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(kept, ("c1".into(), ms(3)));
    let kept: (String, i64) = core
        .query_row(
            "SELECT item_id, visited_at FROM search_recents",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(kept, ("i1".into(), ms(3)));
    let stored: Vec<(String, String, i64)> = core
        .prepare("SELECT view_key, layout_json, updated_at FROM graph_layouts")
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(stored, [("local:n1".into(), "not json".into(), NOW_MS)]);
    assert_eq!(layouts::get(&core, "local:n1").unwrap(), None);
}

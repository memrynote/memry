//! Stage 36d1: Electron's `suggestion_feedback` (`trackSuggestionFeedback`) reaches the core's
//! `inbox_suggestion_feedback`, every row, with the meaning `getSuggestionStats` gives it.

use memry_core::domain::inbox::feedback;
use memry_core::storage::import::DATA_FILE;
use rusqlite::Connection;
use rusqlite::types::Value;

use super::queue::text;
use super::{Vault, electron_db, import};

const AT: &str = "2026-01-02T03:04:05.678Z";

fn feedback_row(conn: &Connection, id: &str, accepted: i64, extra: &[(&str, Value)]) {
    let mut values = vec![
        ("id", text(id)),
        ("item_id", text("inb-gone")),
        ("item_type", text("link")),
        ("suggested_to", text("notes/a")),
        (
            "actual_to",
            text(if accepted == 1 { "notes/a" } else { "notes/b" }),
        ),
        ("accepted", Value::Integer(accepted)),
        ("confidence", Value::Integer(87)),
        ("suggested_tags", text(r#"["x","y"]"#)),
        ("actual_tags", text(r#"["x"]"#)),
        ("created_at", text(AT)),
    ];
    for (column, value) in extra {
        values.retain(|(c, _)| c != column);
        values.push((column, value.clone()));
    }
    electron_db::seed(conn, "suggestion_feedback", &values);
}

type Row = (
    String,
    String,
    String,
    String,
    String,
    i64,
    i64,
    String,
    String,
    i64,
);

#[test]
fn every_feedback_row_lands_with_the_stats_electron_computes() {
    let vault = Vault::new();
    let conn = vault.data_conn();
    // Feedback outlives its capture: there is no inbox_items row at all.
    feedback_row(&conn, "fb-1", 1, &[]);
    feedback_row(
        &conn,
        "fb-2",
        0,
        &[
            ("suggested_tags", Value::Null),
            ("actual_tags", Value::Null),
            // The `datetime('now')` default of the first Electron schema (data 0003).
            ("created_at", text("2026-01-02 03:04:05")),
        ],
    );
    feedback_row(&conn, "fb-3", 1, &[("item_type", text("voice"))]);
    drop(conn);

    let report = import(&vault);
    let t = &report.tables["data.db/suggestion_feedback"];
    assert_eq!((t.source_count, t.target_count, t.dropped), (3, 3, 0));

    let core = Connection::open(vault.core().join(DATA_FILE)).unwrap();
    let rows: Vec<Row> = core
        .prepare(
            "SELECT id, item_id, item_type, suggested_to, actual_to, accepted, confidence,
                    suggested_tags, actual_tags, created_at
               FROM inbox_suggestion_feedback ORDER BY id",
        )
        .unwrap()
        .query_map([], |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
                r.get(6)?,
                r.get(7)?,
                r.get(8)?,
                r.get(9)?,
            ))
        })
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    let ms = 1_767_323_045_000;
    let row = |id: &str, kind: &str, to: &str, accepted, tags: (&str, &str), at| -> Row {
        (
            id.into(),
            "inb-gone".into(),
            kind.into(),
            "notes/a".into(),
            to.into(),
            accepted,
            87,
            tags.0.into(),
            tags.1.into(),
            at,
        )
    };
    assert_eq!(
        rows,
        vec![
            row(
                "fb-1",
                "link",
                "notes/a",
                1,
                (r#"["x","y"]"#, r#"["x"]"#),
                ms + 678
            ),
            row("fb-2", "link", "notes/b", 0, ("[]", "[]"), ms),
            row(
                "fb-3",
                "voice",
                "notes/a",
                1,
                (r#"["x","y"]"#, r#"["x"]"#),
                ms + 678
            ),
        ]
    );
    let stats = feedback::stats(&core).unwrap();
    assert_eq!((stats.total, stats.accepted, stats.rejected), (3, 2, 1));
    assert!(report.dropped.is_empty(), "{:?}", report.dropped);
    assert!(
        core.query_row("SELECT count(*) FROM outbox", [], |r| r.get::<_, i64>(0))
            .unwrap()
            == 0
    );
}

#[test]
fn an_unreadable_feedback_row_is_dropped_and_counted_and_the_rest_imports() {
    let vault = Vault::new();
    let conn = vault.data_conn();
    feedback_row(&conn, "fb-1", 1, &[]);
    feedback_row(&conn, "fb-2", 1, &[("created_at", text("yesterday"))]);
    feedback_row(&conn, "fb-3", 0, &[("confidence", text("high"))]);
    drop(conn);

    let report = import(&vault);
    let t = &report.tables["data.db/suggestion_feedback"];
    assert_eq!((t.source_count, t.target_count, t.dropped), (3, 1, 2));
    assert_eq!(report.dropped["unreadableSuggestionFeedback"], 2);
    let core = Connection::open(vault.core().join(DATA_FILE)).unwrap();
    let ids: String = core
        .query_row(
            "SELECT group_concat(id) FROM inbox_suggestion_feedback",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(ids, "fb-1");
}

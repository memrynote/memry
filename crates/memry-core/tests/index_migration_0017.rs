//! Migration 0017 (`index.db`) correctness, incremental sync, output parity,
//! and pre-/post-`ANALYZE` `EXPLAIN QUERY PLAN` tests.

#![cfg(feature = "markdown")]

use std::collections::{BTreeMap, BTreeSet, HashSet};

use memry_core::domain::folder_view::{self, PropertyCount};
use memry_core::domain::note_properties::{self, PropertyUse};
use memry_core::domain::note_stats::{self, MeasuredFile, NoteStatsRow};
use memry_core::domain::property_values::{IndexedProperty, indexed_value};
use memry_core::domain::tag_objects::linked_here::{self, LinkedGroup};
use memry_core::domain::tag_objects::note_refs;
use memry_core::domain::tag_schema::{DefinitionInput, PropertyInfo, StoredSchema, resolve};
use memry_core::domain::tags::tag_key;
use memry_core::storage::index_db;
use memry_core::storage::migrations::{self, DATA_MIGRATIONS, INDEX_MIGRATIONS};
use rusqlite::{Connection, params};
use serde_json::{Value, json};

use crate::tag_reads::{filed, measured, note, open, record};

fn prop(name: &str, text: Option<&str>, type_name: &str) -> IndexedProperty {
    IndexedProperty {
        name: name.to_owned(),
        type_name: type_name.to_owned(),
        text: text.map(str::to_owned),
        value: text.map_or(Value::Null, |t| indexed_value(t.to_owned(), type_name)),
    }
}

/// Brute-force reference for `note_property_note_refs` directly from `note_properties`.
fn expected_note_refs(index: &Connection) -> Vec<(String, i64, String, String)> {
    let mut stmt = index
        .prepare("SELECT rowid, note_id, name, value, type FROM note_properties ORDER BY rowid")
        .expect("prepare");
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, String>(4)?,
            ))
        })
        .expect("query");
    let mut set: BTreeSet<(String, i64, String, String)> = BTreeSet::new();
    for row in rows {
        let (rid, note_id, name, text, type_name) = row.expect("row");
        let Some(text) = text else { continue };
        let val = indexed_value(text, &type_name);
        for target in note_refs(&val) {
            set.insert((target.to_owned(), rid, note_id.clone(), name.clone()));
        }
    }
    set.into_iter().collect()
}

fn actual_note_refs(index: &Connection) -> Vec<(String, i64, String, String)> {
    let mut stmt = index
        .prepare(
            "SELECT target_id, prop_rowid, source_id, name \
             FROM note_property_note_refs \
             ORDER BY target_id, prop_rowid, source_id, name",
        )
        .expect("prepare");
    stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
        .expect("query")
        .collect::<Result<_, _>>()
        .expect("rows")
}

/// Brute-force reference for `note_header_tags` directly from `note_stats`.
fn expected_header_tags(index: &Connection) -> Vec<(String, String, i64, i64)> {
    let mut stmt = index
        .prepare("SELECT note_id, header_tags, date IS NULL FROM note_stats")
        .expect("prepare");
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, bool>(2)?,
            ))
        })
        .expect("query");
    let mut set: BTreeSet<(String, String, i64, i64)> = BTreeSet::new();
    for row in rows {
        let (note_id, raw, undated) = row.expect("row");
        if let Ok(tags) = serde_json::from_str::<Vec<String>>(&raw) {
            for (pos, raw_tag) in tags.iter().enumerate() {
                set.insert((
                    tag_key(raw_tag),
                    note_id.clone(),
                    pos as i64,
                    i64::from(undated),
                ));
            }
        }
    }
    set.into_iter().collect()
}

fn actual_header_tags(index: &Connection) -> Vec<(String, String, i64, i64)> {
    let mut stmt = index
        .prepare(
            "SELECT tag_folded, note_id, pos, undated \
             FROM note_header_tags \
             ORDER BY tag_folded, note_id, pos, undated",
        )
        .expect("prepare");
    stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
        .expect("query")
        .collect::<Result<_, _>>()
        .expect("rows")
}

fn eqp_lines(conn: &Connection, sql: &str, params_slice: &[&dyn rusqlite::ToSql]) -> Vec<String> {
    let mut stmt = conn
        .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
        .expect("explain");
    stmt.query_map(params_slice, |r| r.get::<_, String>(3))
        .expect("rows")
        .collect::<Result<Vec<_>, _>>()
        .expect("collect")
}

#[test]
fn upgrade_0016_to_0017_backfills_refs_and_header_tags_and_is_idempotent() {
    let dir = tempfile::Builder::new()
        .prefix("memry-idx0017-upgrade-")
        .tempdir()
        .expect("tempdir");
    let path = dir.path().join("index.db");

    // Seed an index.db at migration 0016.
    {
        let mut conn = Connection::open(&path).expect("open");
        assert_eq!(
            migrations::run_atomic(&mut conn, &INDEX_MIGRATIONS[..16]).expect("0016"),
            16
        );
        let prop_rows: &[(&str, &str, Option<&str>, &str)] = &[
            (
                "s1",
                "rel_arr",
                Some(r#"["memry://note/t1","memry://note/t2"]"#),
                "relation",
            ),
            (
                "s1",
                "rel_mixed_kind",
                Some(r#"["memry://note/t1","memry://task/k1"]"#),
                "relation",
            ),
            (
                "s2",
                "rel_dup",
                Some(r#"["memry://note/t1","memry://note/t1"]"#),
                "relation",
            ),
            (
                "s2",
                "rel_bad_item",
                Some(r#"["memry://note/t1","plain"]"#),
                "relation",
            ),
            (
                "s2",
                "rel_bad_day",
                Some(r#"["memry://note/t1","memry://journal/May-8"]"#),
                "relation",
            ),
            (
                "s2",
                "rel_nul",
                Some(r#"["memry://note/t1\u0000"]"#),
                "relation",
            ),
            ("s3", "scalar_rel", Some("memry://note/t3"), "relation"),
            ("s3", "scalar_proj", Some("memry://note/t3"), "project"),
            ("s3", "scalar_ms", Some("memry://note/t3"), "multiselect"),
            ("s3", "scalar_text", Some("memry://note/t3"), "text"),
            ("s3", "arr_text", Some(r#"["memry://note/t3"]"#), "text"),
            ("s3", "null_rel", None, "relation"),
            ("s3", "empty_rel", Some(""), "relation"),
            ("s3", "bad_json", Some("[not json"), "relation"),
            ("t1", "self_rel", Some(r#"["memry://note/t1"]"#), "relation"),
        ];
        for (n, name, val, ty) in prop_rows {
            conn.execute(
                "INSERT INTO note_properties (note_id, name, value, type) VALUES (?1, ?2, ?3, ?4)",
                params![n, name, val, ty],
            )
            .expect("insert prop");
        }
        let stat_rows: &[(&str, &str, Option<&str>)] = &[
            ("s1", r#"["  Person ", "Employee", "work/Deep"]"#, None),
            ("s2", r#"["İş", "Café", "İnsan/Alt"]"#, None),
            ("j2026-05-08", r#"["Person"]"#, Some("2026-05-08")),
            ("s3", "[]", None),
        ];
        for (n, hdr, date) in stat_rows {
            conn.execute(
                "INSERT INTO note_stats (note_id, word_count, character_count, snippet, \
                 task_ids, header_tags, date, indexed_at, header_read) \
                 VALUES (?1, 1, 5, 's', '[]', ?2, ?3, 1, 1)",
                params![n, hdr, date],
            )
            .expect("insert stats");
        }
    }

    // Open in place: must migrate 0016 -> 0017 without rebuilding and settle Unicode folds.
    let opened = index_db::open_or_rebuild(&path).expect("open_or_rebuild");
    assert!(
        opened.rebuild_reason.is_none(),
        "must migrate in place: {:?}",
        opened.rebuild_reason
    );
    opened
        .db
        .call_blocking(|conn| {
            assert_eq!(
                migrations::user_version(conn)?,
                migrations::latest_version(INDEX_MIGRATIONS)
            );
            // Crash-window idempotent re-run of 0017 SQL + settle.
            conn.execute_batch(INDEX_MIGRATIONS[16].sql)
                .expect("idempotent re-run");
            let owed_before: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM index_header_tag_folds_owed",
                    [],
                    |r| r.get(0),
                )
                .expect("owed");
            assert_eq!(owed_before, 1, "s2 has non-ASCII header tags");
            assert_eq!(actual_note_refs(conn), expected_note_refs(conn));
            Ok(())
        })
        .expect("check");
    drop(opened);

    // Reopen settles any owed rows left by the crash-window re-run.
    let reopened = index_db::open_or_rebuild(&path).expect("reopen");
    reopened
        .db
        .read_blocking(|conn| {
            let owed: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM index_header_tag_folds_owed",
                    [],
                    |r| r.get(0),
                )
                .expect("owed");
            assert_eq!(owed, 0);
            assert_eq!(actual_note_refs(conn), expected_note_refs(conn));
            assert_eq!(actual_header_tags(conn), expected_header_tags(conn));
            // Self-reference excluded by `incoming_refs`, duplicate array collapsed to one row.
            assert_eq!(
                linked_here::incoming_refs(conn, "t1")?,
                vec![
                    ("s1".into(), "rel_arr".into()),
                    ("s1".into(), "rel_mixed_kind".into()),
                    ("s2".into(), "rel_dup".into()),
                ]
            );
            assert_eq!(
                linked_here::incoming_refs(conn, "t3")?,
                vec![
                    ("s3".into(), "scalar_rel".into()),
                    ("s3".into(), "scalar_proj".into()),
                    ("s3".into(), "scalar_ms".into()),
                ]
            );
            Ok(())
        })
        .expect("verify");
}

#[test]
fn incremental_writes_updates_deletes_and_prune_keep_0017_tables_in_sync() {
    let mut index = Connection::open_in_memory().expect("index");
    migrations::run(&mut index, INDEX_MIGRATIONS).expect("migrate");
    let mut data = Connection::open_in_memory().expect("data");
    migrations::run(&mut data, DATA_MIGRATIONS).expect("data migrate");

    let assert_synced = |conn: &Connection, step: &str| {
        assert_eq!(
            actual_note_refs(conn),
            expected_note_refs(conn),
            "refs drift at {step}"
        );
        assert_eq!(
            actual_header_tags(conn),
            expected_header_tags(conn),
            "header_tags drift at {step}"
        );
        let owed: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM index_header_tag_folds_owed",
                [],
                |r| r.get(0),
            )
            .expect("owed");
        assert_eq!(owed, 0, "owed non-empty at {step}");
    };

    // 1. Create two notes via note_stats::write (including Turkish header tags & relation refs).
    let r1 = NoteStatsRow::measured(
        MeasuredFile {
            note_id: "n1".into(),
            file_hash: "h1".into(),
            text: "---\ntags: [Person, İş]\n---\nhello\n".into(),
            properties: vec![
                prop("company", Some(r#"["memry://note/acme"]"#), "relation"),
                prop("mentor", Some("memry://note/ada"), "relation"),
            ],
        },
        None,
    );
    let r2 = NoteStatsRow::measured(
        MeasuredFile {
            note_id: "n2".into(),
            file_hash: "h2".into(),
            text: "---\ntags: [Employee]\n---\nworld\n".into(),
            properties: vec![prop(
                "company",
                Some(r#"["memry://note/acme"]"#),
                "relation",
            )],
        },
        None,
    );
    let changes = note_stats::write(&index, &[r1, r2], 100).expect("write");
    assert_eq!(
        changes.targets,
        BTreeSet::from(["acme".into(), "ada".into()])
    );
    assert_synced(&index, "after initial write");

    // 2. Edit n1: swap target acme -> beta, remove mentor, change tags and date.
    let r1_edit = NoteStatsRow::measured(
        MeasuredFile {
            note_id: "n1".into(),
            file_hash: "h1b".into(),
            text: "---\ntags: [Café, Work/Sub]\n---\nupdated\n".into(),
            properties: vec![prop(
                "company",
                Some(r#"["memry://note/beta"]"#),
                "relation",
            )],
        },
        Some("2026-06-01".into()),
    );
    let changes = note_stats::write(&index, &[r1_edit], 200).expect("edit");
    assert_eq!(changes.sources, BTreeSet::from(["n1".into()]));
    assert_eq!(
        changes.targets,
        BTreeSet::from(["acme".into(), "ada".into(), "beta".into()])
    );
    assert_synced(&index, "after edit");

    // 3. clear_file_hash must leave header_tags intact.
    note_stats::filed_tags::clear_file_hash(&index, "n1").expect("clear hash");
    assert_synced(&index, "after clear_file_hash");

    // 4. Duplicate note_id in a single batch (earlier entry has non-ASCII tags,
    // later entry overwrites with ASCII-only tags) + replacing relation with plain text.
    let n2_non_ascii = NoteStatsRow::measured(
        MeasuredFile {
            note_id: "n2".into(),
            file_hash: "h2a".into(),
            text: "---\ntags: [İş, Café]\n---\nfirst\n".into(),
            properties: Vec::new(),
        },
        None,
    );
    let n2_ascii_wins = NoteStatsRow::measured(
        MeasuredFile {
            note_id: "n2".into(),
            file_hash: "h2b".into(),
            text: "---\ntags: [Work]\n---\nsecond\n".into(),
            properties: vec![prop(
                "company",
                Some(r#"["memry://note/gamma"]"#),
                "relation",
            )],
        },
        None,
    );
    note_stats::write(&index, &[n2_non_ascii, n2_ascii_wins], 300).expect("dup batch write");
    assert_synced(&index, "after duplicate-id last-wins batch");

    // 5. forget n2, then prune n1 (not in data.db note_files).
    assert!(note_stats::forget(&index, "n2").expect("forget"));
    assert_synced(&index, "after forget");

    assert_eq!(note_stats::prune(&data, &index).expect("prune"), 1);
    assert_synced(&index, "after prune");
    assert!(actual_note_refs(&index).is_empty());
    assert!(actual_header_tags(&index).is_empty());
}

#[test]
fn property_counts_parity_across_empty_small_and_large_threshold() {
    let (_dir, _vault, search) = open();
    // 2100 included notes (> LARGE_ID_THRESHOLD = 2048) + 20 excluded notes.
    let included: Vec<String> = (0..2100).map(|i| format!("n{i:04}")).collect();
    let excluded: Vec<String> = (0..20).map(|i| format!("x{i:02}")).collect();
    search
        .index_handle()
        .call_blocking(|conn| {
            let tx = conn.unchecked_transaction().expect("tx");
            // Excluded note inserted FIRST with a different type for `status`,
            // ensuring MIN(rowid) reflects ONLY included notes!
            for ex in &excluded {
                tx.execute(
                    "INSERT INTO note_properties (note_id, name, value, type) \
                     VALUES (?1, 'status', 'old', 'select')",
                    params![ex],
                )
                .expect("ex");
            }
            for (i, id) in included.iter().enumerate() {
                // First included note types `status` as `status`, later ones as `text`.
                let st_type = if i == 0 { "status" } else { "text" };
                tx.execute(
                    "INSERT INTO note_properties (note_id, name, value, type) \
                     VALUES (?1, 'status', 'open', ?2)",
                    params![id, st_type],
                )
                .expect("st");
                if i % 2 == 0 {
                    tx.execute(
                        "INSERT INTO note_properties (note_id, name, value, type) \
                         VALUES (?1, 'tie_a', '1', 'number')",
                        params![id],
                    )
                    .expect("a");
                }
                if i % 2 == 1 {
                    tx.execute(
                        "INSERT INTO note_properties (note_id, name, value, type) \
                         VALUES (?1, 'tie_b', '1', 'date')",
                        params![id],
                    )
                    .expect("b");
                }
            }
            tx.commit().expect("commit");
            Ok(())
        })
        .expect("seed");

    let reference = |ids: &[String], fields: &[(String, String)]| -> Vec<PropertyCount> {
        let wanted: HashSet<&str> = ids.iter().map(String::as_str).collect();
        let held: Vec<(String, String)> = search
            .index_handle()
            .read_blocking(|conn| {
                let mut stmt = conn
                    .prepare("SELECT note_id, name, type FROM note_properties ORDER BY rowid")
                    .expect("prep");
                let rows = stmt
                    .query_map([], |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, String>(2)?,
                        ))
                    })
                    .expect("map");
                Ok(rows
                    .map(|r| r.expect("row"))
                    .filter(|(id, _, _)| wanted.contains(id.as_str()))
                    .map(|(_, name, ty)| (name, ty))
                    .collect())
            })
            .expect("ref");
        folder_view::property_counts(held.iter().map(|(n, t)| (n.as_str(), t.as_str())), fields)
    };

    let fields = vec![
        ("status".to_owned(), "text".to_owned()),
        ("unheld_field".to_owned(), "url".to_owned()),
    ];
    let mut with_dups = included.clone();
    with_dups.push(included[0].clone());

    for slice in [
        &included[..0],
        &included[..50],
        &included[..2047],
        &included[..2048],
        &included[..],
        &with_dups[..],
    ] {
        assert_eq!(
            search.property_counts(slice, &fields).expect("counts"),
            reference(slice, &fields),
            "mismatch at len {}",
            slice.len()
        );
    }
}

#[test]
fn property_usage_holding_values_named_and_unfit_parity() {
    let mut index = Connection::open_in_memory().expect("index");
    migrations::run(&mut index, INDEX_MIGRATIONS).expect("migrate");

    let rows: &[(&str, &str, Option<&str>, &str)] = &[
        ("n1", "rating", Some("5"), "number"),
        ("n2", "rating", Some("bad"), "number"),
        ("n3", "rating", Some(""), "number"),
        ("n4", "rating", None, "number"),
        ("n1", "done", Some("true"), "checkbox"),
        ("n2", "done", Some("false"), "checkbox"),
        ("n3", "done", Some("yes"), "checkbox"),
        ("n1", "due", Some("2026-05-08"), "date"),
        ("n2", "due", Some("not-a-date"), "date"),
        ("n1", "site", Some("https://memrynote.com"), "url"),
        ("n2", "site", Some("ftp://bad"), "url"),
        ("n1", "note", Some("anything"), "text"),
    ];
    for (id, name, val, ty) in rows {
        index
            .execute(
                "INSERT INTO note_properties (note_id, name, value, type) VALUES (?1, ?2, ?3, ?4)",
                params![id, name, val, ty],
            )
            .expect("insert");
    }

    assert!(
        note_properties::holding(&index, &[])
            .expect("empty")
            .is_empty()
    );
    assert_eq!(
        note_properties::holding(&index, &["rating".into()]).expect("one"),
        ["n1", "n2", "n3", "n4"]
    );
    assert_eq!(
        note_properties::holding(&index, &["site".into(), "done".into()]).expect("multi"),
        ["n1", "n2", "n3"]
    );
    assert_eq!(
        note_properties::values_named(&index, "rating").expect("values_named"),
        vec![
            ("n1".into(), "5".into()),
            ("n2".into(), "bad".into()),
            ("n3".into(), "".into()),
        ]
    );
    assert_eq!(
        note_properties::usage(&index).expect("usage"),
        vec![
            PropertyUse {
                name: "done".into(),
                note_count: 3,
                mismatch_count: 1,
            },
            PropertyUse {
                name: "due".into(),
                note_count: 2,
                mismatch_count: 1,
            },
            PropertyUse {
                name: "note".into(),
                note_count: 1,
                mismatch_count: 0,
            },
            PropertyUse {
                name: "rating".into(),
                note_count: 4,
                mismatch_count: 1,
            },
            PropertyUse {
                name: "site".into(),
                note_count: 2,
                mismatch_count: 1,
            },
        ]
    );
    let types = BTreeMap::from([
        ("note".into(), "text".into()),
        ("rating".into(), "number".into()),
        ("done".into(), "checkbox".into()),
        ("due".into(), "date".into()),
        ("site".into(), "url".into()),
    ]);
    assert_eq!(
        note_properties::unfit(&index, &types).expect("unfit"),
        BTreeSet::from(["done".into(), "due".into(), "rating".into(), "site".into()])
    );

    // Post-ANALYZE regression: `holding` with a single low-selectivity property
    // inserted in reverse `note_id` order must still return strictly sorted IDs
    // and use `idx_np_name_note_type` without a temp B-tree.
    let mut rev_index = Connection::open_in_memory().expect("rev index");
    migrations::run(&mut rev_index, INDEX_MIGRATIONS).expect("rev migrate");
    for i in (0..100).rev() {
        rev_index
            .execute(
                "INSERT INTO note_properties (note_id, name, value, type) \
                 VALUES (?1, 'status', 'open', 'text')",
                params![format!("z{i:03}")],
            )
            .expect("rev insert");
    }
    rev_index.execute_batch("ANALYZE").expect("ANALYZE rev");
    let got = note_properties::holding(&rev_index, &["status".into()]).expect("holding rev");
    let expected: Vec<String> = (0..100).map(|i| format!("z{i:03}")).collect();
    assert_eq!(got, expected, "holding must stay sorted post-ANALYZE");
    let plan = eqp_lines(
        &rev_index,
        "SELECT note_id FROM note_properties WHERE name = ?1 ORDER BY note_id",
        &[&"status"],
    );
    assert!(
        plan.iter()
            .any(|l| l.contains("COVERING INDEX idx_np_name_note_type")),
        "post-ANALYZE holding plan: {plan:?}"
    );
    assert!(
        !plan.iter().any(|l| l.contains("TEMP B-TREE")),
        "post-ANALYZE holding must not sort: {plan:?}"
    );
}

#[test]
fn search_objects_linked_here_and_matching_header_tags_cover_unicode_and_tasks() {
    let (_dir, vault, search) = open();
    note(&vault, "acme", "Acme Corp", &[], "2026-01-01T00:00:00.000Z");
    filed(&vault, "acme", "Acme Corp.md");
    measured(&search, "acme", "---\ntags: [Company]\n---\n");

    note(
        &vault,
        "ilker",
        "İlker Şahin",
        &[],
        "2026-01-03T00:00:00.000Z",
    );
    filed(&vault, "ilker", "Ilker.md");
    search
        .index_note_files(vec![MeasuredFile {
            note_id: "ilker".into(),
            file_hash: "h-ilker".into(),
            text: "---\ntags: [İş, Employee, Person]\n---\n".into(),
            properties: vec![
                prop("Role", Some("Staff Engineer"), "text"),
                prop("Company", Some(r#"["memry://note/acme"]"#), "relation"),
            ],
        }])
        .expect("measured ilker");

    // Task whose custom field links acme (populates `task_field_names` via 0061 trigger).
    let task_payload = json!({
        "title": "Call Acme",
        "projectId": "p1",
        "tags": ["Person"],
        "fields": {"Company": {"v": ["memry://note/acme"], "t": 1}},
        "clock": {"peer": 1}
    });
    record(&vault, "task", "t-acme", task_payload, false);

    let definitions = BTreeMap::from([
        (
            "person".to_owned(),
            DefinitionInput {
                name: "person".into(),
                color: "blue".into(),
                icon: None,
                schema: StoredSchema::parse(Some(&json!({
                    "t": 1,
                    "fields": [
                        {"name": "Role"},
                        {"name": "Company", "relation": {"target": "company"}}
                    ]
                }))),
            },
        ),
        (
            "employee".to_owned(),
            DefinitionInput {
                name: "employee".into(),
                color: "green".into(),
                icon: None,
                schema: StoredSchema::parse(Some(&json!({"t": 1, "extends": "person"}))),
            },
        ),
        (
            "company".to_owned(),
            DefinitionInput {
                name: "company".into(),
                color: "red".into(),
                icon: None,
                schema: StoredSchema::parse(Some(&json!({"t": 1, "fields": [{"name": "Site"}]}))),
            },
        ),
    ]);
    let resolved = resolve(&definitions, &|_| None::<PropertyInfo>);

    // Turkish diacritic-folded search hits İlker, picks earliest family tag (`employee`),
    // and hydrates both text subtitle and linked relation title (`Acme Corp`).
    let found = search
        .search_objects(&resolved, "ilker", Some("person"), 10)
        .expect("search_objects");
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].note_id, "ilker");
    assert_eq!(found[0].tag, "employee");
    assert_eq!(found[0].group_tag, "person");
    assert_eq!(found[0].via_tag.as_deref(), Some("employee"));
    assert_eq!(found[0].subtitle, vec!["Staff Engineer", "Acme Corp"]);

    // `matching_header_note_ids` finds settled non-ASCII tag via `note_header_tags`.
    let matched_tr = search
        .index_handle()
        .read_blocking(|conn| {
            note_stats::filed_tags::matching_header_note_ids(conn, &[tag_key("İŞ")])
        })
        .expect("matching_header_note_ids");
    assert_eq!(matched_tr, HashSet::from(["ilker".to_owned()]));

    // `linked_here` on acme returns both relation group (ilker) and task-field group (t-acme).
    let groups = search
        .linked_here(&resolved, "acme", 10)
        .expect("linked_here");
    assert_eq!(groups.len(), 2);
    assert!(
        matches!(&groups[0], LinkedGroup::Relation { items, .. } if items[0].note_id == "ilker")
    );
    assert!(
        matches!(&groups[1], LinkedGroup::TaskField { items, .. } if items[0].task_id == "t-acme")
    );

    // Plain note with no links returns empty cleanly.
    assert!(
        search
            .linked_here(&resolved, "ilker", 10)
            .expect("plain linked_here")
            .is_empty()
    );
}

#[test]
fn explain_query_plan_pre_and_post_analyze_uses_0017_indexes() {
    let mut index = Connection::open_in_memory().expect("index");
    migrations::run(&mut index, INDEX_MIGRATIONS).expect("index migrate");
    let mut data = Connection::open_in_memory().expect("data");
    migrations::run(&mut data, DATA_MIGRATIONS).expect("data migrate");

    let stats_rows: Vec<NoteStatsRow> = (0..200)
        .map(|i| {
            let id = format!("n{i:03}");
            NoteStatsRow::measured(
                MeasuredFile {
                    note_id: id,
                    file_hash: format!("h{i:03}"),
                    text: "---\ntags: [person, work/sub]\n---\ns\n".into(),
                    properties: vec![
                        prop("status", Some("open"), "text"),
                        prop("rating", Some("5"), "number"),
                        prop("done", Some("true"), "checkbox"),
                        prop("company", Some(r#"["memry://note/acme"]"#), "relation"),
                    ],
                },
                None,
            )
        })
        .collect();
    note_stats::write(&index, &stats_rows, 1).expect("seed stats");

    let check = |conn: &Connection, phase: &str| {
        let p_holding = eqp_lines(
            conn,
            "SELECT note_id FROM note_properties WHERE name = ?1 ORDER BY note_id",
            &[&"rating"],
        );
        assert!(
            p_holding
                .iter()
                .any(|l| l.contains("COVERING INDEX idx_np_name_note_type")),
            "{phase} holding: {p_holding:?}"
        );
        assert!(
            !p_holding.iter().any(|l| l.contains("TEMP B-TREE")),
            "{phase} holding unexpected sort: {p_holding:?}"
        );

        let p_usage_cnt = eqp_lines(
            conn,
            "SELECT name, COUNT(*) FROM note_properties GROUP BY name ORDER BY name",
            &[],
        );
        assert!(
            p_usage_cnt
                .iter()
                .any(|l| l.contains("COVERING INDEX idx_np_name_note_type")),
            "{phase} usage counts: {p_usage_cnt:?}"
        );
        assert!(
            !p_usage_cnt.iter().any(|l| l.contains("TEMP B-TREE")),
            "{phase} usage counts unexpected sort: {p_usage_cnt:?}"
        );

        let p_pc_large = eqp_lines(
            conn,
            "SELECT name, note_id, type, rowid \
             FROM note_properties INDEXED BY idx_np_name_note_type \
             ORDER BY name, note_id",
            &[],
        );
        assert!(
            p_pc_large
                .iter()
                .any(|l| l.contains("COVERING INDEX idx_np_name_note_type")),
            "{phase} property_counts_large: {p_pc_large:?}"
        );
        assert!(
            !p_pc_large.iter().any(|l| l.contains("TEMP B-TREE")),
            "{phase} property_counts_large unexpected sort: {p_pc_large:?}"
        );

        let p_usage_chk = eqp_lines(
            conn,
            "SELECT name, type, value FROM note_properties \
             WHERE type IN ('number', 'checkbox', 'date', 'url') \
               AND value IS NOT NULL AND value <> '' \
               AND NOT (type = 'checkbox' AND value IN ('true', 'false'))",
            &[],
        );
        assert!(
            p_usage_chk
                .iter()
                .any(|l| l.contains("COVERING INDEX idx_np_val_type_check")),
            "{phase} usage check: {p_usage_chk:?}"
        );

        let p_refs = eqp_lines(
            conn,
            "SELECT source_id, name FROM note_property_note_refs \
             WHERE target_id = ?1 AND source_id <> ?1 ORDER BY prop_rowid",
            &[&"acme"],
        );
        assert!(
            p_refs
                .iter()
                .any(|l| l.contains("SEARCH note_property_note_refs USING PRIMARY KEY")),
            "{phase} incoming_refs: {p_refs:?}"
        );
        assert!(
            !p_refs.iter().any(|l| l.contains("TEMP B-TREE")),
            "{phase} incoming_refs unexpected sort: {p_refs:?}"
        );

        let p_rel_chg = eqp_lines(
            conn,
            "SELECT source_id, target_id FROM note_property_note_refs \
             WHERE source_id IN (SELECT value FROM json_each(?1))",
            &[&r#"["n001"]"#],
        );
        assert!(
            p_rel_chg
                .iter()
                .any(|l| l.contains("COVERING INDEX idx_np_note_refs_source_name")),
            "{phase} relation_changes: {p_rel_chg:?}"
        );

        let p_obj = eqp_lines(
            conn,
            "SELECT note_id, tag_folded, pos FROM note_header_tags \
             WHERE tag_folded IN (SELECT value FROM json_each(?1)) AND undated = 1",
            &[&r#"["person"]"#],
        );
        assert!(
            p_obj
                .iter()
                .any(|l| l.contains("SEARCH note_header_tags USING PRIMARY KEY")),
            "{phase} search_objects header lookup: {p_obj:?}"
        );

        let p_hdr = eqp_lines(
            conn,
            "SELECT note_id FROM note_header_tags \
             WHERE tag_folded = ?1 OR (tag_folded >= ?2 AND tag_folded < ?3)",
            &[&"work", &"work/", &"work0"],
        );
        assert!(
            p_hdr
                .iter()
                .any(|l| l.contains("SEARCH note_header_tags USING PRIMARY KEY")),
            "{phase} matching_header_note_ids: {p_hdr:?}"
        );
    };

    check(&index, "pre-ANALYZE");
    index.execute_batch("ANALYZE").expect("ANALYZE");
    check(&index, "post-ANALYZE");

    // Verify `search_objects`'s `data.db` query drives from `json_each` pre- and
    // post-ANALYZE rather than scanning `idx_note_files_type_path`.
    let check_data = |conn: &Connection, phase: &str| {
        let p_obj_data = eqp_lines(
            conn,
            "SELECT n.id, n.title, COALESCE(n.modified_at, n.created_at, 0) \
             FROM json_each(?1) ids \
             CROSS JOIN notes n ON n.id = ids.value \
             CROSS JOIN note_files f ON f.note_id = n.id AND f.file_type = 'markdown' \
             WHERE n.deleted_at IS NULL \
               AND n.id NOT GLOB 'j[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' \
               AND NOT EXISTS (SELECT 1 FROM journal_entries j WHERE j.id = n.id)",
            &[&r#"["n001"]"#],
        );
        assert!(
            p_obj_data.first().is_some_and(
                |l| l.contains("SCAN ids VIRTUAL TABLE") || l.contains("SCAN json_each")
            ),
            "{phase} search_objects data.db must drive from json_each: {p_obj_data:?}"
        );
        assert!(
            !p_obj_data
                .iter()
                .any(|l| l.contains("idx_note_files_type_path")),
            "{phase} search_objects data.db must not scan note_files by file_type: {p_obj_data:?}"
        );
    };
    check_data(&data, "pre-ANALYZE");
    data.execute_batch("ANALYZE").expect("ANALYZE data");
    check_data(&data, "post-ANALYZE");
}

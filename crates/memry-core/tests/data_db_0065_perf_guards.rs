//! Regression and query-plan tests for data.db migration 0065
//! (`aliases_inbox_tags_indexes`) and the `CROSS JOIN` join-order pins across
//! search aliases, agent record sealing, inbox duplicate detection, tag
//! category counts, and `index.db` header-tag fold settlement.
//!
//! Every query plan is asserted BOTH pre-`ANALYZE` (matching production) and
//! post-`ANALYZE` across sparse and dense data distributions.

use memry_core::domain::inbox::queries as inbox_queries;
use memry_core::domain::search::{self, MatchKind, SearchFilter};
use memry_core::domain::{tag_categories, tags};
use memry_core::storage::migrations::{self, DATA_MIGRATIONS, INDEX_MIGRATIONS, latest_version};
use memry_core::storage::repositories::sync_items::{self, InboundRecord};
use memry_core::storage::{nested_tx, open_index};
use rusqlite::{Connection, params};

const NOW: i64 = 1_760_000_000_000;

fn explain(conn: &Connection, sql: &str) -> Vec<String> {
    let mut stmt = conn
        .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
        .expect("prepare EQP");
    stmt.query_map([], |row| row.get::<_, String>(3))
        .expect("query EQP")
        .collect::<Result<Vec<_>, _>>()
        .expect("collect EQP")
}

fn assert_no_table_scan(name: &str, phase: &str, details: &[String], table_alias: &str) {
    let joined = details.join(" | ");
    let bad = format!("SCAN {table_alias}");
    for line in details {
        let is_plain_scan = line == &bad
            || (line.starts_with(&format!("{bad} ")) && !line.contains("USING COVERING INDEX"));
        assert!(
            !is_plain_scan,
            "[{phase}] {name} performed table scan on {table_alias}: {joined}"
        );
    }
}

fn seed_data(conn: &Connection, dense: bool) {
    let tx = nested_tx::begin(conn).expect("begin tx");
    for i in 0..800i64 {
        let id = format!("n-{i:04}");
        let deleted = (i % 97 == 0).then_some(1i64);
        let aliases = if dense || i % 40 == 1 {
            Some(format!(r#"["Alias {i}","Alt {i}"]"#))
        } else {
            None
        };
        tx.execute(
            "INSERT INTO notes (id, title, aliases, deleted_at)
             VALUES (?1, ?2, ?3, ?4)",
            params![id, format!("Note {i}"), aliases, deleted],
        )
        .expect("insert note");
    }
    for i in 0..400i64 {
        let id = format!("j-{i:04}");
        let date = format!("2026-{:02}-{:02}", 1 + (i / 28) % 12, 1 + (i % 28));
        // Append index to keep UNIQUE(date) valid across >336 days.
        let unique_date = format!("{date}-{i:04}");
        let deleted = (i % 83 == 0).then_some(1i64);
        tx.execute(
            "INSERT INTO journal_entries (id, date, deleted_at)
             VALUES (?1, ?2, ?3)",
            params![id, unique_date, deleted],
        )
        .expect("insert journal");
        if dense || i % 50 == 1 {
            let aliases = if !dense && i == 51 {
                None
            } else {
                Some(format!(r#"["DayAlias {i}"]"#))
            };
            tx.execute(
                "INSERT INTO journal_aliases (journal_id, aliases) VALUES (?1, ?2)",
                params![id, aliases],
            )
            .expect("insert journal alias");
        }
    }
    for i in 0..800i64 {
        let id = format!("si-{i:04}");
        tx.execute(
            "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at)
             VALUES ('note', ?1, '{}', 'full', ?2)",
            params![id, NOW + i],
        )
        .expect("insert sync_item");
    }
    for i in 0..3i64 {
        let id = format!("ag-{i:04}");
        tx.execute(
            "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at)
             VALUES ('agent_message', ?1, '{\"content\":\"hi\"}', 'full', ?2)",
            params![id, NOW + i],
        )
        .expect("insert agent sync_item");
        tx.execute(
            "INSERT INTO agent_sealed_pending (item_type, item_id)
             VALUES ('agent_message', ?1)",
            params![id],
        )
        .expect("insert sealed pending");
    }
    for i in 0..800i64 {
        let id = format!("in-{i:04}");
        let unfiled_note = dense || i % 25 == 0;
        let kind = if unfiled_note || i % 3 == 0 {
            "note"
        } else {
            "link"
        };
        let filed_at = (!unfiled_note && i % 2 == 0).then_some(NOW + i);
        let archived_at = (!unfiled_note && i % 2 == 1).then_some(NOW + i);
        let snoozed_until = (unfiled_note && i % 50 == 0).then_some(NOW + 99_999);
        let deleted = (i % 79 == 0).then_some(1i64);
        tx.execute(
            "INSERT INTO inbox_items
               (id, type, title, content, filed_at, archived_at, snoozed_until, created_at, deleted_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                id,
                kind,
                format!("Cap {i}"),
                format!("Capture body content number {i:04} with enough length"),
                filed_at,
                archived_at,
                snoozed_until,
                NOW + i,
                deleted,
            ],
        )
        .expect("insert inbox");
    }
    for c in 0..25i64 {
        tx.execute(
            "INSERT INTO tag_categories (id, name, sort_order, deleted_at)
             VALUES (?1, ?2, ?3, ?4)",
            params![
                format!("cat-{c:02}"),
                format!("Category {c:02}"),
                c,
                (c == 24).then_some(1i64),
            ],
        )
        .expect("insert tag category");
    }
    for t in 0..400i64 {
        let cat = (t % 5 != 0).then(|| format!("cat-{:02}", t % 24));
        let deleted = (t % 31 == 0).then_some(1i64);
        tx.execute(
            "INSERT INTO tag_definitions (name, color, category_id, deleted_at)
             VALUES (?1, '#888', ?2, ?3)",
            params![format!("tag-{t:04}"), cat, deleted],
        )
        .expect("insert tag definition");
    }
    tx.commit().expect("commit seed");
}

fn assert_data_plans(conn: &Connection, phase: &str) {
    // 1a. search::names::stored_aliases (Note branch)
    let note_alias_sql = "SELECT id, aliases FROM notes
                           WHERE deleted_at IS NULL AND aliases IS NOT NULL";
    let plan = explain(conn, note_alias_sql);
    let joined = plan.join(" | ");
    assert!(
        plan.iter()
            .any(|l| l.contains("USING COVERING INDEX idx_notes_live_aliases")),
        "[{phase}] stored_aliases(Note) must use covering idx_notes_live_aliases: {joined}"
    );
    assert_no_table_scan("stored_aliases(Note)", phase, &plan, "notes");

    // 1b. search::names::stored_aliases (Journal branch)
    let journal_alias_sql = "SELECT j.id, a.aliases FROM journal_aliases a
                             CROSS JOIN journal_entries j ON j.id = a.journal_id
                             WHERE a.aliases IS NOT NULL AND j.deleted_at IS NULL";
    let plan = explain(conn, journal_alias_sql);
    let joined = plan.join(" | ");
    if phase == "dense/post-ANALYZE" {
        // When 100% of `journal_aliases` rows have non-NULL aliases, `a` is a
        // 2-column table with the exact same rows/columns as the covering index,
        // so SQLite may scan `a` directly while still driving `j` via PK seek.
        assert!(
            plan.iter().any(|l| l.starts_with("SCAN a")),
            "[{phase}] stored_aliases(Journal) must drive from journal_aliases a: {joined}"
        );
    } else {
        assert!(
            plan.iter()
                .any(|l| l.contains("SCAN a USING COVERING INDEX idx_journal_aliases_nonnull")),
            "[{phase}] stored_aliases(Journal) must drive from covering idx_journal_aliases_nonnull: {joined}"
        );
    }
    assert!(
        plan.iter()
            .any(|l| l.contains("SEARCH j USING INDEX sqlite_autoindex_journal_entries_1")),
        "[{phase}] stored_aliases(Journal) must PK-seek journal_entries j: {joined}"
    );
    assert_no_table_scan("stored_aliases(Journal)", phase, &plan, "j");

    // 2. agent_records::pending_rows
    let pending_sql = "SELECT s.item_type, s.item_id, s.payload, s.deleted_at
                         FROM agent_sealed_pending p
                         CROSS JOIN sync_items s
                           ON s.item_type = p.item_type AND s.item_id = p.item_id
                        WHERE s.payload IS NOT NULL";
    let plan = explain(conn, pending_sql);
    let joined = plan.join(" | ");
    assert!(
        plan.iter().any(|l| l.contains("SCAN p")),
        "[{phase}] agent_records::pending_rows must drive from agent_sealed_pending p: {joined}"
    );
    assert!(
        plan.iter()
            .any(|l| l.contains("SEARCH s USING INDEX sqlite_autoindex_sync_items_1")),
        "[{phase}] agent_records::pending_rows must PK-seek sync_items s: {joined}"
    );
    assert_no_table_scan("agent_records::pending_rows", phase, &plan, "s");

    // 3. inbox::queries::duplicate_by_content
    let dup_sql = "SELECT id, content FROM inbox_items
                    WHERE deleted_at IS NULL AND type = 'note'
                      AND filed_at IS NULL AND archived_at IS NULL
                      AND content IS NOT NULL AND content <> ''
                    ORDER BY created_at, id";
    let plan = explain(conn, dup_sql);
    let joined = plan.join(" | ");
    assert!(
        plan.iter()
            .any(|l| l
                .contains("SEARCH inbox_items USING INDEX idx_inbox_items_unfiled_type_created")),
        "[{phase}] inbox::duplicate_by_content must seek idx_inbox_items_unfiled_type_created: {joined}"
    );
    assert!(
        !joined.contains("TEMP B-TREE"),
        "[{phase}] inbox::duplicate_by_content must not use a TEMP B-TREE: {joined}"
    );
    assert_no_table_scan("inbox::duplicate_by_content", phase, &plan, "inbox_items");

    // 4. tag_categories::list
    let cat_sql = "SELECT c.id, c.name, c.sort_order,
                          (SELECT COUNT(*) FROM tag_definitions d
                            WHERE d.category_id = c.id AND d.deleted_at IS NULL)
                     FROM tag_categories c
                    WHERE c.deleted_at IS NULL
                    ORDER BY c.sort_order, c.name";
    let plan = explain(conn, cat_sql);
    let joined = plan.join(" | ");
    assert!(
        plan.iter()
            .any(|l| l.contains("SEARCH d USING COVERING INDEX idx_tag_definitions_live_category")),
        "[{phase}] tag_categories::list must use covering idx_tag_definitions_live_category: {joined}"
    );
    assert_no_table_scan("tag_categories::list", phase, &plan, "d");
}

#[test]
fn data_db_0065_upgrades_from_0064_and_is_idempotent() {
    let mut conn = Connection::open_in_memory().expect("open");
    assert_eq!(
        migrations::run(&mut conn, &DATA_MIGRATIONS[..64]).expect("migrate to 64"),
        64
    );
    seed_data(&conn, false);

    let version = migrations::run(&mut conn, DATA_MIGRATIONS).expect("upgrade to latest");
    assert_eq!(version, latest_version(DATA_MIGRATIONS));

    // Crash-window re-run of 0065 SQL is a clean no-op.
    conn.execute_batch(DATA_MIGRATIONS[64].sql)
        .expect("idempotent 0065 re-run");

    for index in [
        "idx_notes_live_aliases",
        "idx_journal_aliases_nonnull",
        "idx_inbox_items_unfiled_type_created",
        "idx_tag_definitions_live_category",
    ] {
        let count: i64 = conn
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE type = 'index' AND name = ?1",
                [index],
                |r| r.get(0),
            )
            .expect("check index");
        assert_eq!(count, 1, "missing index {index}");
    }
}

#[test]
fn data_db_0065_query_plans_hold_pre_and_post_analyze_across_distributions() {
    for (label, seed_mode) in [
        ("empty", None),
        ("sparse", Some(false)),
        ("dense", Some(true)),
    ] {
        let mut conn = Connection::open_in_memory().expect("open");
        migrations::run(&mut conn, DATA_MIGRATIONS).expect("migrate");
        if let Some(dense) = seed_mode {
            seed_data(&conn, dense);
        }
        assert_data_plans(&conn, &format!("{label}/pre-ANALYZE"));
        conn.execute_batch("ANALYZE").expect("ANALYZE");
        assert_data_plans(&conn, &format!("{label}/post-ANALYZE"));
    }
}

#[test]
fn index_header_tag_folds_plan_drives_from_owed_pre_and_post_analyze() {
    let mut index = Connection::open_in_memory().expect("open index");
    migrations::run(&mut index, INDEX_MIGRATIONS).expect("migrate index");
    let tx = nested_tx::begin(&index).expect("begin");
    for i in 0..800i64 {
        let id = format!("n-{i:04}");
        let header_tags = if i < 5 {
            r#"["Café","Über"]"#
        } else {
            r#"["work"]"#
        };
        tx.execute(
            "INSERT INTO note_stats
               (note_id, word_count, character_count, snippet, task_ids, header_tags, indexed_at, header_read)
             VALUES (?1, 10, 50, 's', '[]', ?2, 100, 1)",
            params![id, header_tags],
        )
        .expect("insert note_stats");
        if i < 5 {
            tx.execute(
                "INSERT INTO index_header_tag_folds_owed (note_id) VALUES (?1)",
                params![id],
            )
            .expect("insert owed");
        }
    }
    tx.commit().expect("commit");

    let sql = "SELECT s.note_id, s.header_tags, s.date IS NULL
                 FROM index_header_tag_folds_owed o
                 CROSS JOIN note_stats s ON s.note_id = o.note_id";
    for phase in ["pre-ANALYZE", "post-ANALYZE"] {
        if phase == "post-ANALYZE" {
            index.execute_batch("ANALYZE").expect("ANALYZE");
        }
        let plan = explain(&index, sql);
        let joined = plan.join(" | ");
        assert!(
            plan.iter().any(|l| l.contains("SCAN o")),
            "[{phase}] settle_index_header_tags must drive from owed o: {joined}"
        );
        assert!(
            plan.iter()
                .any(|l| l.contains("SEARCH s USING INDEX sqlite_autoindex_note_stats_1")),
            "[{phase}] settle_index_header_tags must PK-seek note_stats s: {joined}"
        );
        assert_no_table_scan("settle_index_header_tags", phase, &plan, "s");
    }
}

#[test]
fn functional_parity_aliases_inbox_duplicate_tag_categories_and_index_settlement() {
    let mut data = Connection::open_in_memory().expect("data");
    migrations::run(&mut data, DATA_MIGRATIONS).expect("data migrate");
    let mut index = Connection::open_in_memory().expect("index");
    migrations::run(&mut index, INDEX_MIGRATIONS).expect("index migrate");

    let put =
        |conn: &Connection, item_type: &str, id: &str, payload: &str, deleted: Option<i64>| {
            sync_items::apply_remote(
                conn,
                &InboundRecord {
                    item_type: item_type.to_owned(),
                    item_id: id.to_owned(),
                    payload_json: payload.to_owned(),
                    server_cursor: Some(1),
                    signer_device_id: Some("dev-a".to_owned()),
                    updated_at: NOW,
                    deleted_at: deleted,
                },
                NOW,
            )
            .expect("apply");
        };

    // 1. Note & journal aliases (live vs deleted vs NULL aliases).
    put(
        &data,
        "note",
        "n-live",
        r#"{"title":"Runbook","aliases":["OpsGuide"]}"#,
        None,
    );
    put(
        &data,
        "note",
        "n-del",
        r#"{"title":"Old","aliases":["OpsGuide"]}"#,
        Some(NOW),
    );
    put(&data, "note", "n-plain", r#"{"title":"Plain"}"#, None);
    put(
        &data,
        "journal",
        "j-live",
        r#"{"date":"2026-11-10","title":"Nov 10","aliases":["LaunchDay"]}"#,
        None,
    );
    put(
        &data,
        "journal",
        "j-del",
        r#"{"date":"2026-11-11","title":"Nov 11","aliases":["LaunchDay"]}"#,
        Some(NOW),
    );
    search::reindex(&data, &index, NOW).expect("reindex");
    let note_hits = search::search(&data, &index, "opsguide", &SearchFilter::default(), 10)
        .expect("search notes")
        .notes;
    assert_eq!(note_hits.len(), 1);
    assert_eq!(
        (note_hits[0].id.as_str(), note_hits[0].match_kind),
        ("n-live", MatchKind::Alias)
    );
    let journal_hits = search::search(&data, &index, "launchday", &SearchFilter::default(), 10)
        .expect("search journals")
        .journals;
    assert_eq!(journal_hits.len(), 1);
    assert_eq!(
        (journal_hits[0].id.as_str(), journal_hits[0].match_kind),
        ("j-live", MatchKind::Alias)
    );

    // 2. Inbox duplicate_by_content: finds earliest unfiled/unarchived live note (snoozed included),
    // ignores filed, archived, deleted, and non-note items.
    let needle = "Shared capture opening text exceeding twenty characters";
    put(
        &data,
        "inbox",
        "in-filed",
        &format!(
            r#"{{"type":"note","title":"A","content":"{needle}","createdAt":1000,"filedAt":"2026-11-10T00:00:00.000Z"}}"#
        ),
        None,
    );
    put(
        &data,
        "inbox",
        "in-arch",
        &format!(
            r#"{{"type":"note","title":"B","content":"{needle}","createdAt":1001,"archivedAt":"2026-11-10T00:00:00.000Z"}}"#
        ),
        None,
    );
    put(
        &data,
        "inbox",
        "in-del",
        &format!(r#"{{"type":"note","title":"C","content":"{needle}","createdAt":1002}}"#),
        Some(NOW),
    );
    put(
        &data,
        "inbox",
        "in-link",
        &format!(r#"{{"type":"link","title":"D","content":"{needle}","createdAt":1003}}"#),
        None,
    );
    put(
        &data,
        "inbox",
        "in-first",
        &format!(
            r#"{{"type":"note","title":"E","content":"{needle}","createdAt":1010,"snoozedUntil":"2026-12-01T00:00:00.000Z"}}"#
        ),
        None,
    );
    put(
        &data,
        "inbox",
        "in-second",
        &format!(r#"{{"type":"note","title":"F","content":"{needle}","createdAt":1020}}"#),
        None,
    );
    let found = inbox_queries::duplicate_by_content(&data, needle)
        .expect("dup")
        .expect("expected match");
    assert_eq!(found.id, "in-first");
    assert!(
        inbox_queries::duplicate_by_content(&data, "Different opening text exceeding twenty chars")
            .expect("no dup")
            .is_none()
    );

    // 3. Tag categories list: exact counts excluding deleted & uncategorized tags.
    let c1 = tag_categories::create(&data, "Alpha", "dev-a", NOW).expect("c1");
    let c2 = tag_categories::create(&data, "Beta", "dev-a", NOW + 1).expect("c2");
    tag_categories::place(
        &data,
        &["t1".into(), "t2".into()],
        Some(Some(&c1.id)),
        "dev-a",
        NOW + 2,
    )
    .expect("place c1");
    tag_categories::place(&data, &["t3".into()], Some(Some(&c2.id)), "dev-a", NOW + 3)
        .expect("place c2");
    put(
        &data,
        "tag_definition",
        "t-dead",
        &format!(
            r##"{{"color":"#000","categoryId":"{}","sortOrder":0}}"##,
            c1.id
        ),
        Some(NOW),
    );
    let listed = tag_categories::list(&data).expect("list categories");
    assert_eq!(
        listed
            .iter()
            .map(|c| (c.name.as_str(), c.tag_count))
            .collect::<Vec<_>>(),
        vec![("Alpha", 2), ("Beta", 1)]
    );

    // 4. index.db open settles non-ASCII header tags via CROSS JOIN.
    let dir = tempfile::tempdir().expect("tempdir");
    let idx_path = dir.path().join("index.db");
    {
        let db = open_index(&idx_path).expect("create index");
        db.db.call_blocking(|conn| {
            let tx = nested_tx::begin(conn).expect("tx");
            tx.execute(
                "INSERT INTO note_stats
                   (note_id, word_count, character_count, snippet, task_ids, header_tags, indexed_at, header_read)
                 VALUES ('n-intl', 3, 12, 's', '[]', '[\"İSTANBUL\",\"Café\"]', 100, 1)",
                [],
            )
            .expect("insert");
            tx.execute(
                "INSERT INTO index_header_tag_folds_owed (note_id) VALUES ('n-intl')",
                [],
            )
            .expect("owed");
            tx.commit().expect("commit");
            Ok(())
        })
        .expect("seed index");
    }
    let reopened = open_index(&idx_path).expect("reopen index settles owed");
    reopened
        .db
        .read_blocking(|conn| {
            let owed: i64 = conn
                .query_row(
                    "SELECT count(*) FROM index_header_tag_folds_owed",
                    [],
                    |r| r.get(0),
                )
                .expect("owed");
            assert_eq!(owed, 0);
            let mut stmt = conn
                .prepare(
                    "SELECT tag_folded FROM note_header_tags WHERE note_id = 'n-intl' ORDER BY pos",
                )
                .expect("prep");
            let settled: Vec<String> = stmt
                .query_map([], |r| r.get(0))
                .expect("map")
                .collect::<Result<_, _>>()
                .expect("collect");
            assert_eq!(
                settled,
                vec![tags::tag_key("İSTANBUL"), tags::tag_key("Café")]
            );
            Ok(())
        })
        .expect("verify settled");
}

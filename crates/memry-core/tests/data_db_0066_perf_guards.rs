//! Regression and query-plan tests for data.db migration 0066
//! (`filed_voice_cal_ext_note_attachments_indexes`) and the index-seeking query
//! rewrites across `inbox::queries::filed_voice`, `calendar_items::linked_notes`,
//! `calendar_items::providers::bindings::{stored_object, for_object}`,
//! `inbox::attachments::referenced_by_live_note`,
//! `sync::attachments::release::still_referenced`, and
//! `sync::journal_day_merge::tasks_linking`.
//!
//! Every query plan is asserted BOTH pre-`ANALYZE` (matching production) and
//! post-`ANALYZE` across empty, sparse, and dense distributions, along with
//! sibling query plans to verify zero regressions.

use std::sync::Arc;

use memry_core::domain::calendar_items::linked_notes::linked_notes;
use memry_core::domain::calendar_items::providers::bindings::{self, Binding};
use memry_core::domain::inbox::attachments as inbox_attachments;
use memry_core::domain::inbox::queries::{self as inbox_queries, FiledVoice};
use memry_core::domain::journal;
use memry_core::protocol::envelope::EnvelopeError;
use memry_core::protocol::http::{ClientIdentity, HttpClient};
use memry_core::protocol::types::Declaration;
use memry_core::storage::migrations::{self, DATA_MIGRATIONS, INDEX_MIGRATIONS, latest_version};
use memry_core::storage::{Db, nested_tx};
use memry_core::sync::body_pull::{BodyPull, CrdtCipher, PackedUpdate};
use memry_core::sync::journal_day_merge;
use rusqlite::{Connection, params};
use serde_json::json;

use crate::http_fakes::{self, FakeTransport, response};

const NOW: i64 = 1_760_000_000_000;

fn explain(conn: &Connection, sql: &str) -> Vec<String> {
    explain_params(conn, sql, [])
}

fn explain_params<P: rusqlite::Params>(conn: &Connection, sql: &str, args: P) -> Vec<String> {
    let mut stmt = conn
        .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
        .expect("prepare EQP");
    stmt.query_map(args, |row| row.get::<_, String>(3))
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
        let has_att = dense || i % 35 == 1;
        let att_id = (has_att && i % 2 == 1).then(|| format!("att-own-{i:04}"));
        let att_refs = (has_att && i % 3 != 0).then(|| format!(r#"["att-ref-{i:04}"]"#));
        tx.execute(
            "INSERT INTO notes (id, title, attachment_id, attachment_references, deleted_at, modified_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![id, format!("Note {i}"), att_id, att_refs, deleted, NOW + i],
        )
        .expect("insert note");
    }
    for i in 0..400i64 {
        let id = format!("j-{i:04}");
        let date = format!("2026-{:02}-{:02}-{i:04}", 1 + (i / 28) % 12, 1 + (i % 28));
        let deleted = (i % 83 == 0).then_some(1i64);
        tx.execute(
            "INSERT INTO journal_entries (id, date, deleted_at) VALUES (?1, ?2, ?3)",
            params![id, date, deleted],
        )
        .expect("insert journal");
    }
    for i in 0..800i64 {
        let id = format!("in-{i:04}");
        let is_voice = dense || i % 20 == 0;
        let kind = if is_voice { "voice" } else { "note" };
        let filed = dense || i % 3 == 0;
        let filed_to = filed.then(|| format!("audio/clip-{:03}.m4a", i % 60));
        let filed_at = filed.then_some(NOW + i);
        let filed_action = (filed && i % 5 != 0).then_some("note");
        let deleted = (i % 79 == 0).then_some(1i64);
        let payload = format!(
            r#"{{"type":"{kind}","title":"Cap {i}","transcription":"Transcript {i}","transcriptionStatus":"complete"}}"#
        );
        tx.execute(
            "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at, deleted_at)
             VALUES ('inbox', ?1, ?2, 'full', ?3, ?4)",
            params![id, payload, NOW + i, deleted],
        )
        .expect("insert inbox sync_item");
        tx.execute(
            "INSERT INTO inbox_items (id, type, title, filed_at, filed_to, filed_action, created_at, deleted_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![id, kind, format!("Cap {i}"), filed_at, filed_to, filed_action, NOW + i, deleted],
        )
        .expect("insert inbox_item");
    }
    for i in 0..800i64 {
        let href = format!("https://cal.example/work/ev-{:03}.ics", i % 200);
        let remote_id = if i % 4 == 0 {
            href.clone()
        } else {
            format!("{href}::2026-09-{:02}T09:00:00Z", 1 + (i % 28))
        };
        let raw =
            format!(r#"{{"href":"{href}","ical":"BEGIN:VCALENDAR\r\nUID:{i}\r\nEND:VCALENDAR"}}"#);
        tx.execute(
            "INSERT INTO calendar_external_events
               (id, source_id, remote_event_id, title, start_at, raw_payload, deleted_at)
             VALUES (?1, ?2, ?3, ?4, '2026-09-28T09:00:00.000Z', ?5, ?6)",
            params![
                format!("ext-{i:04}"),
                format!("src-{}", i % 4),
                remote_id,
                format!("Ext {i}"),
                raw,
                (i % 89 == 0).then_some(1i64),
            ],
        )
        .expect("insert cal ext");
    }
    for i in 0..400i64 {
        let href = format!("https://cal.example/work/ev-{:03}.ics", i % 100);
        let remote_id = if i % 2 == 0 {
            href
        } else {
            format!("{href}::2026-09-{:02}T09:00:00Z", 1 + (i % 28))
        };
        tx.execute(
            "INSERT INTO calendar_bindings
               (id, source_type, source_id, provider, remote_calendar_id, remote_event_id, created_at_raw)
             VALUES (?1, 'event', ?2, 'caldav', 'https://cal.example/work/', ?3, ?4)",
            params![
                format!("cb-{i:04}"),
                format!("ev-{i:04}"),
                remote_id,
                format!("2026-09-01T00:00:{:02}.000Z", i % 60),
            ],
        )
        .expect("insert cal binding");
    }
    for i in 0..800i64 {
        let linked = if dense || i % 10 == 0 {
            Some(format!(r#"["foreign-day-{:02}","n-0001"]"#, i % 20))
        } else {
            None
        };
        let deleted = (i % 73 == 0).then_some(1i64);
        tx.execute(
            "INSERT INTO tasks (id, title, project_id, linked_note_ids, deleted_at)
             VALUES (?1, ?2, 'p-1', ?3, ?4)",
            params![format!("t-{i:04}"), format!("Task {i}"), linked, deleted],
        )
        .expect("insert task");
    }
    tx.commit().expect("commit seed");
}

fn assert_all_plans(conn: &Connection, phase: &str) {
    // 1. inbox::queries::filed_voice
    let fv_sql = "SELECT json_extract(s.payload, '$.transcription'),
                         json_extract(s.payload, '$.transcriptionStatus')
                    FROM inbox_items i
                    CROSS JOIN sync_items s ON s.item_type = 'inbox' AND s.item_id = i.id
                   WHERE i.deleted_at IS NULL AND i.type = 'voice' AND i.filed_to = ?1
                     AND json_valid(s.payload)
                   ORDER BY i.filed_at DESC LIMIT 1";
    let plan = explain_params(conn, fv_sql, ["audio/clip-001.m4a"]);
    let joined = plan.join(" | ");
    assert!(
        plan.iter()
            .any(|l| l.contains("SEARCH i USING COVERING INDEX idx_inbox_items_filed_voice")),
        "[{phase}] filed_voice must covering-seek idx_inbox_items_filed_voice: {joined}"
    );
    assert!(
        plan.iter()
            .any(|l| l.contains("SEARCH s USING INDEX sqlite_autoindex_sync_items_1")),
        "[{phase}] filed_voice must PK-seek sync_items s: {joined}"
    );
    assert!(
        !joined.contains("TEMP B-TREE"),
        "[{phase}] filed_voice must not use TEMP B-TREE: {joined}"
    );
    assert_no_table_scan("filed_voice", phase, &plan, "i");
    assert_no_table_scan("filed_voice", phase, &plan, "s");

    // 2. calendar_items::linked_notes
    let ln_sql = "SELECT n.id, n.title, n.emoji, ic.icon_color FROM notes n
                    LEFT JOIN item_icon_colors ic ON ic.item_type = 'note' AND ic.item_id = n.id
                   WHERE n.deleted_at IS NULL AND n.id IN (SELECT value FROM json_each(?1))
                  UNION ALL
                  SELECT j.id, j.date, NULL, NULL FROM journal_entries j
                   WHERE j.deleted_at IS NULL AND j.id IN (SELECT value FROM json_each(?1))
                     AND NOT EXISTS (
                       SELECT 1 FROM notes n WHERE n.id = j.id AND n.deleted_at IS NULL
                     )
                  ORDER BY 2";
    let plan = explain_params(conn, ln_sql, [r#"["n-0001","j-0001"]"#]);
    let joined = plan.join(" | ");
    assert!(
        plan.iter()
            .filter(|l| l.contains("SEARCH n USING INDEX sqlite_autoindex_notes_1"))
            .count()
            == 2,
        "[{phase}] linked_notes must PK-seek notes in both branches (no full notes scan): {joined}"
    );
    assert!(
        plan.iter()
            .any(|l| l.contains("SEARCH j USING INDEX sqlite_autoindex_journal_entries_1")),
        "[{phase}] linked_notes must PK-seek journal_entries j: {joined}"
    );
    assert_no_table_scan("linked_notes", phase, &plan, "n");
    assert_no_table_scan("linked_notes", phase, &plan, "j");

    // 3. bindings::stored_object
    let so_sql = "SELECT remote_event_id, raw_payload FROM calendar_external_events
                   WHERE remote_event_id = ?1
                  UNION ALL
                  SELECT remote_event_id, raw_payload FROM calendar_external_events
                   WHERE remote_event_id >= ?2 AND remote_event_id < ?3";
    let plan = explain_params(
        conn,
        so_sql,
        [
            "https://cal.example/work/ev-001.ics",
            "https://cal.example/work/ev-001.ics::",
            "https://cal.example/work/ev-001.ics:;",
        ],
    );
    let joined = plan.join(" | ");
    assert_eq!(
        plan.iter()
            .filter(|l| l.contains(
                "SEARCH calendar_external_events USING INDEX idx_cal_ext_remote_event_id"
            ))
            .count(),
        2,
        "[{phase}] stored_object must index-seek idx_cal_ext_remote_event_id in both branches: {joined}"
    );
    assert_no_table_scan("stored_object", phase, &plan, "calendar_external_events");

    // 4. bindings::for_object (zero-migration sibling rewrite)
    let fo_sql = "SELECT source_type, source_id, id, remote_event_id, remote_version
                    FROM (
                      SELECT source_type, source_id, id, remote_event_id, remote_version, created_at_raw
                        FROM calendar_bindings
                       WHERE provider = 'caldav' AND remote_calendar_id = ?1
                         AND remote_event_id = ?2
                         AND archived_at IS NULL AND deleted_at IS NULL
                      UNION ALL
                      SELECT source_type, source_id, id, remote_event_id, remote_version, created_at_raw
                        FROM calendar_bindings
                       WHERE provider = 'caldav' AND remote_calendar_id = ?1
                         AND remote_event_id >= ?3 AND remote_event_id < ?4
                         AND archived_at IS NULL AND deleted_at IS NULL
                    )
                   ORDER BY created_at_raw, id";
    let plan = explain_params(
        conn,
        fo_sql,
        [
            "https://cal.example/work/",
            "https://cal.example/work/ev-001.ics",
            "https://cal.example/work/ev-001.ics::",
            "https://cal.example/work/ev-001.ics:;",
        ],
    );
    let joined = plan.join(" | ");
    assert_eq!(
        plan.iter()
            .filter(|l| l.contains("SEARCH calendar_bindings USING INDEX calendar_bindings_remote"))
            .count(),
        2,
        "[{phase}] for_object must seek calendar_bindings_remote in both branches: {joined}"
    );
    assert_no_table_scan("for_object", phase, &plan, "calendar_bindings");

    // 5. inbox::attachments::referenced_by_live_note
    let rbln_sql = "SELECT EXISTS (
                      SELECT 1 FROM notes n,
                           json_each(CASE WHEN json_valid(n.attachment_references)
                                          THEN n.attachment_references ELSE '[]' END) j
                       WHERE n.deleted_at IS NULL
                         AND (n.attachment_id IS NOT NULL OR n.attachment_references IS NOT NULL)
                         AND n.attachment_references IS NOT NULL
                         AND j.value = ?1)";
    let plan = explain_params(conn, rbln_sql, ["att-ref-0001"]);
    let joined = plan.join(" | ");
    assert!(
        plan.iter()
            .any(|l| l.contains("USING COVERING INDEX idx_notes_live_attachments")),
        "[{phase}] referenced_by_live_note must use covering idx_notes_live_attachments: {joined}"
    );
    assert_no_table_scan("referenced_by_live_note", phase, &plan, "n");

    // 6. sync::attachments::release::still_referenced
    let sr_sql = "SELECT attachment_id, attachment_references
                    FROM notes
                   WHERE deleted_at IS NULL
                     AND (attachment_id IS NOT NULL OR attachment_references IS NOT NULL)";
    let plan = explain(conn, sr_sql);
    let joined = plan.join(" | ");
    assert!(
        plan.iter()
            .any(|l| l.contains("USING COVERING INDEX idx_notes_live_attachments")),
        "[{phase}] still_referenced must use covering idx_notes_live_attachments: {joined}"
    );
    assert_no_table_scan("still_referenced", phase, &plan, "notes");

    // 7. sync::journal_day_merge::tasks_linking (via existing task_links table)
    let tl_sql = "SELECT t.id, t.linked_note_ids
                    FROM task_links l
                    CROSS JOIN tasks t ON t.id = l.task_id
                   WHERE l.target_type = 'note' AND l.target_id = ?1
                     AND t.deleted_at IS NULL
                     AND t.linked_note_ids IS NOT NULL";
    let plan = explain_params(conn, tl_sql, ["foreign-day-01"]);
    let joined = plan.join(" | ");
    assert!(
        plan.iter()
            .any(|l| l.contains("SEARCH l USING COVERING INDEX idx_task_links_target")),
        "[{phase}] tasks_linking must covering-seek idx_task_links_target: {joined}"
    );
    assert!(
        plan.iter()
            .any(|l| l.contains("SEARCH t USING INDEX sqlite_autoindex_tasks_1")),
        "[{phase}] tasks_linking must PK-seek tasks t: {joined}"
    );
    assert_no_table_scan("tasks_linking", phase, &plan, "t");

    // Sibling hijack guards: 0064 missing_downloads and caldav::object_rows stay on their indexes.
    let md_plan = explain(
        conn,
        "SELECT attachment_id FROM notes
          WHERE deleted_at IS NULL AND attachment_id IS NOT NULL AND attachment_id != ''",
    );
    assert!(
        md_plan
            .iter()
            .any(|l| l.contains("idx_notes_live_attachment_id")),
        "[{phase}] missing_downloads hijacked off idx_notes_live_attachment_id: {}",
        md_plan.join(" | ")
    );
    let cal_rows_plan = explain_params(
        conn,
        "SELECT id, remote_event_id, start_at, end_at FROM calendar_external_events
          WHERE source_id = ?1 AND deleted_at IS NULL",
        ["src-0"],
    );
    assert!(
        !cal_rows_plan
            .iter()
            .any(|l| l.contains("idx_cal_ext_remote_event_id")),
        "[{phase}] caldav::object_rows hijacked onto idx_cal_ext_remote_event_id: {}",
        cal_rows_plan.join(" | ")
    );
}

#[test]
fn data_db_0066_upgrades_from_0065_and_is_idempotent() {
    let mut conn = Connection::open_in_memory().expect("open");
    assert_eq!(
        migrations::run(&mut conn, &DATA_MIGRATIONS[..65]).expect("migrate to 65"),
        65
    );
    seed_data(&conn, false);

    let version = migrations::run(&mut conn, DATA_MIGRATIONS).expect("upgrade to latest");
    assert_eq!(version, latest_version(DATA_MIGRATIONS));

    // Crash-window re-run of 0066 SQL is a clean no-op.
    conn.execute_batch(DATA_MIGRATIONS[65].sql)
        .expect("idempotent 0066 re-run");

    for index in [
        "idx_inbox_items_filed_voice",
        "idx_cal_ext_remote_event_id",
        "idx_notes_live_attachments",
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
fn data_db_0066_query_plans_hold_pre_and_post_analyze_across_distributions() {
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
        assert_all_plans(&conn, &format!("{label}/pre-ANALYZE"));
        conn.execute_batch("ANALYZE").expect("ANALYZE");
        assert_all_plans(&conn, &format!("{label}/post-ANALYZE"));
    }
}

#[test]
fn functional_parity_filed_voice_linked_notes_bindings_and_attachments() {
    let mut data = Connection::open_in_memory().expect("data");
    migrations::run(&mut data, DATA_MIGRATIONS).expect("data migrate");
    let mut index = Connection::open_in_memory().expect("index");
    migrations::run(&mut index, INDEX_MIGRATIONS).expect("index migrate");

    // 1. filed_voice: legacy filed_action IS NULL, filed_at IS NULL, corrupt newest payload,
    // tombstoned newest row, non-voice ignored, exact inbox_view parity.
    let tx = nested_tx::begin(&data).expect("tx");
    let rows = [
        (
            "v-old",
            "voice",
            Some(100i64),
            Some("audio/a.m4a"),
            None::<&str>,
            None::<i64>,
            r#"{"transcription":"old","transcriptionStatus":"complete"}"#,
        ),
        (
            "v-new",
            "voice",
            Some(200),
            Some("audio/a.m4a"),
            None,
            None,
            r#"{"transcription":"newest","transcriptionStatus":"complete"}"#,
        ),
        (
            "v-corrupt",
            "voice",
            Some(300),
            Some("audio/a.m4a"),
            Some("note"),
            None,
            "{not-json",
        ),
        (
            "v-del",
            "voice",
            Some(400),
            Some("audio/a.m4a"),
            Some("note"),
            Some(500),
            r#"{"transcription":"dead","transcriptionStatus":"complete"}"#,
        ),
        (
            "v-note",
            "note",
            Some(500),
            Some("audio/a.m4a"),
            Some("note"),
            None,
            r#"{"transcription":"wrong-type","transcriptionStatus":"complete"}"#,
        ),
        (
            "v-null-at",
            "voice",
            None,
            Some("audio/null-at.m4a"),
            None,
            None,
            r#"{"transcription":"legacy-null-at","transcriptionStatus":"pending"}"#,
        ),
    ];
    for (id, kind, filed_at, filed_to, action, del, payload) in rows {
        tx.execute(
            "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at, deleted_at)
             VALUES ('inbox', ?1, ?2, 'full', 1, ?3)",
            params![id, payload, del],
        )
        .expect("si");
        tx.execute(
            "INSERT INTO inbox_items (id, type, title, filed_at, filed_to, filed_action, deleted_at)
             VALUES (?1, ?2, ?1, ?3, ?4, ?5, ?6)",
            params![id, kind, filed_at, filed_to, action, del],
        )
        .expect("ii");
    }
    tx.commit().expect("commit");
    assert_eq!(
        inbox_queries::filed_voice(&data, "audio/a.m4a").expect("fv a"),
        Some(FiledVoice {
            transcription: Some("newest".into()),
            status: Some("complete".into()),
        })
    );
    assert_eq!(
        inbox_queries::filed_voice(&data, "audio/null-at.m4a").expect("fv null-at"),
        Some(FiledVoice {
            transcription: Some("legacy-null-at".into()),
            status: Some("pending".into()),
        })
    );
    assert_eq!(
        inbox_queries::filed_voice(&data, "audio/missing.m4a").expect("fv miss"),
        None
    );

    // 2. linked_notes: live note shadows journal with same id, deleted note does not.
    let tx = nested_tx::begin(&data).expect("tx");
    tx.execute_batch(
        "INSERT INTO notes (id, title, deleted_at) VALUES
           ('n-live', 'Note Live', NULL),
           ('shared-live', 'Live Wins', NULL),
           ('shared-del', 'Deleted Loses', 1);
         INSERT INTO journal_entries (id, date, deleted_at) VALUES
           ('j-only', '2026-05-01', NULL),
           ('shared-live', '2026-05-02', NULL),
           ('shared-del', '2026-05-03', NULL),
           ('j-del', '2026-05-04', 1);",
    )
    .expect("seed linked");
    tx.commit().expect("commit");
    for src in ["n-live", "shared-live", "shared-del", "j-only", "j-del"] {
        index
            .execute(
                "INSERT INTO property_refs (source_id, name, target_type, target_id)
                 VALUES (?1, 'meeting', 'event', 'ev-1')",
                [src],
            )
            .expect("pref");
    }
    let got = linked_notes(&data, &index, "event", "ev-1").expect("linked");
    let got_pairs: Vec<(&str, &str)> = got
        .iter()
        .map(|n| (n.id.as_str(), n.title.as_str()))
        .collect();
    assert_eq!(
        got_pairs,
        vec![
            ("j-only", "2026-05-01"),
            ("shared-del", "2026-05-03"),
            ("shared-live", "Live Wins"),
            ("n-live", "Note Live"),
        ]
    );

    // 3. bindings::stored_object & for_object boundary parity: empty href, trailing ':',
    // non-ASCII UTF-8, adjacent ':;' and ':9' must NOT match, zero duplicates.
    let tx = nested_tx::begin(&data).expect("tx");
    for (idx, rid) in [
        "",
        "::occ-empty",
        ":;not-empty",
        ":9not-empty",
        "foo:",
        "foo:::occ",
        "foo::x",
        "foo::;not",
        "foo:;not",
        "https://cal.example/ünicode/🎯",
        "https://cal.example/ünicode/🎯::2026-09-28",
        "https://cal.example/ünicode/🎯:;adjacent",
        "https://cal.example/ünicode/🎯:9adjacent",
    ]
    .iter()
    .enumerate()
    {
        let raw = json!({"ical": format!("ICAL-{idx}")}).to_string();
        tx.execute(
            "INSERT INTO calendar_external_events (id, source_id, remote_event_id, title, start_at, raw_payload)
             VALUES (?1, 's1', ?2, 'T', '2026-09-28T00:00:00Z', ?3)",
            params![format!("e-{idx}"), rid, raw],
        )
        .expect("ext");
        tx.execute(
            "INSERT INTO calendar_bindings
               (id, source_type, source_id, provider, remote_calendar_id, remote_event_id, created_at_raw)
             VALUES (?1, 'event', ?1, 'caldav', 'cal-u', ?2, ?3)",
            params![format!("b-{idx:02}"), rid, format!("2026-09-01T00:00:{idx:02}Z")],
        )
        .expect("bind");
    }
    tx.commit().expect("commit");
    for href in ["", "foo:", "https://cal.example/ünicode/🎯"] {
        let mut oracle_stmt = data
            .prepare(
                "SELECT id FROM calendar_bindings
                  WHERE provider = 'caldav' AND remote_calendar_id = 'cal-u'
                    AND (remote_event_id = ?1 OR substr(remote_event_id, 1, length(?1) + 2) = ?1 || '::')
                    AND archived_at IS NULL AND deleted_at IS NULL
                  ORDER BY created_at_raw, id",
            )
            .expect("oracle");
        let expected: Vec<String> = oracle_stmt
            .query_map([href], |r| r.get(0))
            .expect("map")
            .collect::<Result<_, _>>()
            .expect("collect");
        let actual: Vec<String> = bindings::for_object(&data, "cal-u", href)
            .expect("for_object")
            .into_iter()
            .map(|(_, b)| b.id)
            .collect();
        assert_eq!(
            actual, expected,
            "for_object parity mismatch for href={href:?}"
        );

        let binding = Binding {
            id: "probe".into(),
            remote_calendar_id: "cal-u".into(),
            remote_event_id: format!("{href}::other"),
            remote_version: None,
            snapshot: None,
        };
        assert!(
            bindings::stored_object(&data, &binding)
                .expect("stored_object")
                .is_some(),
            "stored_object must find match for href={href:?}"
        );
    }
    // Boundary string `:;` does NOT falsely match `href`.
    let miss_binding = Binding {
        id: "miss".into(),
        remote_calendar_id: "cal-u".into(),
        remote_event_id: "https://cal.example/ünicode/🎯:;adjacent".into(),
        remote_version: None,
        snapshot: None,
    };
    assert_eq!(
        bindings::stored_object(&data, &miss_binding)
            .expect("miss")
            .as_deref(),
        Some("ICAL-11")
    );

    // 4. inbox::attachments::referenced_by_live_note: own attachment_id alone is false,
    // malformed JSON never errors, deleted note excluded, live ref found.
    let tx = nested_tx::begin(&data).expect("tx");
    tx.execute_batch(
        "INSERT INTO notes (id, title, attachment_id, attachment_references, deleted_at) VALUES
           ('att-own-only', 'Own', 'id-own', NULL, NULL),
           ('att-bad-json', 'Bad', NULL, '{broken', NULL),
           ('att-del', 'Del', NULL, '[\"id-del\"]', 1),
           ('att-live', 'Live', NULL, '[\"id-live-1\",\"id-live-2\"]', NULL);",
    )
    .expect("seed att");
    tx.commit().expect("commit");
    assert!(!inbox_attachments::referenced_by_live_note(&data, "id-own").expect("own"));
    assert!(!inbox_attachments::referenced_by_live_note(&data, "id-del").expect("del"));
    assert!(inbox_attachments::referenced_by_live_note(&data, "id-live-2").expect("live"));
}

struct PassThrough;
impl CrdtCipher for PassThrough {
    fn open(&self, update: &PackedUpdate<'_>) -> Result<Vec<u8>, EnvelopeError> {
        Ok(update.packed.to_vec())
    }
}

#[tokio::test]
async fn journal_day_merge_tasks_linking_relinks_via_task_links_with_edge_cases() {
    let db = Db::open_in_memory().expect("open");
    db.call_blocking(|conn| {
        migrations::run(conn, DATA_MIGRATIONS)?;
        let tx = nested_tx::begin(conn).expect("tx");
        // Project + tasks: whitespace JSON, duplicate foreign id, mixed invalid JSON,
        // deleted task, unrelated task.
        tx.execute(
            "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at)
             VALUES ('project', 'p1', '{\"name\":\"P\",\"color\":\"#fff\",\"statuses\":[{\"id\":\"s1\",\"name\":\"Todo\",\"color\":\"#888\",\"position\":0,\"isDefault\":true}],\"clock\":{\"dev\":1}}', 'full', 1)",
            [],
        )
        .expect("proj si");
        tx.execute(
            "INSERT INTO projects (id, name, color) VALUES ('p1', 'P', '#fff')",
            [],
        )
        .expect("proj");
        for (id, linked, del) in [
            ("t-ws", r#"[ "f-day" , "other-note" ]"#, None),
            ("t-dup", r#"["f-day","f-day"]"#, None),
            ("t-mixed", r#"["f-day",123]"#, None),
            ("t-del", r#"["f-day"]"#, Some(10i64)),
            ("t-other", r#"["unrelated"]"#, None),
        ] {
            let payload = format!(
                r#"{{"title":"{id}","projectId":"p1","statusId":"s1","linkedNoteIds":{linked},"clock":{{"dev":1}},"fieldClocks":{{}}}}"#
            );
            tx.execute(
                "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at, deleted_at)
                 VALUES ('task', ?1, ?2, 'full', 1, ?3)",
                params![id, payload, del],
            )
            .expect("task si");
            tx.execute(
                "INSERT INTO tasks (id, title, project_id, linked_note_ids, deleted_at)
                 VALUES (?1, ?1, 'p1', ?2, ?3)",
                params![id, linked, del],
            )
            .expect("task");
        }
        // Owed foreign journal merge with markdown text so drain settles and relinks tasks.
        journal::open_day_in(&tx, "2026-06-09", "dev", 1)?;
        tx.execute(
            "INSERT INTO meta (key, value) VALUES ('journal.day_merge:f-day', ?1)",
            [json!({
                "foreignId": "f-day",
                "date": "2026-06-09",
                "clock": {"peer": 1},
                "deleted": false,
                "recordMarkdown": "hello from foreign day"
            })
            .to_string()],
        )
        .expect("owed");
        tx.commit().expect("commit");
        Ok(())
    })
    .expect("seed");

    let transport = FakeTransport::new(vec![
        http_fakes::probe_refused(),
        response(200, r#"{"snapshot":null}"#),
        response(200, r#"{"updates":[],"hasMore":false}"#),
    ]);
    let http = Arc::new(HttpClient::new(
        transport,
        "https://sync.example",
        ClientIdentity::new("ios", "1.2.3").expect("id"),
    ));
    let bodies = BodyPull::new(
        http,
        db.clone(),
        Declaration::subscribed(),
        Arc::new(PassThrough),
    );
    let report = journal_day_merge::drain(&db, &bodies, "dev")
        .await
        .expect("drain");
    assert_eq!(report.settled, vec!["f-day".to_owned()]);

    db.call_blocking(|conn| {
        let linked_of = |id: &str| -> String {
            conn.query_row(
                "SELECT linked_note_ids FROM tasks WHERE id = ?1",
                [id],
                |r| r.get(0),
            )
            .expect("read linked")
        };
        assert_eq!(linked_of("t-ws"), r#"["j2026-06-09","other-note"]"#);
        assert_eq!(linked_of("t-dup"), r#"["j2026-06-09"]"#);
        assert_eq!(linked_of("t-mixed"), r#"["f-day",123]"#);
        assert_eq!(linked_of("t-del"), r#"["f-day"]"#);
        assert_eq!(linked_of("t-other"), r#"["unrelated"]"#);
        Ok(())
    })
    .expect("verify relinked");
}

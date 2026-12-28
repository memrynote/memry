//! Regression tests for zero-migration `data.db` reader-pool routing and N+1
//! query fixes (recently_opened, wiki_target, tag_schema/tag_fields/#4092,
//! canvas::list_owned_by/delete_owned_in, reads::tasks_for_note, and
//! read_blocking API concurrency). Every check counts SQL statements,
//! fullscan steps, query plans, output parity, or lock-free completion under a
//! held writer transaction — never wall-clock time.

use std::cell::Cell;
use std::sync::{Arc, mpsc};
use std::time::Duration;

use memry_core::api::semantic::SemanticSearch;
use memry_core::api::vault::Vault;
use memry_core::crypto::sodium;
use memry_core::domain::{
    canvas, note_meta, notes, properties, reads, recently_opened, tag_fields, tag_schema,
    wiki_target,
};
use memry_core::seams::reachability::{Reachability, ReachabilityObserver, Reachable};
use memry_core::seams::secure_store::{SecureStore as _, SecureStoreKey};
use memry_core::storage::migrations::{DATA_MIGRATIONS, run};
use memry_core::storage::repositories::sync_items::{self, ApplyOutcome, InboundRecord};
use memry_core::storage::{Db, open_data};
use rusqlite::trace::{TraceEvent, TraceEventCodes};
use rusqlite::{Connection, StatementStatus, params};
use serde_json::{Value, json};
use yrs::{Doc, ReadTxn, StateVector, Transact, Xml, XmlElementPrelim, XmlFragment, XmlTextPrelim};

use crate::http_fakes::{FakeSecureStore, FakeTransport};

const NOW_MS: i64 = 1_796_000_000_000;
const DEVICE_ID: &str = "reg-device-1";

struct AlwaysWifi;
impl Reachability for AlwaysWifi {
    fn current(&self) -> Reachable {
        Reachable::Wifi
    }
    fn observe(&self, _observer: Arc<dyn ReachabilityObserver>) {}
}

thread_local! {
    static STMTS: Cell<usize> = const { Cell::new(0) };
    static FULLSCAN: Cell<i64> = const { Cell::new(0) };
}

fn on_profile(event: TraceEvent<'_>) {
    if let TraceEvent::Profile(stmt, _) = event {
        STMTS.with(|c| c.set(c.get() + 1));
        FULLSCAN
            .with(|c| c.set(c.get() + i64::from(stmt.get_status(StatementStatus::FullscanStep))));
    }
}

fn trace_sql<T>(conn: &Connection, work: impl FnOnce() -> T) -> (T, usize, i64) {
    conn.set_prepared_statement_cache_capacity(0);
    STMTS.with(|c| c.set(0));
    FULLSCAN.with(|c| c.set(0));
    conn.trace_v2(TraceEventCodes::SQLITE_TRACE_PROFILE, Some(on_profile));
    let out = work();
    conn.trace_v2(TraceEventCodes::empty(), None);
    conn.set_prepared_statement_cache_capacity(64);
    (out, STMTS.with(Cell::get), FULLSCAN.with(Cell::get))
}

fn explain(conn: &Connection, sql: &str) -> Vec<String> {
    let mut stmt = conn
        .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
        .expect("prepare EQP");
    stmt.query_map([], |row| row.get::<_, String>(3))
        .expect("query EQP")
        .collect::<Result<Vec<_>, _>>()
        .expect("collect EQP")
}

fn apply(conn: &Connection, item_type: &str, item_id: &str, payload: Value) {
    let rec = InboundRecord {
        item_type: item_type.to_owned(),
        item_id: item_id.to_owned(),
        payload_json: serde_json::to_string(&payload).expect("json"),
        server_cursor: None,
        signer_device_id: Some(DEVICE_ID.to_owned()),
        updated_at: NOW_MS,
        deleted_at: None,
    };
    assert_eq!(
        sync_items::apply_remote_in(conn, &rec, NOW_MS).expect("apply"),
        ApplyOutcome::Applied
    );
}

fn migrated_mem_db() -> Db {
    let db = Db::open_in_memory().expect("open");
    db.call_blocking(|conn| run(conn, DATA_MIGRATIONS).map(drop))
        .expect("migrate");
    db
}

fn make_store() -> Arc<FakeSecureStore> {
    let (_pub, secret) = sodium::sign_seed_keypair(&[11u8; 32]).expect("keypair");
    let store = FakeSecureStore::new();
    store
        .set(SecureStoreKey::DeviceSigningKey, secret.to_vec())
        .expect("set key");
    store
}

#[test]
fn recently_opened_batches_notes_and_canvases_without_parsing_scenes() {
    let db = migrated_mem_db();
    db.call_blocking(|conn| {
        for i in 0..10 {
            let nid = format!("note-{i}");
            conn.execute(
                "INSERT INTO notes (id, title, folder_path, file_type) VALUES (?1, ?2, 'work', 'markdown')",
                params![nid, format!("Note {i}")],
            )
            .expect("note");
            recently_opened::record(conn, "note", &nid, NOW_MS - 100 + i)?;
        }
        for i in 0..10 {
            let cid = format!("cnv-{i}");
            apply(
                conn,
                "canvas",
                &cid,
                json!({
                    "id": cid,
                    "vaultId": "v1",
                    "title": format!("Board {i}"),
                    "folder": if i % 2 == 0 { json!("plans/q4") } else { Value::Null },
                    "icon": if i % 3 == 0 { json!("icon:shapes") } else { Value::Null },
                    "iconColor": if i % 3 == 0 { json!("teal") } else { Value::Null },
                    "scene": format!(r#"{{"type":"excalidraw","version":2,"source":"memry","elements":[{{"id":"{}"}}],"appState":{{}},"files":{{}}}}"#, "x".repeat(4096)),
                    "clock": { DEVICE_ID: 1 },
                    "deletedAt": null
                }),
            );
            recently_opened::record(conn, "canvas", &cid, NOW_MS + i)?;
        }
        // Tombstone one canvas to confirm deleted rows stay excluded.
        conn.execute(
            "UPDATE sync_items SET deleted_at = ?1 WHERE item_type = 'canvas' AND item_id = 'cnv-9'",
            [NOW_MS + 100],
        )
        .expect("tombstone");

        let (items, stmts, _) = trace_sql(conn, || recently_opened::list(conn, 20).expect("list"));
        assert_eq!(items.len(), 19, "deleted cnv-9 excluded");
        assert!(stmts <= 4, "expected <= 4 batched statements, got {stmts}");
        assert_eq!(items[0].item_id, "cnv-8");
        assert_eq!(items[0].path, "canvases/plans/q4/Board 8");
        assert_eq!(items[0].file_type, "canvas");
        assert_eq!(items[2].item_id, "cnv-6");
        assert_eq!(items[2].emoji.as_deref(), Some("icon:shapes"));
        assert_eq!(items[2].icon_color.as_deref(), Some("teal"));
        Ok(())
    })
    .expect("recently_opened");
}

#[test]
fn wiki_target_single_resolution_uses_indexed_keys_and_matches_full_load() {
    let db = migrated_mem_db();
    db.call_blocking(|conn| {
        for i in 0..250 {
            let nid = format!("n-{i:03}");
            conn.execute(
                "INSERT INTO notes (id, title, folder_path, file_type, aliases) VALUES (?1, ?2, ?3, 'markdown', ?4)",
                params![
                    nid,
                    format!("Note {i}"),
                    format!("folder-{}", i % 5),
                    format!(r#"["Alias {i}"]"#)
                ],
            )
            .expect("note");
        }
        for d in 1..=28 {
            let date = format!("2026-11-{d:02}");
            conn.execute(
                "INSERT INTO journal_entries (id, date) VALUES (?1, ?2)",
                params![format!("j{date}"), date],
            )
            .expect("journal");
        }
        wiki_target::settle_name_keys(conn)?;

        let full = wiki_target::WikiNames::load(conn)?;
        for target in [
            "Note 123",
            "Note 123#Section",
            "Alias 123",
            "folder-3/Note 123",
            "2026-11-15",
            "j2026-11-15",
            "j2026-12-31",
            "Does Not Exist",
        ] {
            let expected_note = full
                .resolve_target(target)
                .filter(|(m, _)| m.journal_date.is_none())
                .map(|(m, h)| note_meta::NoteLinkTarget {
                    id: m.id,
                    heading: h,
                });
            let expected_kind = note_meta::wiki_target_kind(&full, target)?;
            assert_eq!(
                note_meta::resolve_wiki_target(conn, target)?,
                expected_note,
                "resolve_wiki_target mismatch for {target:?}"
            );
            assert_eq!(
                note_meta::resolve_wiki_target_kind(conn, target)?,
                expected_kind,
                "resolve_wiki_target_kind mismatch for {target:?}"
            );
            assert_eq!(
                wiki_target::resolve(conn, target)?,
                full.resolve(target),
                "wiki_target::resolve mismatch for {target:?}"
            );
        }

        let (found, _, fullscan) = trace_sql(conn, || {
            note_meta::resolve_wiki_target(conn, "Note 123").expect("resolve")
        });
        assert_eq!(found.expect("match").id, "n-123");
        assert!(
            fullscan <= 10,
            "expected indexed wiki lookup, got {fullscan} fullscan steps"
        );
        let (missing, stmts_miss, fullscan_miss) = trace_sql(conn, || {
            note_meta::resolve_wiki_target(conn, "No Such Target").expect("missing")
        });
        assert!(missing.is_none());
        assert_eq!(fullscan_miss, 0, "missing target should scan zero rows");
        assert!(
            stmts_miss <= 4,
            "missing target should short-circuit before loading rows, got {stmts_miss} stmts"
        );
        Ok(())
    })
    .expect("wiki_target");

    // In-memory `read_blocking` enforces `PRAGMA query_only = ON`: verify
    // `WikiNames::load_for` uses `begin_read` and never fails with readonly.
    let resolved = db
        .read_blocking(|conn| note_meta::resolve_wiki_target(conn, "Note 123"))
        .expect("read_blocking wiki resolve");
    assert_eq!(resolved.expect("match").id, "n-123");
}

#[test]
fn tag_schema_and_tag_fields_avoid_n_plus_1_and_match_full_resolve() {
    let db = migrated_mem_db();
    db.call_blocking(|conn| {
        conn.execute_batch(
            "INSERT INTO property_definitions (name, type, options, color) VALUES
               ('Role', 'select', '[\"eng\",\"pm\"]', 'teal'),
               ('Team', 'text', NULL, 'blue'),
               ('Level', 'number', NULL, 'rose');",
        )
        .expect("props");

        for i in 0..120 {
            let name = format!("tag-{i}");
            let schema = if i < 40 {
                let extends = if i > 0 && i % 4 != 0 {
                    Value::String(format!("tag-{}", i - 1))
                } else {
                    Value::Null
                };
                json!({
                    "t": 1,
                    "extends": extends,
                    "fields": [{ "name": match i % 3 { 0 => "Role", 1 => "Team", _ => "Level" } }],
                    "template": if i % 4 == 0 { json!({ "id": format!("tpl-{i}"), "autofill": true }) } else { Value::Null }
                })
            } else {
                Value::Null
            };
            apply(
                conn,
                "tag_definition",
                &name,
                json!({
                    "name": name,
                    "color": "teal",
                    "schema": schema,
                    "clock": { DEVICE_ID: 1 },
                    "createdAt": "2026-01-01T00:00:00.000Z"
                }),
            );
        }
        // Cycle + Unicode case-folded duplicate survivor + unreadable schema.
        apply(
            conn,
            "tag_definition",
            "cyc-a",
            json!({ "name": "cyc-a", "color": "blue", "schema": { "t": 1, "extends": "cyc-b", "fields": [{"name": "Role"}] }, "clock": { DEVICE_ID: 1 } }),
        );
        apply(
            conn,
            "tag_definition",
            "cyc-b",
            json!({ "name": "cyc-b", "color": "blue", "schema": { "t": 1, "extends": "cyc-a", "fields": [{"name": "Team"}] }, "clock": { DEVICE_ID: 1 } }),
        );
        apply(
            conn,
            "tag_definition",
            "Ünal",
            json!({ "name": "Ünal", "color": "rose", "schema": { "t": 2, "fields": [{"name": "Level"}] }, "clock": { DEVICE_ID: 1 }, "createdAt": "2026-01-02T00:00:00.000Z" }),
        );
        apply(
            conn,
            "tag_definition",
            "ünal",
            json!({ "name": "ünal", "color": "amber", "schema": { "t": 1, "fields": [{"name": "Role"}] }, "clock": { DEVICE_ID: 1 }, "createdAt": "2026-01-01T00:00:00.000Z" }),
        );
        apply(
            conn,
            "tag_definition",
            "future",
            json!({ "name": "future", "color": "stone", "schema": { "t": "v2", "fields": "bad" }, "clock": { DEVICE_ID: 1 } }),
        );
        apply(
            conn,
            "tag_definition",
            " Padded",
            json!({ "name": " Padded", "color": "mint", "schema": { "t": 1, "fields": [{"name": "Team"}] }, "clock": { DEVICE_ID: 1 } }),
        );
        apply(
            conn,
            "tag_definition",
            "İş",
            json!({ "name": "İş", "color": "sky", "schema": { "t": 1, "fields": [{"name": "Role"}] }, "clock": { DEVICE_ID: 1 } }),
        );
        apply(
            conn,
            "note",
            "n1",
            json!({
                "title": "Engineer",
                "tags": ["tag-3", "cyc-a", "ünal", "future"],
                "aliases": ["Eng"],
                "properties": { "Role": "eng", "Level": 5 },
                "emoji": "🚀",
                "iconColor": "teal",
                "clock": { DEVICE_ID: 1 },
                "createdAt": "2026-01-01T00:00:00.000Z",
                "modifiedAt": "2026-01-01T00:00:00.000Z"
            }),
        );

        let (all_defs, defs_stmts, _) =
            trace_sql(conn, || tag_schema::definitions(conn).expect("defs"));
        assert_eq!(defs_stmts, 1, "tag_schema::definitions must run 1 query");
        assert_eq!(all_defs["ünal"].name, "Ünal", "higher schema rank survives");

        let full_resolved = tag_schema::resolve(&all_defs, &|_| None);
        let subset = tag_schema::resolved_for(
            conn,
            ["tag-3", "cyc-a", "ünal", "future", "padded", "iş"],
            &|_| None,
        )?;
        for key in [
            "tag-3", "tag-2", "tag-1", "tag-0", "cyc-a", "cyc-b", "ünal", "future", "padded", "iş",
        ] {
            assert_eq!(
                subset.get(key),
                full_resolved.get(key),
                "resolved_for diverged from full resolve on {key}"
            );
        }

        let prop_defs = properties::definitions(conn)?;
        let vals = properties::values(conn, "note", "n1")?;
        let (_, empty_stmts, _) = trace_sql(conn, || {
            tag_fields::groups(conn, &[], &vals, &prop_defs).expect("empty groups")
        });
        assert_eq!(empty_stmts, 0, "empty tags must execute 0 queries");

        let (groups, grp_stmts, _) = trace_sql(conn, || {
            tag_fields::groups(
                conn,
                &["tag-3".to_owned(), "ünal".to_owned()],
                &vals,
                &prop_defs,
            )
            .expect("groups")
        });
        assert!(!groups.is_empty());
        assert!(
            grp_stmts <= 6,
            "expected <= 6 queries for depth-3 tag chain, got {grp_stmts}"
        );

        let (tpl, tpl_stmts, _) = trace_sql(conn, || {
            tag_fields::tag_template(conn, &["tag-3".to_owned()]).expect("template")
        });
        assert_eq!(tpl.expect("inherited template").id, "tpl-0");
        assert!(tpl_stmts <= 6, "expected <= 6 queries, got {tpl_stmts}");

        let (wf, wf_stmts, _) =
            trace_sql(conn, || tag_fields::with_fields(conn).expect("with_fields"));
        assert!(wf.contains("tag-3") && wf.contains("ünal") && !wf.contains("future"));
        assert_eq!(wf_stmts, 1, "with_fields must run 1 query");

        let (meta, meta_stmts, _) =
            trace_sql(conn, || note_meta::metadata(conn, "n1").expect("meta"));
        let meta = meta.expect("live note");
        assert_eq!(meta.aliases, ["Eng"]);
        assert_eq!(meta.icon.as_deref(), Some("🚀"));
        assert_eq!(meta.icon_color.as_deref(), Some("teal"));
        assert!(
            meta_stmts <= 10,
            "note_meta::metadata must avoid N+1 & 3x payload parse, got {meta_stmts} stmts"
        );
        Ok(())
    })
    .expect("tag_fields");
}

#[test]
fn canvas_owned_reads_and_deletes_use_projection_without_scanning_sync_items() {
    let db = migrated_mem_db();
    db.call_blocking(|conn| {
        notes::create(
            conn,
            &notes::NewNote {
                id: "n-owned",
                title: "Owned",
                folder_path: None,
                content: "",
                tags: &[],
                properties: None,
                emoji: None,
            },
            DEVICE_ID,
            NOW_MS,
        )?
        .acknowledge();

        for i in 0..20 {
            let cid = format!("c-{i:02}");
            let owner = if i < 2 {
                Value::String("n-owned".to_owned())
            } else {
                Value::Null
            };
            apply(
                conn,
                "canvas",
                &cid,
                json!({
                    "id": cid,
                    "vaultId": "v1",
                    "title": format!("Canvas {i}"),
                    "ownerNoteId": owner,
                    "scene": canvas::EMPTY_SCENE,
                    "clock": { DEVICE_ID: 1 },
                    "deletedAt": null
                }),
            );
        }

        let (owned, stmts_hit, _) = trace_sql(conn, || {
            canvas::list_owned_by(conn, "n-owned").expect("list")
        });
        assert_eq!(owned.len(), 2);
        assert_eq!(stmts_hit, 1, "list_owned_by must execute 1 query, not N+1");

        let (none, stmts_miss, _) = trace_sql(conn, || {
            canvas::list_owned_by(conn, "n-empty").expect("list empty")
        });
        assert!(none.is_empty());
        assert_eq!(stmts_miss, 1);

        // Deleting a note tombstones its owned canvases cleanly.
        notes::delete(conn, "n-owned", DEVICE_ID, NOW_MS + 1)?.acknowledge();
        assert!(canvas::list_owned_by(conn, "n-owned")?.is_empty());
        assert!(canvas::get(conn, "c-05")?.is_some());
        Ok(())
    })
    .expect("canvas owned");
}

#[test]
fn tasks_for_note_uses_source_note_and_task_links_indexes() {
    let db = migrated_mem_db();
    db.call_blocking(|conn| {
        for i in 0..400 {
            let tid = format!("t-{i:03}");
            let (source, linked, completed, archived) = match i {
                1 => (Some("n-target"), json!([]), None, None),
                2 => (None, json!(["n-target"]), None, None),
                // Both source and linked: must appear once with from_this_note=true.
                3 => (Some("n-target"), json!(["n-target"]), Some("2026-11-29"), None),
                // Archived: excluded.
                4 => (Some("n-target"), json!([]), None, Some("2026-11-29")),
                _ => (None, json!(["n-other"]), None, None),
            };
            apply(
                conn,
                "task",
                &tid,
                json!({
                    "title": format!("Task {i}"),
                    "projectId": "inbox",
                    "position": i,
                    "dueDate": if i == 2 { json!("2026-11-20") } else { Value::Null },
                    "sourceNoteId": source,
                    "linkedNoteIds": linked,
                    "completedAt": completed,
                    "archivedAt": archived,
                    "clock": { DEVICE_ID: 1 },
                    "fieldClocks": { "title": { DEVICE_ID: 1 } }
                }),
            );
        }

        let plan = explain(
            conn,
            "SELECT t.id, t.title, t.completed_at, t.due_date, t.source_note_id FROM tasks t \
             WHERE t.id IN ( \
               SELECT id FROM tasks \
                WHERE source_note_id = 'n-target' AND deleted_at IS NULL AND archived_at IS NULL \
               UNION \
               SELECT task_id FROM task_links WHERE target_type = 'note' AND target_id = 'n-target' \
             ) AND t.deleted_at IS NULL AND t.archived_at IS NULL \
             ORDER BY COALESCE(t.due_date, '9999'), t.position, t.id",
        );
        assert!(
            plan.iter().any(|p| p.contains("tasks_source_note")),
            "expected tasks_source_note index in plan: {plan:?}"
        );
        assert!(
            plan.iter().any(|p| p.contains("idx_task_links_target")),
            "expected idx_task_links_target index in plan: {plan:?}"
        );
        assert!(
            !plan.iter().any(|p| p.contains("SCAN tasks")),
            "unexpected full scan of tasks in plan: {plan:?}"
        );

        let (found, stmts, fullscan) = trace_sql(conn, || {
            reads::tasks_for_note(conn, "n-target").expect("tasks_for_note")
        });
        assert_eq!(stmts, 1);
        assert_eq!(fullscan, 0, "expected 0 fullscan steps, got {fullscan}");
        let summary: Vec<(&str, bool, bool)> = found
            .iter()
            .map(|t| (t.id.as_str(), t.from_this_note, t.is_done))
            .collect();
        assert_eq!(
            summary,
            [
                ("t-002", false, false),
                ("t-001", true, false),
                ("t-003", true, true),
            ]
        );
        Ok(())
    })
    .expect("tasks_for_note");
}

#[test]
fn newly_routed_read_apis_complete_while_writer_holds_transaction() {
    let dir = tempfile::Builder::new()
        .prefix("memry-reader-pool-apis-")
        .tempdir()
        .expect("dir");
    let vault = Arc::new(
        Vault::open("v1".to_owned(), dir.path().display().to_string()).expect("open vault"),
    );
    let store = make_store();
    let db = vault.db_handle();

    let yjs_blob = {
        let doc = Doc::new();
        let frag = doc.get_or_insert_xml_fragment("prosemirror");
        let mut txn = doc.transact_mut();
        let group = frag.push_back(&mut txn, XmlElementPrelim::empty("blockGroup"));
        let container = group.push_back(&mut txn, XmlElementPrelim::empty("blockContainer"));
        container.insert_attribute(&mut txn, "id", "blk-1");
        let p = container.push_back(&mut txn, XmlElementPrelim::empty("paragraph"));
        p.push_back(&mut txn, XmlTextPrelim::new("Journal line"));
        txn.encode_state_as_update_v1(&StateVector::default())
    };

    db.call_blocking(|conn| {
        apply(
            conn,
            "note",
            "n1",
            json!({
                "title": "Doc",
                "properties": { "fullWidth": true },
                "clock": { DEVICE_ID: 1 }
            }),
        );
        apply(
            conn,
            "canvas",
            "c1",
            json!({
                "id": "c1",
                "vaultId": "v1",
                "title": "Board",
                "ownerNoteId": "n1",
                "scene": canvas::EMPTY_SCENE,
                "clock": { DEVICE_ID: 1 }
            }),
        );
        apply(
            conn,
            "journal",
            "j2026-11-30",
            json!({ "date": "2026-11-30", "clock": { DEVICE_ID: 1 } }),
        );
        conn.execute(
            "INSERT INTO yjs_updates (doc_id, seq, update_blob, created_at) VALUES ('j2026-11-30', 1, ?1, ?2)",
            params![yjs_blob, NOW_MS],
        )
        .expect("yjs");
        conn.execute(
            "INSERT INTO note_opens (item_type, item_id, title, opened_at) VALUES ('note', 'n1', 'Doc', ?1)",
            [NOW_MS],
        )
        .expect("open");
        conn.execute(
            "INSERT INTO search_recents (item_type, item_id, title, query, visited_at) VALUES ('note', 'n1', 'Doc', 'doc', ?1)",
            [NOW_MS],
        )
        .expect("recent");
        conn.execute(
            "INSERT INTO note_positions (path, folder_path, position) VALUES ('Doc.md', '', 0)",
            [],
        )
        .expect("pos");
        apply(
            conn,
            "sticky_draft",
            "s1",
            json!({
                "id": "s1",
                "content": "hello",
                "kind": "note",
                "clock": { DEVICE_ID: 1 },
                "createdAt": "2026-11-30T00:00:00.000Z",
                "modifiedAt": "2026-11-30T00:00:00.000Z"
            }),
        );
        Ok(())
    })
    .expect("seed");

    let notes_api = vault.notes();
    let canvases_api = vault.canvases(store.clone()).expect("canvases");
    let journal_api = vault.journal(store.clone()).expect("journal");
    let opens_api = vault.note_opens();
    let recents_api = vault.search_recents(10);
    let positions_api = vault.note_positions();
    let sticky_api = vault.sticky_store(store).expect("sticky");
    let models_dir = tempfile::Builder::new()
        .prefix("sem-reg-")
        .tempdir()
        .expect("models");
    let semantic_api = SemanticSearch::new(
        models_dir.path().display().to_string(),
        FakeTransport::new(Vec::new()),
        Arc::new(AlwaysWifi),
    );

    let (started_tx, started_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel();
    let writer_db = db.clone();
    let writer = std::thread::spawn(move || {
        writer_db
            .call_blocking(|conn| {
                conn.execute_batch("BEGIN IMMEDIATE").expect("begin");
                started_tx.send(()).expect("signal");
                release_rx.recv().expect("release");
                conn.execute_batch("ROLLBACK").expect("rollback");
                Ok(())
            })
            .expect("writer");
    });
    started_rx.recv().expect("writer holds transaction");

    let (done_tx, done_rx) = mpsc::channel();
    let finished = std::thread::scope(|scope| {
        scope.spawn(|| {
            assert_eq!(notes_api.full_width("n1".into()).expect("fw"), Some(true));
            assert!(notes_api.file("n1".into()).expect("file").is_none());
            let _ = notes_api
                .attachment_for_block("n1".into(), "attachments/n1/pic.png".into())
                .expect("att");
            assert_eq!(canvases_api.list("n1".into()).expect("canvases").len(), 1);
            let _ = journal_api
                .same_day_entries("2026-11-30".into(), "2026-11-30".into())
                .expect("same day");
            assert!(
                journal_api
                    .block_snapshot("2026-11-30".into(), "blk-1".into())
                    .expect("snap")
                    .is_some()
            );
            assert_eq!(opens_api.list().expect("opens").len(), 1);
            assert_eq!(recents_api.list().expect("recents").len(), 1);
            assert_eq!(positions_api.all().expect("all pos").len(), 1);
            assert_eq!(positions_api.in_folder("").expect("folder pos").len(), 1);
            assert_eq!(sticky_api.list().expect("sticky").len(), 1);
            assert_eq!(semantic_api.status(vault.clone()).total_notes, 2);
            let _ = done_tx.send(());
        });
        let ok = done_rx.recv_timeout(Duration::from_secs(30)).is_ok();
        release_tx.send(()).expect("release");
        ok
    });
    writer.join().expect("join writer");
    assert!(
        finished,
        "one or more read-only APIs blocked on the held writer transaction"
    );

    // Pooled reader open/close sanity: reopening another vault after dropping
    // the first releases pooled reader attachment_body_names entries cleanly.
    let dir2 = tempfile::Builder::new()
        .prefix("memry-reader-pool-close-")
        .tempdir()
        .expect("dir2");
    let db2 = open_data(&dir2.path().join("data.db")).expect("open db2");
    let count: i64 = db2
        .read_blocking(|conn| {
            conn.query_row("SELECT COUNT(*) FROM notes", [], |r| r.get(0))
                .map_err(|e| memry_core::api::errors::StorageError::Failed {
                    what: e.to_string(),
                })
        })
        .expect("read db2");
    assert_eq!(count, 0);
}

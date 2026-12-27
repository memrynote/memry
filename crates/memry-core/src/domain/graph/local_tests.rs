//! Equivalence, fallback, empty-slice short-circuit, and query-hygiene tests for [`local_graph`].

use std::cell::{Cell, RefCell};
use std::collections::{HashMap, HashSet, VecDeque};

use rusqlite::trace::{TraceEvent, TraceEventCodes};
use rusqlite::{Connection, StatementStatus, params};
use serde_json::Value;

use super::{GraphData, graph_data, local_graph};
use crate::storage::test_support::temp_dir;
use crate::storage::{nested_tx, open_data, open_index};

thread_local! {
    static TRACED_STMTS: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
    static TRACED_VM_STEPS: Cell<usize> = const { Cell::new(0) };
}

fn record_stmt(event: TraceEvent<'_>) {
    if let TraceEvent::Stmt(_, sql) = event {
        TRACED_STMTS.with(|buf| buf.borrow_mut().push(sql.to_owned()));
    }
}

fn record_vm_steps(event: TraceEvent<'_>) {
    if let TraceEvent::Profile(statement, _) = event {
        let steps = usize::try_from(statement.get_status(StatementStatus::VmStep)).unwrap_or(0);
        TRACED_VM_STEPS.with(|total| total.set(total.get() + steps));
    }
}

fn trace_stmts<T>(
    data: &Connection,
    index: &Connection,
    f: impl FnOnce() -> T,
) -> (T, Vec<String>) {
    TRACED_STMTS.with(|buf| buf.borrow_mut().clear());
    data.trace_v2(TraceEventCodes::SQLITE_TRACE_STMT, Some(record_stmt));
    index.trace_v2(TraceEventCodes::SQLITE_TRACE_STMT, Some(record_stmt));
    let out = f();
    data.trace_v2(TraceEventCodes::empty(), None);
    index.trace_v2(TraceEventCodes::empty(), None);
    let stmts = TRACED_STMTS.with(|buf| std::mem::take(&mut *buf.borrow_mut()));
    (out, stmts)
}

fn normalize(graph: &GraphData) -> Value {
    let mut value = serde_json::to_value(graph).expect("graph json");
    let by_id = |a: &Value, b: &Value| a["id"].as_str().cmp(&b["id"].as_str());
    let nodes = value["nodes"].as_array_mut().expect("nodes");
    for node in nodes.iter_mut() {
        node["tags"]
            .as_array_mut()
            .expect("tags")
            .sort_by(|a, b| a.as_str().cmp(&b.as_str()));
    }
    nodes.sort_by(by_id);
    value["edges"].as_array_mut().expect("edges").sort_by(by_id);
    value
}

fn reference_local(graph: &GraphData, id: &str, depth: u32) -> Value {
    let mut adjacency: HashMap<&str, HashSet<&str>> = HashMap::new();
    for edge in &graph.edges {
        adjacency
            .entry(&edge.source)
            .or_default()
            .insert(&edge.target);
        adjacency
            .entry(&edge.target)
            .or_default()
            .insert(&edge.source);
    }
    let mut visited = HashSet::from([id]);
    let mut queue = VecDeque::from([(id, 0)]);
    while let Some((at, level)) = queue.pop_front() {
        if level >= depth {
            continue;
        }
        for &next in adjacency.get(at).into_iter().flatten() {
            if visited.insert(next) {
                queue.push_back((next, level + 1));
            }
        }
    }
    normalize(&GraphData {
        nodes: graph
            .nodes
            .iter()
            .filter(|n| visited.contains(n.id.as_str()))
            .cloned()
            .collect(),
        edges: graph
            .edges
            .iter()
            .filter(|e| visited.contains(e.source.as_str()) && visited.contains(e.target.as_str()))
            .cloned()
            .collect(),
    })
}

fn seed_rich_hub_vault(data: &Connection, index: &Connection, note_count: usize) {
    let dtx = nested_tx::begin(data).expect("begin data");
    let itx = nested_tx::begin(index).expect("begin index");
    for i in 0..note_count {
        let id = format!("n{i}");
        let title = if i == 7 {
            String::new()
        } else {
            format!("Note {i}")
        };
        let emoji = (i % 15 == 0).then_some("📌");
        dtx.execute(
            "INSERT INTO notes (id, title, emoji, file_type) VALUES (?1, ?2, ?3, 'markdown')",
            params![id, title, emoji],
        )
        .expect("note");
        if i % 11 == 0 {
            dtx.execute(
                "INSERT INTO item_icon_colors (item_type, item_id, icon_color) VALUES ('note', ?1, 'blue')",
                params![id],
            )
            .expect("icon color");
        }
        if i % 3 == 0 {
            dtx.execute(
                "INSERT OR IGNORE INTO note_tags (note_id, tag, position) VALUES (?1, ?2, 0)",
                params![id, format!("tag-{}", i % 10)],
            )
            .expect("tag");
        }
        itx.execute(
            "INSERT INTO note_stats (note_id, word_count, character_count, snippet, task_ids, \
             header_tags, indexed_at) VALUES (?1, ?2, 200, '', '[]', '[]', 0)",
            params![id, (i % 500 + 1) as i64],
        )
        .expect("stats");
    }

    // Deleted note and non-markdown attachment referenced by links to test liveness filtering.
    dtx.execute(
        "INSERT INTO notes (id, title, file_type, deleted_at) VALUES ('n-dead', 'Dead', 'markdown', 1)",
        [],
    )
    .expect("dead note");
    dtx.execute(
        "INSERT INTO notes (id, title, file_type, mime_type) VALUES ('pdf-1', 'Doc', 'pdf', 'application/pdf')",
        [],
    )
    .expect("pdf");
    dtx.execute(
        "INSERT INTO journal_entries (id, date) VALUES ('j1', '2026-05-10')",
        [],
    )
    .expect("journal");
    itx.execute(
        "INSERT INTO note_stats (note_id, word_count, character_count, snippet, task_ids, \
         header_tags, indexed_at) VALUES ('j1', 25, 120, '', '[]', '[]', 0)",
        [],
    )
    .expect("j1 stats");
    dtx.execute(
        "INSERT INTO notes (id, title, file_type) VALUES ('n-orphan', 'Lonely', 'markdown')",
        [],
    )
    .expect("orphan");

    // Hub n0 links to many notes so depth >= 2 crosses the whole-vault fallback threshold.
    for i in 1..note_count {
        if i % 2 == 0 {
            itx.execute(
                "INSERT OR IGNORE INTO note_links (source_id, target_id, target_title) VALUES ('n0', ?1, ?2)",
                params![format!("n{i}"), format!("Note {i}")],
            )
            .expect("hub link");
        }
        let next = (i + 1) % note_count;
        let stride = (i * 7 + 3) % note_count;
        for target in [next, stride] {
            itx.execute(
                "INSERT OR IGNORE INTO note_links (source_id, target_id, target_title) VALUES (?1, ?2, ?3)",
                params![format!("n{i}"), format!("n{target}"), format!("Note {target}")],
            )
            .expect("ring link");
        }
        if i % 25 == 0 {
            itx.execute(
                "INSERT OR IGNORE INTO note_links (source_id, target_id, target_title) VALUES (?1, NULL, ?2)",
                params![format!("n{i}"), format!("Ghost {}", i % 15)],
            )
            .expect("ghost link");
        }
        if i % 30 == 1 {
            itx.execute(
                "INSERT OR IGNORE INTO property_refs (source_id, name, target_type, target_id) VALUES (?1, 'related', 'note', ?2)",
                params![format!("n{i}"), format!("n{}", (i * 13) % note_count)],
            )
            .expect("relation");
        }
        if i % 40 == 2 {
            itx.execute(
                "INSERT OR IGNORE INTO portal_refs (host_note_id, ordinal, source_note_id, kind) VALUES (?1, 0, ?2, 'note')",
                params![format!("n{i}"), format!("n{}", (i * 17) % note_count)],
            )
            .expect("portal");
        }
    }
    // Links to dead/non-markdown nodes and a journal cycle.
    for (src, title, dst) in [
        ("n0", "Dead", Some("n-dead")),
        ("n0", "Doc", Some("pdf-1")),
        ("n1", "Dead", Some("n-dead")),
        ("j1", "Note 0", Some("n0")),
        ("n0", "2026-05-10", Some("j1")),
    ] {
        itx.execute(
            "INSERT OR IGNORE INTO note_links (source_id, target_id, target_title) VALUES (?1, ?2, ?3)",
            params![src, dst, title],
        )
        .expect("edge link");
    }

    // Projects (live + archived) and tasks.
    dtx.execute(
        "INSERT INTO projects (id, name, color) VALUES ('p-live', 'Live', '#6b7280')",
        [],
    )
    .expect("p-live");
    dtx.execute(
        "INSERT INTO projects (id, name, color, archived_at) VALUES ('p-arch', 'Archived', '#6b7280', '2026-05-01T00:00:00Z')",
        [],
    )
    .expect("p-arch");
    for t in 0..40 {
        let project = if t % 5 == 0 { "p-arch" } else { "p-live" };
        let linked = serde_json::to_string(&[format!("n{}", t * 3 % note_count)]).expect("json");
        dtx.execute(
            "INSERT INTO tasks (id, title, project_id, linked_note_ids) VALUES (?1, ?2, ?3, ?4)",
            params![format!("t{t}"), format!("Task {t}"), project, linked],
        )
        .expect("task");
    }

    // Live and deleted canvases.
    dtx.execute(
        "INSERT INTO canvases (id, vault_id, title) VALUES ('c-live', 'v1', 'Board')",
        [],
    )
    .expect("c-live");
    dtx.execute(
        "INSERT INTO canvases (id, vault_id, title, deleted_at) VALUES ('c-dead', 'v1', 'Old', 1)",
        [],
    )
    .expect("c-dead");
    for a in 0..20 {
        itx.execute(
            "INSERT INTO canvas_entity_edges (canvas_id, arrow_id, source_type, source_id, target_type, target_id) \
             VALUES ('c-live', ?1, 'note', ?2, 'note', ?3)",
            params![
                format!("a{a}"),
                format!("n{}", a * 5 % note_count),
                format!("n{}", (a * 11 + 1) % note_count)
            ],
        )
        .expect("canvas edge");
    }
    itx.execute(
        "INSERT INTO canvas_entity_edges (canvas_id, arrow_id, source_type, source_id, target_type, target_id) \
         VALUES ('c-dead', 'ad1', 'note', 'n0', 'note', 'n-orphan')",
        [],
    )
    .expect("dead canvas edge");

    dtx.commit().expect("commit data");
    itx.commit().expect("commit index");
}

#[test]
fn local_graph_matches_whole_vault_bfs_below_and_above_fallback_threshold() {
    let dir = temp_dir("local-graph-fallback-equiv");
    let data = open_data(&dir.path().join("data.db")).expect("data.db");
    let index = open_index(&dir.path().join("index.db"))
        .expect("index.db")
        .db;
    data.call_blocking(|data| {
        index.call_blocking(|index| {
            // 1,600 notes: n0 connects to 800+ notes, so depth >= 1/2/3 exercises both
            // the incremental walk (small/d=0/orphan/leaf) and the whole-vault fallback.
            seed_rich_hub_vault(data, index, 1_600);
            let whole = graph_data(data, index).expect("whole graph");

            for id in [
                "n0",
                "n1",
                "n7",
                "j1",
                "n-orphan",
                "ghost:Ghost 0",
                "t0",
                "t1",
                "p-live",
                "p-arch",
                "n-dead",
                "pdf-1",
                "missing",
            ] {
                for depth in 0..=3 {
                    let actual = local_graph(data, index, id, depth).expect("local graph");
                    assert_eq!(
                        normalize(&actual),
                        reference_local(&whole, id, depth),
                        "mismatch for id={id} depth={depth}"
                    );
                }
            }
            Ok(())
        })
    })
    .expect("connections");
}

#[test]
fn empty_vault_and_nonexistent_roots_return_empty_with_minimal_sql() {
    let dir = temp_dir("local-graph-empty-vault");
    let data = open_data(&dir.path().join("data.db")).expect("data.db");
    let index = open_index(&dir.path().join("index.db"))
        .expect("index.db")
        .db;
    data.call_blocking(|data| {
        index.call_blocking(|index| {
            let ((res_d0, res_d2), executed) = trace_stmts(data, index, || {
                (
                    local_graph(data, index, "missing", 0).expect("d0"),
                    local_graph(data, index, "missing", 2).expect("d2"),
                )
            });

            assert_eq!(res_d0, GraphData::default());
            assert_eq!(res_d2, GraphData::default());

            assert!(
                !executed.iter().any(|s| s.contains("note_links")),
                "missing root must not query note_links: {executed:?}"
            );
            assert!(
                !executed.iter().any(|s| s.contains("note_stats")),
                "missing root must not query note_stats: {executed:?}"
            );
            assert!(
                !executed.iter().any(|s| s.contains("note_tags")),
                "missing root must not query note_tags: {executed:?}"
            );
            assert!(
                !executed.iter().any(|s| s.contains("canvas_entity_edges")),
                "missing root must not query canvas_entity_edges: {executed:?}"
            );
            Ok(())
        })
    })
    .expect("connections");
}

#[test]
fn outer_ring_skips_metadata_queries_and_empty_slices_short_circuit() {
    let dir = temp_dir("local-graph-short-circuit");
    let data = open_data(&dir.path().join("data.db")).expect("data.db");
    let index = open_index(&dir.path().join("index.db"))
        .expect("index.db")
        .db;
    data.call_blocking(|data| {
        index.call_blocking(|index| {
            let dtx = nested_tx::begin(data).expect("begin data");
            let itx = nested_tx::begin(index).expect("begin index");
            // Chain: a -> b -> c -> d. Local graph(a, depth=1) includes {a, b} and inspects
            // outer-ring neighbor c only for liveness (connectionCount on b), never for tags/stats.
            for id in ["a", "b", "c", "d"] {
                dtx.execute(
                    "INSERT INTO notes (id, title, file_type) VALUES (?1, ?2, 'markdown')",
                    params![id, format!("Note {id}")],
                )
                .expect("note");
                itx.execute(
                    "INSERT INTO note_stats (note_id, word_count, character_count, snippet, \
                     task_ids, header_tags, indexed_at) VALUES (?1, 10, 50, '', '[]', '[]', 0)",
                    params![id],
                )
                .expect("stats");
            }
            for (src, dst) in [("a", "b"), ("b", "c"), ("c", "d")] {
                itx.execute(
                    "INSERT INTO note_links (source_id, target_id, target_title) VALUES (?1, ?2, ?3)",
                    params![src, dst, format!("Note {dst}")],
                )
                .expect("link");
            }
            // Add unrelated ghost links to prove empty ghost slice does not scan them.
            for i in 0..200 {
                itx.execute(
                    "INSERT INTO note_links (source_id, target_id, target_title) VALUES ('d', NULL, ?1)",
                    params![format!("UnrelatedGhost {i}")],
                )
                .expect("ghost");
            }
            dtx.commit().expect("commit data");
            itx.commit().expect("commit index");

            let (local, stmts) =
                trace_stmts(data, index, || local_graph(data, index, "a", 1).expect("local"));

            let whole = graph_data(data, index).expect("whole");
            assert_eq!(normalize(&local), reference_local(&whole, "a", 1));
            let b = local.nodes.iter().find(|n| n.id == "b").expect("b");
            assert_eq!(b.connection_count, 2, "b keeps whole-vault degree via c");

            assert!(
                !stmts.iter().any(|s| s.contains("target_id IS NULL")),
                "empty ghost frontier must not query unresolved ghost links: {stmts:?}"
            );
            assert!(
                !stmts.iter().any(|s| s.contains("project_id IN")),
                "empty project frontier must not query tasks by project_id: {stmts:?}"
            );
            assert!(
                !stmts.iter().any(|s| s.contains("task_id IN")),
                "empty task frontier must not query task_links by task_id: {stmts:?}"
            );
            assert!(
                !stmts.iter().any(|s| s.contains("canvas_entity_edges")),
                "vault with 0 live canvases must not query canvas_entity_edges: {stmts:?}"
            );
            let stats_queries = stmts.iter().filter(|s| s.contains("note_stats")).count();
            let tag_queries = stmts.iter().filter(|s| s.contains("note_tags")).count();
            // Exactly 2 resolves: root ("a") and level 0 neighbor ("b"). Outer-ring neighbor "c"
            // uses liveness-only lookup and never touches note_stats or note_tags.
            assert_eq!(stats_queries, 2, "outer ring must not query note_stats");
            assert_eq!(tag_queries, 2, "outer ring must not query note_tags");
            Ok(())
        })
    })
    .expect("connections");
}

#[test]
fn local_graph_relations_seek_source_id_without_scanning_unrelated_property_refs() {
    const UNRELATED: usize = 2_000;
    let measure_steps = |extra_refs: usize| {
        let dir = temp_dir(&format!("local-graph-rel-steps-{extra_refs}"));
        let data = open_data(&dir.path().join("data.db")).expect("data.db");
        let index = open_index(&dir.path().join("index.db"))
            .expect("index.db")
            .db;
        data.call_blocking(|data| {
            index.call_blocking(|index| {
                let dtx = nested_tx::begin(data).expect("begin data");
                let itx = nested_tx::begin(index).expect("begin index");
                for id in ["a", "b"] {
                    dtx.execute(
                        "INSERT INTO notes (id, title, file_type) VALUES (?1, ?2, 'markdown')",
                        params![id, id],
                    )
                    .expect("note");
                }
                itx.execute(
                    "INSERT INTO property_refs (source_id, name, target_type, target_id) \
                     VALUES ('a', 'rel', 'note', 'b')",
                    [],
                )
                .expect("rel");
                for i in 0..extra_refs {
                    itx.execute(
                        "INSERT INTO property_refs (source_id, name, target_type, target_id) \
                         VALUES (?1, 'rel', 'note', ?2)",
                        params![format!("other-{i}"), format!("target-{i}")],
                    )
                    .expect("extra rel");
                }
                dtx.commit().expect("commit data");
                itx.commit().expect("commit index");

                TRACED_VM_STEPS.with(|total| total.set(0));
                index.trace_v2(TraceEventCodes::SQLITE_TRACE_PROFILE, Some(record_vm_steps));
                let g = local_graph(data, index, "a", 1).expect("local");
                index.trace_v2(TraceEventCodes::empty(), None);
                assert!(g.edges.iter().any(|e| e.id == "a-b-relation"));
                Ok(TRACED_VM_STEPS.with(Cell::get))
            })
        })
        .expect("connections")
    };

    let base = measure_steps(0);
    let with_many = measure_steps(UNRELATED);
    assert!(
        with_many < base + UNRELATED / 10,
        "property_refs source_id scan grew with unrelated rows: base={base}, with_{UNRELATED}={with_many}"
    );
}

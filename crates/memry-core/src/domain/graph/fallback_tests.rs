//! Post-`ANALYZE` query-plan and selective-hydration fallback tests for [`super::local_graph`].

use std::collections::{HashMap, HashSet, VecDeque};

use rusqlite::params;
use serde_json::Value;

use super::{GraphData, graph_data, local_graph};
use crate::storage::test_support::temp_dir;
use crate::storage::{nested_tx, open_data, open_index};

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

#[test]
fn live_ids_uses_primary_key_seeks_after_analyze() {
    let dir = temp_dir("local-graph-live-ids-plan");
    let data = open_data(&dir.path().join("data.db")).expect("data.db");
    data.call_blocking(|data| {
        let tx = nested_tx::begin(data).expect("begin");
        for i in 0..500 {
            tx.execute(
                "INSERT INTO notes (id, title, file_type) VALUES (?1, ?2, 'markdown')",
                params![format!("n{i}"), format!("Note {i}")],
            )
            .expect("note");
        }
        for i in 0..100 {
            tx.execute(
                "INSERT INTO journal_entries (id, date) VALUES (?1, ?2)",
                params![
                    format!("j{i}"),
                    format!(
                        "{:04}-{:02}-{:02}",
                        2020 + i / 300,
                        (i / 25) % 12 + 1,
                        i % 25 + 1
                    )
                ],
            )
            .expect("journal");
        }
        for i in 0..200 {
            tx.execute(
                "INSERT INTO tasks (id, title, project_id) VALUES (?1, ?2, 'p0')",
                params![format!("t{i}"), format!("Task {i}")],
            )
            .expect("task");
        }
        for i in 0..20 {
            tx.execute(
                "INSERT INTO projects (id, name, color) VALUES (?1, ?2, '#6b7280')",
                params![format!("p{i}"), format!("Proj {i}")],
            )
            .expect("project");
        }
        tx.commit().expect("commit");
        data.execute_batch("ANALYZE").expect("analyze");

        let plan_sql = format!("EXPLAIN QUERY PLAN {}", super::rows::LIVE_IDS_SQL);
        let mut stmt = data.prepare(&plan_sql).expect("prepare plan");
        let details: Vec<String> = stmt
            .query_map(["[\"n1\"]"], |row| row.get::<_, String>(3))
            .expect("plan")
            .collect::<Result<_, _>>()
            .expect("plan rows");

        for expected in [
            "SEARCH n USING INDEX sqlite_autoindex_notes_1 (id=?)",
            "SEARCH j USING INDEX sqlite_autoindex_journal_entries_1 (id=?)",
            "SEARCH t USING INDEX sqlite_autoindex_tasks_1 (id=?)",
            "SEARCH p USING INDEX sqlite_autoindex_projects_1 (id=?)",
        ] {
            assert!(
                details.iter().any(|d| d == expected),
                "missing post-ANALYZE PK seek `{expected}` in plan: {details:?}"
            );
        }
        for forbidden in ["SCAN n", "SCAN j", "SCAN t", "SCAN p"] {
            let prefix = format!("{forbidden} ");
            assert!(
                !details
                    .iter()
                    .any(|d| d == forbidden || d.starts_with(&prefix)),
                "unexpected post-ANALYZE table scan `{forbidden}` in plan: {details:?}"
            );
        }
        Ok(())
    })
    .expect("data");
}

#[test]
fn fallback_selective_hydration_matches_whole_vault_when_component_is_small_fraction() {
    let dir = temp_dir("local-graph-selective-hydration");
    let data = open_data(&dir.path().join("data.db")).expect("data.db");
    let index = open_index(&dir.path().join("index.db"))
        .expect("index.db")
        .db;
    data.call_blocking(|data| {
        index.call_blocking(|index| {
            let dtx = nested_tx::begin(data).expect("begin data");
            let itx = nested_tx::begin(index).expect("begin index");
            // 1,600 notes, 40 tasks, 10 projects; hub links to 650 notes + 6 tasks -> 2 projects
            // so depth=2 crosses MULTI_HOP_FALLBACK_NEIGHBOURS (600) while keeping want * 2 < total
            // on notes, tasks, and projects, exercising all three Among::Ids fallback branches.
            for i in 0..1_600 {
                let id = format!("n{i}");
                let emoji = (i % 10 == 0).then_some("📌");
                dtx.execute(
                    "INSERT INTO notes (id, title, emoji, file_type) VALUES (?1, ?2, ?3, 'markdown')",
                    params![id, format!("Note {i}"), emoji],
                )
                .expect("note");
                if i % 7 == 0 {
                    dtx.execute(
                        "INSERT INTO item_icon_colors (item_type, item_id, icon_color) VALUES ('note', ?1, 'green')",
                        params![id],
                    )
                    .expect("icon color");
                }
                itx.execute(
                    "INSERT INTO note_stats (note_id, word_count, character_count, snippet, \
                     task_ids, header_tags, indexed_at) VALUES (?1, ?2, 100, '', '[]', '[]', 0)",
                    params![id, (i + 1) as i64],
                )
                .expect("stats");
                if i % 5 == 0 {
                    dtx.execute(
                        "INSERT INTO note_tags (note_id, tag, position) VALUES (?1, 't', 0)",
                        params![id],
                    )
                    .expect("tag");
                }
            }
            for i in 1..=650 {
                itx.execute(
                    "INSERT INTO note_links (source_id, target_id, target_title) VALUES ('n0', ?1, ?2)",
                    params![format!("n{i}"), format!("Note {i}")],
                )
                .expect("link");
            }
            for p in 0..10 {
                dtx.execute(
                    "INSERT INTO projects (id, name, color, icon) VALUES (?1, ?2, '#6b7280', 'folder')",
                    params![format!("p{p}"), format!("Project {p}")],
                )
                .expect("project");
            }
            for t in 0..40 {
                let (proj, linked) = if t < 6 {
                    (format!("p{}", t % 2), "[\"n0\"]".to_owned())
                } else {
                    (format!("p{}", 2 + t % 8), "[\"n1599\"]".to_owned())
                };
                dtx.execute(
                    "INSERT INTO tasks (id, title, project_id, linked_note_ids) VALUES (?1, ?2, ?3, ?4)",
                    params![format!("t{t}"), format!("Task {t}"), proj, linked],
                )
                .expect("task");
            }
            dtx.commit().expect("commit data");
            itx.commit().expect("commit index");

            let whole = graph_data(data, index).expect("whole");
            let actual = local_graph(data, index, "n0", 2).expect("local");
            assert_eq!(actual.nodes.len(), 659);
            assert_eq!(normalize(&actual), reference_local(&whole, "n0", 2));
            Ok(())
        })
    })
    .expect("connections");
}

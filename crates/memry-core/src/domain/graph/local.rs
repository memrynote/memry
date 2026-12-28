//! The neighbourhood of one node (`getLocalGraph`): a walk outwards one hop at a time that
//! reads only the rows touching the current ring, so opening a note's local graph costs the
//! same on a large vault as on a small one. When a hub expands past the point where repeated
//! `json_each` hop queries cost more than sequential whole-vault table scans, it falls back
//! to [`super::fallback::local_from_whole_vault`] (topology-first scan plus selective
//! hydration) so worst-case latency stays bounded by the whole-vault graph. It returns
//! exactly what building the whole-vault graph and keeping the nodes within `depth` hops
//! would return, the property the tests pin.

use std::collections::{HashMap, HashSet};

use rusqlite::Connection;

use super::fallback::local_from_whole_vault;
use super::rows::{self, Among};
use super::{
    EdgeKind, GHOST_PREFIX, GraphData, GraphEdge, GraphNode, NodeKind, count_connections, edge,
    ghost_node, note_node, project_node, task_node,
};
use crate::api::errors::StorageError;
use crate::domain::canvas::edges as canvas_edges;

/// Frontier size at which expanding another intermediate ring (`level < depth`) costs more
/// in random `json_each` seeks than a topology-first whole-vault pass.
const EXPAND_FALLBACK_FRONTIER: usize = 600;

/// Unresolved neighbour count discovered when at least two more hops remain (`level + 1 < depth`).
const MULTI_HOP_FALLBACK_NEIGHBOURS: usize = 600;

/// Unresolved neighbour count discovered right before the outer ring (`level + 1 == depth`).
/// The outer ring skips metadata queries (`live_ids`), so incremental stays faster up to a
/// higher neighbour count than a multi-hop expansion.
const FINAL_HOP_FALLBACK_NEIGHBOURS: usize = 1_800;

/// Frontier size on the outermost ring (`level == depth`) at which running `incident` plus
/// liveness checks costs more than a topology-first whole-vault pass.
const OUTER_FALLBACK_FRONTIER: usize = 1_800;

/// A whole-graph edge with the identity of the row that produced it, so a row reached from
/// both of its ends counts once.
struct Candidate {
    row_key: String,
    edge: GraphEdge,
    /// False only for `project-task`: the whole-vault build keeps a task's edge to a project
    /// that is no node (archived or gone).
    requires_both_nodes: bool,
}

/// What the walk has resolved, for one call.
#[derive(Default)]
struct Walk {
    /// Ids that resolved to a node.
    nodes: HashMap<String, GraphNode>,
    /// Every id already looked up, node or not.
    resolved: HashSet<String>,
    /// `tasks.project_id` of each resolved task.
    task_projects: HashMap<String, String>,
    /// Live canvas ids, loaded lazily at most once per `local_graph` call.
    live_canvases: Option<HashSet<String>>,
}

fn json_strs<'a>(ids: impl IntoIterator<Item = &'a str>) -> Result<String, StorageError> {
    let ids: Vec<&str> = ids.into_iter().collect();
    serde_json::to_string(&ids).map_err(|error| StorageError::Failed {
        what: format!("graph ids will not serialise: {error}"),
    })
}

fn json_ids<'a>(ids: impl IntoIterator<Item = &'a String>) -> Result<String, StorageError> {
    json_strs(ids.into_iter().map(String::as_str))
}

impl Walk {
    fn live_canvases(&mut self, data: &Connection) -> Result<&HashSet<String>, StorageError> {
        if self.live_canvases.is_none() {
            self.live_canvases = Some(canvas_edges::live_ids(data)?);
        }
        Ok(self.live_canvases.as_ref().expect("just initialised"))
    }

    /// Resolves `ids` the way the whole-vault build makes nodes: markdown notes and days,
    /// unarchived tasks and projects, and ghosts by title. Anything else stays unresolved.
    fn resolve(
        &mut self,
        data: &Connection,
        index: &Connection,
        ids: impl IntoIterator<Item = String>,
    ) -> Result<(), StorageError> {
        let mut real = Vec::new();
        for id in ids {
            if !self.resolved.insert(id.clone()) {
                continue;
            }
            match id.strip_prefix(GHOST_PREFIX) {
                Some(title) => {
                    let ghost = ghost_node(title);
                    self.nodes.insert(id, ghost);
                }
                None => real.push(id),
            }
        }
        if real.is_empty() {
            return Ok(());
        }
        let list = json_ids(&real)?;
        let among = Among::Ids(&list);
        let note_rows = rows::notes(data, among)?;
        if !note_rows.is_empty() {
            let note_list;
            let notes_among = if note_rows.len() == real.len() {
                among
            } else {
                note_list = json_strs(note_rows.iter().map(|row| row.id.as_str()))?;
                Among::Ids(&note_list)
            };
            let words = rows::word_counts(index, notes_among)?;
            let mut tags = rows::tags(data, notes_among)?;
            for row in note_rows {
                let note_tags = tags.remove(&row.id).unwrap_or_default();
                let word_count = words.get(&row.id).copied().unwrap_or(0);
                self.nodes
                    .insert(row.id.clone(), note_node(row, note_tags, word_count));
            }
        }
        for row in rows::tasks(data, "id", among)? {
            self.nodes.insert(row.id.clone(), task_node(&row));
            self.task_projects.insert(row.id, row.project_id);
        }
        for row in rows::projects(data, among)? {
            self.nodes.insert(row.id.clone(), project_node(row));
        }
        Ok(())
    }

    /// Every whole-graph edge touching `frontier`, both directions of every relationship.
    /// Empty slices short-circuit before hitting SQLite.
    fn incident(
        &mut self,
        data: &Connection,
        index: &Connection,
        frontier: &[String],
        include_unresolved_projects: bool,
    ) -> Result<Vec<Candidate>, StorageError> {
        let mut notes: Vec<&String> = Vec::new();
        let mut tasks: Vec<&String> = Vec::new();
        let mut projects: Vec<&String> = Vec::new();
        let mut unresolved: Vec<&String> = Vec::new();
        let mut ghost_titles: Vec<&str> = Vec::new();
        for id in frontier {
            if let Some(title) = id.strip_prefix(GHOST_PREFIX) {
                ghost_titles.push(title);
                continue;
            }
            match self.nodes.get(id).map(|node| node.kind) {
                None => unresolved.push(id),
                Some(NodeKind::Project) => projects.push(id),
                Some(NodeKind::Task) => tasks.push(id),
                Some(NodeKind::Note | NodeKind::Journal) => notes.push(id),
            }
        }

        let mut out = Vec::new();
        let project_task = |task: &str, project: &str| Candidate {
            row_key: format!("project-task\0{task}"),
            edge: edge(task, project, EdgeKind::ProjectTask),
            requires_both_nodes: false,
        };
        for task in &tasks {
            if let Some(project) = self.task_projects.get(*task).filter(|p| !p.is_empty()) {
                out.push(project_task(task, project));
            }
        }

        // Projects, and (while expanding) unresolved ids: a task can name an archived or
        // deleted project, and the whole-vault build still walks that edge. On the outer ring,
        // an unresolved id is not a node and any task already in `seen` emitted its edge above.
        let project_like_len =
            projects.len() + usize::from(include_unresolved_projects) * unresolved.len();
        if project_like_len > 0 {
            let project_list = if include_unresolved_projects {
                json_ids(projects.iter().copied().chain(unresolved.iter().copied()))?
            } else {
                json_ids(projects.iter().copied())?
            };
            for row in rows::tasks(data, "project_id", Among::Ids(&project_list))? {
                out.push(project_task(&row.id, &row.project_id));
            }
        }

        let mut links = HashMap::new();
        if !notes.is_empty() {
            let note_list = json_ids(notes.iter().copied())?;
            let notes_among = Among::Ids(&note_list);

            for column in ["source_id", "target_id"] {
                for row in rows::links(index, column, notes_among)? {
                    links.insert(format!("{}\0{}", row.source_id, row.target_title), row);
                }
            }

            let mut relations = HashSet::new();
            for column in ["source_id", "target_id"] {
                relations.extend(rows::relations(index, column, notes_among)?);
            }
            for (source, name, target) in relations {
                out.push(both(
                    format!("relation\0{source}\0{name}\0{target}"),
                    edge(&source, &target, EdgeKind::Relation),
                ));
            }

            let mut portals = HashSet::new();
            for column in ["host_note_id", "source_note_id"] {
                portals.extend(rows::portals(index, column, notes_among)?);
            }
            for (host, source) in portals.into_iter().filter(|(h, s)| h != s) {
                out.push(both(
                    format!("portal\0{host}\0{source}"),
                    edge(&host, &source, EdgeKind::Portal),
                ));
            }

            for (task, note) in rows::task_notes(data, "target_id", notes_among)? {
                out.push(both(
                    format!("task-note\0{task}\0{note}"),
                    edge(&task, &note, EdgeKind::TaskNote),
                ));
            }
        }

        if !ghost_titles.is_empty() {
            let ghost_list = json_strs(ghost_titles)?;
            for row in rows::links(index, "target_title", Among::Ids(&ghost_list))? {
                links.insert(format!("{}\0{}", row.source_id, row.target_title), row);
            }
        }

        for (key, row) in links {
            let target = row
                .target_id
                .unwrap_or_else(|| format!("{GHOST_PREFIX}{}", row.target_title));
            out.push(both(
                format!("wikilink\0{key}"),
                edge(&row.source_id, &target, EdgeKind::Wikilink),
            ));
        }

        if !tasks.is_empty() {
            let task_list = json_ids(tasks.iter().copied())?;
            for (task, note) in rows::task_notes(data, "task_id", Among::Ids(&task_list))? {
                out.push(both(
                    format!("task-note\0{task}\0{note}"),
                    edge(&task, &note, EdgeKind::TaskNote),
                ));
            }
        }

        if !notes.is_empty() || !tasks.is_empty() || !projects.is_empty() {
            let live = self.live_canvases(data)?;
            if !live.is_empty() {
                let entities = json_ids(
                    notes
                        .iter()
                        .copied()
                        .chain(tasks.iter().copied())
                        .chain(projects.iter().copied()),
                )?;
                for (source, target) in canvas_edges::touching_pairs(index, live, &entities)? {
                    out.push(both(
                        format!("canvas\0{source}\0{target}"),
                        edge(&source, &target, EdgeKind::Canvas),
                    ));
                }
            }
        }

        Ok(out)
    }
}

fn both(row_key: String, edge: GraphEdge) -> Candidate {
    Candidate {
        row_key,
        edge,
        requires_both_nodes: true,
    }
}

/// The nodes within `depth` hops of `id` and the edges between them. Edges incident to the
/// outermost ring are still read (not followed), because `connectionCount` is a node's degree
/// in the whole graph, not in the slice returned. An id that is no node returns nothing.
pub fn local_graph(
    data: &Connection,
    index: &Connection,
    id: &str,
    depth: u32,
) -> Result<GraphData, StorageError> {
    let mut walk = Walk::default();
    walk.resolve(data, index, [id.to_owned()])?;
    if depth == 0 && !walk.nodes.contains_key(id) {
        return Ok(GraphData::default());
    }

    let mut visited: Vec<String> = vec![id.to_owned()];
    let mut seen: HashSet<String> = HashSet::from([id.to_owned()]);
    let mut edges: Vec<(String, GraphEdge)> = Vec::new();
    let mut edge_keys: HashSet<String> = HashSet::new();
    let mut frontier = vec![id.to_owned()];
    let mut level = 0;

    while !frontier.is_empty() {
        let is_outer_ring = level >= depth;
        let threshold = if is_outer_ring {
            OUTER_FALLBACK_FRONTIER
        } else {
            EXPAND_FALLBACK_FRONTIER
        };
        if frontier.len() >= threshold {
            return local_from_whole_vault(data, index, id, depth, walk.live_canvases);
        }

        let candidates = walk.incident(data, index, &frontier, !is_outer_ring)?;
        if is_outer_ring {
            let mut to_check: HashSet<&str> = HashSet::new();
            for candidate in &candidates {
                if !candidate.requires_both_nodes {
                    continue;
                }
                let (src, dst) = (
                    candidate.edge.source.as_str(),
                    candidate.edge.target.as_str(),
                );
                let src_dead = walk.resolved.contains(src) && !walk.nodes.contains_key(src);
                let dst_dead = walk.resolved.contains(dst) && !walk.nodes.contains_key(dst);
                if src_dead || dst_dead {
                    continue;
                }
                for end in [src, dst] {
                    if !walk.resolved.contains(end) && !end.starts_with(GHOST_PREFIX) {
                        to_check.insert(end);
                    }
                }
            }
            let extra_live = if to_check.is_empty() {
                HashSet::new()
            } else {
                let list = json_strs(to_check)?;
                rows::live_ids(data, &list)?
            };
            let is_live = |node_id: &str| {
                walk.nodes.contains_key(node_id)
                    || node_id.starts_with(GHOST_PREFIX)
                    || extra_live.contains(node_id)
            };
            for candidate in candidates {
                let Candidate {
                    row_key,
                    edge,
                    requires_both_nodes,
                } = candidate;
                if requires_both_nodes && !(is_live(&edge.source) && is_live(&edge.target)) {
                    continue;
                }
                if edge_keys.insert(row_key.clone()) {
                    edges.push((row_key, edge));
                }
            }
            break;
        }

        let mut unresolved_ends: HashSet<&str> = HashSet::new();
        for candidate in &candidates {
            for end in [&candidate.edge.source, &candidate.edge.target] {
                if !walk.resolved.contains(end.as_str()) {
                    unresolved_ends.insert(end.as_str());
                }
            }
        }
        let resolve_threshold = if level + 1 < depth {
            MULTI_HOP_FALLBACK_NEIGHBOURS
        } else {
            FINAL_HOP_FALLBACK_NEIGHBOURS
        };
        if unresolved_ends.len() >= resolve_threshold {
            return local_from_whole_vault(data, index, id, depth, walk.live_canvases);
        }
        let ends: Vec<String> = unresolved_ends.into_iter().map(str::to_owned).collect();
        walk.resolve(data, index, ends)?;

        let mut next = Vec::new();
        for candidate in candidates {
            let Candidate {
                row_key,
                edge,
                requires_both_nodes,
            } = candidate;
            if requires_both_nodes
                && !(walk.nodes.contains_key(&edge.source) && walk.nodes.contains_key(&edge.target))
            {
                continue;
            }
            for end in [&edge.source, &edge.target] {
                if seen.insert(end.clone()) {
                    visited.push(end.clone());
                    next.push(end.clone());
                }
            }
            if edge_keys.insert(row_key.clone()) {
                edges.push((row_key, edge));
            }
        }
        level += 1;
        frontier = next;
    }

    let edges: Vec<GraphEdge> = edges.into_iter().map(|(_, edge)| edge).collect();
    let mut nodes: Vec<GraphNode> = visited
        .iter()
        .filter_map(|id| walk.nodes.remove(id))
        .collect();
    count_connections(nodes.iter_mut(), &edges);
    let edges = edges
        .into_iter()
        .filter(|edge| seen.contains(&edge.source) && seen.contains(&edge.target))
        .collect();
    Ok(GraphData { nodes, edges })
}

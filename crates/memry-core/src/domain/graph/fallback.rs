//! Topology-first whole-vault fallback for [`super::local_graph`].
//!
//! When a hub expands past the point where repeated `json_each` hop queries beat sequential
//! table scans, this path reads only node ids and edge endpoints into dense `u32` adjacency,
//! runs the `depth`-hop BFS and whole-vault degree count in memory, and then hydrates full
//! metadata (`title`, `tags`, `word_count`, `emoji`, `icon_color`) only for the visited slice.

use std::collections::{HashMap, HashSet};

use rusqlite::Connection;

use super::rows::{self, Among};
use super::{
    EdgeKind, GHOST_PREFIX, GraphData, GraphEdge, GraphNode, edge, ghost_node, note_node,
    project_node, task_node,
};
use crate::api::errors::StorageError;
use crate::domain::canvas::edges as canvas_edges;

const FLAG_NOTE: u8 = 1 << 0;
const FLAG_TASK: u8 = 1 << 1;
const FLAG_PROJECT: u8 = 1 << 2;
const FLAG_GHOST: u8 = 1 << 3;

/// Above `1 / FULL_SCAN_DIVISOR` (50%) of a table, a sequential `Among::All` scan beats
/// `json_each` lookups when hydrating the visited slice.
const FULL_SCAN_DIVISOR: usize = 2;

#[derive(Default)]
struct Topology {
    id_to_idx: HashMap<String, u32>,
    idx_to_id: Vec<String>,
    flags: Vec<u8>,
}

impl Topology {
    fn reserve(&mut self, additional: usize) {
        self.id_to_idx.reserve(additional);
        self.idx_to_id.reserve(additional);
        self.flags.reserve(additional);
    }
    fn intern(&mut self, id: String, flag: u8) -> (u32, bool) {
        if let Some(&idx) = self.id_to_idx.get(&id) {
            let was_set = self.flags[idx as usize] & flag != 0;
            self.flags[idx as usize] |= flag;
            return (idx, !was_set);
        }
        let idx = self.idx_to_id.len() as u32;
        self.id_to_idx.insert(id.clone(), idx);
        self.idx_to_id.push(id);
        self.flags.push(flag);
        (idx, flag != 0)
    }

    fn live_idx(&self, id: &str) -> Option<u32> {
        self.id_to_idx
            .get(id)
            .copied()
            .filter(|&idx| self.flags[idx as usize] != 0)
    }

    fn intern_ghost(&mut self, title: &str) -> u32 {
        let ghost_id = format!("{GHOST_PREFIX}{title}");
        if let Some(&idx) = self.id_to_idx.get(&ghost_id) {
            if self.flags[idx as usize] == 0 {
                self.flags[idx as usize] = FLAG_GHOST;
            }
            return idx;
        }
        let idx = self.idx_to_id.len() as u32;
        self.id_to_idx.insert(ghost_id.clone(), idx);
        self.idx_to_id.push(ghost_id);
        self.flags.push(FLAG_GHOST);
        idx
    }
}

fn json_strs<'a>(ids: impl IntoIterator<Item = &'a str>) -> Result<String, StorageError> {
    let ids: Vec<&str> = ids.into_iter().collect();
    serde_json::to_string(&ids).map_err(|error| StorageError::Failed {
        what: format!("graph ids will not serialise: {error}"),
    })
}

/// Whole-vault sequential topology scan plus dense in-memory BFS and selective hydration.
/// Returns the exact same nodes, edges, and whole-vault `connectionCount` values as building
/// [`super::graph_data`] and filtering to `depth` hops from `id`.
pub(super) fn local_from_whole_vault(
    data: &Connection,
    index: &Connection,
    id: &str,
    depth: u32,
    cached_canvases: Option<HashSet<String>>,
) -> Result<GraphData, StorageError> {
    let mut topo = Topology::default();
    let mut raw_edges: Vec<(u32, u32, EdgeKind)> = Vec::new();

    let note_ids = rows::all_note_ids(data)?;
    topo.reserve(note_ids.len());
    let mut total_notes = 0usize;
    for note_id in note_ids {
        if topo.intern(note_id, FLAG_NOTE).1 {
            total_notes += 1;
        }
    }

    let task_rows = rows::all_task_project_ids(data)?;
    topo.reserve(task_rows.len());
    let mut total_tasks = 0usize;
    for (task_id, project_id) in task_rows {
        let (task_idx, added) = topo.intern(task_id, FLAG_TASK);
        if added {
            total_tasks += 1;
        }
        if !project_id.is_empty() {
            let (project_idx, _) = topo.intern(project_id, 0);
            raw_edges.push((task_idx, project_idx, EdgeKind::ProjectTask));
        }
    }

    let project_ids = rows::all_project_ids(data)?;
    topo.reserve(project_ids.len());
    let mut total_projects = 0usize;
    for project_id in project_ids {
        if topo.intern(project_id, FLAG_PROJECT).1 {
            total_projects += 1;
        }
    }

    let links = rows::links(index, "source_id", Among::All)?;
    raw_edges.reserve(links.len());
    for link in links {
        let Some(src) = topo.live_idx(&link.source_id) else {
            continue;
        };
        match link.target_id {
            Some(target) => {
                if let Some(dst) = topo.live_idx(&target) {
                    raw_edges.push((src, dst, EdgeKind::Wikilink));
                }
            }
            None => {
                let dst = topo.intern_ghost(&link.target_title);
                raw_edges.push((src, dst, EdgeKind::Wikilink));
            }
        }
    }

    for (source, _, target) in rows::relations(index, "source_id", Among::All)? {
        if let (Some(src), Some(dst)) = (topo.live_idx(&source), topo.live_idx(&target)) {
            raw_edges.push((src, dst, EdgeKind::Relation));
        }
    }

    for (host, source) in rows::portals(index, "host_note_id", Among::All)? {
        if host != source
            && let (Some(src), Some(dst)) = (topo.live_idx(&host), topo.live_idx(&source))
        {
            raw_edges.push((src, dst, EdgeKind::Portal));
        }
    }

    for (task, note) in rows::task_notes(data, "task_id", Among::All)? {
        if let (Some(src), Some(dst)) = (topo.live_idx(&task), topo.live_idx(&note)) {
            raw_edges.push((src, dst, EdgeKind::TaskNote));
        }
    }

    let live_canvases = match cached_canvases {
        Some(live) => live,
        None => canvas_edges::live_ids(data)?,
    };
    if !live_canvases.is_empty() {
        for (source, target) in canvas_edges::all_pairs(index, &live_canvases)? {
            if let (Some(src), Some(dst)) = (topo.live_idx(&source), topo.live_idx(&target)) {
                raw_edges.push((src, dst, EdgeKind::Canvas));
            }
        }
    }

    let Some(&root_idx) = topo.id_to_idx.get(id) else {
        return Ok(GraphData::default());
    };

    let n_ids = topo.idx_to_id.len();
    let mut adj: Vec<Vec<u32>> = vec![Vec::new(); n_ids];
    let mut degree: Vec<u32> = vec![0; n_ids];
    for &(src, dst, _) in &raw_edges {
        adj[src as usize].push(dst);
        adj[dst as usize].push(src);
        degree[src as usize] += 1;
        degree[dst as usize] += 1;
    }

    let mut visited = vec![false; n_ids];
    visited[root_idx as usize] = true;
    let mut visited_ids = vec![root_idx];
    let mut frontier = vec![root_idx];
    for _ in 0..depth {
        let mut next = Vec::new();
        for at in frontier {
            for &nbr in &adj[at as usize] {
                if !visited[nbr as usize] {
                    visited[nbr as usize] = true;
                    visited_ids.push(nbr);
                    next.push(nbr);
                }
            }
        }
        if next.is_empty() {
            break;
        }
        frontier = next;
    }

    let edges: Vec<GraphEdge> = raw_edges
        .into_iter()
        .filter(|&(src, dst, _)| visited[src as usize] && visited[dst as usize])
        .map(|(src, dst, kind)| {
            edge(
                &topo.idx_to_id[src as usize],
                &topo.idx_to_id[dst as usize],
                kind,
            )
        })
        .collect();

    let mut want_notes = Vec::new();
    let mut want_tasks = Vec::new();
    let mut want_projects = Vec::new();
    let mut nodes: Vec<GraphNode> = Vec::with_capacity(visited_ids.len());

    let attach_degree = |mut node: GraphNode, idx: u32| -> GraphNode {
        let deg = degree[idx as usize];
        node.connection_count = deg;
        node.is_orphan = deg == 0;
        node
    };

    for idx in visited_ids {
        let flag = topo.flags[idx as usize];
        if flag & FLAG_NOTE != 0 {
            want_notes.push(idx);
        }
        if flag & FLAG_TASK != 0 {
            want_tasks.push(idx);
        }
        if flag & FLAG_PROJECT != 0 {
            want_projects.push(idx);
        }
        if flag & FLAG_GHOST != 0
            && let Some(title) = topo.idx_to_id[idx as usize].strip_prefix(GHOST_PREFIX)
        {
            nodes.push(attach_degree(ghost_node(title), idx));
        }
    }

    if !want_notes.is_empty() {
        let note_list;
        let among = if want_notes.len() * FULL_SCAN_DIVISOR >= total_notes {
            Among::All
        } else {
            note_list = json_strs(
                want_notes
                    .iter()
                    .map(|&i| topo.idx_to_id[i as usize].as_str()),
            )?;
            Among::Ids(&note_list)
        };
        let words = rows::word_counts(index, among)?;
        let mut tags = rows::tags(data, among)?;
        for row in rows::notes(data, among)? {
            let Some(&idx) = topo.id_to_idx.get(&row.id) else {
                continue;
            };
            if !visited[idx as usize] {
                continue;
            }
            let note_tags = tags.remove(&row.id).unwrap_or_default();
            let word_count = words.get(&row.id).copied().unwrap_or(0);
            nodes.push(attach_degree(note_node(row, note_tags, word_count), idx));
        }
    }

    if !want_tasks.is_empty() {
        let task_list;
        let among = if want_tasks.len() * FULL_SCAN_DIVISOR >= total_tasks {
            Among::All
        } else {
            task_list = json_strs(
                want_tasks
                    .iter()
                    .map(|&i| topo.idx_to_id[i as usize].as_str()),
            )?;
            Among::Ids(&task_list)
        };
        for row in rows::tasks(data, "id", among)? {
            let Some(&idx) = topo.id_to_idx.get(&row.id) else {
                continue;
            };
            if !visited[idx as usize] {
                continue;
            }
            nodes.push(attach_degree(task_node(&row), idx));
        }
    }

    if !want_projects.is_empty() {
        let project_list;
        let among = if want_projects.len() * FULL_SCAN_DIVISOR >= total_projects {
            Among::All
        } else {
            project_list = json_strs(
                want_projects
                    .iter()
                    .map(|&i| topo.idx_to_id[i as usize].as_str()),
            )?;
            Among::Ids(&project_list)
        };
        for row in rows::projects(data, among)? {
            let Some(&idx) = topo.id_to_idx.get(&row.id) else {
                continue;
            };
            if !visited[idx as usize] {
                continue;
            }
            nodes.push(attach_degree(project_node(row), idx));
        }
    }

    Ok(GraphData { nodes, edges })
}

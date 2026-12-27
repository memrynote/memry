//! Integer-indexed task tree helpers for [`crate::api::task_page::PageTasks`].
//! Preserves `TaskTree::build` semantics (self-parents, missing parents, and
//! cycles broken at the lexicographically smallest id) without per-query
//! string `HashMap`s or `SipHash` hashing.

use std::collections::HashMap;

use crate::domain::calendar::LocalDateTime;
use crate::domain::task_records::TaskRecord;
use crate::domain::task_views::{DueWindow, ViewTask};

/// Resolved `parent_id` link into `PageTasks::records`, computed once on load.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum ParentLink {
    None,
    Missing,
    Index(usize),
}

pub(crate) fn resolve_parent_links(
    records: &[TaskRecord],
    by_id: &HashMap<String, usize>,
) -> Vec<ParentLink> {
    records
        .iter()
        .map(|task| match task.parent_id.as_deref() {
            None => ParentLink::None,
            Some(parent) => by_id
                .get(parent)
                .copied()
                .map_or(ParentLink::Missing, ParentLink::Index),
        })
        .collect()
}

/// Integer-indexed task tree over a subset of `PageTasks::records`.
pub(crate) struct IndexTree {
    /// Record indices in this subset, in input order.
    pub(crate) indices: Vec<usize>,
    /// `pos_of[record_idx] = Some(pos)` for members of `indices`.
    pub(crate) pos_of: Vec<Option<usize>>,
    pub(crate) is_root: Vec<bool>,
    /// Parent position in `0..indices.len()`; `None` for roots and orphans.
    parent_pos: Vec<Option<usize>>,
    children: Vec<Vec<usize>>,
    pub(crate) roots: Vec<usize>,
}

impl IndexTree {
    pub(crate) fn build(indices: Vec<usize>, records: &[TaskRecord], links: &[ParentLink]) -> Self {
        let n = indices.len();
        let mut pos_of = vec![None; records.len()];
        for (pos, &rec) in indices.iter().enumerate() {
            pos_of[rec] = Some(pos);
        }
        let is_loop_root = detect_loop_roots(&indices, records, links, &pos_of);
        let mut is_root = vec![false; n];
        let mut parent_pos = vec![None; n];
        let mut children = vec![Vec::new(); n];
        let mut roots = Vec::new();
        for (pos, &rec) in indices.iter().enumerate() {
            match links[rec] {
                ParentLink::None => {
                    is_root[pos] = true;
                    roots.push(pos);
                }
                ParentLink::Index(p_rec) if p_rec == rec || is_loop_root[pos] => {
                    is_root[pos] = true;
                    roots.push(pos);
                }
                ParentLink::Index(p_rec) => {
                    if let Some(p_pos) = pos_of[p_rec] {
                        parent_pos[pos] = Some(p_pos);
                        children[p_pos].push(pos);
                    }
                }
                ParentLink::Missing => {}
            }
        }
        Self {
            indices,
            pos_of,
            is_root,
            parent_pos,
            children,
            roots,
        }
    }

    pub(crate) fn descendants(&self, root_pos: usize, out: &mut Vec<usize>) {
        let mut stack: Vec<usize> = self.children[root_pos].iter().rev().copied().collect();
        while let Some(next) = stack.pop() {
            out.push(next);
            stack.extend(self.children[next].iter().rev().copied());
        }
    }

    pub(crate) fn ancestors(&self, pos: usize) -> Vec<usize> {
        let mut out = Vec::new();
        let mut cur = self.parent_pos[pos];
        while let Some(p) = cur {
            out.push(p);
            cur = self.parent_pos[p];
        }
        out
    }

    pub(crate) fn placed_mask(&self) -> Vec<bool> {
        let mut placed = vec![false; self.indices.len()];
        let mut stack = Vec::new();
        for &root in &self.roots {
            placed[root] = true;
            stack.extend(self.children[root].iter().copied());
            while let Some(child) = stack.pop() {
                if !placed[child] {
                    placed[child] = true;
                    stack.extend(self.children[child].iter().copied());
                }
            }
        }
        placed
    }
}

/// Identifies the lexicographically smallest id in every `parent_id` cycle
/// contained inside `indices`. Skips nodes without an in-subset parent.
fn detect_loop_roots(
    indices: &[usize],
    records: &[TaskRecord],
    links: &[ParentLink],
    pos_of: &[Option<usize>],
) -> Vec<bool> {
    let n = indices.len();
    let mut is_loop_root = vec![false; n];
    // 0 = unvisited, 1 = on current path, 2 = settled
    let mut state = vec![0u8; n];
    let mut path: Vec<usize> = Vec::new();
    for start in 0..n {
        if state[start] != 0 {
            continue;
        }
        let start_rec = indices[start];
        let next_pos = match links[start_rec] {
            ParentLink::Index(p_rec) if p_rec != start_rec => pos_of[p_rec],
            _ => None,
        };
        if next_pos.is_none() {
            state[start] = 2;
            continue;
        }
        path.clear();
        let mut cur = Some(start);
        while let Some(pos) = cur {
            match state[pos] {
                2 => break,
                1 => {
                    if let Some(at) = path.iter().position(|&p| p == pos)
                        && let Some(&min_pos) = path[at..]
                            .iter()
                            .min_by_key(|&&p| records[indices[p]].id.as_str())
                    {
                        is_loop_root[min_pos] = true;
                    }
                    break;
                }
                _ => {}
            }
            state[pos] = 1;
            path.push(pos);
            let rec = indices[pos];
            cur = match links[rec] {
                ParentLink::Index(p_rec) if p_rec != rec => pos_of[p_rec],
                _ => None,
            };
        }
        for &pos in &path {
            state[pos] = 2;
        }
    }
    is_loop_root
}

/// Computes `is_root` for a deduplicated board subset without allocating a
/// `children` adjacency table or cloning `ViewTask`s.
pub(crate) fn board_root_ids(
    indices: &[usize],
    records: &[TaskRecord],
    links: &[ParentLink],
) -> Vec<String> {
    let mut pos_of = vec![None; records.len()];
    for (pos, &rec) in indices.iter().enumerate() {
        pos_of[rec] = Some(pos);
    }
    let is_loop_root = detect_loop_roots(indices, records, links, &pos_of);
    let mut card_ids = Vec::new();
    for (pos, &rec) in indices.iter().enumerate() {
        let is_root = match links[rec] {
            ParentLink::None => true,
            ParentLink::Index(p_rec) if p_rec == rec || is_loop_root[pos] => true,
            _ => false,
        };
        if is_root {
            card_ids.push(records[rec].id.clone());
        }
    }
    card_ids
}

pub(crate) fn compute_open_all_mask(
    records: &[TaskRecord],
    view_tasks: &[ViewTask],
    parent_links: &[ParentLink],
) -> Vec<bool> {
    let live: Vec<usize> = view_tasks
        .iter()
        .enumerate()
        .filter(|(_, task)| task.archived_at.is_none())
        .map(|(i, _)| i)
        .collect();
    let tree = IndexTree::build(live, records, parent_links);
    let mut mask = vec![false; records.len()];
    let mut desc = Vec::new();
    for &root in &tree.roots {
        let root_rec = tree.indices[root];
        if !view_tasks[root_rec].done {
            mask[root_rec] = true;
            desc.clear();
            tree.descendants(root, &mut desc);
            for &d in &desc {
                mask[tree.indices[d]] = true;
            }
        }
    }
    mask
}

pub(crate) fn in_due_window_indices(
    filtered: &[usize],
    records: &[TaskRecord],
    view_tasks: &[ViewTask],
    parent_links: &[ParentLink],
    window: DueWindow,
    now: LocalDateTime,
) -> Vec<usize> {
    let live: Vec<usize> = filtered
        .iter()
        .copied()
        .filter(|&rec| view_tasks[rec].archived_at.is_none())
        .collect();
    let tree = IndexTree::build(live, records, parent_links);
    let placed = tree.placed_mask();
    let today = now.date();
    let (first, last) = match window {
        DueWindow::Today => (0, 0),
        DueWindow::Tomorrow => (1, 1),
        DueWindow::Next7 => (0, 6),
    };
    let start_ms = today.add_days(first).start_ms();
    let end_ms = today.add_days(last).end_ms();
    let include_overdue = window != DueWindow::Tomorrow;

    let mut overdue = Vec::new();
    let mut in_window = Vec::new();
    for (pos, &rec) in tree.indices.iter().enumerate() {
        if !placed[pos] {
            continue;
        }
        let task = &view_tasks[rec];
        if task.done {
            continue;
        }
        let due_day = task.due.map(LocalDateTime::date);
        if window == DueWindow::Today
            && task.start.is_some_and(|start| start.date() <= today)
            && due_day.is_none_or(|day| day >= today)
        {
            in_window.push(rec);
            continue;
        }
        let (Some(due), Some(day)) = (task.due, due_day) else {
            continue;
        };
        if day < today {
            if include_overdue {
                overdue.push(rec);
            }
        } else if (start_ms..=end_ms).contains(&due.ms()) {
            in_window.push(rec);
        }
    }
    overdue.extend(in_window);
    overdue
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::errors::SecureStoreError;
    use crate::api::projects::ProjectDraft;
    use crate::api::task_page::{PageTasks, query_needs_notes};
    use crate::api::tasks::TaskViewQuery;
    use crate::api::tasks_write::NewTaskInput;
    use crate::api::vault::Vault;
    use crate::crypto::sodium;
    use crate::seams::secure_store::{SecureStore, SecureStoreKey};
    use std::sync::{Arc, Mutex};

    struct MemStore(Mutex<HashMap<SecureStoreKey, Vec<u8>>>);
    impl SecureStore for MemStore {
        fn get(&self, key: SecureStoreKey) -> Result<Option<Vec<u8>>, SecureStoreError> {
            Ok(self.0.lock().unwrap().get(&key).cloned())
        }
        fn set(&self, key: SecureStoreKey, value: Vec<u8>) -> Result<(), SecureStoreError> {
            self.0.lock().unwrap().insert(key, value);
            Ok(())
        }
        fn delete(&self, key: SecureStoreKey) -> Result<(), SecureStoreError> {
            self.0.lock().unwrap().remove(&key);
            Ok(())
        }
        fn clear(&self) -> Result<(), SecureStoreError> {
            self.0.lock().unwrap().clear();
            Ok(())
        }
    }

    #[test]
    fn batch_caches_trees_filters_and_skips_note_index_for_standard_widget_queries() {
        let dir = tempfile::Builder::new()
            .prefix("memry-task-page")
            .tempdir()
            .unwrap();
        let vault = Vault::open("v1".into(), dir.path().display().to_string()).unwrap();
        let (_, secret) = sodium::sign_seed_keypair(&[7u8; 32]).unwrap();
        let store: Arc<dyn SecureStore> = Arc::new(MemStore(Mutex::default()));
        store
            .set(SecureStoreKey::DeviceSigningKey, secret.to_vec())
            .unwrap();
        let tasks = vault.tasks(Arc::clone(&store)).unwrap();
        let notes = vault.notes_writer(Arc::clone(&store)).unwrap();
        let _ = notes.create("Unrelated note".into(), None).unwrap();
        let p1 = tasks
            .create_project(ProjectDraft {
                name: "Work".into(),
                description: None,
                color: None,
                icon: None,
                statuses: None,
            })
            .unwrap();
        let parent = tasks
            .create(NewTaskInput {
                title: "Parent".into(),
                project_id: p1.clone(),
                status_id: None,
                parent_id: None,
                priority: 4,
                description: None,
                due_date: Some("2026-01-14".into()),
                due_time: Some("09:00".into()),
                start_date: None,
                repeat: None,
                repeat_from: None,
                tags: vec![],
                linked_note_ids: vec![],
                linked_canvas_ids: vec![],
                source_note_id: None,
                position: Some(0),
            })
            .unwrap()
            .created[0]
            .clone();
        let _ = tasks
            .create(NewTaskInput {
                title: "Child".into(),
                project_id: p1.clone(),
                status_id: None,
                parent_id: Some(parent),
                priority: 3,
                description: None,
                due_date: Some("2026-01-15".into()),
                due_time: Some("10:00".into()),
                start_date: None,
                repeat: None,
                repeat_from: None,
                tags: vec![],
                linked_note_ids: vec![],
                linked_canvas_ids: vec![],
                source_note_id: None,
                position: Some(1),
            })
            .unwrap();

        let mut queries = Vec::new();
        for day in 14..=20 {
            let now = format!("2026-01-{day:02}T00:00:00");
            for tab in ["today", "tomorrow", "next7"] {
                queries.push(TaskViewQuery {
                    tab: tab.into(),
                    project_id: None,
                    filters_json: None,
                    sort_json: None,
                    now: now.clone(),
                    today_bounds: None,
                    week_starts_on: 1,
                });
            }
        }
        queries.push(TaskViewQuery {
            tab: "all".into(),
            project_id: None,
            filters_json: None,
            sort_json: None,
            now: "2026-01-14T12:00:00".into(),
            today_bounds: None,
            week_starts_on: 1,
        });

        assert!(!queries.iter().any(query_needs_notes));
        let (base_sets, scope_views, static_filtered, notes_loaded) = tasks
            .db
            .read_blocking(|conn| {
                let page = PageTasks::load(conn, false)?;
                for q in &queries {
                    let _ = page.view(q)?;
                }
                Ok((
                    page.base_sets.borrow().len(),
                    page.scope_views.borrow().len(),
                    page.static_filtered.borrow().len(),
                    page.notes.is_some(),
                ))
            })
            .unwrap();
        assert_eq!(base_sets, 1, "22 tab queries share 1 cached IndexTree");
        assert_eq!(scope_views, 1, "22 tab queries share 1 cached ScopeViews");
        assert_eq!(
            static_filtered, 1,
            "22 tab queries share 1 filter+sort pass"
        );
        assert!(
            !notes_loaded,
            "note_index must not load when no query uses folder/note"
        );

        // Batch `views` must match individual `view` calls identically.
        let batch = tasks.views(queries.clone()).unwrap();
        for (q, got) in queries.into_iter().zip(batch) {
            assert_eq!(got, tasks.view(q).unwrap());
        }
    }
}

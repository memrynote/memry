//! Single-pass, zero-clone [`tab_counts`] implementation.

use std::collections::{HashMap, HashSet};

use crate::domain::calendar::LocalDateTime;
use crate::domain::task_tree::TaskTree;

use super::{TabCounts, ViewTask};

/// `getTaskTabCounts`: the badges, scoped by the project picker. A date tab
/// counts the rows it draws: its window over the `all` list.
pub fn tab_counts(tasks: &[ViewTask], scope: Option<&str>, now: LocalDateTime) -> TabCounts {
    let mut live: Vec<&ViewTask> = Vec::new();
    let mut archived = 0u32;
    let mut has_any_parent = false;
    for task in tasks {
        if scope.is_some_and(|project| task.project_id != project) {
            continue;
        }
        if task.is_archived() {
            if task.is_top_level() {
                archived = archived.saturating_add(1);
            }
        } else {
            has_any_parent |= task.parent_id.is_some();
            live.push(task);
        }
    }
    if live.is_empty() {
        return TabCounts {
            archived,
            ..TabCounts::default()
        };
    }

    let open_mask = open_all_mask(&live, has_any_parent);
    let today = now.date();
    let today_start = today.start_ms();
    let today_end = today.end_ms();
    let tomorrow_start = today.add_days(1).start_ms();
    let tomorrow_end = today.add_days(1).end_ms();
    let next7_end = today.add_days(6).end_ms();

    let mut all = 0u32;
    let mut today_count = 0u32;
    let mut tomorrow_count = 0u32;
    let mut next7_count = 0u32;
    for (&task, is_open) in live.iter().zip(open_mask) {
        if !is_open {
            continue;
        }
        all = all.saturating_add(1);
        if task.done {
            continue;
        }
        let due_day = task.due.map(LocalDateTime::date);
        if task.has_started(today) && due_day.is_none_or(|d| d >= today) {
            today_count = today_count.saturating_add(1);
        } else if let (Some(due), Some(d)) = (task.due, due_day)
            && (d < today || (today_start..=today_end).contains(&due.ms()))
        {
            today_count = today_count.saturating_add(1);
        }
        if let (Some(due), Some(d)) = (task.due, due_day) {
            if d >= today && (tomorrow_start..=tomorrow_end).contains(&due.ms()) {
                tomorrow_count = tomorrow_count.saturating_add(1);
            }
            if d < today || (today_start..=next7_end).contains(&due.ms()) {
                next7_count = next7_count.saturating_add(1);
            }
        }
    }

    TabCounts {
        all,
        archived,
        today: today_count,
        tomorrow: tomorrow_count,
        next7: next7_count,
    }
}

/// Which entries in `live` pass `filtered(scoped, Selection::View("all"))`:
/// incomplete roots and every task below one, matching `TaskTree::build`
/// (self-parents and cycles break at the lexicographically smallest id;
/// missing/archived parents stay unplaced).
fn open_all_mask(live: &[&ViewTask], has_any_parent: bool) -> Vec<bool> {
    if !has_any_parent {
        return live.iter().map(|task| !task.done).collect();
    }
    let n = live.len();
    let mut id_to_idx: HashMap<&str, usize> = HashMap::with_capacity(n);
    for (idx, task) in live.iter().enumerate() {
        id_to_idx.insert(task.id.as_str(), idx);
    }
    if id_to_idx.len() != n {
        // Synthetic duplicate-id input: fall back to `TaskTree::build` directly.
        let tree = TaskTree::build(live);
        let mut open_ids: HashSet<&str> = HashSet::new();
        for task in live {
            if !task.done && tree.is_root(&task.id) {
                open_ids.insert(task.id.as_str());
                if !tree.children_of(&task.id).is_empty() {
                    open_ids.extend(tree.descendant_ids(&task.id));
                }
            }
        }
        return live
            .iter()
            .map(|task| open_ids.contains(task.id.as_str()))
            .collect();
    }

    #[derive(Clone, Copy)]
    enum Link {
        Root,
        Missing,
        Parent(usize),
    }

    let mut links: Vec<Link> = live
        .iter()
        .enumerate()
        .map(|(idx, task)| match task.parent_id.as_deref() {
            None => Link::Root,
            Some(parent) => match id_to_idx.get(parent) {
                Some(&p) if p == idx => Link::Root,
                Some(&p) => Link::Parent(p),
                None => Link::Missing,
            },
        })
        .collect();

    // Break parent cycles at their lexicographically smallest id.
    let mut visit = vec![0u8; n];
    let mut path: Vec<usize> = Vec::new();
    for start in 0..n {
        if visit[start] != 0 || !matches!(links[start], Link::Parent(_)) {
            visit[start] = 2;
            continue;
        }
        path.clear();
        let mut cur = Some(start);
        while let Some(pos) = cur {
            match visit[pos] {
                2 => break,
                1 => {
                    if let Some(at) = path.iter().position(|&p| p == pos)
                        && let Some(&min_pos) =
                            path[at..].iter().min_by_key(|&&p| live[p].id.as_str())
                    {
                        links[min_pos] = Link::Root;
                    }
                    break;
                }
                _ => {}
            }
            visit[pos] = 1;
            path.push(pos);
            cur = match links[pos] {
                Link::Parent(p) => Some(p),
                Link::Root | Link::Missing => None,
            };
        }
        for &pos in &path {
            visit[pos] = 2;
        }
    }

    // 0 = unresolved, 1 = open (under an incomplete root), 2 = closed or unplaced.
    let mut status = vec![0u8; n];
    for start in 0..n {
        if status[start] != 0 {
            continue;
        }
        path.clear();
        let mut cur = start;
        let resolved = loop {
            if status[cur] != 0 {
                break status[cur];
            }
            path.push(cur);
            match links[cur] {
                Link::Root => break if live[cur].done { 2 } else { 1 },
                Link::Missing => break 2,
                Link::Parent(p) => cur = p,
            }
        };
        for &pos in &path {
            status[pos] = resolved;
        }
    }
    status.into_iter().map(|s| s == 1).collect()
}

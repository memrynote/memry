//! A task line ticked or unticked outside the app: which task rows follow it (desktop's
//! `reconcileTaskCheckboxesFromMarkdown`, `apps/desktop/src/main/tasks/reconcile-markdown-tasks.ts:68`).
//!
//! The checkbox in the file is the user's intent, but a disagreement alone is not: nothing
//! rewrites a note when its task is completed elsewhere (a synced peer, the CLI), so its line
//! can say `[ ]` for a done task for as long as nobody opens it. A line follows the file only
//! when the edit changed it. Desktop compares the file with the states of the bytes it last
//! acknowledged (`note_cache.task_checks`); here the body before the edit reached it is that
//! state, since an outside edit is fed only into a body that is not ahead of the file the row
//! named (`memry-desktop`'s `outside_edit`). A line the body had no state for follows the file
//! only when the file is newer than the task (`reconcile-markdown-tasks.ts:85-88`).
//!
//! Pure: the API layer reads the task rows and completes or reopens them.

use std::collections::HashMap;

use rusqlite::Connection;

use super::{NoteTaskLine, task_lines};
use crate::crdt::errors::CrdtError;
use crate::domain::reads;

/// A task line whose checkbox a change of the body left in another state than the body had.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EditedCheckbox {
    pub task_id: String,
    /// `true` completes the task, `false` reopens it.
    pub checked: bool,
    /// `false` when the body had no line for the task before the change.
    pub had_line: bool,
}

/// Each task id's checkbox in `lines`, in order of first appearance; a later line for the same
/// id overwrites the state, as `scanTaskCheckboxStates` reads a file.
pub fn checkbox_states(lines: &[NoteTaskLine]) -> Vec<(String, bool)> {
    let mut states: Vec<(String, bool)> = Vec::new();
    let mut slots: HashMap<&str, usize> = HashMap::new();
    for line in lines {
        match slots.get(line.task_id.as_str()) {
            Some(&slot) => states[slot].1 = line.checked,
            None => {
                slots.insert(&line.task_id, states.len());
                states.push((line.task_id.clone(), line.checked));
            }
        }
    }
    states
}

/// [`checkbox_states`] of the note's current body, or `None` when this vault holds no live note
/// by that id.
pub fn read_checkbox_states(
    conn: &Connection,
    note_id: &str,
) -> Result<Option<Vec<(String, bool)>>, CrdtError> {
    Ok(reads::note_blocks(conn, note_id)?.map(|blocks| checkbox_states(&task_lines(&blocks))))
}

/// The lines of `after` whose checkbox differs from `before`'s, or that `before` did not have.
pub fn edited_checkboxes(
    before: &[(String, bool)],
    after: &[(String, bool)],
) -> Vec<EditedCheckbox> {
    let before: HashMap<&str, bool> = before
        .iter()
        .map(|(id, checked)| (id.as_str(), *checked))
        .collect();
    after
        .iter()
        .filter_map(|(task_id, checked)| {
            let had = before.get(task_id.as_str()).copied();
            (had != Some(*checked)).then(|| EditedCheckbox {
                task_id: task_id.clone(),
                checked: *checked,
                had_line: had.is_some(),
            })
        })
        .collect()
}

/// Whether the task row follows `edit`: only when the two disagree, and, for a line the body
/// had no state for, only when the file (`file_modified_ms`) is newer than the task
/// (`task_modified_ms`, `None` when its stamp does not read).
pub fn follows(
    edit: &EditedCheckbox,
    completed: bool,
    task_modified_ms: Option<i64>,
    file_modified_ms: i64,
) -> bool {
    if completed == edit.checked {
        return false;
    }
    edit.had_line || task_modified_ms.is_some_and(|task| file_modified_ms > task)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn states(pairs: &[(&str, bool)]) -> Vec<(String, bool)> {
        pairs
            .iter()
            .map(|(id, checked)| ((*id).to_owned(), *checked))
            .collect()
    }

    fn edit(task_id: &str, checked: bool, had_line: bool) -> EditedCheckbox {
        EditedCheckbox {
            task_id: task_id.to_owned(),
            checked,
            had_line,
        }
    }

    #[test]
    fn only_a_line_the_change_flipped_or_added_is_edited() {
        let before = states(&[("a", false), ("b", false), ("gone", true)]);
        let after = states(&[("a", true), ("b", false), ("new", true)]);
        assert_eq!(
            edited_checkboxes(&before, &after),
            [edit("a", true, true), edit("new", true, false)]
        );
    }

    #[test]
    fn a_row_follows_an_edited_line_it_disagrees_with() {
        assert!(follows(&edit("a", true, true), false, Some(10), 0));
        assert!(follows(&edit("a", false, true), true, Some(10), 0));
        // Already what the line says.
        assert!(!follows(&edit("a", true, true), true, Some(10), 99));
    }

    #[test]
    fn a_line_the_body_had_no_state_for_follows_only_a_newer_file() {
        assert!(follows(&edit("a", true, false), false, Some(10), 11));
        assert!(!follows(&edit("a", true, false), false, Some(10), 10));
        assert!(!follows(&edit("a", true, false), false, None, 11));
    }
}

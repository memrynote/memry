//! The tasks a note carries, for the delete dialog's "also delete its tasks" (Electron's
//! `notes:get-carried-tasks`, `tasks/note-carried-tasks.ts`).
//!
//! A note holds a task as a `- [ ] Title {task:<id>}` line. Deleting the note removes the line
//! and nothing else: the task stays in Tasks. The dialog asks first, and this is what it asks
//! about.
//!
//! Only lines count, not linked notes. A task linked to the note from the Tasks view never lived
//! in it, and deleting the note must not take it. A task whose line is here but which is also
//! linked to a note that survives the delete is left out too: it still has a home.

use std::collections::HashSet;
use std::io::Read;

use memry_core::markdown::shared::task_block::scan_task_checkbox_states;
use serde::{Deserialize, Serialize};

use super::service::TasksService;
use crate::notes::error::NotesError;
use crate::session::OpenVault;
use crate::shell::file_open::OpenError;
use crate::vault::note_file::large_by_size;
use crate::vault::paths::open_vault_file;

/// `NoteCarriedTasksSchema`'s bounds.
const MAX_NOTES: usize = 10_000;
const MAX_FOLDERS: usize = 1_000;

/// `CarriedTasksInput`: the notes a delete is about to remove, by id, and folders by path
/// (every note under them).
#[derive(Debug, Clone, Default, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CarriedTasksInput {
    #[serde(default)]
    #[specta(optional)]
    pub note_ids: Option<Vec<String>>,
    #[serde(default)]
    #[specta(optional)]
    pub folder_paths: Option<Vec<String>>,
}

impl CarriedTasksInput {
    /// Whether it breaks a `NoteCarriedTasksSchema` bound, which the caller refuses.
    pub fn out_of_bounds(&self) -> bool {
        self.note_ids
            .as_ref()
            .is_some_and(|ids| ids.len() > MAX_NOTES)
            || self
                .folder_paths
                .as_ref()
                .is_some_and(|paths| paths.len() > MAX_FOLDERS)
    }
}

/// `CarriedTasksResponse`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CarriedTasksResponse {
    pub task_ids: Vec<String>,
}

/// `getCarriedTaskIds`: the live tasks whose line sits in one of the notes, in first-seen order,
/// minus those linked to a note that survives the delete.
pub fn carried_task_ids(
    open: &OpenVault,
    tasks: &TasksService,
    input: CarriedTasksInput,
) -> Result<CarriedTasksResponse, NotesError> {
    let note_ids = input.note_ids.unwrap_or_default();
    let folder_paths = input.folder_paths.unwrap_or_default();
    if note_ids.is_empty() && folder_paths.is_empty() {
        return Ok(CarriedTasksResponse {
            task_ids: Vec::new(),
        });
    }

    let files = open.vault.note_files();
    // Resolve explicit note ids and folder prefixes in one pooled read.
    let notes = files.resolve_delete_targets(&note_ids, &folder_paths)?;
    if notes.is_empty() {
        return Ok(CarriedTasksResponse {
            task_ids: Vec::new(),
        });
    }
    let deleting: HashSet<String> = notes.iter().map(|(id, _)| id.clone()).collect();

    let mut found: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for (_, path) in &notes {
        let Some(markdown) = carrier_markdown(open, path)? else {
            continue;
        };
        for (task_id, _) in scan_task_checkbox_states(&markdown) {
            if seen.insert(task_id.clone()) {
                found.push(task_id);
            }
        }
    }
    if found.is_empty() {
        return Ok(CarriedTasksResponse {
            task_ids: Vec::new(),
        });
    }

    // Check task liveness, linked notes, and surviving `note_files` rows in one pooled read.
    let task_ids = tasks.filter_carried_tasks(&found, &deleting)?;
    Ok(CarriedTasksResponse { task_ids })
}

/// The note file's text, `None` when it is gone, sits outside the vault (its task ids are not
/// this note's) or is over the note byte ceiling: such a file opens read-only and never reached
/// the editor, so no task line in it was ever converted.
fn carrier_markdown(open: &OpenVault, path: &str) -> Result<Option<String>, NotesError> {
    let mut file = match open_vault_file(&open.path, path) {
        Ok(Some(file)) => file,
        Ok(None) => return Ok(None),
        Err(OpenError::Outside) => {
            tracing::warn!(
                scope = "NoteCarriedTasks",
                "skipped a note file outside the vault"
            );
            return Ok(None);
        }
        Err(error) => return Err(error.into()),
    };
    if large_by_size(file.metadata()?.len()).is_some() {
        return Ok(None);
    }
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    Ok(Some(String::from_utf8_lossy(&bytes).into_owned()))
}

#[cfg(test)]
mod tests {
    use std::path::Path;
    use std::sync::Arc;

    use memry_core::api::auth::LocalDevice;
    use memry_core::api::tasks_write::NewTaskInput;
    use memry_core::crypto::sodium;
    use memry_core::domain::note_files::NoteFileStat;

    use super::*;
    use crate::registry::{AppConfig, VaultRegistry};
    use crate::session::{OpenSource, Session};

    struct Rig {
        _tmp: tempfile::TempDir,
        session: Session,
        open: OpenVault,
        device: LocalDevice,
    }

    impl Rig {
        fn new() -> Self {
            let tmp = tempfile::tempdir().unwrap();
            let vault_dir = tmp.path().join("vault");
            std::fs::create_dir_all(&vault_dir).unwrap();
            let registry =
                VaultRegistry::new(Arc::new(AppConfig::load(tmp.path().join("config.json"))));
            let session = Session::new(registry);
            let opened = session.open(&vault_dir, OpenSource::Select).unwrap();
            let (public, _) = sodium::sign_seed_keypair(&[11u8; 32]).unwrap();
            let device = LocalDevice::from_public_key(&public).unwrap();
            opened
                .vault
                .vault
                .tasks_for(&device)
                .ensure_inbox()
                .unwrap();
            Self {
                _tmp: tmp,
                session,
                open: opened.vault,
                device,
            }
        }

        fn tasks(&self) -> TasksService {
            TasksService::open_for(&self.open, &self.device)
        }

        fn write_note(&self, note_id: &str, rel_path: &str, markdown: &str) {
            let full = self.open.path.join(rel_path);
            if let Some(parent) = full.parent() {
                std::fs::create_dir_all(parent).unwrap();
            }
            std::fs::write(&full, markdown).unwrap();
            self.open
                .vault
                .note_files()
                .upsert_stat(NoteFileStat {
                    note_id: note_id.to_owned(),
                    path: rel_path.to_owned(),
                    file_type: "markdown".to_owned(),
                    mime_type: None,
                    file_size: Some(markdown.len() as i64),
                    content_hash: Some("h".to_owned()),
                    file_hash: Some("h".to_owned()),
                    indexed_at: 100,
                })
                .unwrap();
        }

        fn create_task(&self, title: &str, linked_notes: &[&str]) -> String {
            self.open
                .vault
                .tasks_for(&self.device)
                .create(NewTaskInput {
                    title: title.to_owned(),
                    project_id: "inbox".to_owned(),
                    status_id: None,
                    parent_id: None,
                    priority: 0,
                    description: None,
                    due_date: None,
                    due_time: None,
                    start_date: None,
                    repeat: None,
                    repeat_from: None,
                    tags: Vec::new(),
                    linked_note_ids: linked_notes.iter().map(|s| (*s).to_owned()).collect(),
                    linked_canvas_ids: Vec::new(),
                    source_note_id: None,
                    position: None,
                })
                .unwrap()
                .created[0]
                .clone()
        }
    }

    impl Drop for Rig {
        fn drop(&mut self) {
            self.session.close();
        }
    }

    /// Reference implementation of the pre-optimization `carried_task_ids` for parity assertions.
    fn reference_carried(
        open: &OpenVault,
        tasks: &TasksService,
        input: &CarriedTasksInput,
    ) -> Vec<String> {
        let note_ids = input.note_ids.clone().unwrap_or_default();
        let folder_paths = input.folder_paths.clone().unwrap_or_default();
        let files = open.vault.note_files();
        let mut notes: Vec<(String, String)> = Vec::new();
        let mut deleting: HashSet<String> = HashSet::new();
        for note_id in &note_ids {
            if let Some(row) = files.by_id(note_id).unwrap()
                && deleting.insert(row.note_id.clone())
            {
                notes.push((row.note_id, row.path));
            }
        }
        if !folder_paths.is_empty() {
            let mut all = files.list_paths().unwrap();
            all.sort_by(|a, b| a.1.cmp(&b.1));
            for folder in &folder_paths {
                let prefix = format!("{}/", folder.trim_end_matches('/'));
                for (id, path) in all.iter().filter(|(_, p)| p.starts_with(&prefix)) {
                    if deleting.insert(id.clone()) {
                        notes.push((id.clone(), path.clone()));
                    }
                }
            }
        }
        let mut found = Vec::new();
        let mut seen = HashSet::new();
        for (_, path) in &notes {
            let Some(md) = carrier_markdown(open, path).unwrap() else {
                continue;
            };
            for (tid, _) in scan_task_checkbox_states(&md) {
                if seen.insert(tid.clone()) {
                    found.push(tid);
                }
            }
        }
        let mut out = Vec::new();
        for tid in found {
            let Some(task) = tasks.get(&tid).unwrap() else {
                continue;
            };
            let homed = task
                .task
                .linked_note_ids
                .iter()
                .any(|nid| !deleting.contains(nid) && files.by_id(nid).unwrap().is_some());
            if !homed {
                out.push(tid);
            }
        }
        out
    }

    #[test]
    fn carried_task_ids_handles_folders_surviving_links_states_and_order() {
        let rig = Rig::new();
        let tasks = rig.tasks();

        // Empty inputs
        assert_eq!(
            carried_task_ids(&rig.open, &tasks, CarriedTasksInput::default())
                .unwrap()
                .task_ids,
            Vec::<String>::new()
        );

        let t_only_deleted = rig.create_task("Only in deleted", &["n_work_1"]);
        let t_linked_surviving =
            rig.create_task("Also linked to survivor", &["n_work_1", "n_keep"]);
        let t_linked_both_deleted =
            rig.create_task("Linked to two deleted", &["n_work_1", "n_extra"]);
        let t_linked_dangling = rig.create_task("Linked to missing note", &["n_gone"]);
        let t_completed = rig.create_task("Completed carried", &[]);
        tasks
            .complete(crate::tasks::write_contract::TaskCompleteInput {
                id: t_completed.clone(),
                completed_at: None,
                record_only: None,
            })
            .unwrap();
        let t_archived = rig.create_task("Archived carried", &[]);
        tasks.set_archived(&t_archived, true).unwrap();
        let t_deleted = rig.create_task("Deleted task", &[]);
        tasks
            .delete(
                &t_deleted,
                crate::tasks::write_contract::TaskSubtasks::Delete,
            )
            .unwrap();
        let t_sibling = rig.create_task("In sibling Work2", &[]);

        rig.write_note("n_keep", "Keep.md", "Survivor\n");
        rig.write_note(
            "n_extra",
            "Extra.md",
            &format!(
                "- [ ] Both {{task:{t_linked_both_deleted}}}\n- [ ] Dup {{task:{t_only_deleted}}}\n"
            ),
        );
        rig.write_note(
            "n_work_1",
            "Work/a.md",
            &format!(
                "- [ ] One {{task:{t_only_deleted}}}\n\
                 - [ ] Homed {{task:{t_linked_surviving}}}\n\
                 - [ ] Dangling {{task:{t_linked_dangling}}}\n\
                 - [ ] Ghost {{task:nonexistent-task}}\n\
                 - [ ] Deleted {{task:{t_deleted}}}\n"
            ),
        );
        rig.write_note(
            "n_work_deep",
            "Work/sub/b.md",
            &format!(
                "- [x] Done {{task:{t_completed}}}\n\
                 - [ ] Arch {{task:{t_archived}}}\n\
                 - [ ] Repeat {{task:{t_only_deleted}}}\n"
            ),
        );
        // Sibling prefix traps: none of these must match folder "Work"!
        rig.write_note(
            "n_work2",
            "Work2/trap.md",
            &format!("- [ ] Trap {{task:{t_sibling}}}\n"),
        );
        rig.write_note(
            "n_work_dash",
            "Work-2/trap.md",
            &format!("- [ ] Trap {{task:{t_sibling}}}\n"),
        );
        rig.write_note(
            "n_work0",
            "Work0/trap.md",
            &format!("- [ ] Trap {{task:{t_sibling}}}\n"),
        );

        let input = CarriedTasksInput {
            note_ids: Some(vec![
                "n_missing".to_owned(),
                "n_extra".to_owned(),
                "n_extra".to_owned(),
            ]),
            folder_paths: Some(vec!["Work///".to_owned(), "NoSuchFolder".to_owned()]),
        };
        let got = carried_task_ids(&rig.open, &tasks, input.clone())
            .unwrap()
            .task_ids;
        let expected = reference_carried(&rig.open, &tasks, &input);
        assert_eq!(got, expected);
        assert_eq!(
            got,
            vec![
                t_linked_both_deleted,
                t_only_deleted,
                t_linked_dangling,
                t_completed,
                t_archived,
            ]
        );
        assert!(!got.contains(&t_linked_surviving));
        assert!(!got.contains(&t_deleted));
        assert!(!got.contains(&t_sibling));
        let _ = Path::new("");
    }

    #[test]
    fn carried_task_ids_handles_over_500_chunk_boundaries() {
        let rig = Rig::new();
        let tasks = rig.tasks();

        // Create 520 surviving notes, 520 deleting notes, and 520 tasks (half homed, half carried).
        let mut deleting_ids = Vec::with_capacity(520);
        let mut expected_carried = Vec::with_capacity(260);
        for i in 0..520 {
            let keep_id = format!("keep-{i:04}");
            rig.write_note(&keep_id, &format!("keep/k-{i:04}.md"), "keep\n");
            let linked: Vec<&str> = if i % 2 == 0 { vec![&keep_id] } else { vec![] };
            let tid = rig.create_task(&format!("Task {i}"), &linked);
            if i % 2 != 0 {
                expected_carried.push(tid.clone());
            }
            let del_id = format!("del-{i:04}");
            rig.write_note(
                &del_id,
                &format!("del/d-{i:04}.md"),
                &format!("- [ ] Task {i} {{task:{tid}}}\n"),
            );
            deleting_ids.push(del_id);
        }

        let input = CarriedTasksInput {
            note_ids: Some(deleting_ids),
            folder_paths: None,
        };
        let got = carried_task_ids(&rig.open, &tasks, input).unwrap().task_ids;
        assert_eq!(got, expected_carried);
    }
}

//! A task line ticked or unticked in another editor completes or reopens its task, under the
//! running vault tier with the watcher (`reconcileTaskCheckboxesFromMarkdown`,
//! `apps/desktop/src/main/vault/watcher.ts:1483`): only a line the edit changed, so a task
//! completed elsewhere, whose line the note still shows open, stays done.

#[allow(unused_imports)]
use crate::index_support;
#[allow(unused_imports)]
use crate::vault_env;

use memry_core::api::tasks::Tasks;
use memry_core::api::tasks_write::NewTaskInput;
use memry_desktop::notes::create::NewNoteFile;
use memry_desktop::notes::service::NotesService;

use crate::notes_outside_tags::{edited_outside, opened};
use crate::tasks_service::draft;
use index_support::until;
use vault_env::QUIET;

fn new_task(tasks: &Tasks, project: &str, title: &str) -> String {
    let change = tasks
        .create(NewTaskInput {
            title: title.to_owned(),
            project_id: project.to_owned(),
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
            linked_note_ids: Vec::new(),
            linked_canvas_ids: Vec::new(),
            source_note_id: None,
            position: None,
        })
        .unwrap();
    change.created[0].clone()
}

fn done(tasks: &Tasks, id: &str) -> bool {
    tasks
        .get(id.to_owned())
        .unwrap()
        .expect("a live task")
        .completed_at
        .is_some()
}

fn line(checked: bool, title: &str, id: &str) -> String {
    let mark = if checked { 'x' } else { ' ' };
    format!("- [{mark}] {title} {{task:{id}}}\n")
}

#[test]
fn a_checkbox_ticked_or_unticked_outside_completes_or_reopens_only_its_own_task() {
    let (mut e, store) = opened();
    let tasks = e.core().tasks(store.clone()).unwrap();
    let project = tasks.create_project(draft("Work")).unwrap();
    let plan = new_task(&tasks, &project, "Plan");
    let ship = new_task(&tasks, &project, "Ship");
    let later = new_task(&tasks, &project, "Later");
    let notes = NotesService::new(e.tier.clone(), store);
    let open = e.session.current().unwrap();
    let body = |plan_done: bool| line(plan_done, "Plan", &plan) + &line(false, "Ship", &ship);
    let note = NewNoteFile {
        title: "Day".into(),
        content: body(false),
        ..NewNoteFile::default()
    };
    let id = notes.create(&open, note).unwrap().id;
    std::thread::sleep(QUIET);
    e.drain();

    // Completed from the Tasks view: the note's line still says `[ ]`.
    tasks
        .complete(ship.clone(), "2026-03-10T09:30:00".to_owned())
        .unwrap();
    assert!(done(&tasks, &ship));

    // `Plan` ticked in another editor; `Ship`'s line is as the note had it.
    edited_outside(&mut e, &id, "Day.md", &body(true));
    until("Plan completed from its line", || done(&tasks, &plan));
    assert!(
        done(&tasks, &ship),
        "a line the edit did not change reopens nothing"
    );

    // Unticked again.
    edited_outside(&mut e, &id, "Day.md", &body(false));
    until("Plan reopened from its line", || !done(&tasks, &plan));
    assert!(done(&tasks, &ship));

    // A ticked line the note never had, written after the task last changed.
    let added = body(false) + &line(true, "Later", &later);
    edited_outside(&mut e, &id, "Day.md", &added);
    until("Later completed from its new line", || done(&tasks, &later));
    assert!(!done(&tasks, &plan));
    assert!(done(&tasks, &ship));
}

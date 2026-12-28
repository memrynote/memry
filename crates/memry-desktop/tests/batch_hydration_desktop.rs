//! Integration parity tests for zero-migration batched hydration in desktop kernel & MCP:
//! - `TasksService::project_contents` / `project_contents_many` & MCP `vault_list_projects`
//! - `attachments::list_vault`
//! - MCP `vault_read_canvas` across all 5 entity types (note, file, task, project, calendar_event)

use std::fs;
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use memry_core::api::calendar_records::CalendarEventDraft;
use memry_core::api::tasks_write::NewTaskInput;
use memry_core::domain::note_files::NoteFileStat;
use memry_core::domain::projects::{self, LinkItemType};
use memry_desktop::attachments;
use memry_desktop::canvas::service::{CanvasCreateInput, CanvasService};
use memry_desktop::tasks::service::TasksService;
use serde_json::{Value, json};

use crate::agent_read_notes::{App, app};
use crate::tasks_service::draft;

fn card(id: &str, entity_type: &str, entity_id: &str) -> Value {
    json!({
        "id": id,
        "type": "rectangle",
        "x": 10,
        "y": 20,
        "width": 200,
        "height": 80,
        "customData": { "entityType": entity_type, "entityId": entity_id }
    })
}

fn seed_canvas(app: &App, title: &str, elements: Value) -> String {
    let open = app.e.session.current().unwrap();
    let service = CanvasService::open(&open, Arc::clone(&app.store)).unwrap();
    let input = CanvasCreateInput {
        title: Some(title.to_owned()),
        scene: Some(json!({ "type": "excalidraw", "elements": elements }).to_string()),
        ..CanvasCreateInput::default()
    };
    service.create(&input, 1_000).unwrap().canvas.summary.id
}

#[tokio::test(flavor = "multi_thread")]
async fn vault_read_canvas_resolves_all_five_entity_kinds_and_edge_cases() {
    let app = app();
    let open = app.e.session.current().unwrap();
    let alpha = app.id_of("Work/alpha.md");

    // 1. Live PDF file present on disk.
    let pdf_live = "pdf-live-001";
    let pdf_live_path = "Work/spec.pdf";
    fs::write(open.path.join(pdf_live_path), b"%PDF-1.4\n").unwrap();
    // 2. Synced PDF missing on disk WITH `attachment_id` (pending download -> NOT missing).
    let pdf_pending = "pdf-pend-001";
    // 3. PDF missing on disk WITHOUT `attachment_id` (-> missing).
    let pdf_gone = "pdf-gone-001";
    open.vault
        .db_handle()
        .call_blocking(|conn| {
            for (id, title, path, att) in [
                (pdf_live, "Spec PDF", pdf_live_path, None),
                (pdf_pending, "Pending PDF", "Work/pending.pdf", Some("att-1")),
                (pdf_gone, "Gone PDF", "Work/gone.pdf", None),
            ] {
                conn.execute(
                    "INSERT INTO notes (id, title, file_type, attachment_id, deleted_at)
                     VALUES (?1, ?2, 'pdf', ?3, NULL)",
                    rusqlite::params![id, title, att],
                )
                .unwrap();
                conn.execute(
                    "INSERT INTO note_files (note_id, path, file_type, file_size, local_only, indexed_at)
                     VALUES (?1, ?2, 'pdf', 12, 0, 100)",
                    rusqlite::params![id, path],
                )
                .unwrap();
            }
            Ok(())
        })
        .unwrap();

    // 4. Tasks & Projects (active + archived).
    let tasks_api = open.vault.tasks(Arc::clone(&app.store)).unwrap();
    let proj_active = tasks_api.create_project(draft("ActiveProj")).unwrap();
    let proj_arch = tasks_api.create_project(draft("ArchivedProj")).unwrap();
    let tasks_svc = TasksService::open(&open, Arc::clone(&app.store)).unwrap();
    tasks_svc.archive_project(&proj_arch).unwrap();

    let task_id = tasks_api
        .create(NewTaskInput {
            title: "Ship batching".to_owned(),
            project_id: proj_active.clone(),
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
        .unwrap()
        .created[0]
        .clone();

    // 5. Calendar event.
    let cal = open.vault.calendar(Arc::clone(&app.store)).unwrap();
    let event = cal
        .create_event(CalendarEventDraft {
            title: "Design Review".to_owned(),
            description: None,
            location: None,
            start_at: "2026-06-01T10:00:00Z".to_owned(),
            end_at: Some("2026-06-01T11:00:00Z".to_owned()),
            timezone: "UTC".to_owned(),
            is_all_day: false,
            target_calendar_id: None,
            color: None,
            reminders_json: None,
        })
        .unwrap();

    let canvas_id = seed_canvas(
        &app,
        "AllKinds",
        json!([
            card("c1", "note", &alpha),
            card("c2", "note", &alpha), // duplicate card
            card("c3", "file", pdf_live),
            card("c4", "file", pdf_pending),
            card("c5", "file", pdf_gone),
            card("c6", "file", &alpha), // markdown note referenced as file -> missing
            card("c7", "task", &task_id),
            card("c8", "task", "ghost-task"),
            card("c9", "project", &proj_active),
            card("c10", "project", &proj_arch),
            card("c11", "project", "ghost-proj"),
            card("c12", "calendar_event", &event.id),
            card("c13", "calendar_event", "ghost-evt"),
        ]),
    );

    let read = app
        .ok("vault_read_canvas", json!({ "id": canvas_id }))
        .await;
    let items = read["items"].as_array().unwrap();
    // `scene_refs::summarize` deduplicates identical `(entity_type, entity_id)` cards (`c1`/`c2`).
    assert_eq!(items.len(), 12);
    assert_eq!(
        items[0],
        json!({ "entity_type": "note", "entity_id": alpha, "title": "alpha", "missing": false })
    );
    assert_eq!(
        items[1],
        json!({ "entity_type": "file", "entity_id": pdf_live, "title": "Spec PDF", "missing": false })
    );
    assert_eq!(
        items[2],
        json!({ "entity_type": "file", "entity_id": pdf_pending, "title": "Pending PDF", "missing": false })
    );
    assert_eq!(
        items[3],
        json!({ "entity_type": "file", "entity_id": pdf_gone, "title": null, "missing": true })
    );
    assert_eq!(
        items[4],
        json!({ "entity_type": "file", "entity_id": alpha, "title": null, "missing": true })
    );
    assert_eq!(
        items[5],
        json!({ "entity_type": "task", "entity_id": task_id, "title": "Ship batching", "missing": false })
    );
    assert_eq!(
        items[6],
        json!({ "entity_type": "task", "entity_id": "ghost-task", "title": null, "missing": true })
    );
    assert_eq!(
        items[7],
        json!({ "entity_type": "project", "entity_id": proj_active, "title": "ActiveProj", "missing": false })
    );
    assert_eq!(
        items[8],
        json!({ "entity_type": "project", "entity_id": proj_arch, "title": "ArchivedProj", "missing": false })
    );
    assert_eq!(
        items[9],
        json!({ "entity_type": "project", "entity_id": "ghost-proj", "title": null, "missing": true })
    );
    assert_eq!(
        items[10],
        json!({ "entity_type": "calendar_event", "entity_id": event.id, "title": "Design Review", "missing": false })
    );
    assert_eq!(
        items[11],
        json!({ "entity_type": "calendar_event", "entity_id": "ghost-evt", "title": null, "missing": true })
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn vault_list_projects_matches_project_contents_and_filters_unopenable_files() {
    let app = app();
    let open = app.e.session.current().unwrap();
    let alpha = app.id_of("Work/alpha.md");
    let tasks_api = open.vault.tasks(Arc::clone(&app.store)).unwrap();
    let p1 = tasks_api.create_project(draft("HubOne")).unwrap();
    let p2 = tasks_api.create_project(draft("HubTwo")).unwrap();

    // Create a note whose `note_files` row points to a missing file on disk,
    // plus a live calendar event.
    let ghost_note = open
        .vault
        .notes_writer(Arc::clone(&app.store))
        .unwrap()
        .create("MissingDisk".to_owned(), None)
        .unwrap();
    open.vault
        .note_files()
        .upsert_stat(NoteFileStat {
            note_id: ghost_note.clone(),
            path: "MissingDisk.md".to_owned(),
            file_type: "markdown".to_owned(),
            mime_type: None,
            file_size: None,
            content_hash: None,
            file_hash: None,
            indexed_at: 0,
        })
        .unwrap();

    let cal = open.vault.calendar(Arc::clone(&app.store)).unwrap();
    let evt = cal
        .create_event(CalendarEventDraft {
            title: "Milestone".to_owned(),
            description: None,
            location: None,
            start_at: "2026-07-01T09:00:00Z".to_owned(),
            end_at: None,
            timezone: "UTC".to_owned(),
            is_all_day: false,
            target_calendar_id: None,
            color: None,
            reminders_json: None,
        })
        .unwrap();

    let (p1_c, p2_c, alpha_c, ghost_c, evt_c) = (
        p1.clone(),
        p2.clone(),
        alpha.clone(),
        ghost_note.clone(),
        evt.id.clone(),
    );
    open.vault
        .db_handle()
        .call_blocking(move |conn| {
            projects::link(conn, &p1_c, LinkItemType::Note, &alpha_c, "dev", 1)?;
            projects::link(conn, &p1_c, LinkItemType::Note, &ghost_c, "dev", 2)?;
            projects::link(conn, &p1_c, LinkItemType::CalendarEvent, &evt_c, "dev", 3)?;
            projects::link(conn, &p2_c, LinkItemType::Note, &ghost_c, "dev", 4)?;
            Ok(())
        })
        .unwrap();

    let listed = app.ok("vault_list_projects", json!({})).await;
    let rows = listed.as_array().unwrap();
    let row_p1 = rows.iter().find(|r| r["id"] == json!(p1)).unwrap();
    let row_p2 = rows.iter().find(|r| r["id"] == json!(p2)).unwrap();
    assert_eq!(
        row_p1["linked_counts"],
        json!({ "notes": 1, "files": 0, "events": 1 })
    );
    assert_eq!(
        row_p2["linked_counts"],
        json!({ "notes": 0, "files": 0, "events": 0 })
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn attachments_list_vault_batches_titles_and_matches_listed_by_id_semantics() {
    let app = app();
    let open = app.e.session.current().unwrap();
    let alpha = app.id_of("Work/alpha.md");

    // Seed: a deleted note with a note_files row, a live note without a note_files row,
    // and a journal entry with a note_files row — all three must resolve to `None` title.
    open.vault
        .db_handle()
        .call_blocking(|conn| {
            conn.execute(
                "INSERT INTO notes (id, title, file_type, deleted_at)
                 VALUES ('del-owner', 'Deleted Owner', 'markdown', 100),
                        ('unfiled-owner', 'Unfiled Owner', 'markdown', NULL)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO note_files (note_id, path, file_type, file_size, local_only, indexed_at)
                 VALUES ('del-owner', 'del.md', 'markdown', 5, 0, 100)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO journal_entries (id, date, deleted_at)
                 VALUES ('journal-owner', '2026-04-01', NULL)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO note_files (note_id, path, file_type, file_size, local_only, indexed_at)
                 VALUES ('journal-owner', 'journal/2026-04-01.md', 'markdown', 5, 0, 100)",
                [],
            )
            .unwrap();
            Ok(())
        })
        .unwrap();

    let attach_root = open.path.join("attachments");
    let now = SystemTime::now();
    for (idx, owner) in [
        alpha.as_str(),
        "del-owner",
        "unfiled-owner",
        "journal-owner",
        "orphan-owner",
    ]
    .into_iter()
    .enumerate()
    {
        let dir = attach_root.join(owner);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join(format!("a{idx}-doc.pdf"));
        fs::write(&path, b"%PDF-1.4\n").unwrap();
        let mtime = now - Duration::from_secs((10 - idx as u64) * 60);
        let file = fs::File::options().write(true).open(&path).unwrap();
        file.set_modified(mtime).unwrap();
    }
    // Empty folder should be skipped cleanly.
    fs::create_dir_all(attach_root.join("empty-owner")).unwrap();

    let entries = attachments::list_vault(&open).unwrap();
    assert_eq!(entries.len(), 5);
    // Newest first (highest idx had latest mtime).
    let owners: Vec<&str> = entries.iter().map(|e| e.owner_note_id.as_str()).collect();
    assert_eq!(
        owners,
        [
            "orphan-owner",
            "journal-owner",
            "unfiled-owner",
            "del-owner",
            alpha.as_str()
        ]
    );
    let by_owner = |id: &str| {
        entries
            .iter()
            .find(|e| e.owner_note_id == id)
            .unwrap()
            .owner_note_title
            .as_deref()
    };
    assert_eq!(by_owner(&alpha), Some("alpha"));
    assert_eq!(by_owner("del-owner"), None);
    assert_eq!(by_owner("unfiled-owner"), None);
    assert_eq!(by_owner("journal-owner"), None);
    assert_eq!(by_owner("orphan-owner"), None);
}

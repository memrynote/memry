//! A deleted note leaves every project (desktop's
//! `cleanupProjectLinksForDeletedNote`,
//! `packages/domain-tasks/src/commands-projects.ts:209`, called by
//! `deleteNoteCommand`, `apps/desktop/src/main/notes/domain.ts:165`), through
//! `notes::delete`, the write `NotesWriter::delete` makes, against real SQLite.

use memry_core::domain::notes::{self, NewNote};
use memry_core::domain::projects::{self, LinkItemType, NewProject, TaskDisposition};
use memry_core::storage::repositories::sync_items;
use memry_core::storage::{Db, open_data};
use rusqlite::{Connection, params};
use serde_json::Value;

const NOW: i64 = 1_760_000_000_000;
const DEVICE: &str = "device-a";

fn open(label: &str) -> Db {
    let dir = tempfile::Builder::new()
        .prefix(&format!("memry-note-delete-projects-{label}-"))
        .tempdir()
        .expect("the scratch directory")
        .keep();
    open_data(&dir.join("data.db")).expect("open data.db")
}

fn create_project(conn: &Connection, id: &str) {
    let project = NewProject {
        id: Some(id),
        name: id,
        description: None,
        color: None,
        icon: None,
        statuses: None,
    };
    projects::create(conn, &project, DEVICE, NOW).expect("create the project");
}

fn create_note(conn: &Connection, id: &str) {
    let note = NewNote {
        id,
        title: id,
        folder_path: None,
        content: "",
        tags: &[],
        properties: None,
        emoji: None,
    };
    notes::create(conn, &note, DEVICE, NOW).expect("create the note");
}

fn link(conn: &Connection, project_id: &str, item_type: LinkItemType, note_id: &str) {
    projects::link(conn, project_id, item_type, note_id, DEVICE, NOW + 1)
        .expect("link the note")
        .expect("a new link writes the project");
}

fn home(conn: &Connection, project_id: &str, note_id: &str) {
    projects::set_home_note(conn, project_id, Some(note_id), DEVICE, NOW + 1)
        .expect("set the home note");
}

/// The item ids of a project's links.
fn linked(conn: &Connection, project_id: &str) -> Vec<String> {
    projects::links(conn, project_id)
        .expect("the links")
        .into_iter()
        .map(|link| link.item_id)
        .collect()
}

fn home_of(conn: &Connection, project_id: &str) -> Option<String> {
    projects::get(conn, project_id)
        .expect("read the project")
        .expect("a live project")
        .home_note_id
}

/// The project payload a push sends, which is all a peer learns from.
fn payload(conn: &Connection, project_id: &str) -> Value {
    let raw = sync_items::push_payload(conn, "project", project_id)
        .expect("read the row")
        .expect("a payload");
    serde_json::from_str(&raw).expect("valid JSON")
}

fn payload_links(conn: &Connection, project_id: &str) -> Vec<String> {
    payload(conn, project_id)["links"]
        .as_array()
        .expect("a links array")
        .iter()
        .filter_map(|entry| entry["itemId"].as_str().map(str::to_owned))
        .collect()
}

/// Forgets every queued change, as a push would.
fn drain(conn: &Connection) {
    conn.execute("DELETE FROM outbox", [])
        .expect("drain the queue");
}

fn queued(conn: &Connection, item_id: &str) -> Vec<String> {
    let mut statement = conn
        .prepare("SELECT op FROM outbox WHERE item_id = ?1 ORDER BY id")
        .expect("prepare");
    statement
        .query_map(params![item_id], |row| row.get(0))
        .expect("query")
        .collect::<Result<_, _>>()
        .expect("rows")
}

#[test]
fn a_deleted_note_leaves_every_projects_links_and_home_and_queues_each_project() {
    let db = open("leave");
    db.call_blocking(|conn| {
        for id in ["linked-home", "linked-twice", "home-only", "untouched"] {
            create_project(conn, id);
        }
        create_note(conn, "n1");
        create_note(conn, "n2");
        link(conn, "linked-home", LinkItemType::Note, "n1");
        home(conn, "linked-home", "n1");
        // A hub import may hold a markdown note as `file`; it goes too.
        link(conn, "linked-twice", LinkItemType::File, "n1");
        link(conn, "linked-twice", LinkItemType::Note, "n2");
        home(conn, "home-only", "n1");
        link(conn, "untouched", LinkItemType::Note, "n2");
        home(conn, "untouched", "n2");
        drain(conn);

        notes::delete(conn, "n1", DEVICE, NOW + 2)?.acknowledge();

        assert!(linked(conn, "linked-home").is_empty());
        assert_eq!(linked(conn, "linked-twice"), ["n2"]);
        assert_eq!(linked(conn, "untouched"), ["n2"]);
        assert_eq!(home_of(conn, "linked-home"), None);
        assert_eq!(home_of(conn, "home-only"), None);
        assert_eq!(home_of(conn, "untouched").as_deref(), Some("n2"));

        assert!(payload_links(conn, "linked-home").is_empty());
        assert_eq!(payload_links(conn, "linked-twice"), ["n2"]);
        assert_eq!(payload(conn, "linked-home")["homeNoteId"], Value::Null);
        assert_eq!(payload(conn, "home-only")["homeNoteId"], Value::Null);

        for touched in ["linked-home", "linked-twice", "home-only"] {
            assert_eq!(
                queued(conn, touched),
                ["upsert"],
                "{touched} is queued once"
            );
        }
        assert!(queued(conn, "untouched").is_empty());
        assert_eq!(queued(conn, "n1"), ["delete"]);
        Ok(())
    })
    .expect("the scenario");
}

#[test]
fn a_deleted_project_that_named_the_note_home_does_not_block_the_delete() {
    let db = open("deleted-project");
    db.call_blocking(|conn| {
        create_project(conn, "gone");
        create_note(conn, "n1");
        home(conn, "gone", "n1");
        projects::delete(conn, "gone", TaskDisposition::Delete, DEVICE, NOW + 2)?.acknowledge();
        drain(conn);

        notes::delete(conn, "n1", DEVICE, NOW + 3)?.acknowledge();

        assert!(queued(conn, "gone").is_empty());
        assert_eq!(queued(conn, "n1"), ["delete"]);
        Ok(())
    })
    .expect("the scenario");
}

#[test]
fn a_project_the_home_clear_cannot_edit_does_not_block_the_delete() {
    let db = open("unreadable");
    db.call_blocking(|conn| {
        create_project(conn, "unreadable");
        create_project(conn, "readable");
        create_note(conn, "n1");
        home(conn, "unreadable", "n1");
        home(conn, "readable", "n1");
        link(conn, "readable", LinkItemType::Note, "n1");
        // A payload this build cannot edit, as a newer build's may be.
        conn.execute(
            "UPDATE sync_items SET payload = 'not json'
              WHERE item_type = 'project' AND item_id = 'unreadable'",
            [],
        )
        .expect("corrupt the payload");
        drain(conn);

        notes::delete(conn, "n1", DEVICE, NOW + 2)?.acknowledge();

        let deleted: bool = conn
            .query_row(
                "SELECT deleted_at IS NOT NULL FROM sync_items
                  WHERE item_type = 'note' AND item_id = 'n1'",
                [],
                |row| row.get(0),
            )
            .expect("the note row");
        assert!(deleted, "the note is deleted");
        assert_eq!(queued(conn, "n1"), ["delete"]);
        assert!(linked(conn, "readable").is_empty());
        assert_eq!(home_of(conn, "readable"), None);
        assert_eq!(queued(conn, "readable"), ["upsert"]);
        assert!(queued(conn, "unreadable").is_empty());
        Ok(())
    })
    .expect("the scenario");
}

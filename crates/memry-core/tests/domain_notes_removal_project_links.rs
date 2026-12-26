//! A note deleted outside the app leaves every project, as a delete in the app does
//! (`tests/domain_notes_delete_project_links.rs`): its file removed from the disk
//! ([`identity::removed`], what the vault tier's watcher asks through
//! `NotesWriter::file_removed`) or moved where it is a journal day ([`identity::crossed`]).
//! Electron's watcher drops only the note's task links (`vault/watcher.ts:1667-1674`), so its
//! projects keep a link and a home note naming a deleted note, and push both to every device.

#![cfg(feature = "markdown")]

#[allow(unused_imports)]
use crate::note_identity_support;

use memry_core::domain::notes::identity::{self, Crossing, Removed};
use memry_core::domain::projects::{self, LinkItemType, NewProject};
use memry_core::markdown::convert::api::Converter;
use memry_core::markdown::schema::callout_types::CalloutTypes;
use memry_core::storage::Db;
use memry_core::storage::repositories::sync_items;
use note_identity_support::{DEVICE, NOW, clear_outbox, create, deleted, give_row, open, run};
use rusqlite::params;
use serde_json::Value;

fn create_project(db: &Db, id: &str) {
    let project = NewProject {
        id: Some(id),
        name: id,
        description: None,
        color: None,
        icon: None,
        statuses: None,
    };
    run(db, |conn| {
        projects::create(conn, &project, DEVICE, NOW).map(drop)
    });
}

fn link(db: &Db, project_id: &str, note_id: &str) {
    run(db, |conn| {
        projects::link(conn, project_id, LinkItemType::Note, note_id, DEVICE, NOW)
    })
    .expect("a new link writes the project");
}

fn home(db: &Db, project_id: &str, note_id: &str) {
    run(db, |conn| {
        projects::set_home_note(conn, project_id, Some(note_id), DEVICE, NOW).map(drop)
    });
}

/// Projects `linked` (links `n1`, its home note), `home-only` (its home note) and `other`
/// (links and homes `n2`), with nothing queued.
fn projects_naming_n1(label: &str) -> Db {
    let db = open(label);
    for id in ["linked", "home-only", "other"] {
        create_project(&db, id);
    }
    create(&db, "n1", "2025-01-06", None);
    create(&db, "n2", "Other", None);
    link(&db, "linked", "n1");
    home(&db, "linked", "n1");
    home(&db, "home-only", "n1");
    link(&db, "other", "n2");
    home(&db, "other", "n2");
    clear_outbox(&db);
    db
}

fn linked(db: &Db, project_id: &str) -> Vec<String> {
    run(db, |conn| projects::links(conn, project_id))
        .into_iter()
        .map(|link| link.item_id)
        .collect()
}

fn home_of(db: &Db, project_id: &str) -> Option<String> {
    run(db, |conn| projects::get(conn, project_id))
        .expect("a live project")
        .home_note_id
}

/// The project payload a push sends, which is all a peer learns from.
fn payload(db: &Db, project_id: &str) -> Value {
    let raw = run(db, |conn| {
        sync_items::push_payload(conn, "project", project_id)
    })
    .expect("a payload");
    serde_json::from_str(&raw).expect("valid JSON")
}

fn queued(db: &Db, item_id: &str) -> Vec<String> {
    run(db, |conn| {
        let mut statement = conn
            .prepare("SELECT op FROM outbox WHERE item_id = ?1 ORDER BY id")
            .expect("prepare");
        let ops = statement
            .query_map(params![item_id], |row| row.get(0))
            .expect("query")
            .collect::<Result<_, _>>()
            .expect("rows");
        Ok(ops)
    })
}

/// `n1` left `linked` and `home-only`, in the payloads queued with its delete; `other` is
/// untouched.
fn assert_left_its_projects(db: &Db) {
    assert!(deleted(db, "n1"));
    assert!(linked(db, "linked").is_empty());
    assert_eq!(home_of(db, "linked"), None);
    assert_eq!(home_of(db, "home-only"), None);
    assert_eq!(payload(db, "linked")["links"], Value::Array(Vec::new()));
    assert_eq!(payload(db, "linked")["homeNoteId"], Value::Null);
    assert_eq!(payload(db, "home-only")["homeNoteId"], Value::Null);
    for touched in ["linked", "home-only"] {
        assert_eq!(queued(db, touched), ["upsert"], "{touched} is queued once");
    }
    assert_eq!(linked(db, "other"), ["n2"]);
    assert_eq!(home_of(db, "other").as_deref(), Some("n2"));
    assert!(queued(db, "other").is_empty());
    assert_eq!(queued(db, "n1"), ["delete"]);
}

#[test]
fn a_note_whose_file_is_removed_leaves_its_projects_links_and_home() {
    let db = projects_naming_n1("removal-projects");
    give_row(&db, "n1", "2025-01-06.md");

    let removed = run(&db, |conn| {
        identity::removed(conn, "n1", "2025-01-06.md", DEVICE, NOW + 1)
    });

    assert_eq!(removed, Removed::Deleted);
    assert_left_its_projects(&db);
}

#[test]
fn a_note_whose_file_crossed_into_the_journal_leaves_its_projects() {
    let db = projects_naming_n1("crossed-projects");
    give_row(&db, "n1", "journal/2025-01-06.md");
    let crossing = Crossing {
        from_path: "2025-01-06.md",
        path: "journal/2025-01-06.md",
        title: "2025-01-06",
        folder_path: Some("journal"),
        day: Some("2025-01-06"),
        body: "",
        electron_db_beside: false,
    };
    let converter = Converter::new(CalloutTypes::new(Vec::new()));

    let crossed = db
        .call_blocking(|conn| {
            Ok(identity::crossed(
                conn,
                Some(&converter),
                None,
                "n1",
                &crossing,
                DEVICE,
                NOW + 1,
            ))
        })
        .expect("a database call")
        .expect("an answer");

    assert_eq!(crossed, Removed::Deleted);
    assert_left_its_projects(&db);
}

/// The row does not show the file held the whole note (no hash), so the removal keeps it, and
/// with it every project's link and home note.
#[test]
fn a_note_the_removal_keeps_stays_in_its_projects() {
    let db = projects_naming_n1("kept-projects");

    let removed = run(&db, |conn| {
        identity::removed(conn, "n1", "2025-01-06.md", DEVICE, NOW + 1)
    });

    assert_eq!(removed, Removed::Undecided);
    assert!(!deleted(&db, "n1"));
    assert_eq!(linked(&db, "linked"), ["n1"]);
    assert_eq!(home_of(&db, "linked").as_deref(), Some("n1"));
    assert_eq!(home_of(&db, "home-only").as_deref(), Some("n1"));
    for item in ["linked", "home-only", "n1"] {
        assert!(queued(&db, item).is_empty(), "{item} is not queued");
    }
}

/// A project this build cannot edit (its payload is not JSON) must not keep the note from going
/// with its file: the other projects still let it go, as `notes::delete` lets them.
#[test]
fn a_project_the_removal_cannot_edit_does_not_keep_the_note() {
    let db = projects_naming_n1("unreadable-project");
    run(&db, |conn| {
        conn.execute(
            "UPDATE sync_items SET payload = 'not json' \
             WHERE item_type = 'project' AND item_id = 'home-only'",
            [],
        )
        .expect("break the payload");
        Ok(())
    });
    give_row(&db, "n1", "2025-01-06.md");

    let removed = run(&db, |conn| {
        identity::removed(conn, "n1", "2025-01-06.md", DEVICE, NOW + 1)
    });

    assert_eq!(removed, Removed::Deleted);
    assert!(deleted(&db, "n1"));
    assert!(linked(&db, "linked").is_empty());
    assert_eq!(home_of(&db, "linked"), None);
    assert_eq!(queued(&db, "linked"), ["upsert"]);
    assert_eq!(queued(&db, "n1"), ["delete"]);
}

//! Project and status name bounds count UTF-16 code units, as zod's `max`
//! does (`packages/contracts/src/tasks-api.ts:171,181-182,193,204-205,216,226`).
//! An emoji outside the BMP is two units, so 50 of them fill a 100-unit name.

use memry_core::api::errors::StorageError;
use memry_core::domain::projects::{
    self, NewProject, NewStatus, ProjectEdit, StatusInput, StatusPatch, StatusType,
};
use memry_core::storage::repositories::sync_items::{self, InboundRecord};
use memry_core::storage::{Db, open_data};
use rusqlite::Connection;
use serde_json::json;

const NOW: i64 = 1_760_000_000_000;
const DEVICE: &str = "device-a";
/// U+1F600: one code point, two UTF-16 units.
const EMOJI: &str = "\u{1F600}";

fn open(label: &str) -> Db {
    let dir = tempfile::Builder::new()
        .prefix(&format!("memry-domain-{label}-"))
        .tempdir()
        .expect("the scratch directory")
        .keep();
    open_data(&dir.join("data.db")).expect("open data.db")
}

fn emoji(count: usize) -> String {
    EMOJI.repeat(count)
}

fn project<'a>(id: &'a str, name: &'a str) -> NewProject<'a> {
    NewProject {
        id: Some(id),
        name,
        description: None,
        color: None,
        icon: None,
        statuses: None,
    }
}

fn refused<T>(result: Result<T, StorageError>) -> bool {
    matches!(result, Err(StorageError::Invalid { .. }))
}

fn todo_and_done(todo: &str) -> [StatusInput<'_>; 2] {
    let status = |name, status_type, order| StatusInput {
        id: None,
        name,
        color: "#0ea5e9",
        status_type,
        order,
    };
    [
        status(todo, StatusType::Todo, 0),
        status("Done", StatusType::Done, 1),
    ]
}

#[test]
fn a_project_name_is_bounded_at_100_utf16_units() {
    let db = open("name-units");
    db.call_blocking(|conn| {
        let (fifty, fifty_one) = (emoji(50), emoji(51));
        assert!(
            refused(projects::create(
                conn,
                &project("p-long", &fifty_one),
                DEVICE,
                NOW
            )),
            "51 emoji are 102 units"
        );
        projects::create(conn, &project("p-ok", &fifty), DEVICE, NOW)?.acknowledge();

        let rename = ProjectEdit {
            name: Some(&fifty_one),
            ..ProjectEdit::default()
        };
        assert!(refused(projects::update(
            conn, "p-ok", &rename, DEVICE, NOW
        )));
        let stored = projects::get(conn, "p-ok")?.expect("the project");
        assert_eq!(stored.name, fifty);
        assert!(projects::get(conn, "p-long")?.is_none());
        Ok(())
    })
    .expect("the name bound");
}

#[test]
fn a_project_description_is_bounded_at_500_utf16_units() {
    let db = open("description-units");
    db.call_blocking(|conn| {
        let (fits, over) = (emoji(250), emoji(251));
        let too_long = NewProject {
            description: Some(&over),
            ..project("p-long", "Agent Test")
        };
        assert!(
            refused(projects::create(conn, &too_long, DEVICE, NOW)),
            "251 emoji are 502 units"
        );
        let fitting = NewProject {
            description: Some(&fits),
            ..project("p-ok", "Agent Test")
        };
        projects::create(conn, &fitting, DEVICE, NOW)?.acknowledge();

        let edit = ProjectEdit {
            description: Some(Some(&over)),
            ..ProjectEdit::default()
        };
        assert!(refused(projects::update(conn, "p-ok", &edit, DEVICE, NOW)));
        Ok(())
    })
    .expect("the description bound");
}

#[test]
fn a_status_name_is_bounded_at_50_utf16_units() {
    let db = open("status-units");
    db.call_blocking(|conn| {
        let (fits, over) = (emoji(25), emoji(26));
        let over_list = todo_and_done(&over);
        let too_long = NewProject {
            statuses: Some(&over_list),
            ..project("p-long", "Agent Test")
        };
        assert!(
            refused(projects::create(conn, &too_long, DEVICE, NOW)),
            "26 emoji are 52 units"
        );
        let fitting_list = todo_and_done(&fits);
        let fitting = NewProject {
            statuses: Some(&fitting_list),
            ..project("p-ok", "Agent Test")
        };
        projects::create(conn, &fitting, DEVICE, NOW)?.acknowledge();

        let new_status = |name| NewStatus {
            project_id: "p-ok",
            name,
            color: None,
            is_done: false,
        };
        assert!(refused(projects::create_status(
            conn,
            &new_status(&over),
            DEVICE,
            NOW
        )));
        let added = projects::create_status(conn, &new_status(&fits), DEVICE, NOW)?.acknowledge();

        let rename = StatusPatch {
            name: Some(&over),
            ..StatusPatch::default()
        };
        assert!(refused(projects::update_status(
            conn, &added.id, &rename, DEVICE, NOW
        )));
        Ok(())
    })
    .expect("the status bound");
}

/// A name an older core wrote past the unit bound stays readable and the
/// project stays editable: the bounds apply to the fields a write sets.
#[test]
fn a_stored_name_over_the_unit_bound_is_kept() {
    let db = open("units-compat");
    db.call_blocking(|conn| {
        let (name, status_name) = (emoji(60), emoji(30));
        seed_project(conn, "p-old", &name, &status_name);

        let stored = projects::get(conn, "p-old")?.expect("the project");
        assert_eq!(stored.name, name);

        let recolor = ProjectEdit {
            color: Some("#22c55e"),
            ..ProjectEdit::default()
        };
        projects::update(conn, "p-old", &recolor, DEVICE, NOW)?;
        let recolor_status = StatusPatch {
            color: Some("#22c55e"),
            ..StatusPatch::default()
        };
        projects::update_status(conn, "p-old-todo", &recolor_status, DEVICE, NOW)?;

        let stored = projects::get(conn, "p-old")?.expect("the project");
        assert_eq!((stored.name, stored.color), (name, "#22c55e".to_owned()));
        Ok(())
    })
    .expect("the stored name");
}

fn seed_project(conn: &Connection, id: &str, name: &str, status_name: &str) {
    let payload = json!({
        "name": name, "color": "#0ea5e9", "position": 1,
        "statuses": [
            {"id": format!("{id}-todo"), "name": status_name, "color": "#6b7280",
             "position": 0, "isDefault": true, "isDone": false},
            {"id": format!("{id}-done"), "name": "Done", "color": "#22c55e",
             "position": 1, "isDefault": false, "isDone": true}
        ],
        "clock": {"device-b": 1}
    });
    let record = InboundRecord {
        item_type: "project".to_owned(),
        item_id: id.to_owned(),
        payload_json: serde_json::to_string(&payload).expect("serialise"),
        server_cursor: Some(7),
        signer_device_id: Some("device-b".to_owned()),
        updated_at: NOW,
        deleted_at: None,
    };
    sync_items::apply_remote(conn, &record, NOW).expect("apply");
}

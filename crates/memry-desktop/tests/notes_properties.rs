//! A note's property values over a real session, tier, watcher and index (Step 13k-3, #3530):
//! the panel's read, and the writes through the app-edit seam that change only the lines of the
//! keys they touch, follow in the record, keep an outside edit the panel had not shown, and
//! refuse a file whose outside edit the note has not taken. A status property added empty to a
//! note holding tasks takes the status they imply (`fillHeaderStatus`).

use index_support::until;
use memry_core::api::tasks_write::NewTaskInput;
use memry_core::domain::property_values::{self, ALIAS_NODES_BASE, ALIAS_NODES_PER_NODE};
use memry_desktop::notes::error::NotesError;
use memry_desktop::notes::frontmatter;
use memry_desktop::notes::properties::PropertyValueView;
use memry_desktop::notes::property_definitions::{EnsuredType, PropertyDefinitions};
use memry_desktop::vault::app_edit::Kept;
use memry_desktop::vault::consumer::ChangeSource;
use memry_desktop::vault::hash::content_hash;
use serde_json::{Map, Value, json};

use crate::index_support;
use crate::notes_link_rewrite::{changes, id_at, opened, row_hash};
use crate::tasks_service::draft;
use crate::vault_env::Env;

const NOTE: &str = "---\n# kept as written\ntags: [x]\ndue: 2026-10-07\nstage: Draft\nscore: 3\n\
---\nThe body.\n";

fn object(value: Value) -> Map<String, Value> {
    value.as_object().unwrap().clone()
}

/// The panel's record: what the read gives, by name.
fn record(views: &[PropertyValueView]) -> Map<String, Value> {
    views
        .iter()
        .map(|view| (view.name.clone(), view.value.clone()))
        .collect()
}

/// The values the note's synced record carries.
fn synced(e: &Env, id: &str) -> Value {
    let listed = e.core().note_files().listed_by_id(id).unwrap().unwrap();
    Value::Object(listed.properties)
}

#[test]
fn a_set_rewrites_only_the_changed_line_and_the_record_follows() {
    let (mut e, notes, _) = opened(&[("Plan.md", NOTE)]);
    let open = e.session.current().unwrap();
    let id = id_at(&e, "Plan.md");

    let shown = notes.properties(&open, &id).unwrap();
    let types: Vec<(&str, &str)> = shown
        .iter()
        .map(|view| (view.name.as_str(), view.type_name.as_str()))
        .collect();
    assert_eq!(
        types,
        [("due", "date"), ("stage", "text"), ("score", "number")]
    );
    let base = record(&shown);
    assert_eq!(
        Value::Object(base.clone()),
        json!({ "due": "2026-10-07", "stage": "Draft", "score": 3 })
    );
    e.drain();

    let mut next = base.clone();
    next.insert("stage".into(), json!("Done"));
    next.insert("owner".into(), json!("Kaan"));
    next.remove("score");
    let set = notes.set_properties(&open, &id, next, base).unwrap();

    let expected = "---\n# kept as written\ntags: [x]\ndue: 2026-10-07\nstage: Done\n\
owner: Kaan\n---\nThe body.\n";
    assert_eq!(e.read("Plan.md"), expected);
    assert_eq!(set.removed, ["score"]);
    let stored = json!({ "due": "2026-10-07", "stage": "Done", "owner": "Kaan" });
    assert_eq!(Value::Object(set.properties), stored);
    // The record took the found file's values, then the keys the edit set and dropped.
    assert_eq!(synced(&e, &id), stored);
    assert_eq!(e.body(&id), "The body.");
    assert_eq!(row_hash(&e, &id), Some(content_hash(expected)));
    // Told as an edit for the user; the watcher reported nothing back.
    assert_eq!(
        changes(&mut e),
        [("Plan.md".to_owned(), ChangeSource::AppEdit)]
    );

    // The record it was shown, sent back: nothing to write.
    let shown = record(&notes.properties(&open, &id).unwrap());
    notes
        .set_properties(&open, &id, shown.clone(), shown)
        .unwrap();
    assert_eq!(e.read("Plan.md"), expected);
    assert!(changes(&mut e).is_empty());
}

/// 2b3a512960: under a number definition, `rating: good` read back as `null`, and the record a
/// set or a sync carried put `null` in place of the user's value. It reads back as the file's
/// text, and a whole-record set that changes another key leaves it in the file and the record.
#[test]
fn a_value_its_type_cannot_show_reads_back_as_written_and_survives_a_set() {
    let numbers = "---\nproperties:\n  rating:\n    type: number\n---\n";
    let note = "---\nrating: good\nstage: Draft\n---\nThe body.\n";
    let (e, notes, _) = opened(&[(".memry/properties.md", numbers), ("Plan.md", note)]);
    let open = e.session.current().unwrap();
    let id = id_at(&e, "Plan.md");

    let shown = notes.properties(&open, &id).unwrap();
    assert_eq!(shown[0].type_name, "number");
    let base = record(&shown);
    assert_eq!(
        Value::Object(base.clone()),
        json!({ "rating": "good", "stage": "Draft" })
    );
    assert_eq!(
        synced(&e, &id),
        json!({ "rating": "good", "stage": "Draft" })
    );

    let mut next = base.clone();
    next.insert("stage".into(), json!("Done"));
    let set = notes.set_properties(&open, &id, next, base).unwrap();
    assert_eq!(e.read("Plan.md"), note.replace("Draft", "Done"));
    let stored = json!({ "rating": "good", "stage": "Done" });
    assert_eq!(Value::Object(set.properties), stored);
    assert_eq!(synced(&e, &id), stored);
}

#[test]
fn a_set_keeps_an_outside_edit_the_panel_had_not_shown() {
    let (e, notes, _) = opened(&[("Plan.md", NOTE)]);
    let open = e.session.current().unwrap();
    let id = id_at(&e, "Plan.md");
    let base = record(&notes.properties(&open, &id).unwrap());

    // Another editor changes the score and adds a key; the note takes it.
    let outside = NOTE.replace("score: 3", "score: 4\nsource: web");
    e.write("Plan.md", &outside);
    until("the note took the outside edit", || {
        row_hash(&e, &id) == Some(content_hash(&outside))
    });

    // The stale panel sends its whole record with one change.
    let mut next = base.clone();
    next.insert("stage".into(), json!("Done"));
    notes.set_properties(&open, &id, next, base).unwrap();
    assert_eq!(e.read("Plan.md"), outside.replace("Draft", "Done"));
}

#[test]
fn an_edit_of_another_key_never_sends_the_files_stale_value_over_a_pulled_one() {
    let (e, notes, store) = opened(&[("Plan.md", NOTE)]);
    let open = e.session.current().unwrap();
    let id = id_at(&e, "Plan.md");
    // Another device set `stage: Done`; the pull reached the record and not the file (13k-4).
    let writer = e.core().notes_writer(store).unwrap();
    writer
        .set_property(id.clone(), "stage".into(), "\"Done\"".into())
        .unwrap();
    assert_eq!(synced(&e, &id)["stage"], json!("Done"));

    // This device's panel shows the file and the user changes the score.
    let base = record(&notes.properties(&open, &id).unwrap());
    assert_eq!(base["stage"], json!("Draft"));
    let mut next = base.clone();
    next.insert("score".into(), json!(4));
    notes.set_properties(&open, &id, next, base).unwrap();

    assert_eq!(e.read("Plan.md"), NOTE.replace("score: 3", "score: 4"));
    let synced = synced(&e, &id);
    assert_eq!(
        (&synced["stage"], &synced["score"]),
        (&json!("Done"), &json!(4))
    );
}

#[test]
fn the_panels_read_of_nested_aliases_stays_linear_under_every_key() {
    // Six levels of ten aliases each, a million values, under ordinary, `writing` and cover keys.
    let mut yaml = String::from("l0: &l0 [a, b, c, d, e, f, g, h, i, j]\n");
    for level in 1..6 {
        let refs = vec![format!("*l{}", level - 1); 10].join(", ");
        yaml.push_str(&format!("l{level}: &l{level} [{refs}]\n"));
    }
    yaml.push_str("writing: { alternatives: *l5 }\ncover: *l5\n");
    let (e, notes, _) = opened(&[("Laughs.md", &format!("---\n{yaml}---\nBody\n"))]);
    let open = e.session.current().unwrap();
    let id = id_at(&e, "Laughs.md");

    // Eight values and the 60 items of the six lists; the read and the `writing` gate each walk
    // them once and spend at most the alias budget.
    let nodes = 8 + 6 * 10;
    let once = nodes + ALIAS_NODES_PER_NODE * nodes + ALIAS_NODES_BASE;
    let steps = || property_values::json_visits() + frontmatter::json_visits();
    let mut shown = Vec::new();
    memry_test_kit::assert_steps_at_most("the panel's read", steps, 2 * once, || {
        shown = notes.properties(&open, &id).unwrap();
    });
    let names: Vec<&str> = shown.iter().map(|view| view.name.as_str()).collect();
    assert_eq!(
        names,
        ["l0", "l1", "l2", "l3", "l4", "l5", "writing", "cover"]
    );
    assert!(shown[..2].iter().all(|view| view.value.is_string()));
    assert!(shown[2..].iter().all(|view| view.value.is_null()));
}

#[test]
fn a_file_the_note_has_not_taken_is_refused_and_left_as_it_is() {
    let (e, notes, _) = opened(&[("Plan.md", NOTE)]);
    let open = e.session.current().unwrap();
    let id = id_at(&e, "Plan.md");
    // The row names other bytes: an outside edit the note has not taken yet.
    e.core()
        .note_files()
        .set_hash(&id, Some("not-the-file"))
        .unwrap();
    let merged = notes.merge_properties(&open, &id, object(json!({ "stage": "Done" })));
    assert!(matches!(
        merged,
        Err(NotesError::EditKept(Kept::FileChanged))
    ));
    assert_eq!(e.read("Plan.md"), NOTE);
    assert_eq!(synced(&e, &id)["stage"], json!("Draft"));
}

#[test]
fn renames_cannot_remove_or_manufacture_project_membership() {
    let linked = "---\nproject: [Work]\n---\nBody\n";
    let custom = "---\nProject: Work\n---\nBody\n";
    let (e, notes, _) = opened(&[("Linked.md", linked), ("Custom.md", custom)]);
    let open = e.session.current().unwrap();
    for (path, before, from, to) in [
        ("Linked.md", linked, "project", "Project"),
        ("Custom.md", custom, "Project", "project"),
    ] {
        let id = id_at(&e, path);
        let record = synced(&e, &id);
        let result = notes.rename_property(&open, &id, from.into(), to.into());
        assert!(matches!(result, Err(NotesError::ManagedKey { .. })));
        assert_eq!(e.read(path), before);
        assert_eq!(synced(&e, &id), record);
    }
    let id = id_at(&e, "Custom.md");
    notes
        .rename_property(&open, &id, "Project".into(), "clientID".into())
        .unwrap();
    assert_eq!(synced(&e, &id), json!({"clientID": "Work"}));
}

#[test]
fn a_merge_and_a_rename_keep_every_other_line() {
    let (e, notes, _) = opened(&[("Plan.md", NOTE)]);
    let open = e.session.current().unwrap();
    let id = id_at(&e, "Plan.md");

    let merged = notes
        .merge_properties(
            &open,
            &id,
            object(json!({ "stage": null, "score": 5, "gone": null })),
        )
        .unwrap();
    // As Electron answers: every `null` name the note no longer holds.
    assert_eq!(merged.removed, ["stage", "gone"]);
    assert_eq!(
        e.read("Plan.md"),
        NOTE.replace("stage: Draft\n", "")
            .replace("score: 3", "score: 5")
    );

    notes
        .rename_property(&open, &id, "due".into(), "deadline".into())
        .unwrap();
    // The date stays a date, at the end of the block.
    assert_eq!(
        e.read("Plan.md"),
        "---\n# kept as written\ntags: [x]\nscore: 5\ndeadline: 2026-10-07\n---\nThe body.\n"
    );
    assert_eq!(
        synced(&e, &id),
        json!({ "score": 5, "deadline": "2026-10-07" })
    );
    let taken = notes.rename_property(&open, &id, "score".into(), "deadline".into());
    assert!(matches!(taken, Err(NotesError::PropertyExists(_))));
}

/// `fillHeaderStatus` after `properties:set` and `properties:merge` (`properties-handlers.ts:69,
/// 89`, `header-status.ts:115-121`): a status property added empty to a note that holds tasks
/// takes the status they imply, in the file and the record; a value the user picked stays.
#[test]
fn a_status_property_added_empty_takes_the_status_the_notes_tasks_imply() {
    let (e, notes, store) = opened(&[("Plan.md", "---\nstage: Draft\n---\nThe body.\n")]);
    let open = e.session.current().unwrap();
    let id = id_at(&e, "Plan.md");
    let tasks = open.vault.tasks(store.clone()).unwrap();
    let project = tasks.create_project(draft("Work")).unwrap();
    let task = |title: &str| {
        let input = NewTaskInput {
            title: title.to_owned(),
            project_id: project.clone(),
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
            source_note_id: Some(id.clone()),
            position: None,
        };
        tasks.create(input).unwrap().created[0].clone()
    };
    let (a, b) = (task("A"), task("B"));
    tasks
        .complete(a.clone(), "2026-03-10T09:30:00".into())
        .unwrap();
    let held = format!("---\nstage: Draft\n---\n- [x] A {{task:{a}}}\n- [ ] B {{task:{b}}}\n");
    e.write("Plan.md", &held);
    until("the note took its tasks", || {
        row_hash(&e, &id) == Some(content_hash(&held))
    });

    // The panel's add of a status: its definition, then the record with the new name empty.
    PropertyDefinitions::open(&open, store.clone())
        .unwrap()
        .ensure("Status", EnsuredType::Status)
        .unwrap();
    let base = record(&notes.properties(&open, &id).unwrap());
    let mut next = base.clone();
    next.insert("Status".into(), Value::Null);
    let set = notes.set_properties(&open, &id, next, base).unwrap();
    let filled = held.replace("stage: Draft\n", "stage: Draft\nStatus: In Progress\n");
    assert_eq!(set.properties["Status"], json!("In Progress"));
    assert_eq!(e.read("Plan.md"), filled);
    assert_eq!(synced(&e, &id)["Status"], json!("In Progress"));

    // A value the user picks stays; one cleared by a merge is filled again.
    let picked = object(json!({ "Status": "Done" }));
    let picked = notes.merge_properties(&open, &id, picked).unwrap();
    assert_eq!(picked.properties["Status"], json!("Done"));
    assert_eq!(e.read("Plan.md"), filled.replace("In Progress", "Done"));
    let cleared = object(json!({ "Status": "" }));
    let cleared = notes.merge_properties(&open, &id, cleared).unwrap();
    assert_eq!(cleared.properties["Status"], json!("In Progress"));
    assert_eq!(e.read("Plan.md"), filled);
    assert_eq!(synced(&e, &id)["Status"], json!("In Progress"));
}

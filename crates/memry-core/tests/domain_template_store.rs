//! The desktop template store on real SQLite (Step 13l), after desktop `vault/templates.ts`.
//!
//! | Test                                                        | Rule                                  |
//! | ----------------------------------------------------------- | ------------------------------------- |
//! | a create keeps every field and lists by name after built-ins | `createTemplate`, `listTemplates`     |
//! | an update replaces the properties and the rest it names      | `updateTemplate`                      |
//! | a built-in is read from code and never changed               | `assertNotBuiltIn`                    |
//! | a deleted template is gone for every call                    | `NOT_FOUND` after `deleteTemplate`    |
//! | a stored row with a built-in's id is never read              | the built-in wins                     |
//! | the vault's templates list in `localeCompare` order          | `listTemplates`' `localeCompare`      |
//! | a create keeps its tags as given; an update collapses them   | `createTemplate`; core edit rule      |
//! | a local create or rename refuses a name another template has | unique names, built-ins included      |
//! | a duplicate name already stored stays and stays editable     | only a real rename is checked         |
//! | a numbered create takes the next free name                   | preset templates                      |
//! | a duplicate of a deleted or unknown id is not found          | `NOT_FOUND` in `duplicateTemplate`    |

use memry_core::api::errors::StorageError;
use memry_core::domain::reads;
use memry_core::domain::template_admin::TemplateEdit;
use memry_core::domain::template_store::{self, TemplateFields, TemplateWriteError};
use memry_core::domain::templates::{self, NewTemplate};
use memry_core::storage::repositories::sync_items;
use memry_core::storage::{Db, open_data};
use rusqlite::Connection;
use serde_json::{Value, json};

const NOW: i64 = 1_760_000_000_000;
const DEVICE: &str = "device-a";

fn open(label: &str) -> Db {
    let dir = tempfile::Builder::new()
        .prefix(&format!("memry-template-store-{label}-"))
        .tempdir()
        .expect("the scratch directory")
        .keep();
    open_data(&dir.join("data.db")).expect("open data.db")
}

fn run<T: Send + 'static>(
    db: &Db,
    f: impl FnOnce(&mut Connection) -> Result<T, TemplateWriteError> + Send + 'static,
) -> T {
    db.call_blocking(|conn| Ok(f(conn)))
        .expect("a database call")
        .expect("a template write")
}

fn stage() -> Value {
    json!({ "name": "Stage", "type": "select", "value": "Draft", "options": ["Draft", "Final"] })
}

fn fields(name: &str) -> TemplateFields {
    TemplateFields {
        name: name.to_owned(),
        description: Some("coverage".into()),
        icon: Some("T".into()),
        tags: vec!["e2e-template".into()],
        properties: vec![stage()],
        content: "# Heading\n\nBody".into(),
    }
}

fn payload(conn: &Connection, id: &str) -> Value {
    let raw = sync_items::push_payload(conn, "template", id)
        .expect("read")
        .expect("a payload");
    serde_json::from_str(&raw).expect("JSON")
}

#[test]
fn a_create_keeps_every_field_and_lists_by_name_after_the_built_ins() {
    let db = open("create");
    run(&db, |conn| {
        let zed = template_store::create(conn, &fields("zed"), DEVICE, NOW)?;
        let alpha = template_store::create(conn, &fields("Alpha"), DEVICE, NOW + 1)?;

        let got = template_store::get(conn, &alpha)?.expect("the new template");
        assert_eq!(got.name, "Alpha");
        assert_eq!(got.description.as_deref(), Some("coverage"));
        assert_eq!(got.icon.as_deref(), Some("T"));
        assert_eq!(got.tags, vec!["e2e-template"]);
        assert_eq!(got.properties, vec![stage()]);
        assert_eq!(got.content, "# Heading\n\nBody");
        assert!(!got.is_built_in);
        assert_eq!(got.created_at.as_deref(), Some("2025-10-09T08:53:20.001Z"));
        // The payload carries both arrays, as Electron's rows do.
        assert_eq!(payload(conn, &zed)["tags"], json!(["e2e-template"]));
        assert_eq!(payload(conn, &zed)["properties"], json!([stage()]));

        let names: Vec<String> = reads::templates(conn)?
            .into_iter()
            .map(|t| t.name)
            .collect();
        let built_ins = names.len() - 2;
        assert_eq!(&names[built_ins..], ["Alpha", "zed"]);
        assert!(template_store::create(conn, &fields("  "), DEVICE, NOW).is_err());
        Ok(())
    });
}

#[test]
fn an_update_replaces_the_properties_and_whatever_else_it_names() {
    let db = open("update");
    run(&db, |conn| {
        let id = template_store::create(conn, &fields("Mine"), DEVICE, NOW)?;
        let edit = TemplateEdit {
            properties: Some(vec![
                json!({ "name": "Due", "type": "date", "value": null }),
            ]),
            content: Some("new body".into()),
            ..TemplateEdit::default()
        };
        template_store::update(conn, &id, &edit, DEVICE, NOW + 5)?;
        let got = template_store::get(conn, &id)?.expect("the template");
        assert_eq!(
            got.properties,
            vec![json!({ "name": "Due", "type": "date", "value": null })]
        );
        assert_eq!(got.content, "new body");
        assert_eq!(got.name, "Mine", "a field the edit does not name stays");
        assert_eq!(got.modified_at.as_deref(), Some("2025-10-09T08:53:20.005Z"));
        Ok(())
    });
}

#[test]
fn a_built_in_is_read_from_code_and_never_changed() {
    let db = open("built-in");
    run(&db, |conn| {
        let meeting = template_store::get(conn, "meeting-notes")?.expect("a built-in");
        assert!(meeting.is_built_in);
        assert_eq!(meeting.properties.len(), 3);
        assert_eq!(meeting.properties[2]["options"][1], json!("completed"));
        assert_eq!(meeting.created_at, None);

        let edit = TemplateEdit {
            name: Some("x".into()),
            ..TemplateEdit::default()
        };
        assert!(matches!(
            template_store::update(conn, "meeting-notes", &edit, DEVICE, NOW),
            Err(TemplateWriteError::Storage(StorageError::Invalid { .. }))
        ));
        assert!(matches!(
            template_store::delete(conn, "blank", DEVICE, NOW),
            Err(StorageError::Invalid { .. })
        ));
        Ok(())
    });
}

#[test]
fn a_deleted_template_is_gone_for_every_call() {
    let db = open("deleted");
    run(&db, |conn| {
        let id = template_store::create(conn, &fields("Gone"), DEVICE, NOW)?;
        template_store::delete(conn, &id, DEVICE, NOW + 1)?;
        assert_eq!(template_store::get(conn, &id)?, None);
        let not_found = |result: Result<(), StorageError>| {
            assert!(
                matches!(result, Err(StorageError::NotFound { .. })),
                "{result:?}"
            )
        };
        not_found(template_store::delete(conn, &id, DEVICE, NOW + 2));
        let update = template_store::update(conn, &id, &TemplateEdit::default(), DEVICE, NOW + 2);
        assert!(
            matches!(
                update,
                Err(TemplateWriteError::Storage(StorageError::NotFound { .. }))
            ),
            "{update:?}"
        );
        not_found(template_store::delete(conn, "never-was", DEVICE, NOW + 2));
        Ok(())
    });
}

#[test]
fn a_stored_row_with_a_built_ins_id_is_never_read() {
    let db = open("impostor");
    run(&db, |conn| {
        templates::create(
            conn,
            &NewTemplate {
                id: "blank",
                name: "Impostor",
                description: None,
                icon: None,
                tags: &[],
                properties: &[],
                content: "not the built-in",
            },
            DEVICE,
            NOW,
        )?
        .acknowledge();
        let got = template_store::get(conn, "blank")?.expect("the built-in");
        assert_eq!((got.name.as_str(), got.is_built_in), ("Blank Note", true));
        Ok(())
    });
}

#[test]
fn the_vaults_templates_list_in_locale_compare_order() {
    let db = open("order");
    let names = run(&db, |conn| {
        for (i, name) in [
            "Zeta",
            "\u{dc}n\u{ef}code",
            "apple",
            "\u{c9}clair",
            "banana",
            "Apple",
            "\u{e9}tude",
            "_draft",
            "10 tips",
            "2 tips",
        ]
        .into_iter()
        .enumerate()
        {
            // Below the local name rule: `apple` and `Apple` would refuse each other there.
            templates::create(
                conn,
                &NewTemplate {
                    id: &format!("t{i}"),
                    name,
                    description: None,
                    icon: None,
                    tags: &[],
                    properties: &[],
                    content: "",
                },
                DEVICE,
                NOW + i as i64,
            )?
            .acknowledge();
        }
        Ok(reads::templates(conn)?)
    })
    .into_iter()
    .skip(8)
    .map(|t| t.name)
    .collect::<Vec<_>>();
    // Node 22: `names.toSorted((a, b) => a.localeCompare(b))`.
    assert_eq!(
        names,
        [
            "_draft",
            "10 tips",
            "2 tips",
            "apple",
            "Apple",
            "banana",
            "\u{c9}clair",
            "\u{e9}tude",
            "\u{dc}n\u{ef}code",
            "Zeta",
        ]
    );
}

#[test]
fn a_create_keeps_its_tags_as_given_and_an_update_collapses_case_variants() {
    let db = open("tags");
    let (created, updated) = run(&db, |conn| {
        let mut tagged = fields("Tagged");
        tagged.tags = vec!["Work".into(), "work".into(), "Home".into(), "WORK".into()];
        let id = template_store::create(conn, &tagged, DEVICE, NOW)?;
        let created = payload(conn, &id)["tags"].clone();
        let edit = TemplateEdit {
            tags: Some(vec!["home".into(), "Home".into(), "Later".into()]),
            ..TemplateEdit::default()
        };
        template_store::update(conn, &id, &edit, DEVICE, NOW + 1)?;
        Ok((created, payload(conn, &id)["tags"].clone()))
    });
    // `createTemplate` stores `input.tags` as it is (`vault/templates.ts`).
    assert_eq!(created, json!(["Work", "work", "Home", "WORK"]));
    // The core's edit rule, older than desktop on Tauri and shared with iOS: first spelling kept.
    assert_eq!(updated, json!(["home", "Later"]));
}

fn rename(name: &str) -> TemplateEdit {
    TemplateEdit {
        name: Some(name.into()),
        ..TemplateEdit::default()
    }
}

fn taken<T: std::fmt::Debug>(result: Result<T, TemplateWriteError>) {
    assert!(
        matches!(result, Err(TemplateWriteError::NameTaken { .. })),
        "{result:?}"
    );
}

#[test]
fn a_local_create_or_rename_refuses_a_name_another_template_has() {
    let db = open("unique");
    let names = run(&db, |conn| {
        let weekly = template_store::create(conn, &fields("Weekly"), DEVICE, NOW)?;
        let other = template_store::create(conn, &fields("Other"), DEVICE, NOW + 1)?;
        // By name key (whitespace collapsed, case folded); a built-in's name counts too.
        taken(template_store::create(
            conn,
            &fields("  weekly "),
            DEVICE,
            NOW + 2,
        ));
        taken(template_store::create(
            conn,
            &fields("Blank\tnote"),
            DEVICE,
            NOW + 2,
        ));
        taken(template_store::create(
            conn,
            &fields("MEETING NOTES"),
            DEVICE,
            NOW + 2,
        ));
        taken(template_store::update(
            conn,
            &other,
            &rename("WEEKLY"),
            DEVICE,
            NOW + 2,
        ));
        taken(template_store::update(
            conn,
            &other,
            &rename("Blank Note"),
            DEVICE,
            NOW + 2,
        ));
        // A template keeps its own name in another case, and a deleted one frees its name.
        template_store::update(conn, &weekly, &rename("weekly"), DEVICE, NOW + 3)?;
        template_store::delete(conn, &other, DEVICE, NOW + 4)?;
        template_store::create(conn, &fields("Other"), DEVICE, NOW + 5)?;
        Ok(reads::templates(conn)?
            .into_iter()
            .skip(8)
            .map(|t| t.name)
            .collect::<Vec<_>>())
    });
    assert_eq!(names, ["Other", "weekly"]);
}

#[test]
fn a_duplicate_name_already_stored_stays_and_stays_editable() {
    let db = open("stored-duplicates");
    let names = run(&db, |conn| {
        // As sync or the legacy import writes them: past the local rules.
        for (id, name) in [("synced-a", "Shared"), ("synced-b", "shared")] {
            templates::create(
                conn,
                &NewTemplate {
                    id,
                    name,
                    description: None,
                    icon: None,
                    tags: &[],
                    properties: &[],
                    content: "",
                },
                DEVICE,
                NOW,
            )?
            .acknowledge();
        }
        let edit = TemplateEdit {
            name: Some("Shared".into()),
            content: Some("edited".into()),
            ..TemplateEdit::default()
        };
        template_store::update(conn, "synced-a", &edit, DEVICE, NOW + 1)?;
        // Another spelling of its own key is no rename either.
        template_store::update(conn, "synced-a", &rename("SHARED "), DEVICE, NOW + 2)?;
        template_store::update(conn, "synced-a", &rename("Shared"), DEVICE, NOW + 3)?;
        taken(template_store::update(
            conn,
            "synced-a",
            &rename("Meeting Notes"),
            DEVICE,
            NOW + 4,
        ));
        assert_eq!(
            template_store::get(conn, "synced-a")?
                .expect("kept")
                .content,
            "edited"
        );
        Ok(reads::templates(conn)?
            .into_iter()
            .skip(8)
            .map(|t| t.name)
            .collect::<Vec<_>>())
    });
    assert_eq!(names, ["shared", "Shared"]);
}

#[test]
fn a_numbered_create_takes_the_next_free_name() {
    let db = open("numbered");
    let names = run(&db, |conn| {
        template_store::create(conn, &fields("Person"), DEVICE, NOW)?;
        template_store::create(conn, &fields("person 2"), DEVICE, NOW + 1)?;
        Ok([
            template_store::free_name(conn, " Person ")?,
            template_store::free_name(conn, "Company")?,
            template_store::free_name(conn, "blank note")?,
        ])
    });
    assert_eq!(names, ["Person 3", "Company", "blank note 2"]);
}

#[test]
fn a_duplicate_checks_the_name_then_takes_the_next_free_one() {
    let db = open("duplicate");
    let (copy, built_in_copy) = run(&db, |conn| {
        let person = template_store::create(conn, &fields("Person"), DEVICE, NOW)?;
        let copy = template_store::duplicate(conn, &person, " person ", DEVICE, NOW + 1)?;
        let built_in_copy =
            template_store::duplicate(conn, "blank", "Blank Note", DEVICE, NOW + 2)?;
        Ok((payload(conn, &copy), payload(conn, &built_in_copy)))
    });
    assert_eq!(copy["name"], "person 2");
    assert_eq!(
        copy["properties"],
        json!([stage()]),
        "the copy keeps the source's fields"
    );
    assert_eq!(
        built_in_copy["name"], "Blank Note 2",
        "a built-in's name counts"
    );
    for name in [String::new(), "x".repeat(201)] {
        let refused = db
            .call_blocking(move |conn| template_store::duplicate(conn, "blank", &name, DEVICE, NOW))
            .expect_err("a name outside 1 to 200 units");
        assert!(
            matches!(refused, StorageError::Invalid { .. }),
            "{refused:?}"
        );
    }
}

#[test]
fn a_duplicate_of_a_deleted_or_unknown_template_is_not_found_and_writes_nothing() {
    let db = open("duplicate-gone");
    let gone = run(&db, |conn| {
        let id = template_store::create(conn, &fields("Gone"), DEVICE, NOW)?;
        template_store::delete(conn, &id, DEVICE, NOW + 1)?;
        Ok(id)
    });
    let before = run(&db, |conn| Ok(reads::templates(conn)?.len()));
    for id in [gone, "never-was".to_owned()] {
        let refused = db
            .call_blocking(move |conn| {
                template_store::duplicate(conn, &id, "Copy", DEVICE, NOW + 2)
            })
            .expect_err("no live source");
        assert!(
            matches!(refused, StorageError::NotFound { .. }),
            "{refused:?}"
        );
    }
    let stored: i64 = db
        .call_blocking(|conn| {
            Ok(conn
                .query_row(
                    "SELECT count(*) FROM sync_items WHERE item_type = 'template'",
                    [],
                    |row| row.get(0),
                )
                .expect("count"))
        })
        .expect("a database call");
    assert_eq!(stored, 1, "only the deleted source is stored");
    assert_eq!(run(&db, |conn| Ok(reads::templates(conn)?.len())), before);
}

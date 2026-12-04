//! Templates on a real vault (`data.db` through the core, `.memry/templates` on disk), after
//! Electron's `vault/templates.ts` and `ipc/templates-handlers.ts`.
//!
//! | Test                                                        | Rule                                  |
//! | ----------------------------------------------------------- | ------------------------------------- |
//! | create, update, duplicate, delete round trip                | `templates.e2e.ts` of Electron        |
//! | task block suffixes never reach a body written or read      | `stripTaskBlockSuffixes`              |
//! | a name is 1 to 200 units and a property needs a name        | `TemplateCreateSchema`                |
//! | built-ins read with the fixed timestamp and copy as custom  | `BUILT_IN_TIMESTAMP`, duplicate       |
//! | a delete removes the template's legacy file, and only that  | `deleteTemplate`                      |
//! | a legacy file reached through a link is left alone           | no write outside the path named       |
//! | a refused delete keeps the legacy file                       | file goes only after the tombstone    |
//! | every built-in is Electron's, field for field                | `BUILT_IN_TEMPLATES` (fixture)        |
//! | a property the editor sends without a value saves as null    | `TemplatePropertySchema.value`        |
//! | a taken name refuses a create or rename; a duplicate numbers | `assertNameFree`, `duplicateTemplate` |
//! | a duplicate of a deleted or unknown id answers not_found     | `NOT_FOUND` in `duplicateTemplate`    |

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use memry_core::api::auth::ensure_device_identity;
use memry_core::api::errors::{SecureStoreError, StorageError};
use memry_core::api::vault::Vault;
use memry_core::domain::template_store::TemplateWriteError;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_desktop::error::{FailureKind, map_core};
use memry_desktop::templates::{
    BUILT_IN_TIMESTAMP, TemplateCreateInput, TemplateProperty, TemplatePropertyType,
    TemplateUpdateInput, Templates,
};
use serde_json::json;

const NOW: i64 = 1_760_000_000_000;

#[derive(Default)]
struct MemoryStore(Mutex<HashMap<SecureStoreKey, Vec<u8>>>);

impl SecureStore for MemoryStore {
    fn get(&self, key: SecureStoreKey) -> Result<Option<Vec<u8>>, SecureStoreError> {
        Ok(self.0.lock().unwrap().get(&key).cloned())
    }
    fn set(&self, key: SecureStoreKey, value: Vec<u8>) -> Result<(), SecureStoreError> {
        self.0.lock().unwrap().insert(key, value);
        Ok(())
    }
    fn delete(&self, key: SecureStoreKey) -> Result<(), SecureStoreError> {
        self.0.lock().unwrap().remove(&key);
        Ok(())
    }
    fn clear(&self) -> Result<(), SecureStoreError> {
        self.0.lock().unwrap().clear();
        Ok(())
    }
}

struct Lib {
    _dir: tempfile::TempDir,
    vault: PathBuf,
    templates: Templates,
}

fn library() -> Lib {
    let dir = tempfile::Builder::new()
        .prefix("memry-templates-")
        .tempdir()
        .expect("tmp");
    let vault = dir.path().join("vault");
    let core = vault.join(".memry").join("core");
    std::fs::create_dir_all(&core).expect("vault dirs");
    let store: Arc<dyn SecureStore> = Arc::new(MemoryStore::default());
    ensure_device_identity(store.clone()).expect("device identity");
    let core =
        Vault::open("vault".into(), core.to_string_lossy().into_owned()).expect("open data.db");
    Lib {
        templates: Templates::new(vault.clone(), core.templates(store).expect("store")),
        _dir: dir,
        vault,
    }
}

fn stage() -> TemplateProperty {
    TemplateProperty {
        name: "Stage".into(),
        kind: TemplatePropertyType::Select,
        value: json!("Draft"),
        options: Some(vec!["Draft".into(), "Final".into()]),
    }
}

fn input(name: &str) -> TemplateCreateInput {
    TemplateCreateInput {
        name: name.into(),
        description: Some("Template coverage".into()),
        icon: Some("T".into()),
        tags: vec!["e2e-template".into()],
        properties: vec![stage()],
        content: "# Template heading\n\nBody".into(),
    }
}

fn legacy(lib: &Lib, id: &str) -> PathBuf {
    lib.vault
        .join(".memry")
        .join("templates")
        .join(format!("{id}.md"))
}

fn write_legacy(lib: &Lib, id: &str) -> PathBuf {
    let path = legacy(lib, id);
    std::fs::create_dir_all(path.parent().unwrap()).expect("templates dir");
    std::fs::write(&path, format!("---\nid: {id}\nname: Old\n---\nold body\n")).expect("legacy");
    path
}

#[test]
fn create_update_duplicate_and_delete_round_trip() {
    let lib = library();
    let created = lib.templates.create(&input("Weekly"), NOW).expect("create");
    assert_eq!(created.tags, vec!["e2e-template"]);
    assert_eq!(
        created.properties,
        vec![
            json!({ "name": "Stage", "type": "select", "value": "Draft", "options": ["Draft", "Final"] })
        ]
    );
    assert_eq!(created.icon.as_deref(), Some("T"));

    let updated = lib
        .templates
        .update(
            &TemplateUpdateInput {
                id: created.id.clone(),
                name: Some("Weekly Updated".into()),
                tags: Some(vec!["e2e-template".into(), "updated".into()]),
                icon: Some(None),
                content: Some("# Updated\n\nBody".into()),
                ..TemplateUpdateInput::default()
            },
            NOW + 1,
        )
        .expect("update");
    assert_eq!(updated.name, "Weekly Updated");
    assert_eq!(updated.tags, vec!["e2e-template", "updated"]);
    assert_eq!(updated.icon, None, "icon: null clears the icon");
    assert_eq!(updated.description.as_deref(), Some("Template coverage"));
    assert_eq!(
        updated.properties, created.properties,
        "an absent field stays"
    );

    let copy = lib
        .templates
        .duplicate(&created.id, "Weekly Copy", NOW + 2)
        .expect("duplicate");
    assert_ne!(copy.id, created.id);
    assert_eq!(
        (copy.content.as_str(), &copy.tags),
        (updated.content.as_str(), &updated.tags)
    );

    let names: Vec<String> = lib
        .templates
        .list()
        .expect("list")
        .into_iter()
        .filter(|t| !t.is_built_in)
        .map(|t| t.name)
        .collect();
    assert_eq!(names, ["Weekly Copy", "Weekly Updated"]);

    lib.templates.delete(&copy.id, NOW + 3).expect("delete");
    lib.templates.delete(&created.id, NOW + 3).expect("delete");
    assert!(
        lib.templates
            .list()
            .expect("list")
            .iter()
            .all(|t| t.is_built_in)
    );
    assert_eq!(lib.templates.get(&created.id).expect("get"), None);
}

#[test]
fn task_block_suffixes_never_reach_a_body_written_or_read() {
    let lib = library();
    let body = "- [ ] call Ana {task:t1abc}\n- [x] done {task:}\nplain {task:t2}";
    let created = lib
        .templates
        .create(
            &TemplateCreateInput {
                content: body.into(),
                ..input("Tasks")
            },
            NOW,
        )
        .expect("create");
    assert_eq!(
        created.content,
        "- [ ] call Ana\n- [x] done\nplain {task:t2}"
    );
    let updated = lib
        .templates
        .update(
            &TemplateUpdateInput {
                id: created.id.clone(),
                content: Some("- [ ] again {task:t9}".into()),
                ..TemplateUpdateInput::default()
            },
            NOW + 1,
        )
        .expect("update");
    assert_eq!(updated.content, "- [ ] again");
}

#[test]
fn a_name_is_1_to_200_units_and_a_property_needs_a_name() {
    let lib = library();
    let refused = |result: Result<_, TemplateWriteError>| {
        assert!(
            matches!(
                result,
                Err(TemplateWriteError::Storage(StorageError::Invalid { .. }))
            ),
            "{result:?}"
        )
    };
    refused(lib.templates.create(&input(""), NOW));
    refused(lib.templates.create(&input(&"é".repeat(201)), NOW));
    lib.templates
        .create(&input(&"é".repeat(200)), NOW)
        .expect("200 units");
    let mut unnamed = input("ok");
    unnamed.properties[0].name.clear();
    refused(lib.templates.create(&unnamed, NOW));
    refused(lib.templates.duplicate("blank", "", NOW));
}

#[test]
fn built_ins_read_with_the_fixed_timestamp_and_copy_as_custom_templates() {
    let lib = library();
    let built_ins: Vec<_> = lib
        .templates
        .list()
        .expect("list")
        .into_iter()
        .filter(|t| t.is_built_in)
        .collect();
    assert_eq!(built_ins.len(), 8);
    assert_eq!(built_ins[0].name, "Blank Note", "built-ins by name");
    let weekly = lib
        .templates
        .get("weekly-review")
        .expect("get")
        .expect("built-in");
    assert_eq!(
        (weekly.created_at.as_str(), weekly.modified_at.as_str()),
        (BUILT_IN_TIMESTAMP, BUILT_IN_TIMESTAMP)
    );
    let copy = lib
        .templates
        .duplicate("weekly-review", "My week", NOW)
        .expect("duplicate");
    assert!(!copy.is_built_in);
    assert_eq!(copy.properties, weekly.properties);
    assert_eq!(copy.created_at, "2025-10-09T08:53:20.000Z");
}

#[test]
fn a_delete_removes_the_templates_legacy_file_and_only_that() {
    let lib = library();
    let created = lib.templates.create(&input("Mine"), NOW).expect("create");
    let own = write_legacy(&lib, &created.id);
    let other = write_legacy(&lib, "someone-else");
    lib.templates.delete(&created.id, NOW + 1).expect("delete");
    assert!(!own.exists(), "the deleted template's file goes");
    assert!(other.exists(), "every other legacy file stays");
}

#[cfg(unix)]
#[test]
fn a_legacy_file_reached_through_a_link_is_left_alone() {
    let lib = library();
    let created = lib.templates.create(&input("Linked"), NOW).expect("create");
    let elsewhere = lib.vault.join("notes");
    std::fs::create_dir_all(&elsewhere).expect("notes");
    let target = elsewhere.join(format!("{}.md", created.id));
    std::fs::write(&target, "a note").expect("note");
    std::fs::create_dir_all(lib.vault.join(".memry")).expect(".memry");
    std::os::unix::fs::symlink(&elsewhere, lib.vault.join(".memry").join("templates"))
        .expect("link");
    lib.templates.delete(&created.id, NOW + 1).expect("delete");
    assert!(
        target.exists(),
        "a file behind a linked folder is never removed"
    );
}

#[test]
fn a_refused_delete_keeps_the_legacy_file() {
    let lib = library();
    let file = write_legacy(&lib, "blank");
    assert!(lib.templates.delete("blank", NOW).is_err());
    let missing = write_legacy(&lib, "never-was");
    assert!(lib.templates.delete("never-was", NOW).is_err());
    assert!(file.exists() && missing.exists());
}

/// Electron's `BUILT_IN_TEMPLATES`, written by `scripts/electron-fixtures/capture-templates.mjs`.
fn electron_built_ins() -> Vec<serde_json::Value> {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/fixtures/electron-templates/built-ins.json"
    );
    serde_json::from_str(&std::fs::read_to_string(path).expect("the fixture")).expect("JSON")
}

#[test]
fn every_built_in_is_electrons_field_for_field() {
    let lib = library();
    let electron = electron_built_ins();
    let listed: Vec<String> = lib
        .templates
        .list()
        .expect("list")
        .into_iter()
        .filter(|t| t.is_built_in)
        .map(|t| t.id)
        .collect();
    let mut ids: Vec<String> = electron
        .iter()
        .map(|t| t["id"].as_str().expect("an id").to_owned())
        .collect();
    let mut sorted = listed.clone();
    sorted.sort();
    ids.sort();
    assert_eq!(sorted, ids, "the same built-ins, no more and no fewer");
    for expected in electron {
        let id = expected["id"].as_str().expect("an id");
        let view = lib.templates.get(id).expect("get").expect("a built-in");
        let mut got = serde_json::to_value(&view).expect("JSON");
        let fields = got.as_object_mut().expect("an object");
        assert_eq!(fields.remove("createdAt"), Some(json!(BUILT_IN_TIMESTAMP)));
        assert_eq!(fields.remove("modifiedAt"), Some(json!(BUILT_IN_TIMESTAMP)));
        assert_eq!(got, expected, "built-in {id}");
    }
}

#[test]
fn a_property_the_editor_sends_without_a_value_saves_as_null() {
    let lib = library();
    // As the renderer sends it over IPC: `TemplatePropertySchema.value` is `z.unknown()`.
    let create: TemplateCreateInput = serde_json::from_value(json!({
        "name": "No values",
        "properties": [{ "name": "Due", "type": "date" }],
    }))
    .expect("a create without a value");
    let made = lib.templates.create(&create, NOW).expect("create");
    assert_eq!(
        made.properties,
        [json!({ "name": "Due", "type": "date", "value": null })]
    );
    let update: TemplateUpdateInput = serde_json::from_value(json!({
        "id": made.id,
        "properties": [{ "name": "Owner", "type": "text" }, stage()],
    }))
    .expect("an update without a value");
    let saved = lib.templates.update(&update, NOW + 1).expect("update");
    let read = lib
        .templates
        .get(&saved.id)
        .expect("get")
        .expect("the template");
    assert_eq!(
        read.properties,
        [
            json!({ "name": "Owner", "type": "text", "value": null }),
            serde_json::to_value(stage()).expect("JSON"),
        ]
    );
}

#[test]
fn a_taken_name_refuses_a_create_or_rename_and_a_duplicate_takes_the_next_number() {
    let lib = library();
    let weekly = lib.templates.create(&input("Weekly"), NOW).expect("create");
    let other = lib.templates.create(&input("Other"), NOW).expect("create");

    let refused = lib
        .templates
        .create(&input(" weekly"), NOW + 1)
        .expect_err("a taken name");
    assert!(matches!(refused, TemplateWriteError::NameTaken { ref name } if name == "weekly"));
    let failure = map_core(&refused);
    assert_eq!(
        (failure.kind, failure.code),
        (FailureKind::Invalid, "template_name_taken")
    );
    let rename = TemplateUpdateInput {
        id: other.id.clone(),
        name: Some("Daily Standup".into()),
        ..TemplateUpdateInput::default()
    };
    assert!(matches!(
        lib.templates.update(&rename, NOW + 1),
        Err(TemplateWriteError::NameTaken { .. })
    ));

    let first = lib
        .templates
        .duplicate(&weekly.id, "Weekly", NOW + 2)
        .expect("duplicate");
    let second = lib
        .templates
        .duplicate("weekly-review", "weekly", NOW + 3)
        .expect("duplicate");
    assert_eq!(
        (first.name.as_str(), second.name.as_str()),
        ("Weekly 2", "weekly 3")
    );
}

#[test]
fn a_duplicate_of_a_deleted_or_unknown_template_answers_not_found_and_writes_nothing() {
    let lib = library();
    let gone = lib.templates.create(&input("Gone"), NOW).expect("create");
    lib.templates.delete(&gone.id, NOW + 1).expect("delete");
    for id in [gone.id.as_str(), "never-was"] {
        let refused = lib
            .templates
            .duplicate(id, "Gone copy", NOW + 2)
            .expect_err("no live source");
        let failure = map_core(&refused);
        assert_eq!(
            (failure.kind, failure.code),
            (FailureKind::NotFound, "not_found"),
            "{refused:?}"
        );
    }
    assert!(
        lib.templates
            .list()
            .expect("list")
            .iter()
            .all(|t| t.is_built_in),
        "no copy was written"
    );
}

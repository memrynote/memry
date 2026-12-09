//! The cases of Electron's `apps/desktop/src/main/ipc/folder-view-handlers.test.ts` that
//! `folder_view.rs` and the core's parity test do not reach, over the same real session.
//!
//! | Test                                                          | Electron                              |
//! | ------------------------------------------------------------- | ------------------------------------- |
//! | deleting a folder's only view drops the key from its file     | `folder-view-handlers.test.ts:203`    |
//! | a folder's own note is listed and its properties counted      | `folder-view-handlers.test.ts:328`    |
//! | a tag lists its tasks and inbox items with no note properties | `folder-view-handlers.test.ts:412,485`|
//! | a property keeps its stored type                              | `folder-view-handlers.test.ts:452`    |
//! | a tag counts properties over its own notes and has no formulas| `folder-view-handlers.test.ts:583,609`|
//! | a tag view is renamed in place and never onto a taken name    | `folder-view-handlers.test.ts:665`    |
//! | deleting a tag's last view pushes an empty list               | `folder-view-handlers.test.ts:710`    |
//! | folder and tag views live in separate stores                  | `folder-view-handlers.test.ts:724`    |

use memry_desktop::error::CoreError;
use memry_desktop::folder_view;
use serde_json::{Map, Value, json};

use crate::folder_view::{Fixture, folder, opened, tag, titles, view_names};

fn names(f: &Fixture, scope: &memry_desktop::folder_view::view::ViewScope) -> Vec<String> {
    view_names(&f.views(scope))
        .into_iter()
        .map(|(name, _)| name)
        .collect()
}

fn row<'a>(rows: &'a Value, title: &str) -> &'a Value {
    rows["notes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["title"] == json!(title))
        .unwrap_or_else(|| panic!("no row {title} in {rows}"))
}

#[test]
fn deleting_a_folders_only_view_drops_the_key_from_its_file() {
    let only = "---\nviews:\n  - name: Only\n    type: table\n    default: true\n---\n";
    let mut f = opened(&[("P/.folder.md", only), ("P/Note.md", "Body\n")]);
    let scope = folder("P");
    f.delete_view(&scope, "Only");
    assert_eq!(f.views(&scope)["views"], Value::Null);
    // The emptied file goes, or keeps only what else it held.
    let file = f.e.vault.join("P/.folder.md");
    let written = std::fs::read_to_string(&file).unwrap_or_default();
    assert!(!written.contains("views"), "{written}");
    f.e.close();
}

#[test]
fn a_folders_own_note_is_listed_and_its_properties_counted() {
    let mut f = opened(&[
        ("work/Projects/inside.md", "Inside\n"),
        ("work/Projects/sub/inside-2.md", "Deeper\n"),
        (
            "work/Projects.md",
            "---\nowner: kaan\n---\nThe folder's page\n",
        ),
        ("work/Projects.v2.md", "---\nother: x\n---\nA longer stem\n"),
    ]);
    let scope = folder("work/Projects");
    let rows = f.rows(scope.clone());
    assert_eq!(titles(&rows), ["Projects", "inside", "inside-2"]);
    assert_eq!(rows["total"], json!(3));
    let own = row(&rows, "Projects");
    assert_eq!(own["folder"], json!("/"));
    assert_eq!(own["properties"], json!({"owner": "kaan"}));

    let columns = folder_view::available_properties(&f.open(), &scope, None).unwrap();
    let counted: Vec<(&str, u32)> = columns
        .properties
        .iter()
        .map(|p| (p.name.as_str(), p.usage_count))
        .collect();
    assert_eq!(counted, [("owner", 1)]);
    f.e.close();
}

#[test]
fn a_tag_lists_its_tasks_and_inbox_items_with_no_note_properties() {
    let mut f = opened(&[(
        "projects/araba.md",
        "---\ntags: [araba]\nstatus: active\n---\n",
    )]);
    f.open()
        .vault
        .db_handle()
        .call_blocking(|data| {
            data.execute_batch(
                "INSERT INTO tasks (id, title, project_id, tags) \
                   VALUES ('task-araba', 'Araba task', 'p', '[\"araba\"]');
                 INSERT INTO inbox_items (id, type, title) VALUES ('inbox-araba', 'note', 'Araba inbox');
                 INSERT INTO inbox_item_tags (item_id, tag, created_at) VALUES ('inbox-araba', 'araba', 1);",
            )
            .unwrap();
            Ok(())
        })
        .unwrap();
    let rows = f.rows(tag("araba", &[]));
    let mut kinds: Vec<&str> = rows["notes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["kind"].as_str().unwrap())
        .collect();
    kinds.sort_unstable();
    assert_eq!(kinds, ["inbox", "note", "task"], "{rows}");
    for row in rows["notes"].as_array().unwrap() {
        let expected = match row["kind"].as_str().unwrap() {
            "note" => json!({"status": "active"}),
            _ => Value::Object(Map::new()),
        };
        assert_eq!(row["properties"], expected, "{row}");
    }
    f.e.close();
}

#[test]
fn a_property_keeps_its_stored_type() {
    let mut f = opened(&[
        ("projects/text.md", "---\ntags: [araba]\ncode: '123'\n---\n"),
        ("projects/number.md", "---\ntags: [other]\ncount: 7\n---\n"),
    ]);
    let by_tag = f.rows(tag("araba", &[]));
    assert_eq!(row(&by_tag, "text")["properties"], json!({"code": "123"}));
    let by_folder = f.rows(folder("projects"));
    assert_eq!(
        row(&by_folder, "text")["properties"],
        json!({"code": "123"})
    );
    assert_eq!(row(&by_folder, "number")["properties"], json!({"count": 7}));
    f.e.close();
}

#[test]
fn a_tag_counts_properties_over_its_own_notes_and_has_no_formulas() {
    let mut f = opened(&[
        (
            "projects/araba.md",
            "---\ntags: [araba]\nstatus: active\n---\n",
        ),
        (
            "notes/untagged.md",
            "---\ntags: [other-tag]\nstatus: done\n---\n",
        ),
    ]);
    let scope = tag("araba", &[]);
    let resolved = f.schemas().resolved_tags().unwrap();
    let columns = folder_view::available_properties(&f.open(), &scope, Some(&resolved)).unwrap();
    let status = columns
        .properties
        .iter()
        .find(|p| p.name == "status")
        .expect("status is offered");
    assert_eq!((status.type_name.as_str(), status.usage_count), ("text", 1));
    assert!(columns.formulas.is_empty());
    f.e.close();
}

#[test]
fn a_tag_view_is_renamed_in_place_and_never_onto_a_taken_name() {
    let mut f = opened(&[("Note.md", "---\ntags: [araba]\n---\n")]);
    let scope = tag("araba", &[]);
    f.set_view(
        &scope,
        json!({"name": "Default", "type": "table", "default": true}),
        None,
    )
    .unwrap();
    f.set_view(&scope, json!({"name": "New view 12", "type": "grid"}), None)
        .unwrap();
    f.set_view(
        &scope,
        json!({"name": "Reading", "type": "grid"}),
        Some("New view 12"),
    )
    .unwrap();
    assert_eq!(names(&f, &scope), ["Default", "Reading"]);

    let clash = f
        .set_view(
            &scope,
            json!({"name": "Default", "type": "grid"}),
            Some("Reading"),
        )
        .unwrap_err();
    assert_eq!(clash.kind_and_code().1, "view_name_conflict");
    assert_eq!(names(&f, &scope), ["Default", "Reading"]);
    f.e.close();
}

#[test]
fn deleting_a_tags_last_view_pushes_an_empty_list() {
    let mut f = opened(&[("Note.md", "---\ntags: [araba]\n---\n")]);
    let scope = tag("araba", &[]);
    f.set_view(
        &scope,
        json!({"name": "Open tasks", "type": "table", "default": true}),
        None,
    )
    .unwrap();
    f.delete_view(&scope, "Open tasks");
    let (payload, queued): (String, i64) = f
        .open()
        .vault
        .db_handle()
        .read_blocking(|data| {
            let payload = data
                .query_row(
                    "SELECT payload FROM sync_items \
                      WHERE item_type = 'tag_definition' AND item_id = 'araba'",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            let queued = data
                .query_row(
                    "SELECT COUNT(*) FROM outbox \
                      WHERE item_type = 'tag_definition' AND item_id = 'araba'",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            Ok((payload, queued))
        })
        .unwrap();
    let payload: Value = serde_json::from_str(&payload).unwrap();
    assert_eq!(payload["views"], json!([]), "{payload}");
    assert!(queued > 0, "the definition is queued for peers");
    f.e.close();
}

#[test]
fn folder_and_tag_views_live_in_separate_stores() {
    let mut f = opened(&[("araba/n.md", "---\ntags: [araba]\n---\n")]);
    f.set_view(
        &tag("araba", &[]),
        json!({"name": "Tag view", "type": "table", "default": true}),
        None,
    )
    .unwrap();
    assert_eq!(f.views(&folder("araba"))["views"], Value::Null);
    assert!(!f.e.vault.join("araba/.folder.md").exists());
    assert_eq!(names(&f, &tag("araba", &[])), ["Tag view"]);
    f.e.close();
}

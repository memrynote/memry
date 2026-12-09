use serde_json::{Value, json};

use super::{
    desktop_write_folders_to_create, keep_legacy_property_keys, read_back_failed_warning,
    with_built_body_option, with_created_folders,
};
use crate::agent::mcp::{ToolError, ToolErrorCode};

#[test]
fn a_built_body_takes_the_owners_choice_where_each_operation_takes_its_options() {
    let input = json!({ "itemId": "i1", "plainChecklists": false, "tags": ["a"] });
    assert_eq!(
        with_built_body_option("inbox.file", &[input], true),
        Some(vec![
            json!({ "itemId": "i1", "plainChecklists": true, "tags": ["a"] })
        ])
    );
    assert_eq!(
        with_built_body_option("inbox.convertToNote", &[json!("i1")], false),
        Some(vec![json!("i1"), json!({ "plainChecklists": false })])
    );
    assert_eq!(
        with_built_body_option(
            "inbox.convertToReminder",
            &[json!("i1"), json!({ "at": 1 })],
            true
        ),
        Some(vec![
            json!("i1"),
            json!({ "at": 1, "plainChecklists": true })
        ])
    );
    assert_eq!(
        with_built_body_option("inbox.linkToNote", &[json!("i1"), json!("n1")], true),
        Some(vec![
            json!("i1"),
            json!("n1"),
            Value::Null,
            json!({ "plainChecklists": true })
        ])
    );
    assert_eq!(
        with_built_body_option(
            "notes.importFiles",
            &[json!(["/a.md"]), json!("In"), json!({})],
            true
        ),
        Some(vec![
            json!(["/a.md"]),
            json!("In"),
            json!({ "plainChecklists": true })
        ])
    );
    for operation in [
        "notes.create",
        "notes.applyTemplate",
        "inbox.bulkFile",
        "tasks.importFilesToProject",
    ] {
        assert_eq!(
            with_built_body_option(operation, &[json!({ "x": 1 }), json!(2)], false),
            Some(vec![json!({ "x": 1, "plainChecklists": false }), json!(2)]),
            "{operation}"
        );
    }
    assert_eq!(
        with_built_body_option("notes.update", &[json!({})], true),
        None
    );
}

fn legacy(args: Vec<Value>, current: Value) -> Vec<Value> {
    let Value::Object(current) = current else {
        unreachable!()
    };
    keep_legacy_property_keys(args, |id| {
        assert_eq!(id, "n1");
        Ok(current)
    })
    .unwrap()
}

#[test]
fn properties_set_keeps_the_legacy_keys_it_leaves_out_and_deletes_the_ones_it_nulls() {
    let current = json!({ "id": "n1", "title": "Old", "created": "2024-01-01", "status": "x" });
    assert_eq!(
        legacy(
            vec![
                json!("n1"),
                json!({ "status": "y", "title": null, "modified": "m" }),
                json!(3)
            ],
            current,
        ),
        vec![
            json!("n1"),
            json!({ "status": "y", "modified": "m", "id": "n1", "created": "2024-01-01" }),
            json!(3),
        ]
    );
    // Not an id and a record: sent as it is, and nothing is read.
    let args = vec![json!("n1"), json!(["a"])];
    let refused = keep_legacy_property_keys(args.clone(), |_| {
        Err(ToolError::new(ToolErrorCode::Internal, "read"))
    });
    assert_eq!(refused.unwrap(), args);
}

#[test]
fn the_folders_a_write_would_create_are_predicted_from_its_arguments() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    std::fs::create_dir_all(root.join("Work")).unwrap();
    let predict = |operation: &str, args: Value| {
        desktop_write_folders_to_create(root, operation, args.as_array().unwrap())
    };
    assert_eq!(
        predict("notes.create", json!([{ "folder": "/Work/New/Deep/" }])),
        ["Work/New", "Work/New/Deep"]
    );
    assert_eq!(
        predict("notes.importFiles", json!([[], "Imports"])),
        ["Imports"]
    );
    assert_eq!(
        predict("notes.move", json!(["n1", "Work"])),
        Vec::<String>::new()
    );
    assert_eq!(
        predict("notes.move", json!(["n1", ""])),
        Vec::<String>::new()
    );
    assert_eq!(
        predict(
            "inbox.file",
            json!([{ "destination": { "path": "Filed" } }])
        ),
        ["Filed"]
    );
    assert_eq!(
        predict("inbox.file", json!([{ "destination": {} }])),
        Vec::<String>::new()
    );
    assert_eq!(
        predict("notes.update", json!([{ "folder": "X" }])),
        Vec::<String>::new()
    );
}

#[test]
fn a_landed_write_names_the_predicted_folders_that_now_exist() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    std::fs::create_dir_all(root.join("A/B")).unwrap();
    let predicted = ["A".to_owned(), "A/B".to_owned(), "A/B/C".to_owned()];
    assert_eq!(
        with_created_folders(json!({ "success": true }), &predicted, root),
        json!({ "success": true, "created_folders": ["A", "A/B"] })
    );
    assert_eq!(
        with_created_folders(json!(["x"]), &predicted, root),
        json!({ "result": ["x"], "created_folders": ["A", "A/B"] })
    );
    let failed = json!({ "success": false, "error": "no" });
    assert_eq!(
        with_created_folders(failed.clone(), &predicted, root),
        failed
    );
    let none = ["Z".to_owned()];
    assert_eq!(with_created_folders(json!(true), &none, root), json!(true));
    assert_eq!(with_created_folders(json!(true), &[], root), json!(true));
}

#[test]
fn a_failed_read_back_says_the_write_landed() {
    assert_eq!(
        read_back_failed_warning("Disk full"),
        "The write landed, but reading it back failed (Disk full). \
         Read the record to see what was stored."
    );
}

/// `folderExists`: a folder that cannot be read is there, so it is neither predicted nor named.
#[cfg(unix)]
#[test]
fn a_folder_that_cannot_be_read_counts_as_existing() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    std::fs::create_dir_all(root.join("Locked/Inner")).unwrap();
    std::fs::set_permissions(root.join("Locked"), std::fs::Permissions::from_mode(0o000)).unwrap();
    let predicted = desktop_write_folders_to_create(
        root,
        "notes.create",
        &[json!({ "folder": "Locked/Inner" })],
    );
    let named = with_created_folders(json!({}), &["Locked/Inner".to_owned()], root);
    std::fs::set_permissions(root.join("Locked"), std::fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!(predicted, Vec::<String>::new());
    assert_eq!(named, json!({ "created_folders": ["Locked/Inner"] }));
}

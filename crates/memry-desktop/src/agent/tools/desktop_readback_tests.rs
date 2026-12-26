use serde_json::{Value, json};

use super::desktop_write_readback;
use crate::agent::runtime::classified_desktop_writes;

/// The keys of Electron's `READBACKS` (`tools/desktop-api-readback.ts:97-165`), in its order.
const ELECTRON_READBACKS: [&str; 59] = [
    "notes.ensurePropertyDefinition",
    "notes.addPropertyOption",
    "notes.addStatusOption",
    "notes.removePropertyOption",
    "notes.renamePropertyOption",
    "notes.updateOptionColor",
    "notes.setFolderConfig",
    "notes.setCalendarPropertyVisibility",
    "tasks.archive",
    "tasks.unarchive",
    "tasks.archiveProject",
    "tasks.updateStatus",
    "tasks.linkProjectItem",
    "tasks.unlinkProjectItem",
    "tasks.setProjectLinkPinned",
    "inbox.archive",
    "inbox.unarchive",
    "inbox.addTag",
    "inbox.removeTag",
    "inbox.unsnooze",
    "inbox.markViewed",
    "inbox.linkToNote",
    "inbox.retryTranscription",
    "inbox.retryMetadata",
    "inbox.snooze",
    "inbox.file",
    "inbox.setStaleThreshold",
    "tags.updateTagColor",
    "tags.updateTagIcon",
    "tags.renameTag",
    "tags.renameCategory",
    "tags.mergeTag",
    "tags.pinNoteToTag",
    "tags.unpinNoteFromTag",
    "tags.removeTagFromNote",
    "folderView.setConfig",
    "folderView.setView",
    "notes.createFolder",
    "notes.renameFolder",
    "inbox.undoFile",
    "inbox.undoArchive",
    "properties.rename",
    "settings.set",
    "settings.setJournalSettings",
    "settings.setAISettings",
    "settings.setVoiceTranscriptionSettings",
    "settings.setTabSettings",
    "settings.setNoteEditorSettings",
    "settings.setGeneralSettings",
    "settings.setEditorSettings",
    "settings.setTaskSettings",
    "settings.setKeyboardSettings",
    "settings.resetKeyboardSettings",
    "settings.setSyncSettings",
    "settings.setBackupSettings",
    "settings.setGraphSettings",
    "settings.setCalendarSettings",
    "settings.setFeaturesSettings",
    "settings.setInboxSettings",
];

#[test]
fn exactly_electrons_writes_read_back() {
    // A status update reads its project's list, which only the write's reply names.
    let reply = json!({ "status": { "projectId": "p1" } });
    let writes: Vec<&str> = classified_desktop_writes().collect();
    assert!(
        ELECTRON_READBACKS
            .iter()
            .all(|listed| writes.contains(listed))
    );
    for operation in writes {
        let readback = desktop_write_readback(operation, &[json!("x")], &reply);
        assert_eq!(
            readback.is_some(),
            ELECTRON_READBACKS.contains(&operation),
            "{operation}"
        );
    }
}

fn stored(operation: &str, args: &[Value], answer: &Value) -> (String, Vec<Value>, Value) {
    let readback = desktop_write_readback(operation, args, &json!({})).unwrap();
    let selected = readback.select(answer);
    (readback.operation.to_owned(), readback.args, selected)
}

#[test]
fn each_read_asks_electrons_operation_and_keeps_its_record() {
    assert_eq!(
        stored(
            "inbox.snooze",
            &[json!({ "itemId": "i1" })],
            &json!({ "id": "i1" })
        ),
        (
            "inbox.get".to_owned(),
            vec![json!("i1")],
            json!({ "id": "i1" })
        )
    );
    assert_eq!(
        stored("settings.setTabSettings", &[json!({})], &json!({ "a": 1 })),
        (
            "settings.getTabSettings".to_owned(),
            vec![],
            json!({ "a": 1 })
        )
    );

    let views = json!({ "views": [{ "name": "Board" }, { "name": "List", "x": 1 }] });
    assert_eq!(
        stored(
            "folderView.setView",
            &[json!("Work"), json!({ "name": "List" })],
            &views
        )
        .2,
        json!({ "name": "List", "x": 1 })
    );
    let (operation, args, none) = stored("folderView.setView", &[json!("Work"), json!({})], &views);
    assert_eq!(
        (operation.as_str(), args, none),
        ("folderView.getViews", vec![json!("Work")], Value::Null)
    );
}

#[test]
fn a_tag_matches_trimmed_and_folded_and_a_folder_without_its_slashes() {
    let tags = json!({ "tags": [{ "name": "other" }, { "name": "iş", "count": 2 }] });
    let renamed = stored("tags.renameTag", &[json!({ "newName": "  İş " })], &tags);
    assert_eq!(renamed.0, "tags.getAllWithCounts");
    assert_eq!(renamed.2, json!({ "name": "iş", "count": 2 }));

    let folders = json!([{ "path": "Work" }, { "path": "Work/Plans" }]);
    assert_eq!(
        stored(
            "notes.renameFolder",
            &[json!("Old"), json!("/Work/Plans/")],
            &folders
        )
        .2,
        json!({ "path": "Work/Plans" })
    );
}

#[test]
fn a_pin_reads_the_note_in_either_list_and_an_untag_reads_its_tags() {
    let notes = json!({ "pinnedNotes": [{ "id": "a" }], "unpinnedNotes": [{ "id": "b", "t": 1 }] });
    let pinned = stored(
        "tags.pinNoteToTag",
        &[json!({ "tag": "x", "noteId": "b" })],
        &notes,
    );
    assert_eq!(pinned.1, vec![json!({ "tag": "x" })]);
    assert_eq!(pinned.2, json!({ "id": "b", "t": 1 }));
    let untagged = stored(
        "tags.removeTagFromNote",
        &[json!({ "noteId": "n1", "tag": "x" })],
        &json!({ "id": "n1", "title": "T", "tags": ["y"] }),
    );
    assert_eq!(
        (untagged.0.as_str(), untagged.1, untagged.2),
        (
            "notes.get",
            vec![json!("n1")],
            json!({ "id": "n1", "tags": ["y"] })
        )
    );
    assert_eq!(
        stored(
            "tags.removeTagFromNote",
            &[json!({ "noteId": "n1" })],
            &Value::Null
        )
        .2,
        Value::Null
    );
}

#[test]
fn a_status_update_reads_back_only_when_its_reply_names_the_project() {
    let args = [json!("s1")];
    assert!(
        desktop_write_readback("tasks.updateStatus", &args, &json!({ "success": true })).is_none()
    );
    let readback = desktop_write_readback(
        "tasks.updateStatus",
        &args,
        &json!({ "status": { "projectId": "p1" } }),
    )
    .unwrap();
    assert_eq!(readback.operation, "tasks.listStatuses");
    assert_eq!(readback.args, vec![json!("p1")]);
    assert_eq!(
        readback.select(&json!([{ "id": "s0" }, { "id": "s1", "name": "Done" }])),
        json!({ "id": "s1", "name": "Done" })
    );
}

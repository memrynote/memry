//! The inbox edit commands through the IPC a renderer calls, over a real vault (Electron's
//! `inbox-crud-handlers.ts`): each answers as desktop's handler does, sends desktop's event after
//! the commit, keeps search current and asks for a push where desktop syncs.

use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};

use memry_core::seams::secure_store::SecureStore;
use memry_desktop::seams::secure_store::DeviceIdentityStore;
use memry_tauri::events::{InboxArchivedEvent, InboxUpdatedEvent};
use serde_json::{Value, json};
use tauri::{Listener, Manager};
use tauri_specta::Event;

use crate::inbox::{Fixture, counted_sync, opened, wait_until};

type Heard = Arc<Mutex<Vec<Value>>>;

fn listen(f: &Fixture, name: &str) -> Heard {
    let heard: Heard = Arc::default();
    let sink = Arc::clone(&heard);
    f.mocked
        .webview
        .app_handle()
        .listen_any(name, move |event| {
            sink.lock()
                .unwrap()
                .push(serde_json::from_str(event.payload()).unwrap());
        });
    heard
}

fn take(heard: &Heard) -> Vec<Value> {
    std::mem::take(&mut *heard.lock().unwrap())
}

fn capture(f: &Fixture, title: &str, content: &str) -> String {
    let answer = f.capture(json!({ "content": content, "title": title }));
    f.heard();
    answer["item"]["id"].as_str().unwrap().to_owned()
}

fn get(f: &Fixture, id: &str) -> Value {
    f.ok("inbox_get", json!({ "id": id }))
}

fn found(f: &Fixture, text: &str) -> Vec<String> {
    let found = f.ok(
        "search_query",
        json!({ "input": { "text": text, "types": ["inbox"] } }),
    );
    found["groups"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|group| group["results"].as_array().unwrap())
        .map(|item| item["id"].as_str().unwrap().to_owned())
        .collect()
}

fn refused(answer: &Value, error: &str) {
    assert_eq!(answer["success"], false, "{answer}");
    assert_eq!(answer["error"], error, "{answer}");
}

#[test]
fn an_update_rewrites_title_and_body_announces_and_reindexes() {
    let f = opened();
    let updated = listen(&f, InboxUpdatedEvent::NAME);
    let id = capture(&f, "Walrus Plan", "old body");

    let answer = f.ok(
        "inbox_update",
        json!({ "input": { "id": id, "title": "Narwhal Plan", "content": "new body" } }),
    );
    assert_eq!(answer["success"], true, "{answer}");
    assert_eq!(answer["item"]["title"], "Narwhal Plan");
    assert_eq!(answer["item"]["content"], "new body");
    assert_eq!(get(&f, &id), answer["item"]);

    let heard = take(&updated);
    assert_eq!(heard.len(), 1);
    assert_eq!(heard[0]["id"], id.as_str());
    assert_eq!(heard[0]["changes"]["title"], "Narwhal Plan");
    assert_eq!(heard[0]["changes"]["content"], "new body");
    assert_eq!(
        heard[0]["changes"]["modifiedAt"],
        answer["item"]["modifiedAt"]
    );

    assert_eq!(found(&f, "Narwhal"), [id.as_str()]);
    assert!(found(&f, "Walrus").is_empty(), "search kept the old title");
}

#[test]
fn an_update_refusal_answers_false_and_writes_nothing() {
    let f = opened();
    let updated = listen(&f, InboxUpdatedEvent::NAME);
    let id = capture(&f, "Kept", "kept body");
    for input in [
        json!({ "id": id, "title": "" }),
        json!({ "id": id, "title": "t".repeat(201) }),
        json!({ "id": id, "content": "c".repeat(50_001) }),
    ] {
        let answer = f.ok("inbox_update", json!({ "input": input }));
        assert_eq!(answer["success"], false, "{answer}");
        assert_eq!(answer["item"], Value::Null);
    }
    let missing = f.ok(
        "inbox_update",
        json!({ "input": { "id": "missing", "title": "x" } }),
    );
    refused(&missing, "Item not found");
    assert_eq!(get(&f, &id)["title"], "Kept");
    assert!(take(&updated).is_empty());
}

#[test]
fn archive_and_its_undos_round_trip_with_desktops_events() {
    let f = opened();
    let updated = listen(&f, InboxUpdatedEvent::NAME);
    let archived = listen(&f, InboxArchivedEvent::NAME);
    let id = capture(&f, "Archive me", "body");

    refused(
        &f.ok("inbox_unarchive", json!({ "id": id })),
        "Item is not archived",
    );
    refused(
        &f.ok("inbox_archive", json!({ "id": "missing" })),
        "Item not found",
    );

    assert_eq!(f.ok("inbox_archive", json!({ "id": id }))["success"], true);
    assert_eq!(take(&archived), [json!({ "id": id })]);
    assert!(get(&f, &id)["archivedAt"].is_string());
    assert_eq!(
        f.list(json!({}))["total"],
        0,
        "an archived capture leaves the list"
    );
    assert_eq!(
        found(&f, "Archive"),
        [id.as_str()],
        "archived captures stay findable"
    );

    assert_eq!(
        f.ok("inbox_unarchive", json!({ "id": id }))["success"],
        true
    );
    assert_eq!(get(&f, &id)["archivedAt"], Value::Null);
    assert_eq!(
        take(&updated),
        [json!({ "id": id, "changes": { "archivedAt": null } })]
    );

    f.ok("inbox_archive", json!({ "id": id }));
    assert_eq!(
        f.ok("inbox_undo_archive", json!({ "id": id }))["success"],
        true
    );
    assert_eq!(get(&f, &id)["archivedAt"], Value::Null);
    refused(
        &f.ok("inbox_undo_archive", json!({ "id": id })),
        "Item is not archived",
    );
    assert_eq!(f.list(json!({}))["total"], 1);
}

#[test]
fn undo_file_returns_a_filed_capture_to_the_inbox() {
    let f = opened();
    let updated = listen(&f, InboxUpdatedEvent::NAME);
    let id = capture(&f, "Filed", "body");
    refused(
        &f.ok("inbox_undo_file", json!({ "id": id })),
        "Item is not filed",
    );

    let app = f.mocked.webview.app_handle();
    let store: Arc<dyn SecureStore> = app.state::<Arc<DeviceIdentityStore>>().inner().clone();
    let open = f.mocked.session().current().unwrap();
    open.vault
        .inbox(store)
        .unwrap()
        .mark_filed(id.clone(), "Notes/Filed.md".to_owned(), "folder".to_owned())
        .unwrap();
    assert!(get(&f, &id)["filedAt"].is_string());

    assert_eq!(
        f.ok("inbox_undo_file", json!({ "id": id }))["success"],
        true
    );
    let item = get(&f, &id);
    assert_eq!(item["filedAt"], Value::Null);
    assert_eq!(item["filedTo"], Value::Null);
    assert_eq!(item["filedAction"], Value::Null);
    assert_eq!(
        take(&updated),
        [json!({
            "id": id,
            "changes": { "filedAt": null, "filedTo": null, "filedAction": null }
        })]
    );
    assert_eq!(f.list(json!({}))["total"], 1);
}

#[test]
fn mark_viewed_stamps_the_capture_and_announces_it() {
    let f = opened();
    let updated = listen(&f, InboxUpdatedEvent::NAME);
    let id = capture(&f, "Seen", "body");
    assert_eq!(get(&f, &id)["viewedAt"], Value::Null);

    assert_eq!(
        f.ok("inbox_mark_viewed", json!({ "itemId": id }))["success"],
        true
    );
    let viewed = get(&f, &id)["viewedAt"].clone();
    assert!(viewed.is_string());
    assert_eq!(
        take(&updated),
        [json!({ "id": id, "changes": { "viewedAt": viewed } })]
    );

    refused(
        &f.ok("inbox_mark_viewed", json!({ "itemId": "" })),
        "itemId is required",
    );
    // Desktop's UPDATE of no row answers success and changes nothing.
    assert_eq!(
        f.ok("inbox_mark_viewed", json!({ "itemId": "missing" })),
        json!({ "success": true })
    );
    assert!(take(&updated).is_empty());
}

#[test]
fn tags_are_added_once_in_any_case_and_removed_in_any_case() {
    let f = opened();
    let updated = listen(&f, InboxUpdatedEvent::NAME);
    let id = capture(&f, "Tagged", "body");
    let tag = |cmd: &str, tag: &str| f.ok(cmd, json!({ "itemId": id, "tag": tag }));

    assert_eq!(tag("inbox_add_tag", "Later"), json!({ "success": true }));
    assert_eq!(tag("inbox_add_tag", "later"), json!({ "success": true }));
    assert_eq!(get(&f, &id)["tags"], json!(["Later"]));
    assert_eq!(tag("inbox_remove_tag", "LATER"), json!({ "success": true }));
    assert_eq!(get(&f, &id)["tags"], json!([]));

    refused(
        &f.ok("inbox_add_tag", json!({ "itemId": "missing", "tag": "x" })),
        "Item not found",
    );
    assert_eq!(
        f.ok(
            "inbox_remove_tag",
            json!({ "itemId": "missing", "tag": "x" })
        ),
        json!({ "success": true })
    );
    assert!(take(&updated).is_empty(), "tags send no event");
}

#[test]
fn a_permanent_delete_removes_the_capture_its_files_and_its_search_row() {
    let f = opened();
    let id = capture(&f, "Ocelot Memo", "body");
    let other = capture(&f, "Ocelot Kept", "body");
    let dir = f.mocked.vault.join("attachments/inbox").join(&id);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("photo.png"), b"png").unwrap();
    let kept = f.mocked.vault.join("attachments/inbox").join(&other);
    std::fs::create_dir_all(&kept).unwrap();
    std::fs::write(kept.join("photo.png"), b"png").unwrap();
    f.ok("inbox_add_tag", json!({ "itemId": id, "tag": "gone" }));

    assert_eq!(
        f.ok("inbox_delete_permanent", json!({ "id": id })),
        json!({ "success": true })
    );
    assert_eq!(get(&f, &id), Value::Null);
    assert!(!dir.exists(), "the capture's files stay on disk");
    assert!(
        kept.join("photo.png").exists(),
        "another capture's files went"
    );
    assert_eq!(found(&f, "Ocelot"), [other.as_str()]);
    assert_eq!(f.list(json!({}))["total"], 1);

    refused(
        &f.ok("inbox_delete_permanent", json!({ "id": id })),
        "Item not found",
    );
    // A missing id names no folder: `..` stays a refusal and removes nothing.
    refused(
        &f.ok("inbox_delete_permanent", json!({ "id": ".." })),
        "Item not found",
    );
    assert!(kept.join("photo.png").exists());
}

/// `syncInboxUpdate` / `syncInboxDelete`: an edit and a delete each ask for a push.
#[test]
fn edits_and_deletes_request_a_push() {
    let f = opened();
    let id = capture(&f, "Push me", "body");
    let passes = counted_sync(&f);

    assert_eq!(f.ok("inbox_archive", json!({ "id": id }))["success"], true);
    wait_until("the archive requested no push", || {
        passes.load(Ordering::SeqCst) >= 2
    });
    let before = passes.load(Ordering::SeqCst);
    assert_eq!(
        f.ok("inbox_delete_permanent", json!({ "id": id }))["success"],
        true
    );
    wait_until("the delete requested no push", || {
        passes.load(Ordering::SeqCst) > before
    });
}

//! Filing captures through the IPC a renderer calls, over a real vault (Electron's `inbox:file`,
//! `inbox:bulkFile` and `inbox:fileAllStale`, `inbox/filing.ts`): a text capture becomes a note
//! file in the folder, through the notes service, and is marked filed with its own outbox row;
//! a crash between the two never leaves it filed without its note, and filing it again files it
//! into the note made before.

use std::path::{Path, PathBuf};

use memry_tauri::events::InboxFiledEvent;
use serde_json::{Value, json};
use tauri_specta::Event;

use crate::inbox::{Fixture, opened};
use crate::inbox_batch::{captures, db, get, listen, queued, take};

const DAY_MS: i64 = 24 * 60 * 60 * 1000;

fn vault(f: &Fixture) -> PathBuf {
    f.mocked.session().current().unwrap().path.clone()
}

fn file(f: &Fixture, id: &str, folder: &str, tags: Value) -> Value {
    f.ok(
        "inbox_file",
        json!({ "input": {
            "itemId": id,
            "destination": { "type": "folder", "path": folder },
            "tags": tags,
        } }),
    )
}

fn notes_in(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .map(|entries| {
            entries
                .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
                .filter(|name| name.ends_with(".md"))
                .collect()
        })
        .unwrap_or_default();
    names.sort();
    names
}

#[test]
fn a_text_capture_files_into_a_folder_as_a_note_file_and_is_marked_filed() {
    let f = opened();
    let filed = listen(&f, InboxFiledEvent::NAME);
    let answer = f.capture(json!({ "content": "Plan the trip\nbook the train", "title": "Plan the trip", "tags": ["travel"] }));
    let id = answer["item"]["id"].as_str().unwrap().to_owned();
    db(&f, |conn| conn.execute("DELETE FROM outbox", []).map(drop));

    let response = file(&f, &id, "Projects", json!(["later"]));

    assert_eq!(response["success"], true, "{response}");
    let path = response["filedTo"].as_str().unwrap().to_owned();
    assert_eq!(path, "Projects/Plan the trip.md");
    let note_id = response["noteId"].as_str().unwrap().to_owned();
    let text = std::fs::read_to_string(vault(&f).join(&path)).unwrap();
    for tag in ["travel", "later", "inbox"] {
        assert!(text.contains(tag), "tag {tag} missing from {text}");
    }
    assert!(text.contains("Plan the trip\nbook the train"), "{text}");
    assert!(text.contains("*Filed from Inbox on "), "{text}");

    let item = get(&f, &id);
    assert!(item["filedAt"].is_string(), "{item}");
    assert_eq!(item["filedTo"], path.as_str());
    assert_eq!(item["filedAction"], "folder");
    assert_eq!(queued(&f, &id), 1, "the capture's filed row");
    assert!(queued(&f, &note_id) >= 1, "the note's create row");
    assert_eq!(
        take(&filed),
        vec![json!({ "id": id, "filedTo": path, "filedAction": "folder" })]
    );
    assert!(
        !vault(&f)
            .join(".memry/inbox-filing")
            .join(format!("{id}.json"))
            .exists()
    );

    let again = file(&f, &id, "Projects", json!([]));
    assert_eq!(again["success"], false);
    assert_eq!(again["error"], "Item has already been filed");
    assert_eq!(again["filedTo"], Value::Null);
    assert_eq!(
        notes_in(&vault(&f).join("Projects")),
        vec!["Plan the trip.md"]
    );
}

#[test]
fn a_second_capture_of_the_same_title_takes_the_next_free_name() {
    let f = opened();
    let ids = [
        f.capture(json!({ "content": "Same title" })),
        f.capture(json!({ "content": "Same title", "force": true })),
    ]
    .map(|answer| answer["item"]["id"].as_str().unwrap().to_owned());

    let first = file(&f, &ids[0], "Shared", json!([]));
    let second = file(&f, &ids[1], "Shared", json!([]));

    assert_eq!(first["filedTo"], "Shared/Same title.md", "{first}");
    assert_eq!(second["filedTo"], "Shared/Same title 1.md", "{second}");
    assert_eq!(
        notes_in(&vault(&f).join("Shared")),
        vec!["Same title 1.md", "Same title.md"]
    );
}

/// The capture's filed write fails after its note was made, as a crash between the two steps
/// leaves it: the capture stays unfiled with its content, and filing it again files it into
/// that note rather than a second one.
#[test]
fn a_crash_between_the_note_and_the_filed_mark_never_duplicates_the_note() {
    let f = opened();
    let filed = listen(&f, InboxFiledEvent::NAME);
    let id = captures(&f, 1).remove(0);
    db(&f, |conn| {
        conn.execute(
            "CREATE TRIGGER crash_mid_file BEFORE UPDATE OF filed_at ON inbox_items
              WHEN NEW.filed_at IS NOT NULL
              BEGIN SELECT RAISE(ABORT, 'crash between steps'); END",
            [],
        )
        .map(drop)
    });

    let crashed = file(&f, &id, "Projects", json!([]));

    assert_eq!(crashed["success"], false, "{crashed}");
    let item = get(&f, &id);
    assert_eq!(
        item["filedAt"],
        Value::Null,
        "filed without its filing: {item}"
    );
    assert_eq!(item["content"], "bulk capture 0");
    assert_eq!(queued(&f, &id), 0);
    assert_eq!(
        notes_in(&vault(&f).join("Projects")),
        vec!["bulk capture 0.md"]
    );
    assert!(take(&filed).is_empty());

    db(&f, |conn| {
        conn.execute("DROP TRIGGER crash_mid_file", []).map(drop)
    });
    let retried = file(&f, &id, "Projects", json!([]));

    assert_eq!(retried["success"], true, "{retried}");
    assert_eq!(retried["filedTo"], "Projects/bulk capture 0.md");
    assert_eq!(
        notes_in(&vault(&f).join("Projects")),
        vec!["bulk capture 0.md"]
    );
    assert_eq!(get(&f, &id)["filedTo"], "Projects/bulk capture 0.md");
    assert_eq!(queued(&f, &id), 1);
    assert_eq!(take(&filed).len(), 1);
    assert!(
        !vault(&f)
            .join(".memry/inbox-filing")
            .join(format!("{id}.json"))
            .exists()
    );
}

#[test]
fn a_new_note_destination_files_at_the_default_folder_as_a_note() {
    let f = opened();
    let id = captures(&f, 1).remove(0);

    let response = f.ok(
        "inbox_file",
        json!({ "input": { "itemId": id, "destination": { "type": "new-note" } } }),
    );

    assert_eq!(response["success"], true, "{response}");
    let path = response["filedTo"].as_str().unwrap();
    assert!(vault(&f).join(path).is_file(), "{path}");
    assert_eq!(get(&f, &id)["filedAction"], "note");
}

#[test]
fn bulk_file_files_each_item_and_reports_the_missing_one() {
    let f = opened();
    let filed = listen(&f, InboxFiledEvent::NAME);
    let ids = captures(&f, 2);

    let response = f.ok(
        "inbox_bulk_file",
        json!({ "input": {
            "itemIds": [ids[0], "missing", ids[1]],
            "destination": { "type": "folder", "path": "Bulk" },
        } }),
    );

    assert_eq!(
        response,
        json!({
            "success": false,
            "processedCount": 2,
            "errors": [{ "itemId": "missing", "error": "Inbox item not found" }],
        })
    );
    assert_eq!(
        notes_in(&vault(&f).join("Bulk")),
        vec!["bulk capture 0.md", "bulk capture 1.md"]
    );
    for id in &ids {
        assert_eq!(get(&f, id)["filedAction"], "folder");
        assert_eq!(queued(&f, id), 1);
    }
    assert_eq!(take(&filed).len(), 2);

    let elsewhere = f.ok(
        "inbox_bulk_file",
        json!({ "input": { "itemIds": [ids[0]], "destination": { "type": "note", "noteId": "n" } } }),
    );
    assert_eq!(
        elsewhere,
        json!({
            "success": false,
            "processedCount": 0,
            "errors": [{ "itemId": "", "error": "Bulk filing only supports folder destination" }],
        })
    );
    let none = f.invoke(
        "inbox_bulk_file",
        json!({ "input": { "itemIds": [], "destination": { "type": "folder" } } }),
    );
    assert!(none.is_err(), "{none:?}");
}

#[test]
fn file_all_stale_files_only_old_unsnoozed_captures_into_unsorted() {
    let f = opened();
    let ids = captures(&f, 3);
    let old = [ids[0].clone(), ids[1].clone()];
    db(&f, move |conn| {
        for id in &old {
            conn.execute(
                "UPDATE inbox_items SET created_at = created_at - ?1 WHERE id = ?2",
                rusqlite::params![30 * DAY_MS, id],
            )?;
        }
        Ok(())
    });
    f.ok(
        "inbox_bulk_snooze",
        json!({ "input": { "itemIds": [ids[1]], "snoozeUntil": "2999-01-01T00:00:00.000Z" } }),
    );

    let response = f.ok("inbox_file_all_stale", json!({}));

    assert_eq!(
        response,
        json!({ "success": true, "processedCount": 1, "errors": [] })
    );
    assert_eq!(get(&f, &ids[0])["filedTo"], "Unsorted/bulk capture 0.md");
    assert_eq!(get(&f, &ids[1])["filedAt"], Value::Null);
    assert_eq!(get(&f, &ids[2])["filedAt"], Value::Null);

    let nothing = f.ok("inbox_file_all_stale", json!({}));
    assert_eq!(
        nothing,
        json!({ "success": true, "processedCount": 0, "errors": [] })
    );
}

/// Makes every filed mark fail after its note, as a crash between the two steps leaves it.
fn crash_filed_marks(f: &Fixture) {
    db(f, |conn| {
        conn.execute(
            "CREATE TRIGGER crash_mid_file BEFORE UPDATE OF filed_at ON inbox_items
              WHEN NEW.filed_at IS NOT NULL
              BEGIN SELECT RAISE(ABORT, 'crash between steps'); END",
            [],
        )
        .map(drop)
    });
}

fn heal_filed_marks(f: &Fixture) {
    db(f, |conn| {
        conn.execute("DROP TRIGGER crash_mid_file", []).map(drop)
    });
}

fn journal(f: &Fixture, id: &str) -> PathBuf {
    vault(f)
        .join(".memry/inbox-filing")
        .join(format!("{id}.json"))
}

/// Electron's `convertToNote` has no file branch: an image, voice, pdf or video capture filed
/// as a new note becomes a markdown note with its text, its thumbnail embedded and the filed
/// footer. Filed into a folder its file is copied there (`inbox_file_binary.rs`), and one whose
/// file is missing refuses.
#[test]
fn a_file_capture_filed_as_a_new_note_becomes_a_markdown_note() {
    let f = opened();
    for kind in ["image", "voice", "pdf", "video"] {
        let answer = f.capture(json!({ "content": format!("{kind} words"), "title": format!("{kind} capture"), "force": true }));
        let id = answer["item"]["id"].as_str().unwrap().to_owned();
        let thumbnail = format!("attachments/inbox/{id}/thumb.png");
        std::fs::create_dir_all(vault(&f).join(format!("attachments/inbox/{id}"))).unwrap();
        std::fs::write(vault(&f).join(&thumbnail), b"png").unwrap();
        let (row, kind_owned) = (id.clone(), kind.to_owned());
        db(&f, move |conn| {
            conn.execute(
                "UPDATE inbox_items SET type = ?1 WHERE id = ?2",
                rusqlite::params![kind_owned, row],
            )?;
            conn.execute(
                "UPDATE sync_items SET payload = json_set(payload, '$.type', ?1,
                   '$.thumbnailPath', ?2, '$.attachmentPath', ?3)
                 WHERE item_type = 'inbox' AND item_id = ?4",
                rusqlite::params![
                    kind_owned,
                    thumbnail,
                    format!("attachments/inbox/{row}/file.bin"),
                    row
                ],
            )
            .map(drop)
        });

        let folder = file(&f, &id, "Media", json!([]));
        assert_eq!(folder["success"], false, "{kind}: {folder}");
        assert_eq!(get(&f, &id)["filedAt"], Value::Null, "{kind}");

        let response = f.ok(
            "inbox_file",
            json!({ "input": { "itemId": id, "destination": { "type": "new-note" } } }),
        );

        assert_eq!(response["success"], true, "{kind}: {response}");
        let path = response["filedTo"].as_str().unwrap().to_owned();
        assert!(
            path.ends_with(&format!("{kind} capture.md")),
            "{kind}: {path}"
        );
        let text = std::fs::read_to_string(vault(&f).join(&path)).unwrap();
        let body = text.split_once("\n---\n").map_or(text.as_str(), |(_, b)| b);
        assert!(
            body.contains(&format!("{kind} words\n\n![Thumbnail](")),
            "{kind}: {text}"
        );
        assert!(
            body.contains("/thumb.png)\n\n---\n*Filed from Inbox on "),
            "{kind}: {text}"
        );
        assert!(!body.contains("file.bin"), "{kind}: {text}");
        let item = get(&f, &id);
        assert_eq!(item["filedAction"], "note", "{kind}");
        assert_eq!(item["filedTo"], path.as_str(), "{kind}");
    }
}

/// A retry to another folder or with other tags makes a fresh note there, as Electron does;
/// the note the crashed filing made stays as a plain note.
#[test]
fn a_retry_to_another_target_files_into_a_fresh_note() {
    let f = opened();
    let ids = captures(&f, 2);
    crash_filed_marks(&f);
    for id in &ids {
        assert_eq!(file(&f, id, "A", json!([]))["success"], false);
    }
    heal_filed_marks(&f);

    let other_tags = file(&f, &ids[0], "A", json!(["later"]));
    assert_eq!(other_tags["success"], true, "{other_tags}");
    assert_eq!(other_tags["filedTo"], "A/bulk capture 0 1.md");
    let text = std::fs::read_to_string(vault(&f).join("A/bulk capture 0 1.md")).unwrap();
    assert!(text.contains("later"), "{text}");

    let elsewhere = file(&f, &ids[1], "B", json!([]));
    assert_eq!(elsewhere["success"], true, "{elsewhere}");
    assert_eq!(elsewhere["filedTo"], "B/bulk capture 1.md");
    assert_eq!(get(&f, &ids[1])["filedTo"], "B/bulk capture 1.md");
    assert_eq!(
        notes_in(&vault(&f).join("A")),
        vec![
            "bulk capture 0 1.md",
            "bulk capture 0.md",
            "bulk capture 1.md"
        ]
    );
    for id in &ids {
        assert!(!journal(&f, id).exists());
    }
}

/// A journal a crash left behind goes when its capture is archived or deleted.
#[test]
fn archiving_or_deleting_a_capture_drops_its_filing_journal() {
    let f = opened();
    let ids = captures(&f, 2);
    crash_filed_marks(&f);
    for id in &ids {
        assert_eq!(file(&f, id, "A", json!([]))["success"], false);
        assert!(journal(&f, id).is_file());
    }
    heal_filed_marks(&f);

    f.ok("inbox_archive", json!({ "id": ids[0] }));
    f.ok("inbox_delete_permanent", json!({ "id": ids[1] }));

    assert!(!journal(&f, &ids[0]).exists());
    assert!(!journal(&f, &ids[1]).exists());
}

/// A `.memry` that is a link may lead out of the vault: the journal is never written through
/// it, so the filing refuses before its note.
#[cfg(unix)]
#[test]
fn a_linked_memry_folder_refuses_the_filing_journal() {
    let f = opened();
    let id = captures(&f, 1).remove(0);
    let outside = tempfile::tempdir().unwrap();
    let memry = vault(&f).join(".memry");
    let real = vault(&f).join(".memry-real");
    std::fs::rename(&memry, &real).unwrap();
    std::fs::create_dir_all(outside.path().join("inbox-filing")).unwrap();
    std::os::unix::fs::symlink(outside.path(), &memry).unwrap();

    let response = file(&f, &id, "Projects", json!([]));

    std::fs::remove_file(&memry).unwrap();
    std::fs::rename(&real, &memry).unwrap();
    assert_eq!(response["success"], false, "{response}");
    assert!(notes_in(&vault(&f).join("Projects")).is_empty());
    assert_eq!(
        std::fs::read_dir(outside.path().join("inbox-filing"))
            .unwrap()
            .count(),
        0
    );
    assert_eq!(get(&f, &id)["filedAt"], Value::Null);
}

/// A `note` destination whose note is not there answers `success: false` with that note as
/// `filedTo`, as Electron's `fileItem` does, and writes nothing (linking: `inbox_link.rs`).
#[test]
fn a_note_destination_to_a_missing_note_writes_nothing() {
    let f = opened();
    let id = captures(&f, 1).remove(0);
    let before = notes_in(&vault(&f));

    let response = f.ok(
        "inbox_file",
        json!({ "input": { "itemId": id, "destination": { "type": "note", "noteId": "n1" } } }),
    );

    assert_eq!(response["success"], false, "{response}");
    assert_eq!(response["error"], "Target note not found: n1");
    assert_eq!(response["filedTo"], "n1");
    assert_eq!(notes_in(&vault(&f)), before);
    assert_eq!(get(&f, &id)["filedAt"], Value::Null);
    assert_eq!(queued(&f, &id), 0);
    assert!(!journal(&f, &id).exists());
}

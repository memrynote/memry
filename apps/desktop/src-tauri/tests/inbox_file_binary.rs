//! Filing a file capture into a folder, and filing into notes staged by title, through the IPC a
//! renderer calls, over a real vault (Electron's `inbox:file`: `fileBinaryToFolder` and
//! `resolveFilingTargets` of `inbox/filing.ts`). A crash at any step leaves the capture with its
//! file and unfiled, and filing it again takes the copy and the staged notes made before.

use memry_core::domain::vault_locks::TargetKind;
use memry_tauri::events::InboxFiledEvent;
use serde_json::{Value, json};
use tauri_specta::Event;

use crate::inbox::{Fixture, opened};
use crate::inbox_batch::{captures, get, listen, queued, take};
use crate::inbox_link::{
    as_image, crash_filed_marks, heal_filed_marks, id_at, journal, lines, link,
    opened_with_targets, read, vault,
};

fn file(f: &Fixture, id: &str, folder: &str) -> Value {
    f.ok(
        "inbox_file",
        json!({ "input": { "itemId": id, "destination": { "type": "folder", "path": folder }, "tags": ["t"] } }),
    )
}

fn names_in(f: &Fixture, folder: &str) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(vault(f).join(folder))
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

/// The vault-relative path of note `id`.
fn path_of(f: &Fixture, id: &str) -> String {
    let files = f.mocked.session().current().unwrap().vault.note_files();
    files.by_id(id).unwrap().expect("a row").path
}

/// `fileBinaryToFolder`: the file lands in the folder under the capture's title with its
/// extension, the next free `-<n>` name when that is taken, and no note is made; the capture is
/// filed as `folder` to it with no `noteId`, and its inbox files go. `""` is the vault root.
#[test]
fn a_file_capture_files_into_a_folder_as_its_file_and_no_note() {
    let f = opened();
    let heard = listen(&f, InboxFiledEvent::NAME);
    let ids = captures(&f, 2);
    as_image(&f, &ids[0], "scan.png", b"png");
    as_image(&f, &ids[1], "memo.m4a", b"m4a");
    std::fs::create_dir_all(vault(&f).join("Media")).unwrap();
    std::fs::write(vault(&f).join("Media/bulk capture 0.png"), b"old").unwrap();

    let into_media = file(&f, &ids[0], "Media");
    let into_root = file(&f, &ids[1], "");

    assert_eq!(
        into_media,
        json!({ "success": true, "filedTo": "Media/bulk capture 0-1.png" })
    );
    assert_eq!(
        into_root,
        json!({ "success": true, "filedTo": "bulk capture 1.m4a" })
    );
    assert_eq!(
        names_in(&f, "Media"),
        ["bulk capture 0-1.png", "bulk capture 0.png"]
    );
    assert_eq!(
        std::fs::read(vault(&f).join("Media/bulk capture 0.png")).unwrap(),
        b"old"
    );
    for (id, file, bytes) in [
        (&ids[0], "Media/bulk capture 0-1.png", b"png"),
        (&ids[1], "bulk capture 1.m4a", b"m4a"),
    ] {
        assert_eq!(std::fs::read(vault(&f).join(file)).unwrap(), bytes);
        let item = get(&f, id);
        assert_eq!(item["filedTo"], file);
        assert_eq!(item["filedAction"], "folder");
        assert_eq!(queued(&f, id), 1, "the capture's filed row");
        assert!(!vault(&f).join(format!("attachments/inbox/{id}")).exists());
        assert!(!journal(&f, id).exists());
    }
    assert_eq!(take(&heard).len(), 2);
}

/// A crash after the copy and before the filed mark keeps the capture unfiled with its file;
/// filing it again files the copy made before, with no second one.
#[test]
fn a_crash_before_the_filed_mark_keeps_the_capture_and_files_the_same_copy() {
    let f = opened();
    let id = captures(&f, 1).remove(0);
    as_image(&f, &id, "scan.png", b"png");
    crash_filed_marks(&f);

    let crashed = file(&f, &id, "Media");

    assert_eq!(crashed["success"], false, "{crashed}");
    assert_eq!(get(&f, &id)["filedAt"], Value::Null);
    assert!(
        vault(&f)
            .join(format!("attachments/inbox/{id}/scan.png"))
            .is_file()
    );
    assert!(journal(&f, &id).is_file());
    heal_filed_marks(&f);

    let retried = file(&f, &id, "Media");

    assert_eq!(
        retried,
        json!({ "success": true, "filedTo": "Media/bulk capture 0.png" })
    );
    assert_eq!(names_in(&f, "Media"), ["bulk capture 0.png"]);
    assert!(!vault(&f).join(format!("attachments/inbox/{id}")).exists());
    assert!(!journal(&f, &id).exists());
}

/// `assertFolderWritable`: a locked folder refuses before anything is copied.
#[test]
fn a_locked_folder_refuses_a_file_capture_before_anything_is_copied() {
    let f = opened();
    let id = captures(&f, 1).remove(0);
    as_image(&f, &id, "scan.png", b"png");
    std::fs::create_dir_all(vault(&f).join("Media")).unwrap();
    let session = f.mocked.session().current().unwrap();
    session
        .vault
        .locks()
        .set(TargetKind::Folder, "Media", true, "device-a")
        .unwrap();

    let refused = file(&f, &id, "Media");

    assert_eq!(refused["success"], false, "{refused}");
    assert!(names_in(&f, "Media").is_empty());
    assert_eq!(get(&f, &id)["filedAt"], Value::Null);
    assert!(!journal(&f, &id).exists());
}

/// `resolveFilingTargets`: a target staged by title becomes an empty note of that title in the
/// filing's folder, which takes the capture's line and answers as the first target.
#[test]
fn a_staged_target_is_made_in_the_filing_folder_and_linked() {
    let (f, alpha, _) = opened_with_targets();
    let id = captures(&f, 1).remove(0);

    let response = link(
        &f,
        &id,
        json!({ "type": "note", "path": "Captures", "targets": [
            { "kind": "new", "title": "Fresh" },
            { "kind": "note", "noteId": alpha },
        ] }),
    );

    let fresh = id_at(&f, "Captures/Fresh.md");
    assert_eq!(
        response,
        json!({ "success": true, "filedTo": fresh, "noteId": fresh })
    );
    assert_eq!(
        lines(&read(&f, "Captures/Fresh.md"), "[[bulk capture 0]]"),
        1
    );
    assert_eq!(lines(&read(&f, "Alpha.md"), "[[bulk capture 0]]"), 1);
    let item = get(&f, &id);
    assert_eq!(item["filedTo"], "Captures/Fresh.md");
    assert_eq!(item["filedAction"], "linked");
    assert!(!journal(&f, &id).exists());
}

/// A file capture linked into a note staged with no folder: the note is made in the default
/// folder and the file is copied next to it.
#[test]
fn a_file_capture_links_into_a_staged_note() {
    let f = opened();
    let id = captures(&f, 1).remove(0);
    as_image(&f, &id, "scan.png", b"png");

    let response = link(
        &f,
        &id,
        json!({ "type": "note", "targets": [{ "kind": "new", "title": "Scans" }] }),
    );

    assert_eq!(response["success"], true, "{response}");
    let scans = response["noteId"].as_str().unwrap().to_owned();
    let path = path_of(&f, &scans);
    assert!(path.ends_with("Scans.md"), "{path}");
    let folder = path.rsplit_once('/').map_or("", |(dir, _)| dir);
    let copy = match folder {
        "" => "bulk capture 0.png".to_owned(),
        folder => format!("{folder}/bulk capture 0.png"),
    };
    assert_eq!(std::fs::read(vault(&f).join(&copy)).unwrap(), b"png");
    assert_eq!(get(&f, &id)["filedTo"], copy.as_str());
    assert_eq!(lines(&read(&f, &path), "- [[bulk capture 0]] *("), 1);
}

/// A crash after a staged note took the line: the retry with the same staged title takes that
/// note, so there is no second one and no second line.
#[test]
fn a_retry_after_a_crash_takes_the_staged_note_it_made() {
    let (f, alpha, _) = opened_with_targets();
    let id = captures(&f, 1).remove(0);
    let destination = json!({ "type": "note", "path": "Captures", "targets": [
        { "kind": "new", "title": "Fresh" },
        { "kind": "note", "noteId": alpha },
    ] });
    crash_filed_marks(&f);

    let crashed = link(&f, &id, destination.clone());

    assert_eq!(crashed["success"], false, "{crashed}");
    assert_eq!(get(&f, &id)["filedAt"], Value::Null);
    let fresh = id_at(&f, "Captures/Fresh.md");
    heal_filed_marks(&f);

    let retried = link(&f, &id, destination);

    assert_eq!(
        retried,
        json!({ "success": true, "filedTo": fresh, "noteId": fresh })
    );
    assert_eq!(names_in(&f, "Captures"), ["Fresh.md", "bulk capture 0.md"]);
    assert_eq!(
        lines(&read(&f, "Captures/Fresh.md"), "[[bulk capture 0]]"),
        1
    );
    assert_eq!(lines(&read(&f, "Alpha.md"), "[[bulk capture 0]]"), 1);
    assert!(!journal(&f, &id).exists());
}

/// A file capture's link filing retried with another first target in the same folder takes the
/// copy made before, so each target holds one line and there is one copy.
#[test]
fn a_link_retry_with_another_first_target_takes_the_same_copy() {
    let (f, alpha, beta) = opened_with_targets();
    let id = captures(&f, 1).remove(0);
    as_image(&f, &id, "scan.png", b"png");
    let targets = |first: &str, second: &str| {
        json!({ "type": "note", "targets": [
            { "kind": "note", "noteId": first },
            { "kind": "note", "noteId": second },
        ] })
    };
    crash_filed_marks(&f);

    assert_eq!(link(&f, &id, targets(&alpha, &beta))["success"], false);
    heal_filed_marks(&f);
    let retried = link(&f, &id, targets(&beta, &alpha));

    assert_eq!(retried["success"], true, "{retried}");
    assert_eq!(get(&f, &id)["filedTo"], "bulk capture 0.png");
    assert!(!vault(&f).join("bulk capture 0-1.png").exists());
    for rel in ["Alpha.md", "Beta.md"] {
        assert_eq!(lines(&read(&f, rel), "- [[bulk capture 0]] *("), 1, "{rel}");
    }
}

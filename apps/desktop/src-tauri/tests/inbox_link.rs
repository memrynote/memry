//! Filing a capture as a link into notes through the IPC a renderer calls, over a real vault
//! (Electron's `inbox:file` with a `note` destination, `linkToNotes` of `inbox/filing.ts`): the
//! capture becomes its own note, each target note gains one line under `## Inbox Captures` with
//! its own text kept, and the capture is filed as `linked`. A crash at any step leaves each
//! target with one line and the capture filed or not; the filing journal's two follow-ups
//! (a capture edited after a crash, a journal left after the filed mark) are here too.

use std::path::PathBuf;

use memry_core::domain::vault_locks::TargetKind;
use memry_tauri::events::InboxFiledEvent;
use serde_json::{Value, json};
use tauri_specta::Event;

use crate::inbox::{Fixture, opened, opened_with};
use crate::inbox_batch::{captures, db, get, listen, queued, take};

pub(crate) const ALPHA: &str =
    "---\ntags: [x]\n---\nAlpha body\n\n## Inbox Captures\n\n- [[Older]] *(2024-01-01)*\n";
const BETA: &str = "Beta body\n";

pub(crate) fn vault(f: &Fixture) -> PathBuf {
    f.mocked.session().current().unwrap().path.clone()
}

pub(crate) fn read(f: &Fixture, rel: &str) -> String {
    std::fs::read_to_string(vault(f).join(rel)).unwrap()
}

pub(crate) fn id_at(f: &Fixture, rel: &str) -> String {
    f.mocked
        .session()
        .current()
        .unwrap()
        .vault
        .note_files()
        .by_path(rel)
        .unwrap()
        .expect("a row")
        .note_id
}

pub(crate) fn journal(f: &Fixture, id: &str) -> PathBuf {
    vault(f)
        .join(".memry/inbox-filing")
        .join(format!("{id}.json"))
}

pub(crate) fn link(f: &Fixture, id: &str, destination: Value) -> Value {
    f.ok(
        "inbox_file",
        json!({ "input": { "itemId": id, "destination": destination } }),
    )
}

pub(crate) fn notes(ids: &[&str]) -> Value {
    json!({
        "type": "note",
        "path": "Captures",
        "targets": ids.iter().map(|id| json!({ "kind": "note", "noteId": id })).collect::<Vec<_>>(),
    })
}

pub(crate) fn lines(text: &str, needle: &str) -> usize {
    text.lines().filter(|line| line.contains(needle)).count()
}

/// Makes the filed mark fail after the links, as a crash between the steps leaves it.
pub(crate) fn crash_filed_marks(f: &Fixture) {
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

pub(crate) fn heal_filed_marks(f: &Fixture) {
    db(f, |conn| {
        conn.execute("DROP TRIGGER crash_mid_file", []).map(drop)
    });
}

pub(crate) fn opened_with_targets() -> (Fixture, String, String) {
    let f = opened_with(&[("Alpha.md", ALPHA), ("Beta.md", BETA)]);
    let (alpha, beta) = (id_at(&f, "Alpha.md"), id_at(&f, "Beta.md"));
    (f, alpha, beta)
}

#[test]
fn a_capture_links_into_each_target_under_its_inbox_captures_heading() {
    let (f, alpha, beta) = opened_with_targets();
    let heard = listen(&f, InboxFiledEvent::NAME);
    let answer =
        f.capture(json!({ "content": "Call the bank\nabout the card", "title": "Call the bank" }));
    let id = answer["item"]["id"].as_str().unwrap().to_owned();
    db(&f, |conn| conn.execute("DELETE FROM outbox", []).map(drop));

    let response = f.ok(
        "inbox_file",
        json!({ "input": { "itemId": id, "destination": notes(&[&alpha, &beta]), "tags": ["money"] } }),
    );

    assert_eq!(
        response,
        json!({ "success": true, "filedTo": alpha, "noteId": alpha })
    );
    let beta_text = read(&f, "Beta.md");
    let entry = beta_text
        .lines()
        .find(|line| line.starts_with("- [[Call the bank]]"))
        .expect("the line in Beta")
        .to_owned();
    // `- [[title]] - first line *(YYYY-MM-DD)*`, the local date.
    let date = entry
        .strip_prefix("- [[Call the bank]] - Call the bank *(")
        .and_then(|rest| rest.strip_suffix(")*"))
        .unwrap_or_else(|| panic!("{entry}"));
    assert!(
        date.len() == 10 && date.chars().filter(|c| *c == '-').count() == 2,
        "{entry}"
    );
    assert_eq!(
        read(&f, "Alpha.md"),
        format!(
            "---\ntags: [x]\n---\nAlpha body\n\n## Inbox Captures\n{entry}\n\n- [[Older]] *(2024-01-01)*\n"
        )
    );
    assert_eq!(
        read(&f, "Beta.md"),
        format!("Beta body\n\n## Inbox Captures\n\n{entry}\n")
    );
    let note = read(&f, "Captures/Call the bank.md");
    assert!(note.contains("Call the bank\nabout the card"), "{note}");
    for tag in ["money", "inbox"] {
        assert!(note.contains(tag), "{tag}: {note}");
    }
    let item = get(&f, &id);
    assert_eq!(item["filedAction"], "linked");
    assert_eq!(item["filedTo"], "Alpha.md");
    assert_eq!(queued(&f, &id), 1, "the capture's filed row");
    assert_eq!(
        take(&heard),
        vec![json!({ "id": id, "filedTo": "Alpha.md", "filedAction": "linked" })]
    );
    assert!(!journal(&f, &id).exists());
}

/// `noteIds` and `noteId` are the shapes before `targets`; an empty list and a missing note
/// refuse before anything is written, a staged note's too.
#[test]
fn the_older_shapes_link_and_every_refusal_writes_nothing() {
    let (f, alpha, beta) = opened_with_targets();
    let ids = captures(&f, 3);

    let by_ids = link(
        &f,
        &ids[0],
        json!({ "type": "note", "noteIds": [beta, alpha] }),
    );
    assert_eq!(by_ids["filedTo"], beta.as_str(), "{by_ids}");
    let by_id = link(&f, &ids[1], json!({ "type": "note", "noteId": alpha }));
    assert_eq!(by_id["success"], true, "{by_id}");
    assert_eq!(get(&f, &ids[0])["filedTo"], "Beta.md");
    assert_eq!(lines(&read(&f, "Alpha.md"), "[[bulk capture"), 2);

    let (before_alpha, before_beta) = (read(&f, "Alpha.md"), read(&f, "Beta.md"));
    let none = link(&f, &ids[2], json!({ "type": "note", "noteIds": [] }));
    assert_eq!(
        none,
        json!({ "success": false, "filedTo": null, "error": "At least one note ID required for linking" })
    );
    let missing = link(&f, &ids[2], notes(&[&alpha, "n-missing"]));
    assert_eq!(
        missing,
        json!({ "success": false, "filedTo": alpha, "noteId": alpha, "error": "Target note not found: n-missing" })
    );
    let staged = link(
        &f,
        &ids[2],
        json!({ "type": "note", "targets": [{ "kind": "note", "noteId": alpha }, { "kind": "new", "title": "Fresh" }, { "kind": "note", "noteId": "n-missing" }] }),
    );
    assert_eq!(
        staged["error"], "Target note not found: n-missing",
        "{staged}"
    );
    let untitled = f.invoke(
        "inbox_file",
        json!({ "input": { "itemId": ids[2], "destination": { "type": "note", "targets": [{ "kind": "new", "title": "" }] } } }),
    );
    assert!(untitled.is_err(), "{untitled:?}");
    let filed = link(&f, &ids[0], notes(&[&alpha]));
    assert_eq!(filed["error"], "Item has already been filed");

    assert_eq!(read(&f, "Alpha.md"), before_alpha);
    assert_eq!(read(&f, "Beta.md"), before_beta);
    assert!(!vault(&f).join("Captures").exists());
    assert!(!vault(&f).join("Fresh.md").exists(), "no staged note");
    assert_eq!(get(&f, &ids[2])["filedAt"], Value::Null);
    assert!(!journal(&f, &ids[2]).exists());
}

/// A crash after the links and before the filed mark: the capture stays unfiled, and filing it
/// again files it with no second line in a target and no second note.
#[test]
fn a_crash_before_the_filed_mark_leaves_one_line_per_target() {
    let (f, alpha, beta) = opened_with_targets();
    let id = captures(&f, 1).remove(0);
    crash_filed_marks(&f);

    let crashed = link(&f, &id, notes(&[&alpha, &beta]));

    assert_eq!(crashed["success"], false, "{crashed}");
    assert_eq!(get(&f, &id)["filedAt"], Value::Null);
    assert!(journal(&f, &id).is_file());
    heal_filed_marks(&f);

    let retried = link(&f, &id, notes(&[&alpha, &beta]));

    assert_eq!(retried["success"], true, "{retried}");
    for rel in ["Alpha.md", "Beta.md"] {
        assert_eq!(lines(&read(&f, rel), "[[bulk capture 0]]"), 1, "{rel}");
    }
    let made = std::fs::read_dir(vault(&f).join("Captures"))
        .unwrap()
        .count();
    assert_eq!(made, 1, "one capture note");
    assert_eq!(get(&f, &id)["filedAction"], "linked");
    assert!(!journal(&f, &id).exists());
}

/// A target refused after another took the line (an outside edit not fed yet), and a crash
/// after a target took the line but before the journal said so: the retry adds the line only
/// where it is missing.
#[test]
fn a_filing_stopped_between_targets_adds_each_line_once_on_retry() {
    let (f, alpha, beta) = opened_with_targets();
    let id = captures(&f, 1).remove(0);
    let files = f.mocked.session().current().unwrap().vault.note_files();
    let hash = files.by_id(&beta).unwrap().unwrap().content_hash;
    files.set_hash(&beta, Some("not-the-file")).unwrap();

    let stopped = link(&f, &id, notes(&[&alpha, &beta]));

    assert_eq!(stopped["success"], false, "{stopped}");
    assert_eq!(lines(&read(&f, "Alpha.md"), "[[bulk capture 0]]"), 1);
    assert_eq!(read(&f, "Beta.md"), BETA, "the refused target as it was");
    assert_eq!(get(&f, &id)["filedAt"], Value::Null);
    files.set_hash(&beta, hash.as_deref()).unwrap();
    // As a crash leaves it after Alpha's file took the line: the journal does not say so.
    let path = journal(&f, &id);
    let mut journaled: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    assert_eq!(journaled["linked"], json!([alpha]));
    journaled["linked"] = json!([]);
    std::fs::write(&path, journaled.to_string()).unwrap();

    let retried = link(&f, &id, notes(&[&alpha, &beta]));

    assert_eq!(retried["success"], true, "{retried}");
    for rel in ["Alpha.md", "Beta.md"] {
        assert_eq!(lines(&read(&f, rel), "[[bulk capture 0]]"), 1, "{rel}");
    }
    assert!(read(&f, "Alpha.md").contains("Alpha body"));
    assert!(!journal(&f, &id).exists());
}

/// Two captures with the same line, filed into one note, leave two lines: Electron adds the line
/// on every filing (`filing.ts:1552`). Only a retry skips a line, the one its own crash wrote.
#[test]
fn two_captures_with_the_same_line_link_twice_into_one_note() {
    let (f, alpha, _) = opened_with_targets();
    for _ in 0..2 {
        let id = f.capture(json!({ "content": "Buy milk" }))["item"]["id"]
            .as_str()
            .unwrap()
            .to_owned();

        let linked = link(&f, &id, notes(&[&alpha]));

        assert_eq!(linked["success"], true, "{linked}");
    }
    assert_eq!(
        lines(&read(&f, "Alpha.md"), "- [[Buy milk]] - Buy milk *("),
        2
    );
}

const MILK: &str = "- [[Buy milk]] - Buy milk *(";

fn buy_milk(f: &Fixture) -> String {
    f.capture(json!({ "content": "Buy milk" }))["item"]["id"]
        .as_str()
        .unwrap()
        .to_owned()
}

/// Alpha holding capture A's "Buy milk" line, and capture B's filing into `targets` stopped by
/// `refused` (an outside edit the app has not read yet, "try again"), then let through.
fn an_equal_capture_refused_at(
    f: &Fixture,
    alpha: &str,
    targets: &[&str],
    refused: &str,
) -> String {
    assert_eq!(link(f, &buy_milk(f), notes(&[alpha]))["success"], true);
    let b = buy_milk(f);
    let files = f.mocked.session().current().unwrap().vault.note_files();
    let hash = files.by_id(refused).unwrap().unwrap().content_hash;
    files.set_hash(refused, Some("not-the-file")).unwrap();
    let stopped = link(f, &b, notes(targets));
    assert_eq!(stopped["success"], false, "{stopped}");
    files.set_hash(refused, hash.as_deref()).unwrap();
    b
}

fn edit_journal(f: &Fixture, id: &str, edit: impl FnOnce(&mut Value)) {
    let path = journal(f, id);
    let mut journaled: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    edit(&mut journaled);
    std::fs::write(&path, journaled.to_string()).unwrap();
}

/// A refused edit ("the note changed while it was being edited; try again") of capture B into a
/// note holding equal capture A's line: filing B again adds B's line next to A's.
#[test]
fn a_refused_filing_filed_again_adds_its_line_next_to_an_equal_one() {
    let (f, alpha, _) = opened_with_targets();
    let b = an_equal_capture_refused_at(&f, &alpha, &[&alpha], &alpha);
    assert_eq!(lines(&read(&f, "Alpha.md"), MILK), 1);

    let retried = link(&f, &b, notes(&[&alpha]));

    assert_eq!(retried["success"], true, "{retried}");
    assert_eq!(lines(&read(&f, "Alpha.md"), MILK), 2);
    assert!(!journal(&f, &b).exists());
}

/// A crash after B's journal says its edit of Alpha began (Alpha holding A's line), before the
/// edit: the retry adds B's line, since Alpha holds no more copies than the journal counted.
#[test]
fn a_crash_before_the_edit_adds_the_line_next_to_an_equal_one() {
    let (f, alpha, _) = opened_with_targets();
    let b = an_equal_capture_refused_at(&f, &alpha, &[&alpha], &alpha);
    let entry = read(&f, "Alpha.md")
        .lines()
        .find(|line| line.starts_with(MILK))
        .unwrap()
        .to_owned();
    edit_journal(&f, &b, |journaled| {
        journaled["entry"] = json!(entry);
        journaled["pending"] = json!({ "noteId": alpha, "copies": 1 });
    });

    let retried = link(&f, &b, notes(&[&alpha]));

    assert_eq!(retried["success"], true, "{retried}");
    assert_eq!(lines(&read(&f, "Alpha.md"), MILK), 2);
}

/// A crash after B's line landed in Alpha (next to A's), before the journal linked it: the
/// retry finds one copy more than counted and adds no third line; Beta still takes its line.
#[test]
fn a_crash_after_the_edit_leaves_two_equal_lines_not_three() {
    let (f, alpha, beta) = opened_with_targets();
    let b = an_equal_capture_refused_at(&f, &alpha, &[&alpha, &beta], &beta);
    assert_eq!(lines(&read(&f, "Alpha.md"), MILK), 2);
    edit_journal(&f, &b, |journaled| {
        assert_eq!(
            journaled["pending"],
            json!({ "noteId": alpha, "copies": 1 })
        );
        journaled["linked"] = json!([]);
    });

    let retried = link(&f, &b, notes(&[&alpha, &beta]));

    assert_eq!(retried["success"], true, "{retried}");
    assert_eq!(lines(&read(&f, "Alpha.md"), MILK), 2);
    assert_eq!(lines(&read(&f, "Beta.md"), MILK), 1);
}

/// A link journal written before `pending` (`entry`, no count) keeps its rule: a target that
/// holds the line took it.
#[test]
fn a_journal_without_a_count_takes_a_target_holding_the_line_as_linked() {
    let (f, alpha, beta) = opened_with_targets();
    let b = an_equal_capture_refused_at(&f, &alpha, &[&alpha, &beta], &beta);
    edit_journal(&f, &b, |journaled| {
        journaled.as_object_mut().unwrap().remove("pending");
        journaled["linked"] = json!([]);
    });

    let retried = link(&f, &b, notes(&[&alpha, &beta]));

    assert_eq!(retried["success"], true, "{retried}");
    assert_eq!(lines(&read(&f, "Alpha.md"), MILK), 2);
    assert_eq!(lines(&read(&f, "Beta.md"), MILK), 1);
}

/// A retry that takes the note a crashed filing made names that note in its line, not a title
/// made again at the retry (a fallback `Inbox Note - <minute>` title moves with the clock).
#[test]
fn a_retry_links_the_note_it_takes_from_the_journal() {
    let f = opened_with(&[("Alpha.md", ALPHA), ("Captures/Picked.md", "Picked body\n")]);
    let (alpha, picked) = (id_at(&f, "Alpha.md"), id_at(&f, "Captures/Picked.md"));
    let id = captures(&f, 1).remove(0);
    crash_filed_marks(&f);
    let crashed = f.ok(
        "inbox_file",
        json!({ "input": { "itemId": id, "destination": { "type": "folder", "path": "Captures" } } }),
    );
    assert_eq!(crashed["success"], false, "{crashed}");
    heal_filed_marks(&f);
    // As a note made earlier under another title than the one the retry would make.
    let path = journal(&f, &id);
    let mut journaled: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    journaled["noteId"] = json!(picked);
    std::fs::write(&path, journaled.to_string()).unwrap();

    let retried = link(&f, &id, notes(&[&alpha]));

    assert_eq!(retried["success"], true, "{retried}");
    let text = read(&f, "Alpha.md");
    assert_eq!(
        lines(&text, "- [[Picked]] - bulk capture 0 *("),
        1,
        "{text}"
    );
    assert_eq!(lines(&text, "[[bulk capture 0]]"), 0, "{text}");
}

/// A locked target refuses the whole filing before anything is made (`assertNoteWritable`).
#[test]
fn a_locked_target_refuses_before_anything_is_written() {
    let (f, alpha, beta) = opened_with_targets();
    let id = captures(&f, 1).remove(0);
    f.mocked
        .session()
        .current()
        .unwrap()
        .vault
        .locks()
        .set(TargetKind::Note, &beta, true, "device-a")
        .unwrap();

    let refused = link(&f, &id, notes(&[&alpha, &beta]));

    assert_eq!(refused["success"], false, "{refused}");
    assert_eq!(read(&f, "Alpha.md"), ALPHA);
    assert!(!vault(&f).join("Captures").exists());
    assert!(!journal(&f, &id).exists());
}

/// VERIFY-6020 (a): a capture edited after a crashed filing files its text now into a fresh
/// note, as Electron's retry writes it; the note the crash left stays as a plain note.
#[test]
fn a_capture_edited_after_a_crash_files_its_new_text() {
    let f = opened();
    let id = captures(&f, 1).remove(0);
    crash_filed_marks(&f);
    let crashed = f.ok(
        "inbox_file",
        json!({ "input": { "itemId": id, "destination": { "type": "folder", "path": "P" } } }),
    );
    assert_eq!(crashed["success"], false, "{crashed}");
    heal_filed_marks(&f);
    f.ok(
        "inbox_update",
        json!({ "input": { "id": id, "content": "bulk capture 0, edited" } }),
    );

    let retried = f.ok(
        "inbox_file",
        json!({ "input": { "itemId": id, "destination": { "type": "folder", "path": "P" } } }),
    );

    assert_eq!(retried["success"], true, "{retried}");
    let path = retried["filedTo"].as_str().unwrap();
    assert!(read(&f, path).contains("bulk capture 0, edited"), "{path}");
    assert!(!read(&f, "P/bulk capture 0.md").contains("edited"));
    assert!(!journal(&f, &id).exists());
}

/// VERIFY-6020 (b): a journal whose capture is filed (a crash between the filed mark and the
/// journal's removal) goes at the next filing, of any capture.
#[test]
fn a_journal_left_after_the_filed_mark_goes_at_the_next_filing() {
    let f = opened();
    let ids = captures(&f, 2);
    crash_filed_marks(&f);
    let folder = json!({ "type": "folder", "path": "P" });
    assert_eq!(link(&f, &ids[0], folder.clone())["success"], false);
    heal_filed_marks(&f);
    let first = ids[0].clone();
    db(&f, move |conn| {
        conn.execute(
            "UPDATE inbox_items SET filed_at = 1, filed_to = 'P/bulk capture 0.md', filed_action = 'folder' WHERE id = ?1",
            [first],
        )
        .map(drop)
    });
    assert!(journal(&f, &ids[0]).is_file());

    assert_eq!(link(&f, &ids[1], folder)["success"], true);

    assert!(!journal(&f, &ids[0]).exists());
}

/// Makes the text capture `id` an image capture of `name` holding `bytes`.
pub(crate) fn as_image(f: &Fixture, id: &str, name: &str, bytes: &[u8]) {
    let image = format!("attachments/inbox/{id}/{name}");
    std::fs::create_dir_all(vault(f).join(format!("attachments/inbox/{id}"))).unwrap();
    std::fs::write(vault(f).join(&image), bytes).unwrap();
    let row = id.to_owned();
    db(f, move |conn| {
        conn.execute(
            "UPDATE sync_items SET payload = json_set(payload, '$.type', 'image',
               '$.attachmentPath', ?1)
             WHERE item_type = 'inbox' AND item_id = ?2",
            rusqlite::params![image, row],
        )?;
        conn.execute("UPDATE inbox_items SET type = 'image' WHERE id = ?1", [row])
            .map(drop)
    });
}

/// An image capture filed into notes with `imageMode: "embed"` (#6142) becomes the first
/// note's attachment and an image in each target.
#[test]
fn an_image_capture_filed_with_embed_is_embedded_in_its_targets() {
    let (f, alpha, beta) = opened_with_targets();
    let id = captures(&f, 1).remove(0);
    as_image(&f, &id, "photo.png", b"png");
    let destination = notes(&[&alpha, &beta]);

    let embedded = f.ok(
        "inbox_file",
        json!({ "input": { "itemId": id, "destination": destination, "imageMode": "embed" } }),
    );

    assert_eq!(embedded["success"], true, "{embedded}");
    assert_eq!(embedded["filedTo"], alpha.as_str());
    let filed_to = get(&f, &id)["filedTo"].as_str().unwrap().to_owned();
    assert!(
        filed_to.starts_with(&format!("attachments/{alpha}/")),
        "{filed_to}"
    );
    assert_eq!(std::fs::read(vault(&f).join(&filed_to)).unwrap(), b"png");
    assert_eq!(lines(&read(&f, "Alpha.md"), &format!("]({filed_to})")), 1);
    assert_eq!(lines(&read(&f, "Beta.md"), &format!("]({filed_to})")), 1);
    assert!(!journal(&f, &id).exists());
}

/// A file capture filed into notes is copied into the filing's folder and linked from each
/// target (`linkBinaryToNotes`); an image the attachment store refuses is linked so too and
/// answers `fellBackToLink`, which the renderer's warning reads.
#[test]
fn a_file_capture_is_linked_into_its_targets_and_a_refused_embed_reports_the_fallback() {
    let (f, alpha, beta) = opened_with_targets();
    let ids = captures(&f, 2);
    as_image(&f, &ids[0], "scan.png", b"png");
    as_image(&f, &ids[1], "photo.tiff", b"tiff");
    let destination = notes(&[&alpha, &beta]);

    let linked = link(&f, &ids[0], destination.clone());
    let fell_back = f.ok(
        "inbox_file",
        json!({ "input": { "itemId": ids[1], "destination": destination, "imageMode": "embed" } }),
    );

    assert_eq!(
        linked,
        json!({ "success": true, "filedTo": alpha, "noteId": alpha })
    );
    assert_eq!(
        fell_back,
        json!({ "success": true, "filedTo": alpha, "noteId": alpha, "fellBackToLink": true })
    );
    // `getFiledBinaryFilename`: the capture's title with its file's extension.
    for (id, file, title) in [
        (&ids[0], "Captures/bulk capture 0.png", "bulk capture 0"),
        (&ids[1], "Captures/bulk capture 1.tiff", "bulk capture 1"),
    ] {
        assert_eq!(get(&f, id)["filedTo"], file);
        assert_eq!(get(&f, id)["filedAction"], "linked");
        assert!(vault(&f).join(file).is_file(), "{file}");
        assert!(!vault(&f).join(format!("attachments/inbox/{id}")).exists());
        let line = format!("- [[{title}]] *(");
        assert_eq!(lines(&read(&f, "Alpha.md"), &line), 1);
        assert_eq!(lines(&read(&f, "Beta.md"), &line), 1);
    }
    assert!(!vault(&f).join(format!("attachments/{alpha}")).exists());
}

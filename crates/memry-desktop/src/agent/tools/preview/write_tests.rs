//! The note and folder write previews against the responses Electron's `buildPreviewDiffResponse`
//! gives for the same calls, captured by running it under tsx over fake `notes.read` and
//! `folders.list` handles holding the notes and listings below.

use serde_json::{Value, json};

use super::*;

fn plan() -> Option<StoredNote> {
    Some(StoredNote {
        title: "Plan".into(),
        context: Some("Work".into()),
        body: "Old line\nsecond\n".into(),
        tags: vec!["a".into(), "b".into()],
    })
}

fn note(title: &str, context: Option<&str>, body: &str, tags: usize) -> Option<StoredNote> {
    Some(StoredNote {
        title: title.into(),
        context: context.map(str::to_owned),
        body: body.into(),
        tags: (0..tags).map(|tag| format!("t{tag}")).collect(),
    })
}

fn answer(preview: ChangePreview) -> Value {
    serde_json::to_value(response(preview)).unwrap()
}

/// Electron's response for `preview`: the legacy triple filled from it.
fn electron(preview: Value) -> Value {
    let body = &preview["body"];
    json!({
        "title": preview["item"]["title"],
        "current": body.get("current").cloned().unwrap_or(json!("")),
        "candidate": body.get("candidate").cloned().unwrap_or(json!("")),
        "preview": preview,
    })
}

fn fields(item: Value, intent: &str, fields: Value) -> Value {
    electron(json!({
        "kind": "fields", "item": item, "intent": intent, "fields": fields,
        "body": null, "loss": [], "destructive": false,
    }))
}

fn loss(item: Value, loss: Value) -> Value {
    electron(json!({
        "kind": "loss", "item": item, "intent": "delete", "fields": [],
        "body": null, "loss": loss, "destructive": true,
    }))
}

fn item(kind: &str, id: Value, title: &str, context: Value) -> Value {
    json!({ "type": kind, "id": id, "title": title, "context": context })
}

#[test]
fn a_new_note_previews_its_body_and_tags_against_nothing() {
    let args = json!({
        "title": "Plan", "content_markdown": "Body\n- [ ] x", "folder_path": "/Work/",
        "tags": [" a ", "b"],
    });
    let expected = electron(json!({
        "kind": "body", "item": item("note", Value::Null, "Plan", json!("/Work/")),
        "intent": "create", "fields": [{ "key": "tags", "before": null, "after": "a, b" }],
        "body": { "current": "", "candidate": "Body\n- [ ] x" }, "loss": [], "destructive": false,
    }));
    assert_eq!(answer(notes::create_note(&args)), expected);

    // No folder or a blank one has no context; the title prints as sent.
    let args = json!({ "title": " T ", "content_markdown": "x", "folder_path": "  ", "tags": [] });
    let expected = electron(json!({
        "kind": "body", "item": item("note", Value::Null, " T ", Value::Null),
        "intent": "create", "fields": [],
        "body": { "current": "", "candidate": "x" }, "loss": [], "destructive": false,
    }));
    assert_eq!(answer(notes::create_note(&args)), expected);
    let bare = answer(notes::create_note(
        &json!({ "title": "T", "content_markdown": "" }),
    ));
    assert_eq!(bare["preview"]["item"]["context"], Value::Null);
    assert_eq!(bare["preview"]["fields"], json!([]));
}

#[test]
fn a_rename_shows_the_title_row_and_names_a_gone_note_by_the_new_title() {
    let n1 = item("note", json!("n1"), "Plan", json!("Work"));
    let renamed = notes::rename_note(&json!({ "id": "n1", "title": "Plan v2" }), plan());
    let row = json!([{ "key": "title", "before": "Plan", "after": "Plan v2" }]);
    assert_eq!(answer(renamed), fields(n1.clone(), "update", row));

    let same = notes::rename_note(&json!({ "id": "n1", "title": " Plan " }), plan());
    assert_eq!(answer(same), fields(n1, "update", json!([])));

    let gone = notes::rename_note(&json!({ "id": "gone", "title": "New" }), None);
    let row = json!([{ "key": "title", "before": null, "after": "New" }]);
    let expected = fields(
        item("note", json!("gone"), "New", Value::Null),
        "update",
        row,
    );
    assert_eq!(answer(gone), expected);
}

#[test]
fn a_move_shows_the_folder_row_from_the_notes_folder() {
    let args = json!({ "id": "n1", "folder_path": "Archive/2024" });
    let row = json!([{ "key": "folder", "before": "Work", "after": "Archive/2024" }]);
    let n1 = item("note", json!("n1"), "Plan", json!("Work"));
    assert_eq!(
        answer(notes::move_note(&args, plan())),
        fields(n1, "move", row)
    );

    let root = note("Root note", None, "", 0);
    let args = json!({ "id": "root", "folder_path": "Work" });
    let row = json!([{ "key": "folder", "before": null, "after": "Work" }]);
    let expected = fields(
        item("note", json!("root"), "Root note", Value::Null),
        "move",
        row,
    );
    assert_eq!(answer(notes::move_note(&args, root)), expected);

    let args = json!({ "id": "gone", "folder_path": "Work" });
    let row = json!([{ "key": "folder", "before": null, "after": "Work" }]);
    let expected = fields(
        item("note", json!("gone"), "gone", Value::Null),
        "move",
        row,
    );
    assert_eq!(answer(notes::move_note(&args, None)), expected);
}

#[test]
fn a_note_delete_lists_its_words_tags_and_excerpt() {
    let n1 = item("note", json!("n1"), "Plan", json!("Work"));
    let deleted = notes::delete_note(&json!({ "id": "n1" }), plan());
    let expected = loss(n1, json!(["words:3", "tags:2", "excerpt:Old line second"]));
    assert_eq!(answer(deleted), expected);

    // An empty body still counts its words; a filed binary reads with no body and no tags.
    let root = item("note", json!("root"), "Root note", Value::Null);
    let empty = notes::delete_note(&json!({ "id": "root" }), note("Root note", None, "", 0));
    assert_eq!(answer(empty), loss(root, json!(["words:0"])));

    let gone = notes::delete_note(&json!({ "id": "gone" }), None);
    let expected = loss(item("note", json!("gone"), "gone", Value::Null), json!([]));
    assert_eq!(answer(gone), expected);

    // A journal day reads as a note named by its date, in the journal folder.
    let day = note("2024-05-01", Some("journal"), "Morning run, then coffee", 1);
    let deleted = notes::delete_note(&json!({ "id": "j2024-05-01" }), day);
    let expected = loss(
        item("note", json!("j2024-05-01"), "2024-05-01", json!("journal")),
        json!(["words:4", "tags:1", "excerpt:Morning run, then coffee"]),
    );
    assert_eq!(answer(deleted), expected);
}

#[test]
fn a_note_delete_splits_words_on_javascripts_whitespace() {
    // U+00A0, U+3000, U+2028 and U+FEFF are `\s` to JavaScript; U+0085 is not.
    let body = "  Café\u{a0}☕\u{3000}naïve\n\n\tline\u{2028}two\u{feff}three\u{85}four  ";
    let uni = note("Ünïcödé 日本", Some("A/B"), body, 1);
    let excerpt = "excerpt:Café ☕ naïve line two three\u{85}four";
    let expected = loss(
        item("note", json!("uni"), "Ünïcödé 日本", json!("A/B")),
        json!(["words:6", "tags:1", excerpt]),
    );
    assert_eq!(
        answer(notes::delete_note(&json!({ "id": "uni" }), uni)),
        expected
    );
}

#[test]
fn a_note_delete_cuts_a_long_excerpt_at_239_utf16_units() {
    let body = format!("{}\n{}", "word ".repeat(60), "é".repeat(10));
    let long = notes::delete_note(&json!({ "id": "long" }), note("Long", Some("L"), &body, 0));
    let cut = format!("excerpt:{}word\u{2026}", "word ".repeat(47));
    let expected = loss(
        item("note", json!("long"), "Long", json!("L")),
        json!(["words:61", cut]),
    );
    assert_eq!(answer(long), expected);

    // Departure: Electron keeps the high half of a pair the cut splits (`a…a\u{d83c}…`); a Rust
    // string cannot hold it, so the pair is left out whole.
    let body = format!("{}🎉tail", "a".repeat(238));
    let emoji = notes::delete_note(&json!({ "id": "e" }), note("Emoji", None, &body, 0));
    let cut = format!("excerpt:{}\u{2026}", "a".repeat(238));
    assert_eq!(answer(emoji)["preview"]["loss"], json!(["words:1", cut]));
}

#[test]
fn folder_writes_show_the_paths_as_the_call_spells_them() {
    let create = folders::create_folder(&json!({ "path": "Projects/New" }));
    let row = json!([{ "key": "path", "before": null, "after": "Projects/New" }]);
    let expected = fields(
        item("folder", Value::Null, "Projects/New", Value::Null),
        "create",
        row,
    );
    assert_eq!(answer(create), expected);

    let create = folders::create_folder(&json!({ "path": "/x/" }));
    let row = json!([{ "key": "path", "before": null, "after": "/x/" }]);
    let expected = fields(
        item("folder", Value::Null, "/x/", Value::Null),
        "create",
        row,
    );
    assert_eq!(answer(create), expected);

    let rename = folders::rename_folder(&json!({ "old_path": "A", "new_path": "B/A" }));
    let row = json!([{ "key": "path", "before": "A", "after": "B/A" }]);
    let expected = fields(item("folder", Value::Null, "B/A", Value::Null), "move", row);
    assert_eq!(answer(rename), expected);

    let same = folders::rename_folder(&json!({ "old_path": "A", "new_path": " A " }));
    let expected = fields(
        item("folder", Value::Null, " A ", Value::Null),
        "move",
        json!([]),
    );
    assert_eq!(answer(same), expected);
}

#[test]
fn a_folder_delete_counts_what_its_listing_holds() {
    let entries = [
        json!({ "kind": "folder", "path": "Work/Sub" }),
        json!({ "kind": "note", "id": "a" }),
        json!({ "kind": "note", "id": "b" }),
        json!({ "kind": "file", "id": "c" }),
    ];
    let deleted = folders::delete_folder(&json!({ "path": "Work" }), &entries);
    let work = item("folder", Value::Null, "Work", Value::Null);
    assert_eq!(
        answer(deleted),
        loss(work, json!(["notes:2", "files:1", "folders:1"]))
    );

    let empty = folders::delete_folder(&json!({ "path": "Empty" }), &[]);
    let expected = loss(item("folder", Value::Null, "Empty", Value::Null), json!([]));
    assert_eq!(answer(empty), expected);

    let files = [json!({ "kind": "file", "id": "f" })];
    let deleted = folders::delete_folder(&json!({ "path": "Files" }), &files);
    let expected = loss(
        item("folder", Value::Null, "Files", Value::Null),
        json!(["files:1"]),
    );
    assert_eq!(answer(deleted), expected);
}

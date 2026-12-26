//! The responses Electron's `buildPreviewDiffResponse` gives for the same calls, captured by
//! running it over fake `notes.read` and `journal.getByDate` handles.

use serde_json::{Value, json};

use super::format::{count_words, display_value, field, optional_field};
use super::*;

fn plan() -> StoredNote {
    StoredNote {
        title: "Plan".into(),
        context: Some("Work".into()),
        body: "Old line\nsecond\n".into(),
        tags: Vec::new(),
    }
}

fn note_response(args: Value, note: StoredNote) -> Value {
    serde_json::to_value(response(update_note(&args, Some(note)).unwrap())).unwrap()
}

fn journal_response(args: Value, entry: Option<(&str, &str)>) -> Value {
    let entry = entry.map(|(id, body)| (id.to_owned(), body.to_owned()));
    serde_json::to_value(response(update_journal_entry(&args, entry))).unwrap()
}

/// Electron's response for a body edit with no field rows.
fn body(item: Value, current: &str, candidate: &str) -> Value {
    body_with(item, json!([]), current, candidate)
}

fn body_with(item: Value, fields: Value, current: &str, candidate: &str) -> Value {
    json!({
        "title": item["title"],
        "current": current,
        "candidate": candidate,
        "preview": {
            "kind": "body",
            "item": item,
            "intent": "update",
            "fields": fields,
            "body": { "current": current, "candidate": candidate },
            "loss": [],
            "destructive": false,
        },
    })
}

fn plan_item() -> Value {
    json!({ "type": "note", "id": "n1", "title": "Plan", "context": "Work" })
}

#[test]
fn a_note_replace_diffs_the_stored_body_against_the_new_one() {
    let current = "Old line\nsecond\n";
    let replaced = note_response(
        json!({ "id": "n1", "content_markdown": "New body" }),
        plan(),
    );
    assert_eq!(replaced, body(plan_item(), current, "New body"));
    let args = json!({ "id": "n1", "mode": "replace", "content_markdown": "" });
    assert_eq!(note_response(args, plan()), body(plan_item(), current, ""));
    // An unknown mode replaces, as Electron's builder reads it.
    let args = json!({ "id": "n1", "mode": "bogus", "content_markdown": "x" });
    assert_eq!(note_response(args, plan()), body(plan_item(), current, "x"));
}

#[test]
fn a_note_append_or_prepend_joins_the_bodies_with_a_blank_line() {
    let current = "Old line\nsecond\n";
    let args = json!({ "id": "n1", "mode": "prepend", "content_markdown": "Top" });
    let prepended = body(plan_item(), current, "Top\n\nOld line\nsecond\n");
    assert_eq!(note_response(args, plan()), prepended);
    // Departure: Electron's preview shows `Old line\nsecond\n\n\nAdded`, a blank line more than
    // its write lands (`handles-adapter.ts:89` drops the trailing line ends first). The
    // candidate here is the body the write lands.
    let args = json!({ "id": "n1", "mode": "append", "content_markdown": "Added" });
    let appended = body(plan_item(), current, "Old line\nsecond\n\nAdded");
    assert_eq!(note_response(args, plan()), appended);
}

#[test]
fn a_note_keeps_unicode_and_an_empty_body_takes_the_new_text_alone() {
    let unicode = StoredNote {
        title: "Ünïcödé 日本".into(),
        context: None,
        body: "Café ☕".into(),
        tags: Vec::new(),
    };
    let item = json!({ "type": "note", "id": "n2", "title": "Ünïcödé 日本", "context": null });
    let args = json!({ "id": "n2", "mode": "append", "content_markdown": "Ωmega 🎉" });
    let expected = body(item, "Café ☕", "Café ☕\n\nΩmega 🎉");
    assert_eq!(note_response(args, unicode), expected);

    let empty = StoredNote {
        title: "Empty".into(),
        context: Some("A/B".into()),
        body: String::new(),
        tags: Vec::new(),
    };
    let item = json!({ "type": "note", "id": "n3", "title": "Empty", "context": "A/B" });
    let args = json!({ "id": "n3", "mode": "append", "content_markdown": "First" });
    assert_eq!(note_response(args, empty), body(item, "", "First"));
}

#[test]
fn a_missing_note_answers_electrons_not_found() {
    let args = json!({ "id": "missing", "content_markdown": "x" });
    let error = update_note(&args, None).unwrap_err();
    assert_eq!(error.to_string(), "Note not found: missing");
}

#[test]
fn a_journal_edit_diffs_the_days_body_and_lists_the_tags_it_sets() {
    let day = json!({ "type": "journal", "id": "j1", "title": "2024-05-01", "context": null });
    let args = json!({ "date": "2024-05-01", "content_markdown": "Evening" });
    let edited = journal_response(args, Some(("j1", "Morning\n")));
    assert_eq!(edited, body(day.clone(), "Morning\n", "Evening"));

    // Tags only: the body stays, blank tags drop and the rest trim.
    let args = json!({ "date": "2024-05-01", "tags": [" work ", "", "ünï"] });
    let tags = json!([{ "key": "tags", "before": null, "after": "work, ünï" }]);
    let tagged = journal_response(args, Some(("j1", "Morning\n")));
    assert_eq!(tagged, body_with(day, tags, "Morning\n", "Morning\n"));
}

#[test]
fn a_journal_day_with_no_file_diffs_against_nothing() {
    let day = json!({ "type": "journal", "id": null, "title": "2024-05-02", "context": null });
    let args = json!({ "date": "2024-05-02", "content_markdown": "New day", "tags": [] });
    assert_eq!(
        journal_response(args, None),
        body(day.clone(), "", "New day")
    );

    let args = json!({ "date": "2024-05-02", "content_markdown": "x", "tags": [1, true, null] });
    let tags = json!([{ "key": "tags", "before": null, "after": "1, true" }]);
    assert_eq!(journal_response(args, None), body_with(day, tags, "", "x"));
}

#[test]
fn display_values_print_as_javascripts_string_does() {
    assert_eq!(display_value(&json!(1.0)), Some("1".into()));
    assert_eq!(display_value(&json!(-2.5)), Some("-2.5".into()));
    assert_eq!(display_value(&json!(["  "])), None);
    assert_eq!(display_value(&json!({ "a": 1 })), None);
    assert_eq!(display_value(&json!(false)), Some("false".into()));
    // `format.test.ts:19-45`.
    assert_eq!(display_value(&Value::Null), None);
    assert_eq!(display_value(&json!("   ")), None);
    assert_eq!(display_value(&json!([])), None);
    assert_eq!(display_value(&json!(true)), Some("true".into()));
    assert_eq!(
        display_value(&json!("2026-10-15")),
        Some("2026-10-15".into())
    );
    assert_eq!(
        display_value(&json!(["work", "", "planning"])),
        Some("work, planning".into())
    );
    assert_eq!(display_value(&json!({ "nested": true })), None);
}

/// `format.test.ts:53-88`: a row only for a value that moves, a clear included; an absent key
/// in a patch means leave alone.
#[test]
fn a_field_row_shows_only_a_value_the_write_moves() {
    let row = |key: &str, before: Option<&str>, after: Option<&str>| ChangePreviewField {
        key: key.into(),
        before: before.map(Into::into),
        after: after.map(Into::into),
    };
    let (same, old, new) = (json!("Same"), json!("2026-10-12"), json!("2026-10-15"));
    assert_eq!(field("title", Some(&same), Some(&same)), None);
    assert_eq!(field("due", Some(&Value::Null), None), None);
    assert_eq!(
        field("due", Some(&old), Some(&new)),
        Some(row("due", Some("2026-10-12"), Some("2026-10-15")))
    );
    assert_eq!(
        field("due", Some(&old), Some(&Value::Null)),
        Some(row("due", Some("2026-10-12"), None))
    );
    assert_eq!(optional_field("due", Some(&old), None), None);
    assert_eq!(
        optional_field("due", Some(&old), Some(&Value::Null)),
        Some(row("due", Some("2026-10-12"), None))
    );
}

/// `format.test.ts:100-120`: `mergeContent` and `countWords`.
#[test]
fn a_merge_adds_no_separator_next_to_an_empty_side_and_words_split_on_any_whitespace() {
    use crate::notes::agent_update::BodyMerge;
    assert_eq!(BodyMerge::Append.merged("kept", "new"), "kept\n\nnew");
    assert_eq!(BodyMerge::Prepend.merged("kept", "new"), "new\n\nkept");
    assert_eq!(BodyMerge::Replace.merged("kept", "new"), "new");
    assert_eq!(BodyMerge::Append.merged("", "new"), "new");
    assert_eq!(BodyMerge::Append.merged("kept", ""), "kept");
    assert_eq!(count_words("  one   two\nthree\t four "), 4);
    assert_eq!(count_words("   "), 0);
}

#[test]
fn an_insert_at_cursor_lists_its_text_with_links_by_title_and_a_gone_note_by_id() {
    let args = json!({
        "id": "n1",
        "items": [
            { "type": "text", "text": "see" },
            { "type": "note_link", "note_id": "n2" },
            { "type": "note_link", "note_id": "gone" },
        ],
    });
    let titles = |id: &str| Ok((id != "gone").then(|| format!("Title {id}")));
    let preview = notes::insert_at_cursor(&args, titles).unwrap();
    assert_eq!(
        serde_json::to_value(response(preview)).unwrap(),
        json!({
            "title": "Title n1",
            "current": "",
            "candidate": "",
            "preview": {
                "kind": "fields",
                "item": { "type": "note", "id": "n1", "title": "Title n1", "context": null },
                "intent": "update",
                "fields": [{ "key": "insert", "before": null, "after": "see [[Title n2]] [[gone]]" }],
                "body": null,
                "loss": [],
                "destructive": false,
            },
        })
    );
}

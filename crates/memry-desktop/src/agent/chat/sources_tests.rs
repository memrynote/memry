//! The cases of Electron's `agent/source-refs.test.ts`, with the same expectations.

use serde_json::{Value, json};

use super::{decorate_tool_result, extract_source_refs};

fn refs(tool: &str, args: Value, result: Value) -> Value {
    serde_json::to_value(extract_source_refs(tool, &args, &result)).unwrap()
}

#[test]
fn extracts_every_note_from_note_list_results() {
    let result = json!([
        { "id": "note-1", "title": "Movies", "snippet": "A", "folder_path": null },
        { "id": "note-2", "title": "Movie Ideas", "snippet": "B", "folder_path": "Notes" }
    ]);
    assert_eq!(
        refs("vault_search_notes", json!({}), result),
        json!([
            { "kind": "note", "id": "note-1", "title": "Movies", "href": "memry://note/note-1" },
            { "kind": "note", "id": "note-2", "title": "Movie Ideas", "href": "memry://note/note-2" }
        ])
    );
}

#[test]
fn uses_create_args_to_source_newly_created_notes() {
    assert_eq!(
        refs(
            "vault_create_note",
            json!({ "title": "Movies", "content_markdown": "" }),
            json!({ "id": "note-1" })
        ),
        json!([{ "kind": "note", "id": "note-1", "title": "Movies", "href": "memry://note/note-1" }])
    );
}

#[test]
fn preserves_item_icon_metadata_for_note_inbox_and_calendar_refs() {
    let range = json!({ "items": [
        { "sourceType": "event", "sourceId": "event-1", "title": "Planning",
          "startAt": "2026-05-13T09:00:00.000Z", "visualType": "event" },
        { "sourceType": "inbox_snooze", "sourceId": "inbox-1", "title": "Read later",
          "startAt": "2026-05-13T10:00:00.000Z", "visualType": "snooze" }
    ]});
    assert_eq!(
        refs(
            "vault_desktop_read",
            json!({ "operation": "calendar.getRange", "args": [] }),
            range
        ),
        json!([
            { "kind": "calendar_event", "id": "event-1", "title": "Planning",
              "href": "memry://calendar/event/event-1?date=2026-05-13", "visualType": "event" },
            { "kind": "inbox", "id": "inbox-1", "title": "Read later",
              "href": "memry://inbox/inbox-1", "visualType": "snooze" }
        ])
    );
    assert_eq!(
        refs(
            "vault_search_notes",
            json!({}),
            json!([{ "id": "note-1", "title": "Movies", "icon": "🎬" }])
        ),
        json!([{ "kind": "note", "id": "note-1", "title": "Movies",
                 "href": "memry://note/note-1", "icon": "🎬" }])
    );
    assert_eq!(
        refs(
            "vault_read_note",
            json!({}),
            json!({ "id": "note-2", "title": "Books", "emoji": "📚" })
        ),
        json!([{ "kind": "note", "id": "note-2", "title": "Books",
                 "href": "memry://note/note-2", "icon": "📚" }])
    );
    let inbox = json!([
        { "id": "inbox-2", "title": "Spec PDF", "type": "pdf" },
        { "id": "inbox-3", "title": "Tweet", "type": "social", "visual_type": "twitter" },
        { "id": "inbox-4", "title": "Quote", "type": "clip" }
    ]);
    assert_eq!(
        refs("vault_list_inbox_items", json!({}), inbox),
        json!([
            { "kind": "inbox", "id": "inbox-2", "title": "Spec PDF",
              "href": "memry://inbox/inbox-2", "itemType": "pdf" },
            { "kind": "inbox", "id": "inbox-3", "title": "Tweet",
              "href": "memry://inbox/inbox-3", "itemType": "social", "visualType": "twitter" },
            { "kind": "inbox", "id": "inbox-4", "title": "Quote",
              "href": "memry://inbox/inbox-4", "itemType": "clip", "visualType": "quote" }
        ])
    );
}

#[test]
fn extracts_icon_metadata_from_mcp_content_wrappers() {
    let note = json!([{
        "id": "note-1", "title": "Movies", "href": "memry://note/note-1",
        "source_ref": { "kind": "note", "id": "note-1", "title": "Movies",
                        "href": "memry://note/note-1", "icon": "🎬" }
    }]);
    let wrapped = json!({ "content": [{ "type": "text", "text": note.to_string() }] });
    assert_eq!(
        refs("vault_search_notes", json!({}), wrapped),
        json!([{ "kind": "note", "id": "note-1", "title": "Movies",
                 "href": "memry://note/note-1", "icon": "🎬" }])
    );

    let inbox = json!([{
        "id": "inbox-1", "title": "Tweet", "type": "social", "visual_type": "twitter",
        "href": "memry://inbox/inbox-1",
        "source_ref": { "kind": "inbox", "id": "inbox-1", "title": "Tweet",
                        "href": "memry://inbox/inbox-1", "itemType": "social",
                        "visualType": "twitter" }
    }]);
    let wrapped = json!({ "content": [{ "type": "text", "text": inbox.to_string() }] });
    assert_eq!(
        refs("vault_list_inbox_items", json!({}), wrapped),
        json!([{ "kind": "inbox", "id": "inbox-1", "title": "Tweet",
                 "href": "memry://inbox/inbox-1", "itemType": "social",
                 "visualType": "twitter" }])
    );
}

#[test]
fn extracts_calendar_event_refs_from_desktop_calendar_range_results() {
    let range = json!({ "items": [
        { "sourceType": "event", "sourceId": "event-1", "title": "Planning",
          "startAt": "2026-05-13T09:00:00.000Z" },
        { "sourceType": "task", "sourceId": "task-1", "title": "Not a calendar event",
          "startAt": "2026-05-13T10:00:00.000Z" }
    ]});
    assert_eq!(
        refs(
            "vault_desktop_read",
            json!({ "operation": "calendar.getRange", "args": [] }),
            range
        ),
        json!([
            { "kind": "calendar_event", "id": "event-1", "title": "Planning",
              "href": "memry://calendar/event/event-1?date=2026-05-13" },
            { "kind": "task", "id": "task-1", "title": "Not a calendar event",
              "href": "memry://task/task-1" }
        ])
    );
}

#[test]
fn extracts_refs_for_folder_task_project_journal_and_inbox_tool_variants() {
    let folder = json!([
        { "kind": "folder", "path": "Areas/Work", "name": "Work" },
        { "kind": "note", "id": "note-1", "name": "Inbox Note", "emoji": "📝" },
        { "kind": "file", "id": "file-1", "name": "Screenshot", "file_type": "image" },
        { "kind": "asset", "id": "ignored", "name": "Ignored" }
    ]);
    assert_eq!(
        refs("vault_list_folder", json!({}), folder),
        json!([
            { "kind": "folder", "id": "Areas/Work", "title": "Work",
              "href": "memry://folder/Areas%2FWork" },
            { "kind": "note", "id": "note-1", "title": "Inbox Note",
              "href": "memry://note/note-1", "icon": "📝" },
            { "kind": "note", "id": "file-1", "title": "Screenshot", "href": "memry://note/file-1" }
        ])
    );
    assert_eq!(
        refs(
            "mcp__memry__vault_get_task",
            json!({}),
            json!({ "sourceId": "task-1", "name": "Ship snooze" })
        ),
        json!([{ "kind": "task", "id": "task-1", "title": "Ship snooze",
                 "href": "memry://task/task-1" }])
    );
    assert_eq!(
        refs(
            "vault_create_project",
            json!({ "name": "Launch", "id": "project-from-args" }),
            json!({})
        ),
        json!([{ "kind": "project", "id": "project-from-args", "title": "Launch",
                 "href": "memry://project/project-from-args" }])
    );
    assert_eq!(
        refs(
            "vault_create_journal_entry",
            json!({ "date": "2026-05-14" }),
            json!({})
        ),
        json!([{ "kind": "journal", "id": "2026-05-14", "title": "2026-05-14",
                 "href": "memry://journal/2026-05-14" }])
    );
    assert_eq!(
        refs(
            "vault_snooze_inbox_item",
            json!({ "id": "inbox-1" }),
            json!({ "title": "Read the spec" })
        ),
        json!([{ "kind": "inbox", "id": "inbox-1", "title": "Read the spec",
                 "href": "memry://inbox/inbox-1" }])
    );
}

#[test]
fn extracts_desktop_calendar_refs_for_direct_event_operations() {
    assert_eq!(
        refs(
            "vault_desktop_read",
            json!({ "operation": "calendar.listEvents", "args": [] }),
            json!({ "events": [
                { "eventId": "event-1", "title": "Demo", "startAt": "2026-05-14T12:30:00.000Z" }
            ]})
        ),
        json!([{ "kind": "calendar_event", "id": "event-1", "title": "Demo",
                 "href": "memry://calendar/event/event-1?date=2026-05-14" }])
    );
    assert_eq!(
        refs(
            "vault_desktop_read",
            json!({ "operation": "calendar.getEvent", "args": [] }),
            json!({ "id": "event-2", "title": "Follow up", "startAt": "2026-05-15" })
        ),
        json!([{ "kind": "calendar_event", "id": "event-2", "title": "Follow up",
                 "href": "memry://calendar/event/event-2?date=2026-05-15" }])
    );
    assert_eq!(
        refs(
            "vault_desktop_write",
            json!({ "operation": "calendar.createEvent", "args": [
                { "id": "event-from-args", "title": "From args", "startAt": "2026-05-16" }
            ]}),
            json!({})
        ),
        json!([{ "kind": "calendar_event", "id": "event-from-args", "title": "From args",
                 "href": "memry://calendar/event/event-from-args?date=2026-05-16" }])
    );
    // calendar.promoteExternalEvent is no longer an agent operation, so it yields no refs.
    assert_eq!(
        refs(
            "vault_desktop_write",
            json!({ "operation": "calendar.promoteExternalEvent", "args": [] }),
            json!({ "event": { "id": "event-3", "title": "Promoted", "startAt": "not-a-date" } })
        ),
        json!([])
    );
}

#[test]
fn an_embedded_ref_of_an_unknown_kind_is_skipped() {
    let result = json!([
        { "source_ref": { "kind": "unknown", "id": "ignored", "title": "Ignored",
                          "href": "memry://unknown/ignored" } },
        { "source_ref": { "kind": "folder", "id": "Inbox", "title": "Inbox",
                          "href": "memry://folder/Inbox" } }
    ]);
    assert_eq!(
        refs("vault_search_notes", json!({}), result),
        json!([{ "kind": "folder", "id": "Inbox", "title": "Inbox", "href": "memry://folder/Inbox" }])
    );
}

#[test]
fn ids_are_encoded_as_uri_components() {
    assert_eq!(
        refs(
            "vault_get_task",
            json!({}),
            json!({ "id": "a b/ç?#&-_.!~*'()", "title": "T" })
        )[0]["href"],
        "memry://task/a%20b%2F%C3%A7%3F%23%26-_.!~*'()"
    );
}

#[test]
fn a_text_part_nested_past_the_parse_limit_adds_nothing() {
    let deep = format!(
        "{}{{\"source_ref\":{{\"kind\":\"note\",\"id\":\"n\",\"title\":\"N\",\"href\":\"memry://note/n\"}}}}{}",
        "[".repeat(200),
        "]".repeat(200)
    );
    let wrapped = json!({ "content": [{ "type": "text", "text": deep }] });
    assert_eq!(refs("vault_search_notes", json!({}), wrapped), json!([]));
}

/// `source-refs.test.ts:365`.
#[test]
fn decorates_object_results_nested_collections_and_existing_refs() {
    let decorated = decorate_tool_result(
        "vault_get_task",
        &json!({}),
        json!({
            "id": "task-1",
            "title": "One",
            "items": [{ "id": "task-1", "title": "One" }],
            "events": [{ "id": "task-1", "title": "One" }],
            "event": { "id": "task-1", "title": "One" }
        }),
    );
    let source_ref =
        json!({ "kind": "task", "id": "task-1", "title": "One", "href": "memry://task/task-1" });
    let item = json!({
        "id": "task-1",
        "title": "One",
        "href": "memry://task/task-1",
        "source_ref": source_ref
    });
    assert_eq!(
        decorated,
        json!({
            "id": "task-1",
            "title": "One",
            "href": "memry://task/task-1",
            "source_ref": source_ref,
            "items": [item],
            "events": [item],
            "event": item,
            "sources": [source_ref]
        })
    );
    assert_eq!(
        refs(
            "vault_search_notes",
            json!({}),
            json!([
                { "source_ref": {
                    "kind": "unknown", "id": "ignored", "title": "Ignored",
                    "href": "memry://unknown/ignored"
                } },
                { "source_ref": {
                    "kind": "folder", "id": "Inbox", "title": "Inbox",
                    "href": "memry://folder/Inbox"
                } }
            ])
        ),
        json!([{ "kind": "folder", "id": "Inbox", "title": "Inbox", "href": "memry://folder/Inbox" }])
    );
}

/// `source-refs.test.ts:418`.
#[test]
fn decorates_mcp_tool_results_with_source_refs_without_wrapping_arrays() {
    let decorated = decorate_tool_result(
        "vault_search_notes",
        &json!({}),
        json!([{ "id": "note-1", "title": "Movies", "snippet": "A", "folder_path": null }]),
    );
    assert_eq!(
        decorated,
        json!([{
            "id": "note-1",
            "title": "Movies",
            "snippet": "A",
            "folder_path": null,
            "href": "memry://note/note-1",
            "source_ref": {
                "kind": "note", "id": "note-1", "title": "Movies", "href": "memry://note/note-1"
            }
        }])
    );
}

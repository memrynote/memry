use std::sync::Mutex;
use std::time::Duration;

use memry_core::domain::note_list::ListedNote;
use serde_json::{Value, json};

use super::{CHANNEL, TIMEOUT, agent_reply, desktop_api_call, file_spelling, reply_cap};
use crate::agent::mcp::{AskFuture, RendererRpc, ToolError, WindowReply};

/// A window that answers every request with `reply` and records what it was asked.
struct Page {
    reply: WindowReply,
    asked: Mutex<Vec<(String, String, Value, Duration)>>,
}

impl Page {
    fn new(reply: WindowReply) -> Self {
        Self {
            reply,
            asked: Mutex::default(),
        }
    }
}

impl RendererRpc for Page {
    fn ask<'a>(
        &'a self,
        window: &'a str,
        channel: &'a str,
        payload: Value,
        timeout: Duration,
    ) -> AskFuture<'a> {
        self.asked
            .lock()
            .unwrap()
            .push((window.to_owned(), channel.to_owned(), payload, timeout));
        let reply = self.reply.clone();
        Box::pin(async move { reply })
    }
}

fn run(page: &Page, window: Option<&str>, operation: &str) -> Result<Value, ToolError> {
    let args = json!({ "operation": operation, "args": [{ "id": "n1" }] });
    futures_util::FutureExt::now_or_never(desktop_api_call(page, window, operation, args)).unwrap()
}

fn error_json(result: Result<Value, ToolError>) -> Value {
    serde_json::to_value(result.unwrap_err()).unwrap()
}

#[test]
fn the_operation_runs_in_the_turns_window_and_answers_its_data() {
    let page = Page::new(WindowReply::Answered(
        json!({ "ok": true, "data": { "templates": [] } }),
    ));
    let data = run(&page, Some("main"), "templates.list").unwrap();
    assert_eq!(data, json!({ "templates": [] }));
    let asked = page.asked.lock().unwrap();
    assert_eq!(
        *asked,
        vec![(
            "main".to_owned(),
            CHANNEL.to_owned(),
            json!({ "operation": "templates.list", "args": [{ "id": "n1" }] }),
            TIMEOUT,
        )]
    );
    assert_eq!(TIMEOUT, Duration::from_secs(10));
}

#[test]
fn each_failure_maps_to_electrons_error() {
    let no_header = Page::new(WindowReply::NoWindow);
    assert_eq!(
        error_json(run(&no_header, None, "notes.list")),
        json!({
            "code": "VALIDATION",
            "message": "Desktop API operations require X-Memry-Window header.",
        })
    );
    assert!(no_header.asked.lock().unwrap().is_empty());

    assert_eq!(
        error_json(run(&no_header, Some("gone"), "notes.list")),
        json!({
            "code": "VALIDATION",
            "message": "Desktop API operation could not find the memrynote window.",
            "details": { "windowId": "gone" },
        })
    );

    let timed_out = json!({
        "code": "INTERNAL",
        "message": "Desktop API operation timed out or returned no result.",
        "details": { "operation": "notes.list" },
    });
    for reply in [
        WindowReply::NoAnswer,
        WindowReply::Answered(Value::Null),
        WindowReply::Answered(json!({ "ok": false })),
    ] {
        let page = Page::new(reply);
        assert_eq!(
            error_json(run(&page, Some("main"), "notes.list")),
            timed_out
        );
    }

    let failed = Page::new(WindowReply::Answered(json!({
        "ok": false,
        "error": { "code": "DESKTOP_API_ERROR", "message": "Disk full" },
    })));
    assert_eq!(
        error_json(run(&failed, Some("main"), "notes.update")),
        json!({
            "code": "INTERNAL",
            "message": "Disk full",
            "details": { "operation": "notes.update", "code": "DESKTOP_API_ERROR" },
        })
    );
}

#[test]
fn a_vault_refusal_is_a_permission_error_thrown_or_in_the_success_envelope() {
    let refusals = [
        "The owner made this note read-only.",
        "The owner made this folder read-only.",
        // The texts the commands refuse a path outside the vault with (review L1 of #7308).
        "Attachment path is outside the vault",
        "the note's file is outside the vault",
    ];
    for message in refusals {
        let denied = json!({
            "code": "PERMISSION_DENIED",
            "message": message,
            "details": { "operation": "notes.update" },
        });
        let thrown = Page::new(WindowReply::Answered(json!({
            "ok": false,
            "error": { "code": "DESKTOP_API_ERROR", "message": message },
        })));
        assert_eq!(
            error_json(run(&thrown, Some("main"), "notes.update")),
            denied
        );
        let envelope = Page::new(WindowReply::Answered(json!({
            "ok": true,
            "data": { "success": false, "error": message },
        })));
        assert_eq!(
            error_json(run(&envelope, Some("main"), "notes.update")),
            denied
        );
    }

    // Any other refused envelope is the operation's answer.
    let other = json!({ "success": false, "error": "Note not found" });
    let page = Page::new(WindowReply::Answered(json!({ "ok": true, "data": other })));
    assert_eq!(run(&page, Some("main"), "notes.update").unwrap(), other);
}

fn row(id: &str, file_type: &str) -> ListedNote {
    ListedNote {
        id: id.to_owned(),
        path: format!("files/{id}"),
        title: id.to_owned(),
        emoji: None,
        icon_color: None,
        created_at: Some(0),
        modified_at: Some(1_000),
        aliases: Vec::new(),
        tags: Vec::new(),
        properties: serde_json::Map::new(),
        file_type: file_type.to_owned(),
        mime_type: Some("application/pdf".to_owned()),
        file_size: Some(42),
        local_only: false,
        journal_date: None,
    }
}

#[test]
fn a_filed_file_body_becomes_its_metadata_wherever_it_sits() {
    let rows = |id: &str| {
        Ok(match id {
            "pdf" => Some(row("pdf", "pdf")),
            "note" => Some(row("note", "markdown")),
            "legacy" => Some(row("legacy", "")),
            _ => None,
        })
    };
    let data = json!({
        "notes": [
            { "id": "pdf", "content": "%PDF-1.7 garbage" },
            { "id": "note", "content": "# Plan" },
            { "id": "legacy", "content": "old row" },
            { "id": "missing", "content": "kept" },
            { "id": "pdf", "title": "no content key" },
        ],
    });
    let reply = agent_reply("notes.list", data, rows).unwrap();
    assert_eq!(
        reply["notes"][0],
        json!({
            "id": "pdf",
            "path": "files/pdf",
            "title": "pdf",
            "fileType": "pdf",
            "mimeType": "application/pdf",
            "fileSize": 42,
            "created": "1970-01-01T00:00:00.000Z",
            "modified": "1970-01-01T00:00:01.000Z",
            "contentOmitted": true,
            "contentAccess": "The desktop API returns metadata only for PDF files. vault_read_note \
                              with this id returns the text read from the PDF, page by page. \
                              vault_view_file with this id and a page number shows that page as \
                              an image.",
        })
    );
    assert_eq!(
        reply["notes"][1],
        json!({ "id": "note", "content": "# Plan" })
    );
    assert_eq!(reply["notes"][2]["content"], "old row");
    assert_eq!(reply["notes"][3]["content"], "kept");
    assert_eq!(
        reply["notes"][4],
        json!({ "id": "pdf", "title": "no content key" })
    );
}

#[test]
fn a_property_date_is_answered_in_the_files_spelling() {
    let data = json!([
        { "name": "due", "value": "\"2026-10-07T00:00:00.000Z\"" },
        { "name": "at", "value": "\"2026-10-07T09:30:00.000Z\"" },
        { "name": "text", "value": "2026-10-07" },
        { "name": "bad", "value": "\"2026-13-45T00:00:00.000Z\"" },
        { "name": "count", "value": 3 },
    ]);
    let reply = agent_reply("properties.get", data.clone(), |_| Ok(None)).unwrap();
    let values: Vec<&Value> = reply
        .as_array()
        .unwrap()
        .iter()
        .map(|p| &p["value"])
        .collect();
    assert_eq!(
        values,
        [
            &json!("2026-10-07"),
            &json!("2026-10-07T09:30:00.000Z"),
            &json!("2026-10-07"),
            &json!("\"2026-13-45T00:00:00.000Z\""),
            &json!(3),
        ]
    );
    // Only `properties.get` is respelled.
    let untouched = agent_reply("notes.getProperties", data.clone(), |_| Ok(None)).unwrap();
    assert_eq!(untouched, data);
    assert_eq!(file_spelling(json!(null)), json!(null));
}

#[test]
fn the_reply_cut_is_100_kib_with_the_advice_of_the_operation() {
    let cap = reply_cap("calendar.getRange");
    assert_eq!(cap.max_bytes, 102_400);
    assert_eq!(
        cap.advice,
        "Call calendar.getRange again with a shorter date range."
    );
    assert_eq!(
        reply_cap("calendar.listEvents").advice,
        "calendar.listEvents returns every event; call calendar.getRange with a date range \
         instead."
    );
    assert_eq!(
        reply_cap("notes.list").advice,
        "Call an operation that returns less, such as a list with a smaller limit, or \
         vault_read_note for a note body."
    );
}

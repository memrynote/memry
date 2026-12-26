//! The tools that need the editor open in the window a turn came from, over the main to
//! renderer channel ([`RendererRpc`]): `vault_get_current_note` (Electron's
//! `tools/read-tools.ts:104-111` over `tools/current-note.ts:12-26`) and `vault_insert_at_cursor`
//! (`tools/note-action-tools.ts:107-131` over `tools/current-note.ts:28-59`). The renderer
//! answers from its open editor (`agent-mcp/current-note-handler.ts`,
//! `agent-mcp/insert-at-cursor-handler.ts`).

use serde_json::{Map, Value, json};

use super::{arg, internal};
use crate::agent::mcp::{RENDERER_RPC_TIMEOUT, RendererRpc, ToolError, ToolErrorCode, WindowReply};
use crate::session::OpenVault;

pub const CURRENT_NOTE: &str = "vault_get_current_note";
pub const INSERT_AT_CURSOR: &str = "vault_insert_at_cursor";

/// `agent_mcp:get_current_note` and `AgentMcpInsertAtCursorChannel`
/// (`packages/contracts/src/agent-mcp-channels.ts:444`).
pub const CURRENT_NOTE_CHANNEL: &str = "agent_mcp:get_current_note";
pub const INSERT_AT_CURSOR_CHANNEL: &str = "agent_mcp:insert_at_cursor";

/// The note open in `window`'s editor as the renderer snapshots it, or `null` when the turn
/// names no window, the window is gone, it does not answer, or it has no note open.
pub async fn current_note(rpc: &dyn RendererRpc, window: Option<&str>) -> Value {
    let Some(window) = window else {
        return Value::Null;
    };
    match rpc
        .ask(
            window,
            CURRENT_NOTE_CHANNEL,
            Value::Null,
            RENDERER_RPC_TIMEOUT,
        )
        .await
    {
        WindowReply::Answered(note) => note,
        WindowReply::NoWindow | WindowReply::NoAnswer => Value::Null,
    }
}

/// The request `vault_insert_at_cursor` sends: every note link resolved to its note's title
/// first, so a bad id inserts nothing (`note-action-tools.ts:117-125`).
pub fn insert_request(args: &Value, open: &OpenVault) -> Result<Value, ToolError> {
    let items = args
        .get("items")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default();
    let mut resolved = Vec::with_capacity(items.len());
    for item in items {
        if arg(item, "type") == Some("text") {
            resolved.push(json!({ "type": "text", "text": arg(item, "text").unwrap_or_default() }));
            continue;
        }
        let note_id = arg(item, "note_id").unwrap_or_default();
        let listed = open
            .vault
            .note_files()
            .listed_by_id(note_id)
            .map_err(internal)?;
        let Some(note) = listed else {
            return Err(ToolError::new(
                ToolErrorCode::Internal,
                format!("Note not found: {note_id}"),
            ));
        };
        resolved.push(json!({ "type": "wikilink", "title": note.title }));
    }
    Ok(json!({ "noteId": arg(args, "id").unwrap_or_default(), "items": resolved }))
}

/// Inserts `request` ([`insert_request`]) at the cursor of `window`'s editor and answers
/// `{id, inserted}`.
pub async fn insert_at_cursor(
    rpc: &dyn RendererRpc,
    window: Option<&str>,
    request: Value,
) -> Result<Value, ToolError> {
    let id = request["noteId"].as_str().unwrap_or_default().to_owned();
    let inserted = request["items"].as_array().map_or(0, Vec::len);
    let refused = |code, message: String| {
        let mut details = Map::new();
        details.insert("id".to_owned(), json!(id));
        ToolError::new(code, message).with_details(details)
    };
    let no_window = || {
        refused(
            ToolErrorCode::Validation,
            "No memrynote window is attached to this conversation, so there is no cursor to \
             insert at."
                .to_owned(),
        )
    };
    let Some(window) = window else {
        return Err(no_window());
    };
    match rpc
        .ask(
            window,
            INSERT_AT_CURSOR_CHANNEL,
            request,
            RENDERER_RPC_TIMEOUT,
        )
        .await
    {
        WindowReply::NoWindow => Err(no_window()),
        WindowReply::NoAnswer | WindowReply::Answered(Value::Null) => Err(refused(
            ToolErrorCode::Internal,
            "The editor did not answer the insert request.".to_owned(),
        )),
        WindowReply::Answered(answer) if answer["ok"] == true => {
            Ok(json!({ "id": id, "inserted": inserted }))
        }
        WindowReply::Answered(_) => Err(refused(
            ToolErrorCode::Validation,
            format!("Note {id} is not open in an editor. Ask the user to open it, then try again."),
        )),
    }
}

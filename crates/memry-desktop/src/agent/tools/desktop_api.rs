//! `vault_desktop_read` and the writes of `vault_desktop_write` that are not file exports
//! (Step 28, #3545): Electron's `desktop.read` and `desktop.write` (`tools/handles-adapter.ts:660-682`)
//! over `invokeDesktopApiFromWindow` (`tools/desktop-api.ts`). The operation runs in the window the
//! turn came from, on `agent_mcp:desktop_api`: the renderer's `desktop-api-handler.ts` calls the
//! operation's service function and answers `{ok, data}` or `{ok: false, error}`. The reply is
//! then shaped as `agentDesktopReply` shapes it ([`agent_reply`]) and held to the 100 KiB cut of
//! `DESKTOP_API_REPLY_CAP` (`tools/desktop-api-reply.ts:46-62`). A write adds Electron's
//! checkbox step, read-back and created folders around the same call (`desktop_write`).

use std::sync::Arc;
use std::time::Duration;

use memry_core::domain::note_list::ListedNote;
use memry_core::storage::repositories::instants::to_iso8601;
use serde_json::{Map, Value, json};

use super::{DesktopToolHost, arg, internal, not_available, read_canvas};
use crate::agent::mcp::{RendererRpc, ReplyCap, ToolError, ToolErrorCode, ToolReply, WindowReply};
use crate::attachments::AttachmentError;
use crate::locks::Refused;
use crate::notes::error::NotesError;
use crate::session::OpenVault;

pub const READ: &str = "vault_desktop_read";

/// `AgentMcpDesktopApiChannel` (`packages/contracts/src/agent-mcp-channels.ts:20`).
pub const CHANNEL: &str = "agent_mcp:desktop_api";

/// `invokeDesktopApiFromWindow`'s deadline (`tools/desktop-api.ts:43`).
pub const TIMEOUT: Duration = Duration::from_secs(10);

const DEFAULT_CUT_ADVICE: &str = "Call an operation that returns less, such as a list with a \
                                  smaller limit, or vault_read_note for a note body.";

impl DesktopToolHost {
    /// One desktop API read in `window`: the canvas flag first, as the dedicated canvas tools
    /// check it (`handles-adapter.ts:663`), then the window, then the reply shaping. The writes
    /// add their own steps around the same call (`desktop_write`).
    pub(super) async fn desktop_api(
        &self,
        tool: &str,
        args: Value,
        window: Option<&str>,
    ) -> Result<ToolReply, ToolError> {
        let renderer = self.renderer.clone().ok_or_else(|| not_available(tool))?;
        let open = self.open_vault()?;
        let operation = arg(&args, "operation").unwrap_or_default().to_owned();
        self.assert_canvas_enabled(&open, &operation).await?;
        let value = shaped_call(&*renderer, &open, window, &operation, args).await?;
        Ok(ToolReply {
            value,
            image: None,
            cap: Some(reply_cap(&operation)),
        })
    }

    /// `isCanvasOperation` then `assertSpatialCanvasEnabled`: the desktop API honours the flag
    /// the dedicated canvas tools do.
    pub(super) async fn assert_canvas_enabled(
        &self,
        open: &OpenVault,
        operation: &str,
    ) -> Result<(), ToolError> {
        if !operation.starts_with("canvas.") {
            return Ok(());
        }
        let (open, identity) = (open.clone(), Arc::clone(&self.identity));
        tokio::task::spawn_blocking(move || read_canvas::assert_enabled(&open, identity))
            .await
            .map_err(internal)?
    }
}

/// [`desktop_api_call`] then [`agent_reply`]: the operation's data as the agent reads it. `args`
/// is the tool's arguments, the operation's under `args`.
pub(super) async fn shaped_call(
    rpc: &dyn RendererRpc,
    open: &OpenVault,
    window: Option<&str>,
    operation: &str,
    args: Value,
) -> Result<Value, ToolError> {
    let data = desktop_api_call(rpc, window, operation, args).await?;
    let (open, operation) = (open.clone(), operation.to_owned());
    tokio::task::spawn_blocking(move || {
        agent_reply(&operation, data, |id| {
            open.vault.note_files().listed_by_id(id).map_err(internal)
        })
    })
    .await
    .map_err(internal)?
}

/// `DESKTOP_API_REPLY_CAP`: 100 KiB, with the advice for the operations that take no limit.
pub fn reply_cap(operation: &str) -> ReplyCap {
    let advice = match operation {
        "calendar.getRange" => "Call calendar.getRange again with a shorter date range.",
        "calendar.listEvents" => {
            "calendar.listEvents returns every event; call calendar.getRange with a date range \
             instead."
        }
        _ => DEFAULT_CUT_ADVICE,
    };
    ReplyCap {
        max_bytes: 100 * 1024,
        advice: advice.to_owned(),
    }
}

/// `invokeDesktopApiFromWindow`: asks `window` to run `operation` with the call's `args` and
/// answers its data, or the error Electron maps its answer to.
pub async fn desktop_api_call(
    rpc: &dyn RendererRpc,
    window: Option<&str>,
    operation: &str,
    args: Value,
) -> Result<Value, ToolError> {
    let Some(window) = window else {
        return Err(ToolError::new(
            ToolErrorCode::Validation,
            "Desktop API operations require X-Memry-Window header.",
        ));
    };
    let details = |entries: &[(&str, Value)]| {
        entries
            .iter()
            .map(|(key, value)| ((*key).to_owned(), value.clone()))
            .collect::<Map<String, Value>>()
    };
    let refused = |code, message: &str, entries: &[(&str, Value)]| {
        ToolError::new(code, message).with_details(details(entries))
    };
    let request = json!({
        "operation": operation,
        "args": args.get("args").cloned().unwrap_or_else(|| json!([])),
    });
    let on = ("operation", json!(operation));
    let answer = match rpc.ask(window, CHANNEL, request, TIMEOUT).await {
        WindowReply::NoWindow => {
            return Err(refused(
                ToolErrorCode::Validation,
                "Desktop API operation could not find the memrynote window.",
                &[("windowId", json!(window))],
            ));
        }
        WindowReply::Answered(answer) if answer.is_object() => answer,
        WindowReply::NoAnswer | WindowReply::Answered(_) => {
            return Err(refused(
                ToolErrorCode::Internal,
                "Desktop API operation timed out or returned no result.",
                &[on],
            ));
        }
    };
    if answer["ok"] != true {
        let Some(message) = answer["error"]["message"].as_str() else {
            return Err(refused(
                ToolErrorCode::Internal,
                "Desktop API operation timed out or returned no result.",
                &[on],
            ));
        };
        if is_vault_refusal(message) {
            return Err(refused(ToolErrorCode::PermissionDenied, message, &[on]));
        }
        let code = answer["error"]["code"].clone();
        return Err(refused(
            ToolErrorCode::Internal,
            message,
            &[on, ("code", code)],
        ));
    }
    let data = answer.get("data").cloned().unwrap_or(Value::Null);
    // The note commands report a refused write as a `{success: false}` envelope instead of
    // throwing; a vault refusal is still a permission error (`desktop-api.ts:67-75`).
    if data["success"] == false
        && let Some(message) = data["error"].as_str().filter(|text| is_vault_refusal(text))
    {
        return Err(refused(ToolErrorCode::PermissionDenied, message, &[on]));
    }
    Ok(data)
}

/// `isVaultRefusalMessage` (`agent/mcp/errors.ts:31-37`): a lock refusal, or a path outside the
/// vault. Electron's outside-vault text (`OutsideVaultError`, `lib/errors.ts:90`) is never sent
/// here; the commands refuse such a path with these errors' texts, which the window passes on
/// unchanged (`ipc-error.ts` `rawMessage`).
fn is_vault_refusal(message: &str) -> bool {
    message == Refused::Note.message()
        || message == Refused::Folder.message()
        || message == AttachmentError::OutsideVault.to_string()
        || message == NotesError::Outside.to_string()
}

/// `agentDesktopReply`: a filed file's body becomes its metadata, and `properties.get` answers
/// each date in the file's spelling. `row_of` reads a note's row by id.
pub fn agent_reply(
    operation: &str,
    data: Value,
    mut row_of: impl FnMut(&str) -> Result<Option<ListedNote>, ToolError>,
) -> Result<Value, ToolError> {
    let reply = without_file_bodies(data, &mut row_of)?;
    if operation != "properties.get" {
        return Ok(reply);
    }
    Ok(match reply {
        Value::Array(properties) => Value::Array(
            properties
                .into_iter()
                .map(|mut property| {
                    if let Some(value) = property.get_mut("value") {
                        *value = file_spelling(value.take());
                    }
                    property
                })
                .collect(),
        ),
        other => other,
    })
}

fn without_file_bodies(
    value: Value,
    row_of: &mut impl FnMut(&str) -> Result<Option<ListedNote>, ToolError>,
) -> Result<Value, ToolError> {
    match value {
        Value::Array(items) => items
            .into_iter()
            .map(|item| without_file_bodies(item, row_of))
            .collect::<Result<_, _>>()
            .map(Value::Array),
        Value::Object(record) => {
            if let (Some(Value::String(id)), Some(Value::String(_))) =
                (record.get("id"), record.get("content"))
                && let Some(row) = row_of(id)?
                && let Some(access) = content_access(&row.file_type)
            {
                return Ok(filed_file_metadata(row, access));
            }
            record
                .into_iter()
                .map(|(key, entry)| Ok((key, without_file_bodies(entry, row_of)?)))
                .collect::<Result<_, _>>()
                .map(Value::Object)
        }
        other => Ok(other),
    }
}

/// `CONTENT_ACCESS`: where a filed file's content can be read; `None` for a markdown note.
fn content_access(file_type: &str) -> Option<&'static str> {
    Some(match file_type {
        "image" => {
            "The desktop API returns metadata only for image files. vault_view_file with this id \
             shows the image itself. vault_read_note with this id returns the text read from the \
             image (OCR)."
        }
        "pdf" => {
            "The desktop API returns metadata only for PDF files. vault_read_note with this id \
             returns the text read from the PDF, page by page. vault_view_file with this id and a \
             page number shows that page as an image."
        }
        "audio" => "The desktop API returns metadata only for audio files.",
        "video" => "The desktop API returns metadata only for video files.",
        _ => return None,
    })
}

fn filed_file_metadata(row: ListedNote, access: &str) -> Value {
    let instant = |ms: Option<i64>| json!(ms.and_then(to_iso8601));
    json!({
        "id": row.id,
        "path": row.path,
        "title": row.title,
        "fileType": row.file_type,
        "mimeType": row.mime_type,
        "fileSize": row.file_size,
        "created": instant(row.created_at),
        "modified": instant(row.modified_at),
        "contentOmitted": true,
        "contentAccess": access,
    })
}

/// `fileSpelling` (`vault/yaml-dates.ts`): the index's JSON text of a date
/// (`"2026-10-07T00:00:00.000Z"`, quotes included) as the file spells it, `2026-10-07` for a
/// UTC midnight; any other value as it is.
fn file_spelling(value: Value) -> Value {
    const MIDNIGHT: &str = "T00:00:00.000Z";
    let Some(text) = value.as_str() else {
        return value;
    };
    let Some(inner) = text
        .strip_prefix('"')
        .and_then(|rest| rest.strip_suffix('"'))
        .filter(|inner| inner.len() == 24)
    else {
        return value;
    };
    if chrono::NaiveDateTime::parse_from_str(inner, "%Y-%m-%dT%H:%M:%S%.3fZ").is_err() {
        return value;
    }
    json!(inner.strip_suffix(MIDNIGHT).unwrap_or(inner))
}

#[cfg(test)]
#[path = "desktop_api_tests.rs"]
mod tests;

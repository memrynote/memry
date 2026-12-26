//! The inbox write tools: Electron's handlers (`tools/write-tools.ts:463-575`) over
//! `inbox.add` to `inbox.removeTag` (`tools/inbox-handles.ts:65-115`), each one call of the
//! inbox owner the app's `inbox_*` commands use ([`InboxItems`]).
//!
//! The registry has validated the arguments and the write gate has approved the call. A write
//! the owner refuses answers `INTERNAL` with its message, as `assertSuccess` throws it. The
//! reply is the item as `vault_get_inbox_item` reads it after the write (`storedInboxItem`),
//! `{id}` when it does not read back; `vault_delete_inbox_item` answers `{id}`. Every window
//! hears a landed write as it hears the same command's, through [`InboxWriteEvents`].

use std::sync::Arc;

use memry_core::seams::secure_store::SecureStore;
use serde_json::{Value, json};

use super::{arg, internal, read_inbox};
use crate::agent::mcp::{ToolError, ToolErrorCode};
use crate::services::inbox_items::{
    CaptureResponse, CaptureTextInput, InboxActionResponse, InboxItems, InboxUpdateInput,
    SnoozeInput, Written, Wrote,
};
use crate::session::OpenVault;

pub const TOOLS: [&str; 8] = [
    "vault_add_to_inbox",
    "vault_update_inbox_item",
    "vault_snooze_inbox_item",
    "vault_archive_inbox_item",
    "vault_unarchive_inbox_item",
    "vault_delete_inbox_item",
    "vault_add_inbox_tag",
    "vault_remove_inbox_tag",
];

/// What the app's inbox commands send after the same owner calls.
pub trait InboxWriteEvents: Send + Sync {
    /// `emitCapturedAndSync`: the new capture `id` of `items`.
    fn captured(&self, items: &InboxItems, id: &str);
    /// The event and push of a committed edit.
    fn wrote(&self, wrote: Wrote);
}

pub fn call(
    tool: &str,
    args: &Value,
    open: &OpenVault,
    identity: Arc<dyn SecureStore>,
    events: &dyn InboxWriteEvents,
    now_ms: i64,
) -> Result<Value, ToolError> {
    let items = InboxItems::open(open, Arc::clone(&identity)).map_err(internal)?;
    let id = arg(args, "id").unwrap_or_default().to_owned();
    let tag = || arg(args, "tag").unwrap_or_default().to_owned();
    let text = |key: &str| arg(args, key).map(str::to_owned);
    match tool {
        "vault_add_to_inbox" => {
            let id = add(args, &items, events)?;
            return Ok(stored_item(open, identity, &id, now_ms));
        }
        "vault_update_inbox_item" => {
            let input = InboxUpdateInput {
                id: id.clone(),
                title: text("title"),
                content: text("content"),
            };
            landed(items.update(input), events, "Failed to update inbox item")?;
        }
        "vault_snooze_inbox_item" => {
            let input = SnoozeInput {
                item_id: Some(id.clone()),
                snooze_until: text("snooze_until"),
                reason: text("reason"),
            };
            landed(
                items.snooze_item(input),
                events,
                "Failed to snooze inbox item",
            )?;
        }
        "vault_archive_inbox_item" => {
            let written = items.archive(id.clone());
            landed(written, events, "Failed to archive inbox item")?;
        }
        "vault_unarchive_inbox_item" => {
            let written = items.unarchive(id.clone());
            landed(written, events, "Failed to unarchive inbox item")?;
        }
        "vault_delete_inbox_item" => {
            let written = items.delete_permanent(id.clone());
            landed(written, events, "Failed to delete inbox item")?;
            return Ok(json!({ "id": id }));
        }
        "vault_add_inbox_tag" => {
            let response = items.add_tag(id.clone(), tag());
            succeeded(response, "Failed to add inbox tag")?;
        }
        "vault_remove_inbox_tag" => {
            let response = items.remove_tag(id.clone(), tag());
            succeeded(response, "Failed to remove inbox tag")?;
        }
        _ => unreachable!("{tool} is not an inbox write tool"),
    }
    Ok(stored_item(open, identity, &id, now_ms))
}

/// `inbox.add`: `captureText` with `force`, so an agent's capture is never folded into a live
/// one with the same text; `source: "api"` stays, any other is `inline`.
fn add(
    args: &Value,
    items: &InboxItems,
    events: &dyn InboxWriteEvents,
) -> Result<String, ToolError> {
    let source = if arg(args, "source") == Some("api") {
        "api"
    } else {
        "inline"
    };
    let response = items.capture_text(CaptureTextInput {
        content: arg(args, "content").unwrap_or_default().to_owned(),
        title: arg(args, "title").map(str::to_owned),
        tags: None,
        force: Some(true),
        source: Some(source.to_owned()),
    });
    let Some(item) = response.item.filter(|_| response.success) else {
        let message = response.error;
        return Err(failed(
            message.unwrap_or_else(|| "Failed to add inbox item".to_owned()),
        ));
    };
    events.captured(items, &item.id);
    Ok(item.id)
}

/// A committed edit is announced; a refusal is the tool's error.
fn landed<T: Outcome>(
    written: Written<T>,
    events: &dyn InboxWriteEvents,
    fallback: &str,
) -> Result<(), ToolError> {
    if let Some(wrote) = written.wrote {
        events.wrote(wrote);
    }
    succeeded(written.response, fallback)
}

/// `assertSuccess`: a refusal throws the owner's message, else `fallback`.
fn succeeded(response: impl Outcome, fallback: &str) -> Result<(), ToolError> {
    match response.outcome() {
        Ok(()) => Ok(()),
        Err(error) => Err(failed(error.unwrap_or_else(|| fallback.to_owned()))),
    }
}

/// The `{ success, error? }` an inbox edit answers.
trait Outcome {
    fn outcome(self) -> Result<(), Option<String>>;
}

impl Outcome for CaptureResponse {
    fn outcome(self) -> Result<(), Option<String>> {
        if self.success {
            Ok(())
        } else {
            Err(self.error)
        }
    }
}

impl Outcome for InboxActionResponse {
    fn outcome(self) -> Result<(), Option<String>> {
        if self.success {
            Ok(())
        } else {
            Err(self.error)
        }
    }
}

fn failed(message: String) -> ToolError {
    ToolError::new(ToolErrorCode::Internal, message)
}

/// `storedInboxItem` (`afterWrite` over `inbox.get`): the item as a read returns it, `{id}` when
/// none reads back. The write landed, so a failed read is a warning, never an error an agent
/// would retry.
fn stored_item(open: &OpenVault, identity: Arc<dyn SecureStore>, id: &str, now_ms: i64) -> Value {
    let args = json!({ "id": id });
    match read_inbox::call("vault_get_inbox_item", &args, open, identity, now_ms) {
        Ok(Value::Null) => json!({ "id": id }),
        Ok(item) => item,
        Err(error) => json!({
            "id": id,
            "warnings": [format!(
                "The write landed, but reading it back failed ({}). \
                 Read the record to see what was stored.",
                error.message
            )],
        }),
    }
}

//! The inbox read tools: `inbox.list` and `inbox.get` of Electron's `tools/inbox-handles.ts`,
//! over the inbox the iOS app and the sync engine share.

use std::sync::Arc;

use memry_core::api::inbox::Inbox;
use memry_core::api::inbox_records::InboxItemRecord;
use memry_core::domain::inbox::stats::DEFAULT_STALE_DAYS;
use memry_core::seams::secure_store::SecureStore;
use serde_json::{Map, Value, json};
use url::Url;

use super::{arg, internal};
use crate::agent::mcp::ToolError;
use crate::services::inbox_items::file_url;
use crate::session::OpenVault;
use crate::telemetry::time::iso;

pub const TOOLS: [&str; 2] = ["vault_list_inbox_items", "vault_get_inbox_item"];

/// The page Electron's agent lists: the newest 100 captures.
const LIST_LIMIT: usize = 100;

/// Electron's `STALE_THRESHOLD_KEY`.
const STALE_THRESHOLD_KEY: &str = "inbox.staleThresholdDays";

const DAY_MS: i64 = 86_400_000;

pub fn call(
    tool: &str,
    args: &Value,
    open: &OpenVault,
    identity: Arc<dyn SecureStore>,
    now_ms: i64,
) -> Result<Value, ToolError> {
    let inbox = open.vault.inbox(Arc::clone(&identity)).map_err(internal)?;
    match tool {
        "vault_list_inbox_items" => list(args, &inbox),
        "vault_get_inbox_item" => get(args, open, &inbox, identity, now_ms),
        _ => unreachable!("{tool} is not an inbox read tool"),
    }
}

/// `inboxVisualType`. Electron's list items carry `metadata` only for reminders, so a social
/// capture's `platform` never reaches it there: only the source URL's host names X.
fn visual_type(record: &InboxItemRecord) -> Option<&'static str> {
    let social = record.item_type == "social";
    match record.item_type.as_str() {
        "clip" => return Some("quote"),
        "social" | "link" => {
            if let Some(source) = record.source_url.as_deref().filter(|url| !url.is_empty()) {
                let Ok(url) = Url::parse(source) else {
                    return social.then_some("social");
                };
                let host = url.host_str().unwrap_or_default().to_lowercase();
                let x = ["x.com", "twitter.com"]
                    .iter()
                    .any(|domain| host == *domain || host.ends_with(&format!(".{domain}")));
                if x {
                    return Some("twitter");
                }
            }
        }
        _ => {}
    }
    social.then_some("social")
}

fn metadata(record: &InboxItemRecord) -> Option<Value> {
    record
        .metadata_json
        .as_deref()
        .and_then(|raw| serde_json::from_str(raw).ok())
}

/// `InboxSummary` of the newest captures the inbox shows, unviewed ones when `unread_only`.
fn list(args: &Value, inbox: &Inbox) -> Result<Value, ToolError> {
    let unread_only = args.get("unread_only").and_then(Value::as_bool) == Some(true);
    let items = inbox
        .list(false)
        .map_err(internal)?
        .into_iter()
        .take(LIST_LIMIT)
        .filter(|record| !unread_only || record.viewed_at_ms.is_none())
        .map(|record| {
            let excerpt = metadata(&record)
                .and_then(|meta| meta.get("excerpt").cloned())
                .filter(|excerpt| !excerpt.is_null());
            let snippet = record
                .content
                .clone()
                .or_else(|| record.transcription.clone())
                .map(Value::String)
                .or(excerpt)
                .unwrap_or_else(|| json!(""));
            let source = record
                .source_url
                .clone()
                .or_else(|| record.capture_source.clone())
                .unwrap_or_else(|| record.item_type.clone());
            let mut item = Map::new();
            item.insert("id".to_owned(), json!(record.id));
            item.insert("type".to_owned(), json!(record.item_type));
            if let Some(visual) = visual_type(&record) {
                item.insert("visual_type".to_owned(), json!(visual));
            }
            item.insert("source".to_owned(), json!(source));
            item.insert("title".to_owned(), json!(record.title));
            item.insert("snippet".to_owned(), snippet);
            item.insert("captured_at".to_owned(), json!(record.created_at_ms));
            Value::Object(item)
        })
        .collect();
    Ok(Value::Array(items))
}

/// `toInboxItem` as the MCP reply serializes it: dates as ISO instants, `null` when unset.
fn get(
    args: &Value,
    open: &OpenVault,
    inbox: &Inbox,
    identity: Arc<dyn SecureStore>,
    now_ms: i64,
) -> Result<Value, ToolError> {
    let id = arg(args, "id").unwrap_or_default().to_owned();
    let Some(record) = inbox.get(id).map_err(internal)? else {
        return Ok(Value::Null);
    };
    let stale_days = stale_threshold(open, identity);
    let date = |ms: Option<i64>| ms.map(|ms| iso(u64::try_from(ms).unwrap_or_default()));
    let url = |path: &Option<String>| path.as_deref().and_then(|path| file_url(&open.path, path));
    Ok(json!({
        "id": record.id,
        "type": record.item_type,
        "title": record.title,
        "content": record.content,
        "createdAt": date(Some(record.created_at_ms)),
        "modifiedAt": date(Some(record.modified_at_ms.unwrap_or(record.created_at_ms))),
        "filedAt": date(record.filed_at_ms),
        "filedTo": record.filed_to,
        "filedAction": record.filed_action,
        "snoozedUntil": date(record.snoozed_until_ms),
        "snoozeReason": record.snooze_reason,
        "viewedAt": date(record.viewed_at_ms),
        "archivedAt": date(record.archived_at_ms),
        "processingStatus": record
            .processing_status
            .as_deref()
            .filter(|status| !status.is_empty())
            .unwrap_or("complete"),
        // Electron keeps a job's last error on the row; the shared inbox has no such column.
        "processingError": Value::Null,
        "metadata": metadata(&record),
        "attachmentPath": record.attachment_path,
        "attachmentUrl": url(&record.attachment_path),
        "thumbnailPath": record.thumbnail_path,
        "thumbnailUrl": url(&record.thumbnail_path),
        "transcription": record.transcription,
        "transcriptionStatus": record.transcription_status,
        "sourceUrl": record.source_url,
        "sourceTitle": record.source_title,
        "captureSource": record.capture_source,
        "tags": record.tags,
        "isStale": now_ms - record.created_at_ms > stale_days * DAY_MS,
    }))
}

/// `readStaleThreshold`: the stored whole days when within 1..=365, else the default.
fn stale_threshold(open: &OpenVault, identity: Arc<dyn SecureStore>) -> i64 {
    let stored = open
        .vault
        .app_settings(identity)
        .map_err(|error| error.to_string())
        .and_then(|settings| {
            settings
                .get_local_text(STALE_THRESHOLD_KEY)
                .map_err(|error| error.to_string())
        })
        .unwrap_or_else(|error| {
            tracing::warn!(
                scope = "AgentInbox",
                "Could not read the stale threshold, using the default: {error}"
            );
            None
        });
    stored
        .as_deref()
        .and_then(leading_int)
        .filter(|days| (1..=365).contains(days))
        .unwrap_or(DEFAULT_STALE_DAYS)
}

/// `parseInt(text, 10)`: the leading integer after optional whitespace and sign.
fn leading_int(text: &str) -> Option<i64> {
    let text = text.trim_start();
    let (sign, digits) = match text.strip_prefix('-') {
        Some(rest) => (-1, rest),
        None => (1, text.strip_prefix('+').unwrap_or(text)),
    };
    let end = digits
        .find(|c: char| !c.is_ascii_digit())
        .unwrap_or(digits.len());
    digits[..end].parse::<i64>().ok().map(|value| sign * value)
}

#[cfg(test)]
mod tests {
    use super::leading_int;

    #[test]
    fn stale_threshold_parses_like_parse_int() {
        assert_eq!(leading_int("14"), Some(14));
        assert_eq!(leading_int(" 30days"), Some(30));
        assert_eq!(leading_int("-3"), Some(-3));
        assert_eq!(leading_int("abc"), None);
    }
}

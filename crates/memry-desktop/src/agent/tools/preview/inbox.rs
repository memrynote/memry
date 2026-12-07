//! The inbox builders of `preview/build-change-preview.ts:591-707`. Each reads the item as
//! `inbox.get` hands it over (`vault_get_inbox_item`); a missing item reads as an empty record,
//! so its card is titled by the id, as `asRecord(null)` leaves it.

use serde_json::{Value, json};

use super::format::{count_words, display_value, excerpt, field, optional_field};
use super::{
    ChangePreview, ChangePreviewBody, ChangePreviewIntent, ChangePreviewItem,
    ChangePreviewItemType, body_preview, loss_preview, preview, text,
};
use crate::agent::mcp::ToolError;
use crate::agent::runtime::PreviewKind;

pub(super) const TOOLS: [&str; 8] = [
    "vault_add_to_inbox",
    "vault_update_inbox_item",
    "vault_snooze_inbox_item",
    "vault_archive_inbox_item",
    "vault_unarchive_inbox_item",
    "vault_delete_inbox_item",
    "vault_add_inbox_tag",
    "vault_remove_inbox_tag",
];

/// The preview of inbox write `tool`; `read` reads an item as `inbox.get` does.
pub(super) fn inbox_preview(
    tool: &str,
    args: &Value,
    read: impl FnOnce(&str) -> Result<Value, ToolError>,
) -> Result<ChangePreview, ToolError> {
    if tool == "vault_add_to_inbox" {
        return Ok(add_to_inbox(args));
    }
    let id = text(args, "id");
    let stored = read(&id)?;
    let item = Item {
        title: stored
            .get("title")
            .and_then(display_value)
            .unwrap_or_else(|| id.clone()),
        id,
        stored,
    };
    Ok(match tool {
        "vault_update_inbox_item" => update(args, item),
        "vault_snooze_inbox_item" => snooze(args, item),
        "vault_archive_inbox_item" => archive(item, Some(&json!("now"))),
        "vault_unarchive_inbox_item" => archive(item, None),
        "vault_delete_inbox_item" => delete(item),
        "vault_add_inbox_tag" => tag(args, item, true),
        "vault_remove_inbox_tag" => tag(args, item, false),
        _ => unreachable!("{tool} is not an inbox write tool"),
    })
}

/// The item a builder reads: its id, `inboxTitle`, and the stored record.
struct Item {
    id: String,
    title: String,
    stored: Value,
}

impl Item {
    fn value(&self, key: &str) -> Option<&Value> {
        self.stored.get(key)
    }

    /// The card's item. Electron's update and delete cards read `item.source` for the context,
    /// a key `inbox.get` never hands over, so an existing item's card has none.
    fn card(&self) -> ChangePreviewItem {
        ChangePreviewItem {
            item_type: ChangePreviewItemType::Inbox,
            id: Some(self.id.clone()),
            title: self.title.clone(),
            context: None,
        }
    }
}

fn add_to_inbox(args: &Value) -> ChangePreview {
    let item = ChangePreviewItem {
        item_type: ChangePreviewItemType::Inbox,
        id: None,
        title: text(args, "title"),
        context: args.get("source").and_then(display_value),
    };
    let candidate = text(args, "content");
    body_preview(
        item,
        ChangePreviewIntent::Create,
        Vec::new(),
        String::new(),
        candidate,
    )
}

/// `updateInboxItem`: a body diff when the content moves, else the title row only.
fn update(args: &Value, item: Item) -> ChangePreview {
    let current = item
        .value("content")
        .and_then(display_value)
        .unwrap_or_default();
    let changes = args.get("content").is_some() && text(args, "content") != current;
    let fields = optional_field("title", item.value("title"), args.get("title"));
    let mut card = preview(
        if changes {
            PreviewKind::Body
        } else {
            PreviewKind::Fields
        },
        item.card(),
        ChangePreviewIntent::Update,
    );
    card.fields = fields.into_iter().collect();
    card.body = changes.then(|| ChangePreviewBody {
        current,
        candidate: text(args, "content"),
    });
    card
}

fn snooze(args: &Value, item: Item) -> ChangePreview {
    let rows = [
        field(
            "snoozed_until",
            item.value("snoozedUntil"),
            args.get("snooze_until"),
        ),
        optional_field(
            "snooze_reason",
            item.value("snoozeReason"),
            args.get("reason"),
        ),
    ];
    fields_card(item, rows.into_iter().flatten().collect())
}

/// `inboxArchiveBuilder`: `archived_at` to `now`, or cleared.
fn archive(item: Item, after: Option<&Value>) -> ChangePreview {
    let row = field("archived_at", item.value("archivedAt"), after);
    fields_card(item, row.into_iter().collect())
}

/// `deleteInboxItem`: what goes with the item is its text's words and excerpt.
fn delete(item: Item) -> ChangePreview {
    let mut loss = Vec::new();
    if let Some(content) = item.value("content").and_then(display_value) {
        loss.push(format!("words:{}", count_words(&content)));
        if let Some(body) = excerpt(&content) {
            loss.push(format!("excerpt:{body}"));
        }
    }
    loss_preview(item.card(), loss)
}

/// `inboxTagBuilder`: the tag list before and after; an added tag is appended as sent.
fn tag(args: &Value, item: Item, add: bool) -> ChangePreview {
    let before: Vec<Value> = item
        .value("tags")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let tag = Value::String(text(args, "tag"));
    let after: Vec<Value> = if add {
        before.iter().cloned().chain([tag]).collect()
    } else {
        before
            .iter()
            .filter(|entry| **entry != tag)
            .cloned()
            .collect()
    };
    let row = field(
        "tags",
        Some(&Value::Array(before)),
        Some(&Value::Array(after)),
    );
    fields_card(item, row.into_iter().collect())
}

fn fields_card(item: Item, fields: Vec<super::ChangePreviewField>) -> ChangePreview {
    let mut card = preview(
        PreviewKind::Fields,
        item.card(),
        ChangePreviewIntent::Update,
    );
    card.fields = fields;
    card
}

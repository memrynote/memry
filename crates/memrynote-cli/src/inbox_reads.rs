//! The `inbox` reads the TypeScript computed over every row of `inbox_items`
//! (`apps/cli/src/app-core/inbox.ts:301-385,519-528`): `list`, `tags`, `stats`, `archived` and
//! `snoozed`, over the core's live captures.

use std::collections::HashSet;

use memry_core::api::inbox::Inbox;
use memry_core::api::inbox_records::InboxItemRecord;
use memry_core::domain::task_filter::locale_compare;
use serde_json::{Map, Value, json};

use crate::CliError;
use crate::context::storage_error;
use crate::inbox::record;
use crate::parse::ParsedCli;
use crate::values::parse_number;

pub(crate) fn run(inbox: &Inbox, parsed: &ParsedCli) -> Result<Value, CliError> {
    let flags = &parsed.flags;
    Ok(match parsed.subcommand.as_deref().unwrap_or_default() {
        "list" => {
            let items: Vec<Value> = rows(inbox)?
                .into_iter()
                .filter(|row| flags.has("archived") || row.archived_at_ms.is_none())
                .filter(|row| flags.has("include-snoozed") || row.snoozed_until_ms.is_none())
                .map(record)
                .collect();
            json!({ "items": items, "total": items.len() })
        }
        "tags" => tags(&rows(inbox)?),
        "stats" => stats(&rows(inbox)?),
        "archived" => archived(
            rows(inbox)?,
            flags.get("search"),
            parse_number(flags.get("limit"), 50.0)?,
            parse_number(flags.get("offset"), 0.0)?,
        ),
        "snoozed" => {
            let items: Vec<Value> = inbox
                .snoozed()
                .map_err(storage_error)?
                .into_iter()
                .filter(|row| row.archived_at_ms.is_none())
                .map(record)
                .collect();
            json!({ "items": items, "total": items.len() })
        }
        other => unreachable!("`inbox {other}` is not a read"),
    })
}

/// Every live capture, oldest first, as `select().from(inboxItems)` reads them: the unfiled ones
/// (snoozed included), the archived and the filed, each once.
fn rows(inbox: &Inbox) -> Result<Vec<InboxItemRecord>, CliError> {
    let mut seen = HashSet::new();
    let mut rows: Vec<InboxItemRecord> = [
        inbox.list(true),
        inbox.archived(None, i64::MAX, 0),
        inbox.filing_history(i64::MAX),
    ]
    .into_iter()
    .collect::<Result<Vec<_>, _>>()
    .map_err(storage_error)?
    .into_iter()
    .flatten()
    .filter(|row| seen.insert(row.id.clone()))
    .collect();
    rows.sort_by(|a, b| {
        a.created_at_ms
            .cmp(&b.created_at_ms)
            .then_with(|| a.id.cmp(&b.id))
    });
    Ok(rows)
}

/// `tags`: each tag with the captures that carry it, most used first, then in locale order.
fn tags(rows: &[InboxItemRecord]) -> Value {
    let mut counts: Vec<(&str, usize)> = Vec::new();
    for tag in rows.iter().flat_map(|row| &row.tags) {
        match counts.iter_mut().find(|(seen, _)| seen == tag) {
            Some((_, count)) => *count += 1,
            None => counts.push((tag, 1)),
        }
    }
    counts.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| locale_compare(a.0, b.0)));
    Value::Array(
        counts
            .into_iter()
            .map(|(tag, count)| json!({ "tag": tag, "count": count }))
            .collect(),
    )
}

/// `stats`: the active captures (unfiled, unarchived, not snoozed) by type, and the counts of
/// archived, snoozed and viewed ones.
fn stats(rows: &[InboxItemRecord]) -> Value {
    let active: Vec<&InboxItemRecord> = rows
        .iter()
        .filter(|row| {
            row.filed_at_ms.is_none()
                && row.archived_at_ms.is_none()
                && row.snoozed_until_ms.is_none()
        })
        .collect();
    let mut by_type = Map::new();
    for row in &active {
        let count = by_type
            .get(&row.item_type)
            .and_then(Value::as_u64)
            .unwrap_or(0);
        by_type.insert(row.item_type.clone(), Value::from(count + 1));
    }
    let count = |keep: fn(&InboxItemRecord) -> bool| rows.iter().filter(|row| keep(row)).count();
    json!({
        "totalItems": active.len(),
        "archivedCount": count(|row| row.archived_at_ms.is_some()),
        "snoozedCount": count(|row| row.snoozed_until_ms.is_some() && row.archived_at_ms.is_none()),
        "viewedCount": count(|row| row.viewed_at_ms.is_some()),
        "itemsByType": by_type,
    })
}

/// `archived`: most recently archived first, `search` matched in the title and content,
/// `limit` held to 1..=200 and `offset` to 0 or more.
fn archived(rows: Vec<InboxItemRecord>, search: Option<&str>, limit: f64, offset: f64) -> Value {
    let limit = limit.clamp(1.0, 200.0) as usize;
    let offset = offset.max(0.0) as usize;
    let search = search
        .map(str::to_lowercase)
        .filter(|search| !search.is_empty());
    let mut rows: Vec<InboxItemRecord> = rows
        .into_iter()
        .filter(|row| row.archived_at_ms.is_some())
        .filter(|row| {
            search.as_ref().is_none_or(|search| {
                let text = format!(
                    "{} {}",
                    row.title,
                    row.content.as_deref().unwrap_or_default()
                );
                text.to_lowercase().contains(search.as_str())
            })
        })
        .collect();
    rows.sort_by_key(|row| std::cmp::Reverse(row.archived_at_ms));
    let total = rows.len();
    let items: Vec<Value> = rows
        .into_iter()
        .skip(offset)
        .take(limit)
        .map(record)
        .collect();
    json!({
        "items": items,
        "total": total,
        "hasMore": offset + items.len() < total,
    })
}

//! The `inbox` reads the TypeScript computed over every row of `inbox_items`
//! (`apps/cli/src/app-core/inbox.ts:301-385,519-528`): `list`, `tags`, `stats`, `archived` and
//! `snoozed`, over the core's live captures.

use std::collections::{HashMap, HashSet};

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
            inbox,
            flags.get("search"),
            parse_number(flags.get("limit"), 50.0)?,
            parse_number(flags.get("offset"), 0.0)?,
        )?,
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
    let mut index_by_tag: HashMap<&str, usize> = HashMap::new();
    for tag in rows.iter().flat_map(|row| &row.tags) {
        let tag = tag.as_str();
        match index_by_tag.get(tag) {
            Some(&idx) => counts[idx].1 += 1,
            None => {
                index_by_tag.insert(tag, counts.len());
                counts.push((tag, 1));
            }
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

/// Whether `search` can use SQLite's `title LIKE '%s%' OR content LIKE '%s%'` directly with
/// exact parity to `format!("{title} {content}").to_lowercase().contains(&s.to_lowercase())`:
/// pure ASCII, no LIKE wildcards (`%`, `_`), and no spaces that could straddle `title` and
/// `content`.
fn sql_like_exact(search: &str) -> bool {
    search.is_ascii()
        && !search
            .bytes()
            .any(|b| matches!(b, b'%' | b'_' | b'\\') || b.is_ascii_whitespace())
}

/// `archived`: most recently archived first, `search` matched in the title and content,
/// `limit` held to 1..=200 and `offset` to 0 or more.
fn archived(
    inbox: &Inbox,
    search: Option<&str>,
    limit: f64,
    offset: f64,
) -> Result<Value, CliError> {
    let limit = limit.clamp(1.0, 200.0) as usize;
    let offset = offset.max(0.0) as usize;
    let search = search.filter(|search| !search.is_empty());
    let (items, total) = match search {
        None => {
            let limit_i64 = i64::try_from(limit).unwrap_or(i64::MAX);
            let offset_i64 = i64::try_from(offset).unwrap_or(i64::MAX);
            let (page, total) = inbox
                .archived_page(None, limit_i64, offset_i64)
                .map_err(storage_error)?;
            (page, usize::try_from(total).unwrap_or(0))
        }
        Some(term) if sql_like_exact(term) => {
            let limit_i64 = i64::try_from(limit).unwrap_or(i64::MAX);
            let offset_i64 = i64::try_from(offset).unwrap_or(i64::MAX);
            let (page, total) = inbox
                .archived_page(Some(term.to_owned()), limit_i64, offset_i64)
                .map_err(storage_error)?;
            (page, usize::try_from(total).unwrap_or(0))
        }
        Some(term) => {
            // Only fetch archived rows (never unfiled or filed), then filter with exact Unicode
            // and literal substring semantics.
            let needle = term.to_lowercase();
            let matching: Vec<InboxItemRecord> = inbox
                .archived(None, i64::MAX, 0)
                .map_err(storage_error)?
                .into_iter()
                .filter(|row| {
                    let text = format!(
                        "{} {}",
                        row.title,
                        row.content.as_deref().unwrap_or_default()
                    );
                    text.to_lowercase().contains(needle.as_str())
                })
                .collect();
            let total = matching.len();
            let page = matching.into_iter().skip(offset).take(limit).collect();
            (page, total)
        }
    };
    let items: Vec<Value> = items.into_iter().map(record).collect();
    Ok(json!({
        "items": items,
        "total": total,
        "hasMore": offset.saturating_add(items.len()) < total,
    }))
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;
    use memry_core::api::auth::LocalDevice;
    use memry_core::api::vault::Vault;

    fn test_inbox() -> (tempfile::TempDir, Vault, Arc<Inbox>) {
        let dir = tempfile::tempdir().expect("tempdir");
        let vault = Vault::open(
            "test-vault".to_owned(),
            dir.path().to_string_lossy().into_owned(),
        )
        .expect("open vault");
        let device = LocalDevice::from_public_key(&[7u8; 32]).expect("device");
        let inbox = vault.inbox_for(&device);
        (dir, vault, inbox)
    }

    fn reference_tags(rows: &[InboxItemRecord]) -> Value {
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

    fn reference_archived(
        rows: Vec<InboxItemRecord>,
        search: Option<&str>,
        limit: f64,
        offset: f64,
    ) -> Value {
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

    #[test]
    fn tags_hashmap_matches_reference_order_and_ties() {
        let (_dir, _vault, inbox) = test_inbox();
        for i in 0..40usize {
            let tag_a = format!("tag-{:03}", i % 15);
            let tag_b = format!("Tag-{:03}", (i + 3) % 10);
            let item = inbox
                .capture_text(format!("Body {i}"), Some(format!("Item {i}")), None, true)
                .unwrap()
                .item;
            inbox.add_tag(item.id.clone(), tag_a).unwrap();
            inbox.add_tag(item.id, tag_b).unwrap();
        }
        let all = rows(&inbox).unwrap();
        assert_eq!(tags(&all), reference_tags(&all));
    }

    #[test]
    fn archived_matches_reference_across_limits_offsets_and_search_edge_cases() {
        let (_dir, vault, inbox) = test_inbox();
        let specs = [
            ("Unfiled active", "active body", false),
            ("100% literal", "contains _underscore_ here", true),
            ("Caf\u{00e9} Notes", "espresso shot", true),
            ("Alpha", "Beta gamma", true),
            ("Second item", "ordinary content", true),
        ];
        let mut archived_ids = Vec::new();
        for (title, content, do_archive) in specs {
            let created = inbox
                .capture_text(content.to_owned(), Some(title.to_owned()), None, true)
                .unwrap()
                .item;
            if do_archive {
                inbox.archive(created.id.clone()).unwrap();
                archived_ids.push(created.id);
            }
        }
        // Assign strictly distinct deterministic `archived_at` timestamps with zero sleeps.
        vault
            .db_handle()
            .call_blocking(move |conn| {
                for (i, id) in archived_ids.iter().enumerate() {
                    let ts = 1_700_000_000_000i64 + (i as i64) * 1_000;
                    conn.execute(
                        "UPDATE inbox_items SET archived_at = ?1 WHERE id = ?2",
                        rusqlite::params![ts, id],
                    )
                    .unwrap();
                }
                Ok(())
            })
            .unwrap();

        let all = rows(&inbox).unwrap();
        for (search, limit, offset) in [
            (None, 50.0, 0.0),
            (None, 2.0, 0.0),
            (None, 2.0, 2.0),
            (None, 1.0, 10.0),
            (Some(""), 50.0, 0.0),
            (Some("SECOND"), 50.0, 0.0),
            (Some("100%"), 50.0, 0.0),
            (Some("_underscore_"), 50.0, 0.0),
            (Some("CAF\u{00c9}"), 50.0, 0.0),
            (Some("Alpha Beta"), 50.0, 0.0),
            (Some("nonexistent"), 50.0, 0.0),
        ] {
            let actual = archived(&inbox, search, limit, offset).unwrap();
            let expected = reference_archived(all.clone(), search, limit, offset);
            assert_eq!(
                actual, expected,
                "mismatch for search={search:?} limit={limit} offset={offset}"
            );
        }
    }
}

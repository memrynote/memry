//! The side-channel roots of a note's Y.Doc that the converter reads and
//! writes next to the `prosemirror` fragment (protocol 12.5.0): the markdown
//! source record (`markdown-source.ts`), CriticMarkup marks
//! (`critic-markup/yjs.ts`) and link reference definitions and usages
//! (`link-references.ts`). Reads normalize every entry and drop what is
//! malformed; writes replace a root only when its content changed, except the
//! marks, which are written one element at a time (protocol 12.5.1).

use std::collections::{HashMap, HashSet};

use serde_json::Value as Json;
use yrs::{Any, Array as _, ArrayRef, Map as _, MapRef, Out, ReadTxn, TransactionMut, WriteTxn};

use super::Env;
use super::canonical::{BODY_FRAGMENT, serialize_canonical};
use crate::crdt::comments::anchors::{Layout, generation, has_endpoint};
use crate::markdown::pm::model::{any_to_json, json_to_any};
use crate::markdown::shared::critic_markup::{
    CriticMarkupKind, CriticMarkupMark, normalize_critic_markup_comment_attachments,
    normalize_critic_markup_comment_format_ranges, normalize_critic_markup_comment_mentions,
};
use crate::markdown::shared::link_references::{
    LINK_REFERENCE_DEFINITIONS_ARRAY, LINK_REFERENCE_USAGES_ARRAY, LinkReferenceDefinition,
    LinkReferenceUsage,
};

pub const MARKDOWN_SOURCE_MAP: &str = "markdownSource";
pub const CRITIC_MARKUP_MARKS_ARRAY: &str = "criticMarkupMarks";
const RECORD_KEY: &str = "record";

/// `MarkdownSourceRecord`: `html_comments` is set when the document was read
/// from `source` with HTML comments kept as nodes (AF-015), `lossless_blocks`
/// when it was read with lossless quotes, callouts, math and tables, and
/// `literal_html` when raw HTML the editor has no node for was kept as text
/// (#5939). A record without a flag was written by a build that read the
/// source the old way, and is read back that way.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MarkdownSourceRecord {
    pub source: String,
    pub html_comments: bool,
    pub lossless_blocks: bool,
    pub literal_html: bool,
}

/// The JSON of a stored value: a shared type read as its content.
pub fn out_json<T: ReadTxn>(value: Out, txn: &T) -> Json {
    let any = match value {
        Out::Any(any) => any,
        other => yrs::types::ToJson::to_json(&other, txn),
    };
    any_to_json(&any).unwrap_or(Json::Null)
}

pub fn read_array_json<T: ReadTxn>(txn: &T, name: &str) -> Vec<Json> {
    use yrs::Array as _;
    match txn.get_array(name) {
        Some(array) => array.iter(txn).map(|v| out_json(v, txn)).collect(),
        None => Vec::new(),
    }
}

/// Replaces a root array's content with `next` unless it already holds it.
/// Equality is by JSON value (the TypeScript compares `JSON.stringify`).
pub(crate) fn replace_array(txn: &mut TransactionMut, name: &str, next: &[Json]) {
    let array: ArrayRef = txn.get_or_insert_array(name);
    let current: Vec<Json> = array.iter(txn).map(|v| out_json(v, txn)).collect();
    if current == next {
        return;
    }
    let length = array.len(txn);
    if length > 0 {
        array.remove_range(txn, 0, length);
    }
    if !next.is_empty() {
        array.insert_range(txn, 0, next.iter().map(json_to_any).collect::<Vec<Any>>());
    }
}

fn record_of(value: &Json) -> Option<MarkdownSourceRecord> {
    let source = value.get("source")?.as_str()?;
    Some(MarkdownSourceRecord {
        source: source.to_owned(),
        html_comments: value.get("htmlComments") == Some(&Json::Bool(true)),
        lossless_blocks: value.get("losslessBlocks") == Some(&Json::Bool(true)),
        literal_html: value.get("literalHtml") == Some(&Json::Bool(true)),
    })
}

/// `readMarkdownSourceRecordFromYDoc`.
pub fn read_markdown_source_record<T: ReadTxn>(txn: &T) -> Option<MarkdownSourceRecord> {
    let map: MapRef = txn.get_map(MARKDOWN_SOURCE_MAP)?;
    record_of(&out_json(map.get(txn, RECORD_KEY)?, txn))
}

/// `writeMarkdownSourceToYDoc`: store the source, or clear it with `None`.
pub fn write_markdown_source(txn: &mut TransactionMut, source: Option<&str>) {
    let map: MapRef = txn.get_or_insert_map(MARKDOWN_SOURCE_MAP);
    let Some(source) = source else {
        if map.contains_key(txn, RECORD_KEY) {
            map.remove(txn, RECORD_KEY);
        }
        return;
    };
    let current = map
        .get(txn, RECORD_KEY)
        .and_then(|v| record_of(&out_json(v, txn)));
    if current.is_some_and(|c| {
        c.source == source && c.html_comments && c.lossless_blocks && c.literal_html
    }) {
        return;
    }
    let record = json_to_any(&serde_json::json!({
        "source": source,
        "htmlComments": true,
        "losslessBlocks": true,
        "literalHtml": true,
    }));
    map.insert(txn, RECORD_KEY, record);
}

fn is_finite_number(value: Option<&Json>) -> Option<f64> {
    value?.as_f64().filter(|n| n.is_finite())
}

/// `normalizeCriticMarkupMark`.
fn normalize_mark(value: &Json) -> Option<CriticMarkupMark> {
    if !value.is_object() {
        return None;
    }
    let id = value.get("id")?.as_str()?.to_owned();
    let kind = match value.get("kind")?.as_str()? {
        "addition" => CriticMarkupKind::Addition,
        "deletion" => CriticMarkupKind::Deletion,
        "substitution" => CriticMarkupKind::Substitution,
        "comment" => CriticMarkupKind::Comment,
        _ => return None,
    };
    let visible_text = value.get("visibleText")?.as_str()?.to_owned();
    let start = is_finite_number(value.get("start"))?;
    let end = is_finite_number(value.get("end"))?;
    if start < 0.0 || end < start {
        return None;
    }
    let body = value.get("body").and_then(Json::as_str).map(str::to_owned);
    let body_length = crate::markdown::frontmatter::js::js_trim(body.as_deref().unwrap_or(""))
        .encode_utf16()
        .count();
    let null = Json::Null;
    Some(CriticMarkupMark {
        id,
        kind,
        visible_text,
        original_text: value
            .get("originalText")
            .and_then(Json::as_str)
            .map(str::to_owned),
        body,
        metadata: value
            .get("metadata")
            .and_then(Json::as_str)
            .map(str::to_owned),
        created_at: is_finite_number(value.get("createdAt")),
        mentions: normalize_critic_markup_comment_mentions(value.get("mentions").unwrap_or(&null)),
        attachments: normalize_critic_markup_comment_attachments(
            value.get("attachments").unwrap_or(&null),
        ),
        format_ranges: normalize_critic_markup_comment_format_ranges(
            value.get("formatRanges").unwrap_or(&null),
            body_length,
        ),
        start: start as i64,
        end: end as i64,
    })
}

/// The element keys this build writes. Any other key belongs to a newer build
/// and is kept (`MARK_KEYS` of `critic-markup/yjs.ts`).
const MARK_KEYS: [&str; 12] = [
    "id",
    "kind",
    "visibleText",
    "start",
    "end",
    "originalText",
    "body",
    "metadata",
    "createdAt",
    "mentions",
    "attachments",
    "formatRanges",
];

/// `readCriticMarkupMarksFromYDoc`: the valid marks in array order, one per
/// id, the first copy winning (protocol 12.5.1).
pub fn read_critic_marks<T: ReadTxn>(txn: &T) -> Vec<CriticMarkupMark> {
    live_marks(txn).map(|(_, mark)| mark).collect()
}

/// Scan raw generations, including entries hidden by projection deduplication.
/// A surviving suggestion must keep its array item so a concurrent removal wins.
pub(super) fn retained_anchors<'a, T: ReadTxn>(
    env: &Env,
    txn: &T,
    replacement: &'a [CriticMarkupMark],
    held_body: Option<&str>,
) -> Option<Vec<(String, &'a CriticMarkupMark)>> {
    let mut retained = Vec::new();
    let Some(array) = txn.get_array(CRITIC_MARKUP_MARKS_ARRAY) else {
        return Some(retained);
    };
    let mut seen = HashSet::new();
    let mut anchored = HashSet::new();
    let layout = std::cell::OnceCell::new();
    for (slot, value) in array.iter(txn).enumerate() {
        let bound = has_endpoint(&value, txn);
        let Some(mark) = normalize_mark(&out_json(value, txn)) else {
            if bound {
                return None;
            }
            continue;
        };
        if anchored.contains(&mark.id) {
            return None;
        }
        let first = seen.insert(mark.id.clone());
        if !bound || mark.kind == CriticMarkupKind::Comment {
            continue;
        }
        let slot = u32::try_from(slot).ok()?;
        let current = || {
            layout
                .get_or_init(|| match held_body {
                    Some(_) => {
                        let body = serialize_canonical(txn, BODY_FRAGMENT, env, None)?;
                        Layout::for_markdown(txn, &body, env)
                    }
                    None => Layout::read(txn),
                })
                .as_ref()
        };
        let next = if let Some(plain) = held_body {
            // Markdown encodes the offset in a suggestion's fallback id. A window
            // can shift it but cannot change the array's membership through a save.
            let layout = current()?;
            let range = layout.resolve(slot)?;
            let shift = layout.intact_shift(plain)?;
            let mut candidates = replacement.iter().filter(|m| {
                m.start == i64::from(range.start) + shift && m.end == i64::from(range.end) + shift
            });
            let next = candidates.next()?;
            if candidates.next().is_some() {
                return None;
            }
            next
        } else {
            let mut incoming = replacement.iter().filter(|m| m.id == mark.id);
            let Some(next) = incoming.next() else {
                continue;
            };
            if incoming.next().is_some() {
                return None;
            }
            next
        };
        let mut expected = next.clone();
        expected.id.clone_from(&mark.id);
        if !first
            || !same_mark_apart_from_offsets(&mark, &serde_json::to_value(expected).ok()?)
            || current()?.resolve(slot)?.visible != next.visible_text
        {
            return None;
        }
        anchored.insert(mark.id);
        retained.push((generation(txn, slot)?, next));
    }
    Some(retained)
}

pub(super) fn live_marks<T: ReadTxn>(
    txn: &T,
) -> impl Iterator<Item = (Option<u32>, CriticMarkupMark)> + '_ {
    let mut seen = HashSet::new();
    txn.get_array(CRITIC_MARKUP_MARKS_ARRAY)
        .into_iter()
        .flat_map(move |array| array.iter(txn))
        .enumerate()
        .filter_map(move |(slot, value)| {
            let anchored = crate::crdt::comments::anchors::has_endpoint(&value, txn);
            let mark = normalize_mark(&out_json(value, txn))?;
            if !seen.insert(mark.id.clone()) {
                return None;
            }
            let slot = (anchored && mark.kind != CriticMarkupKind::Comment).then_some(slot as u32);
            Some((slot, mark))
        })
}

thread_local! {
    static ARRAY_OPERATIONS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// The array operations `write_critic_marks` made on this thread: the step
/// counter of its complexity test.
#[doc(hidden)]
pub fn critic_mark_array_operations() -> usize {
    ARRAY_OPERATIONS.with(std::cell::Cell::get)
}

fn remove(array: &ArrayRef, txn: &mut TransactionMut, start: usize, end: usize) {
    ARRAY_OPERATIONS.with(|count| count.set(count.get() + 1));
    array.remove_range(txn, start as u32, (end - start) as u32);
}

fn insert(array: &ArrayRef, txn: &mut TransactionMut, at: usize, values: Vec<Any>) {
    ARRAY_OPERATIONS.with(|count| count.set(count.get() + 1));
    array.insert_range(txn, at as u32, values);
}

/// `writeCriticMarkupMarksToYDoc`: deletes later copies of an id and ids
/// `marks` drops, and keeps every element this build cannot read (a newer
/// build's, #5574); inserts a new id after the furthest existing
/// mark before it in `marks`; replaces an element only when the stored mark,
/// read as this build reads it, differs from the new one in more than its
/// offsets (the window moves offsets with its typing and never writes them
/// alone, #4425), keeping the keys this build does not know. Adjacent deletes
/// and adjacent replacements are one operation each. Untouched elements are
/// never deleted and inserted again: a stale copy would precede a concurrent
/// device's copy of that id and hide its change.
pub fn write_critic_marks(txn: &mut TransactionMut, marks: &[CriticMarkupMark]) {
    write_seed_marks(txn, marks, None)
}

pub(super) fn write_seed_marks(
    txn: &mut TransactionMut,
    marks: &[CriticMarkupMark],
    plain: Option<&str>,
) {
    let layout = plain
        .filter(|_| marks.iter().any(|m| m.kind != CriticMarkupKind::Comment))
        .and_then(|plain| {
            crate::crdt::comments::anchors::Layout::read(txn).filter(|l| l.matches(plain))
        });
    let mut next: Vec<(String, Json)> = Vec::new();
    let mut next_ids = HashSet::new();
    for mark in marks {
        let normalized = serde_json::to_value(mark)
            .ok()
            .and_then(|json| normalize_mark(&json));
        let Some(normalized) = normalized else {
            continue;
        };
        if !next_ids.insert(normalized.id.clone()) {
            continue;
        }
        if let Ok(mut json) = serde_json::to_value(&normalized) {
            if normalized.kind != CriticMarkupKind::Comment
                && let Some((start, end)) = layout.as_ref().and_then(|l| {
                    l.bind(
                        normalized.start as u32,
                        normalized.end as u32,
                        &normalized.visible_text,
                    )
                })
            {
                json["anchorStart"] = start;
                json["anchorEnd"] = end;
            }
            next.push((normalized.id, json));
        }
    }

    let array: ArrayRef = txn.get_or_insert_array(CRITIC_MARKUP_MARKS_ARRAY);
    let values: Vec<Out> = array.iter(txn).collect();
    let length = values.len();
    // Each kept element: what it holds, and its mark as read (`None`: an
    // element this build cannot read, which is kept, #5574).
    let mut kept: Vec<(Any, Option<CriticMarkupMark>)> = Vec::new();
    let mut index_of: HashMap<String, usize> = HashMap::new();
    let mut keep = Vec::with_capacity(length);
    for value in values {
        let json = out_json(value.clone(), txn);
        let mark = normalize_mark(&json);
        if let Some(mark) = &mark {
            if !next_ids.contains(&mark.id) || index_of.contains_key(&mark.id) {
                keep.push(false);
                continue;
            }
            index_of.insert(mark.id.clone(), kept.len());
        }
        keep.push(true);
        let stored = match value {
            Out::Any(any) => any,
            _ => json_to_any(&json),
        };
        kept.push((stored, mark));
    }

    let mut result: Vec<Any> = kept.iter().map(|(stored, _)| stored.clone()).collect();
    let mut replaced = vec![false; kept.len()];
    // New marks keyed by the kept element they follow (`None`: the start).
    let mut inserts: Vec<(Option<usize>, Vec<Any>)> = Vec::new();
    let mut anchor: Option<usize> = None;
    for (id, mark) in &next {
        let Some(&index) = index_of.get(id.as_str()) else {
            match inserts.last_mut() {
                Some((after, group)) if *after == anchor => group.push(json_to_any(mark)),
                _ => inserts.push((anchor, vec![json_to_any(mark)])),
            }
            continue;
        };
        let mut existing = mark.clone();
        if let Some(map) = existing.as_object_mut() {
            map.remove("anchorStart");
            map.remove("anchorEnd");
        }
        let mark = &existing;
        let (stored, current) = &kept[index];
        if !current
            .as_ref()
            .is_some_and(|current| same_mark_apart_from_offsets(current, mark))
        {
            result[index] = with_unknown_keys(mark, stored);
            replaced[index] = true;
        }
        anchor = anchor.max(Some(index));
    }

    for (start, end) in runs_of(keep.iter().map(|kept| !kept)).into_iter().rev() {
        remove(&array, txn, start, end);
    }
    for (start, end) in runs_of(replaced.iter().copied()) {
        remove(&array, txn, start, end);
        insert(&array, txn, start, result[start..end].to_vec());
    }
    for (after, group) in inserts.into_iter().rev() {
        insert(&array, txn, after.map_or(0, |index| index + 1), group);
    }
}

/// The `[start, end)` runs of `true`, in order.
fn runs_of(flags: impl Iterator<Item = bool>) -> Vec<(usize, usize)> {
    let mut runs: Vec<(usize, usize)> = Vec::new();
    for (index, flag) in flags.enumerate() {
        if !flag {
            continue;
        }
        match runs.last_mut() {
            Some((_, end)) if *end == index => *end = index + 1,
            _ => runs.push((index, index + 1)),
        }
    }
    runs
}

/// Whether the stored mark equals `mark` (as this build writes it) apart from
/// the offsets.
fn same_mark_apart_from_offsets(current: &CriticMarkupMark, mark: &Json) -> bool {
    let without_offsets = |value: Json| match value {
        Json::Object(mut fields) => {
            fields.remove("start");
            fields.remove("end");
            Some(fields)
        }
        _ => None,
    };
    let current = serde_json::to_value(current).ok().and_then(without_offsets);
    current.is_some() && current == without_offsets(mark.clone())
}

/// `mark` with the keys of `stored` that are not in `MARK_KEYS`.
fn with_unknown_keys(mark: &Json, stored: &Any) -> Any {
    let mut fields: HashMap<String, Any> = match json_to_any(mark) {
        Any::Map(known) => (*known).clone(),
        other => return other,
    };
    if let Any::Map(stored) = stored {
        for (key, value) in stored.iter() {
            if !MARK_KEYS.contains(&key.as_str()) {
                fields.insert(key.clone(), value.clone());
            }
        }
    }
    Any::from(fields)
}

fn normalize_definition(value: &Json) -> Option<LinkReferenceDefinition> {
    if !value.is_object() {
        return None;
    }
    let gap = value.get("gapBefore").and_then(Json::as_f64);
    Some(LinkReferenceDefinition {
        label: value.get("label")?.as_str()?.to_owned(),
        destination: value.get("destination")?.as_str()?.to_owned(),
        raw: value.get("raw")?.as_str()?.to_owned(),
        gap_before: gap
            .filter(|g| g.is_finite() && *g >= 0.0)
            .map(|g| g as usize),
    })
}

fn normalize_usage(value: &Json) -> Option<LinkReferenceUsage> {
    if !value.is_object() {
        return None;
    }
    let text = |key: &str| value.get(key)?.as_str().map(str::to_owned);
    Some(LinkReferenceUsage {
        label: text("label")?,
        destination: text("destination")?,
        text: text("text")?,
        raw: text("raw")?,
    })
}

/// `readLinkReferencesFromYDoc`.
pub fn read_link_references<T: ReadTxn>(
    txn: &T,
) -> (Vec<LinkReferenceDefinition>, Vec<LinkReferenceUsage>) {
    let definitions = read_array_json(txn, LINK_REFERENCE_DEFINITIONS_ARRAY)
        .iter()
        .filter_map(normalize_definition)
        .collect();
    let usages = read_array_json(txn, LINK_REFERENCE_USAGES_ARRAY)
        .iter()
        .filter_map(normalize_usage)
        .collect();
    (definitions, usages)
}

/// `writeLinkReferencesToYDoc`.
pub fn write_link_references(
    txn: &mut TransactionMut,
    definitions: &[LinkReferenceDefinition],
    usages: &[LinkReferenceUsage],
) {
    let as_json = |items: Vec<Result<Json, serde_json::Error>>| -> Vec<Json> {
        items.into_iter().flatten().collect()
    };
    replace_array(
        txn,
        LINK_REFERENCE_DEFINITIONS_ARRAY,
        &as_json(definitions.iter().map(serde_json::to_value).collect()),
    );
    replace_array(
        txn,
        LINK_REFERENCE_USAGES_ARRAY,
        &as_json(usages.iter().map(serde_json::to_value).collect()),
    );
}

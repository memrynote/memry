//! Bounded process-wide LRU cache for [`super::canonical::canonical_markdown`].
//!
//! Write-back creates a fresh `Converter` on every save pass while the note's
//! recorded `markdownSource.record.source` stays constant across keystrokes.
//! Caching `canonical_markdown` when the source has no wiki image embeds
//! (`![[`, the only input that reads `note_path` or `env.embeds`) avoids
//! re-parsing and re-serializing the unchanged source on every write-back.

use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::sync::{Mutex, OnceLock};

use super::roots::MarkdownSourceRecord;
use super::seed::SeedTarget;
use crate::markdown::schema::callout_types::CalloutTypes;

const MAX_ENTRIES: usize = 64;
const MAX_TOTAL_BYTES: usize = 4 * 1024 * 1024;
const MAX_ENTRY_BYTES: usize = 1024 * 1024;

#[derive(PartialEq, Eq)]
struct CacheKey {
    hash: u64,
    markdown: String,
    html_comments: bool,
    lossless_blocks: bool,
    literal_html: bool,
    target_note_body: bool,
    callout_names: Vec<String>,
}

struct Entry {
    key: CacheKey,
    value: String,
    bytes: usize,
}

#[derive(Default)]
struct Cache {
    /// Ordered oldest (front) to most recently used (back).
    entries: Vec<Entry>,
    total_bytes: usize,
}

static CACHE: OnceLock<Mutex<Cache>> = OnceLock::new();

fn cache() -> &'static Mutex<Cache> {
    CACHE.get_or_init(|| Mutex::new(Cache::default()))
}

fn hash_key(
    markdown: &str,
    record: &MarkdownSourceRecord,
    target: SeedTarget,
    callout_types: &CalloutTypes,
) -> u64 {
    let mut hasher = DefaultHasher::new();
    markdown.hash(&mut hasher);
    record.html_comments.hash(&mut hasher);
    record.lossless_blocks.hash(&mut hasher);
    record.literal_html.hash(&mut hasher);
    (target == SeedTarget::NoteBody).hash(&mut hasher);
    let defs = callout_types.definitions();
    defs.len().hash(&mut hasher);
    for def in defs {
        def.name.hash(&mut hasher);
    }
    hasher.finish()
}

fn matches_key(
    key: &CacheKey,
    hash: u64,
    markdown: &str,
    record: &MarkdownSourceRecord,
    target: SeedTarget,
    callout_types: &CalloutTypes,
) -> bool {
    if key.hash != hash
        || key.html_comments != record.html_comments
        || key.lossless_blocks != record.lossless_blocks
        || key.literal_html != record.literal_html
        || key.target_note_body != (target == SeedTarget::NoteBody)
        || key.markdown != markdown
    {
        return false;
    }
    let defs = callout_types.definitions();
    key.callout_names.len() == defs.len()
        && key
            .callout_names
            .iter()
            .zip(defs.iter())
            .all(|(cached, def)| cached == &def.name)
}

pub(super) fn get(
    markdown: &str,
    record: &MarkdownSourceRecord,
    target: SeedTarget,
    callout_types: &CalloutTypes,
) -> Option<String> {
    if markdown.len() > MAX_ENTRY_BYTES {
        return None;
    }
    let hash = hash_key(markdown, record, target, callout_types);
    let mut guard = cache().lock().unwrap_or_else(|e| e.into_inner());
    let pos = guard
        .entries
        .iter()
        .rposition(|e| matches_key(&e.key, hash, markdown, record, target, callout_types))?;
    let entry = guard.entries.remove(pos);
    let value = entry.value.clone();
    guard.entries.push(entry);
    Some(value)
}

pub(super) fn insert(
    markdown: &str,
    record: &MarkdownSourceRecord,
    target: SeedTarget,
    callout_types: &CalloutTypes,
    value: &str,
) {
    let bytes = markdown.len().saturating_add(value.len());
    if bytes > MAX_ENTRY_BYTES {
        return;
    }
    let hash = hash_key(markdown, record, target, callout_types);
    let mut guard = cache().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(pos) = guard
        .entries
        .iter()
        .rposition(|e| matches_key(&e.key, hash, markdown, record, target, callout_types))
    {
        let old = guard.entries.remove(pos);
        guard.total_bytes = guard.total_bytes.saturating_sub(old.bytes);
    }
    while guard.entries.len() >= MAX_ENTRIES
        || (guard.total_bytes.saturating_add(bytes) > MAX_TOTAL_BYTES && !guard.entries.is_empty())
    {
        let evicted = guard.entries.remove(0);
        guard.total_bytes = guard.total_bytes.saturating_sub(evicted.bytes);
    }
    let callout_names = callout_types
        .definitions()
        .iter()
        .map(|d| d.name.clone())
        .collect();
    guard.entries.push(Entry {
        key: CacheKey {
            hash,
            markdown: markdown.to_owned(),
            html_comments: record.html_comments,
            lossless_blocks: record.lossless_blocks,
            literal_html: record.literal_html,
            target_note_body: target == SeedTarget::NoteBody,
            callout_names,
        },
        value: value.to_owned(),
        bytes,
    });
    guard.total_bytes += bytes;
}

/// Drops all cached `canonical_markdown` entries (for cold-path benchmarks and tests).
pub fn clear() {
    let mut guard = cache().lock().unwrap_or_else(|e| e.into_inner());
    guard.entries.clear();
    guard.total_bytes = 0;
}

//! Bounded process-wide LRU cache for [`super::canonical::canonical_markdown`].
//!
//! Write-back creates a fresh `Converter` on every save pass while the note's
//! recorded `markdownSource.record.source` stays constant across keystrokes.
//! Caching `canonical_markdown` when the source cannot contain or uncover wiki
//! image embeds (`![[`, the only input that reads `note_path` or `env.embeds`)
//! avoids re-parsing and re-serializing the unchanged source on every write-back.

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

impl Cache {
    fn get(
        &mut self,
        markdown: &str,
        record: &MarkdownSourceRecord,
        target: SeedTarget,
        callout_types: &CalloutTypes,
    ) -> Option<String> {
        if markdown.len() > MAX_ENTRY_BYTES {
            return None;
        }
        let hash = hash_key(markdown, record, target, callout_types);
        let pos = self
            .entries
            .iter()
            .rposition(|e| matches_key(&e.key, hash, markdown, record, target, callout_types))?;
        let entry = self.entries.remove(pos);
        let value = entry.value.clone();
        self.entries.push(entry);
        Some(value)
    }

    fn insert(
        &mut self,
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
        if let Some(pos) = self
            .entries
            .iter()
            .rposition(|e| matches_key(&e.key, hash, markdown, record, target, callout_types))
        {
            let old = self.entries.remove(pos);
            self.total_bytes = self.total_bytes.saturating_sub(old.bytes);
        }
        while self.entries.len() >= MAX_ENTRIES
            || (self.total_bytes.saturating_add(bytes) > MAX_TOTAL_BYTES
                && !self.entries.is_empty())
        {
            let evicted = self.entries.remove(0);
            self.total_bytes = self.total_bytes.saturating_sub(evicted.bytes);
        }
        let callout_names = callout_types
            .definitions()
            .iter()
            .map(|d| d.name.clone())
            .collect();
        self.entries.push(Entry {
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
        self.total_bytes += bytes;
    }
}

pub(super) fn get(
    markdown: &str,
    record: &MarkdownSourceRecord,
    target: SeedTarget,
    callout_types: &CalloutTypes,
) -> Option<String> {
    let mut guard = cache().lock().unwrap_or_else(|e| e.into_inner());
    guard.get(markdown, record, target, callout_types)
}

pub(super) fn insert(
    markdown: &str,
    record: &MarkdownSourceRecord,
    target: SeedTarget,
    callout_types: &CalloutTypes,
    value: &str,
) {
    let mut guard = cache().lock().unwrap_or_else(|e| e.into_inner());
    guard.insert(markdown, record, target, callout_types, value);
}

/// Drops all cached `canonical_markdown` entries (for cold-path benchmarks and tests).
pub fn clear() {
    let mut guard = cache().lock().unwrap_or_else(|e| e.into_inner());
    guard.entries.clear();
    guard.total_bytes = 0;
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::markdown::bn::block_to_node::UuidIds;
    use crate::markdown::convert::canonical::canonical_markdown;
    use crate::markdown::convert::{EmbedResolver, Env};
    use crate::markdown::schema::callout_types::CalloutTypeDefinition;

    fn record(
        html_comments: bool,
        lossless_blocks: bool,
        literal_html: bool,
    ) -> MarkdownSourceRecord {
        MarkdownSourceRecord {
            source: String::new(),
            html_comments,
            lossless_blocks,
            literal_html,
        }
    }

    struct FixedEmbed {
        url: &'static str,
    }

    impl EmbedResolver for FixedEmbed {
        fn resolve(&self, _target: &str, note_path: Option<&str>) -> Option<String> {
            Some(match note_path {
                Some(path) => format!("{}/{path}", self.url),
                None => self.url.to_owned(),
            })
        }
    }

    #[test]
    fn lru_eviction_promotes_hits_and_enforces_max_entries() {
        let mut c = Cache::default();
        let rec = record(true, true, true);
        let callouts = CalloutTypes::default();
        for i in 0..MAX_ENTRIES {
            c.insert(
                &format!("md-{i}"),
                &rec,
                SeedTarget::Fragment,
                &callouts,
                &format!("val-{i}"),
            );
        }
        assert_eq!(c.entries.len(), MAX_ENTRIES);
        // Touch md-0 so it becomes MRU; md-1 is now LRU and must be evicted first.
        assert_eq!(
            c.get("md-0", &rec, SeedTarget::Fragment, &callouts)
                .as_deref(),
            Some("val-0")
        );
        c.insert("md-new", &rec, SeedTarget::Fragment, &callouts, "val-new");
        assert_eq!(c.entries.len(), MAX_ENTRIES);
        assert!(
            c.get("md-0", &rec, SeedTarget::Fragment, &callouts)
                .is_some()
        );
        assert!(
            c.get("md-1", &rec, SeedTarget::Fragment, &callouts)
                .is_none()
        );
        assert_eq!(
            c.get("md-new", &rec, SeedTarget::Fragment, &callouts)
                .as_deref(),
            Some("val-new")
        );
        // Inserting further entries keeps entries capped at MAX_ENTRIES.
        for i in 0..20 {
            c.insert(
                &format!("extra-{i}"),
                &rec,
                SeedTarget::Fragment,
                &callouts,
                "v",
            );
        }
        assert_eq!(c.entries.len(), MAX_ENTRIES);
        let expected_bytes: usize = c.entries.iter().map(|e| e.bytes).sum();
        assert_eq!(c.total_bytes, expected_bytes);
    }

    #[test]
    fn enforces_max_total_bytes_and_max_entry_bytes() {
        let mut c = Cache::default();
        let rec = record(true, true, true);
        let callouts = CalloutTypes::default();

        // Single entry above MAX_ENTRY_BYTES is rejected.
        let huge_md = "a".repeat(MAX_ENTRY_BYTES / 2 + 1);
        let huge_val = "b".repeat(MAX_ENTRY_BYTES / 2 + 1);
        c.insert(&huge_md, &rec, SeedTarget::Fragment, &callouts, &huge_val);
        assert!(c.entries.is_empty());
        assert_eq!(c.total_bytes, 0);
        assert!(
            c.get(
                &"x".repeat(MAX_ENTRY_BYTES + 1),
                &rec,
                SeedTarget::Fragment,
                &callouts
            )
            .is_none()
        );

        // Multiple 600 KiB entries evict oldest to stay within MAX_TOTAL_BYTES (4 MiB).
        let chunk = "k".repeat(300 * 1024);
        let val = "v".repeat(300 * 1024);
        for i in 0..10 {
            let md = format!("{i:02}{chunk}");
            c.insert(&md, &rec, SeedTarget::Fragment, &callouts, &val);
            assert!(c.total_bytes <= MAX_TOTAL_BYTES);
        }
        assert!(c.entries.len() <= MAX_TOTAL_BYTES / (600 * 1024));
        assert!(
            c.get(&format!("00{chunk}"), &rec, SeedTarget::Fragment, &callouts)
                .is_none()
        );
        assert!(
            c.get(&format!("09{chunk}"), &rec, SeedTarget::Fragment, &callouts)
                .is_some()
        );
    }

    #[test]
    fn isolates_record_flags_target_and_callout_types() {
        let mut c = Cache::default();
        let callouts_default = CalloutTypes::default();
        let callouts_custom = CalloutTypes::new([CalloutTypeDefinition {
            name: "decision".into(),
            label: "Decision".into(),
            color: "#112233".into(),
            icon: "check".into(),
        }]);
        let r_all = record(true, true, true);
        let r_no_comments = record(false, true, true);
        let r_no_lossless = record(true, false, true);
        let r_no_literal = record(true, true, false);

        c.insert(
            "same",
            &r_all,
            SeedTarget::Fragment,
            &callouts_default,
            "v-all",
        );
        c.insert(
            "same",
            &r_no_comments,
            SeedTarget::Fragment,
            &callouts_default,
            "v-no-comments",
        );
        c.insert(
            "same",
            &r_no_lossless,
            SeedTarget::Fragment,
            &callouts_default,
            "v-no-lossless",
        );
        c.insert(
            "same",
            &r_no_literal,
            SeedTarget::Fragment,
            &callouts_default,
            "v-no-literal",
        );
        c.insert(
            "same",
            &r_all,
            SeedTarget::NoteBody,
            &callouts_default,
            "v-note-body",
        );
        c.insert(
            "same",
            &r_all,
            SeedTarget::Fragment,
            &callouts_custom,
            "v-custom-callout",
        );

        assert_eq!(
            c.get("same", &r_all, SeedTarget::Fragment, &callouts_default)
                .as_deref(),
            Some("v-all")
        );
        assert_eq!(
            c.get(
                "same",
                &r_no_comments,
                SeedTarget::Fragment,
                &callouts_default
            )
            .as_deref(),
            Some("v-no-comments")
        );
        assert_eq!(
            c.get(
                "same",
                &r_no_lossless,
                SeedTarget::Fragment,
                &callouts_default
            )
            .as_deref(),
            Some("v-no-lossless")
        );
        assert_eq!(
            c.get(
                "same",
                &r_no_literal,
                SeedTarget::Fragment,
                &callouts_default
            )
            .as_deref(),
            Some("v-no-literal")
        );
        assert_eq!(
            c.get("same", &r_all, SeedTarget::NoteBody, &callouts_default)
                .as_deref(),
            Some("v-note-body")
        );
        assert_eq!(
            c.get("same", &r_all, SeedTarget::Fragment, &callouts_custom)
                .as_deref(),
            Some("v-custom-callout")
        );
    }

    #[test]
    fn canonical_markdown_bypasses_cache_for_direct_and_uncovered_embeds() {
        let callouts = CalloutTypes::default();
        let rec = record(true, true, true);
        let resolver_a = FixedEmbed {
            url: "https://vault-a.example/img",
        };
        let resolver_b = FixedEmbed {
            url: "https://vault-b.example/img",
        };
        let env_a = Env {
            callout_types: &callouts,
            embeds: &resolver_a,
            ids: &UuidIds,
            project_table_order: false,
        };
        let env_b = Env {
            callout_types: &callouts,
            embeds: &resolver_b,
            ids: &UuidIds,
            project_table_order: false,
        };

        for source in [
            "![[direct-embed-bypass-test.png]]",
            "!{>>c<<}[[critic-cmt-embed-bypass-test.png]]",
            "![{>>c<<}[critic-split-embed-bypass-test.png]]",
            "!{++[[critic-add-embed-bypass-test.png]]++}",
            "!{--[[critic-del-embed-bypass-test.png]]--}",
            "!{~~old~>~~}[[critic-sub-embed-bypass-test.png]]",
            "!{==[[critic-hi-embed-bypass-test.png]]==}{>>note<<}",
            "!<!-- ghost -->[[writing-marker-embed-bypass-test.png]]",
        ] {
            let out_a = canonical_markdown(
                &env_a,
                source,
                Some("folder-a/note.md"),
                &rec,
                SeedTarget::Fragment,
            )
            .expect("canonical a");
            let out_b = canonical_markdown(
                &env_b,
                source,
                Some("folder-b/note.md"),
                &rec,
                SeedTarget::Fragment,
            )
            .expect("canonical b");
            assert!(
                out_a.contains("https://vault-a.example/img/folder-a/note.md"),
                "expected vault-a URL for {source:?}, got {out_a:?}"
            );
            assert!(
                out_b.contains("https://vault-b.example/img/folder-b/note.md"),
                "expected vault-b URL for {source:?}, got {out_b:?}"
            );
            assert_ne!(
                out_a, out_b,
                "cache poisoned across resolvers for {source:?}"
            );
        }
    }
}

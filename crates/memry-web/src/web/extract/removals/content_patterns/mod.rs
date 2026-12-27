//! Port of `dist/removals/content-patterns.js`: removal of non-content blocks recognised by
//! their text and position (bylines, read times, related posts, newsletter prompts, ...).
//!
//! `patterns_a` holds the passes over the top of the content and its short metadata elements,
//! `patterns_b` the passes over its end. Every pass reads `contentText`, the text of the
//! content element taken once after the audio-widget pass, and keeps reading that snapshot
//! while the passes remove nodes, as the JS does.

mod helpers;
mod patterns_a;
mod patterns_b;
mod patterns_c;
mod regexes;

use std::cell::RefCell;
use std::collections::HashMap;

use url::Url;

use crate::web::extract::defuddle::boundary::{find_content_start, is_above_content_start};
use crate::web::extract::dom::{Document, NodeId};
use crate::web::extract::error::ExtractError;
use crate::web::extract::utils::js::{Utf16Text, utf16_len};
use crate::web::extract::utils::text::{count_words, normalize_text};

pub use patterns_a::remove_eyebrow_label;

const INDEX_CACHE_LIMIT: usize = 4096;

/// What the passes share.
pub(super) struct Page {
    pub main: NodeId,
    pub url: String,
    /// `new URL(url)`, `None` when it throws.
    pub parsed_url: Option<Url>,
    pub content_start: Option<NodeId>,
    /// `mainContent.textContent` after the audio pass.
    pub content_text: Utf16Text,
    /// `countWords(contentText)`.
    pub content_words: usize,
    /// Memoized exact `contentText.indexOf(needle)` results so repeated snippets never rescan.
    index_cache: RefCell<HashMap<Box<[u16]>, i64>>,
}

impl Page {
    /// `isPreContent(el)`.
    pub(super) fn is_pre_content(&self, doc: &Document, el: NodeId) -> bool {
        is_above_content_start(doc, el, self.content_start)
    }

    fn cache_get(&self, needle: &[u16]) -> Option<i64> {
        let cache = self.index_cache.borrow();
        if cache.is_empty() {
            return None;
        }
        cache.get(needle).copied()
    }

    fn cache_insert(&self, needle: &[u16], pos: i64) {
        let mut cache = self.index_cache.borrow_mut();
        if cache.len() < INDEX_CACHE_LIMIT {
            cache.insert(needle.into(), pos);
        }
    }

    fn with_utf16<R>(&self, text: &str, f: impl FnOnce(&[u16]) -> R) -> R {
        if text.len() <= 128 {
            let mut buf = [0u16; 128];
            let mut len = 0usize;
            for unit in text.encode_utf16() {
                buf[len] = unit;
                len += 1;
            }
            f(&buf[..len])
        } else {
            let units: Vec<u16> = text.encode_utf16().collect();
            f(&units)
        }
    }

    /// `contentText.indexOf(text)`.
    pub(super) fn index_of(&self, text: &str) -> i64 {
        self.with_utf16(text, |needle| {
            if let Some(pos) = self.cache_get(needle) {
                return pos;
            }
            let pos = self.content_text.index_of(needle);
            self.cache_insert(needle, pos);
            pos
        })
    }

    /// `contentText.length - (pos + text.length)`.
    pub(super) fn distance_from_end(&self, pos: i64, text: &str) -> i64 {
        self.content_text.unit_len() - (pos + utf16_len(text) as i64)
    }

    /// Exact equivalent of:
    /// `let pos = content_text.index_of(needle); pos >= 0 && distance_from_end(pos, text) <= max_distance`
    /// without scanning the prefix when `needle` does not appear in the tail window.
    fn is_within_distance_from_end(
        &self,
        needle: &[u16],
        text_u16_len: usize,
        max_distance: usize,
    ) -> bool {
        let total = self.content_text.unit_len() as usize;
        if needle.is_empty() {
            return total <= text_u16_len.saturating_add(max_distance);
        }
        let min_pos = total.saturating_sub(text_u16_len.saturating_add(max_distance));
        if let Some(cached) = self.cache_get(needle) {
            return cached >= 0 && (cached as usize) >= min_pos;
        }
        let Some(tail_pos) = self.content_text.index_of_in(needle, min_pos, total) else {
            return false;
        };
        let first_pos = if min_pos == 0 {
            tail_pos
        } else {
            self.content_text
                .index_of_in(needle, 0, min_pos)
                .unwrap_or(tail_pos)
        };
        self.cache_insert(needle, first_pos as i64);
        first_pos >= min_pos
    }

    /// Exact equivalent of `pos = index_of_prefix(text); pos >= 0 && distance_from_end(pos, text) <= max_distance`.
    pub(super) fn is_prefix_within_distance_from_end(
        &self,
        text: &str,
        max_distance: usize,
    ) -> bool {
        let mut buf = [0u16; 60];
        let mut needle_len = 0usize;
        let mut text_len = 0usize;
        for unit in text.encode_utf16() {
            if needle_len < 60 {
                buf[needle_len] = unit;
                needle_len += 1;
            }
            text_len += 1;
        }
        self.is_within_distance_from_end(&buf[..needle_len], text_len, max_distance)
    }

    /// Exact equivalent of `pos = index_of(text); pos >= 0 && distance_from_end(pos, text) <= max_distance`.
    pub(super) fn is_text_within_distance_from_end(&self, text: &str, max_distance: usize) -> bool {
        self.with_utf16(text, |needle| {
            self.is_within_distance_from_end(needle, needle.len(), max_distance)
        })
    }

    /// Exact equivalent of `distance_from_end(index_of(text), text) <= max_distance` (without a
    /// `pos < 0` check, so `pos == -1` also passes when `total + 1 - text_len <= max_distance`).
    pub(super) fn has_distance_from_end_at_most(&self, text: &str, max_distance: usize) -> bool {
        self.with_utf16(text, |needle| {
            let total = self.content_text.unit_len();
            if total + 1 - (needle.len() as i64) <= max_distance as i64 {
                return true;
            }
            self.is_within_distance_from_end(needle, needle.len(), max_distance)
        })
    }

    /// Exact equivalent of `pos = index_of_prefix(text); pos >= 0 && (pos as f64) <= unit_len as f64 * ratio`.
    pub(super) fn is_prefix_within_ratio_from_start(&self, text: &str, ratio: f64) -> bool {
        let mut buf = [0u16; 60];
        let mut needle_len = 0usize;
        for unit in text.encode_utf16().take(60) {
            buf[needle_len] = unit;
            needle_len += 1;
        }
        let needle = &buf[..needle_len];
        let total = self.content_text.unit_len() as usize;
        let limit = total as f64 * ratio;
        if needle.is_empty() {
            return 0.0 <= limit;
        }
        if limit < 0.0 {
            return false;
        }
        let mut max_pos = (limit.floor() as usize).min(total);
        while max_pos < total && ((max_pos + 1) as f64) <= limit {
            max_pos += 1;
        }
        while max_pos > 0 && (max_pos as f64) > limit {
            max_pos -= 1;
        }
        self.content_text
            .index_of_in(needle, 0, max_pos.saturating_add(1))
            .is_some()
    }
}

/// `removeByContentPattern(mainContent, debug, url, title, description)`.
pub fn remove_by_content_pattern(
    doc: &mut Document,
    main: NodeId,
    url: &str,
    title: &str,
    description: &str,
) -> Result<(), ExtractError> {
    // The structural anchor for "where the prose body starts".
    let content_start = find_content_start(doc, main, title)?;
    let normalized_title = normalize_text(title);
    let normalized_desc = normalize_text(description);

    let mut page = Page {
        main,
        url: url.to_string(),
        parsed_url: Url::parse(url).ok(),
        content_start,
        content_text: Utf16Text::new(""),
        content_words: 0,
        index_cache: RefCell::new(HashMap::new()),
    };

    patterns_a::remove_top_widgets(doc, &page)?;
    let content = helpers::text(doc, main);
    page.content_words = count_words(&content);
    page.content_text = Utf16Text::new(&content);
    patterns_a::remove_table_of_contents(doc, &page)?;
    patterns_a::remove_metadata_elements(doc, &page, &normalized_title, &normalized_desc)?;
    patterns_a::remove_boundary_time_elements(doc, &page)?;
    patterns_a::remove_metadata_lists(doc, &page)?;

    patterns_b::remove_section_breadcrumbs(doc, &page)?;
    patterns_b::remove_trailing_external_lists(doc, &page)?;
    patterns_b::remove_trailing_related_posts(doc, &page)?;
    patterns_b::remove_trailing_thin_sections(doc, &page)?;
    patterns_b::remove_boilerplate(doc, &page)?;
    patterns_b::remove_related_sections(doc, &page)?;
    patterns_b::remove_related_intros(doc, &page)?;
    patterns_b::remove_related_cards(doc, &page)?;
    patterns_c::remove_newsletters(doc, &page)?;
    patterns_c::remove_author_blocks(doc, &page)?;
    patterns_c::remove_engagement_and_tags(doc, &page)?;
    Ok(())
}

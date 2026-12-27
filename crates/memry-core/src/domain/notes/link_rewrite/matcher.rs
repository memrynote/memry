//! Linear-time case-insensitive multi-needle prefilter over raw Yjs blobs.

use std::collections::{HashSet, VecDeque};

/// UTF-8 encodings of the only two non-ASCII Unicode code points whose
/// `char::to_lowercase()` emits an ASCII character (`U+212A` -> `'k'`,
/// `U+0130` -> `"i\u{0307}"`).
const KELVIN_UTF8: &[u8] = &[0xE2, 0x84, 0xAA];
const TURKISH_CAP_I_UTF8: &[u8] = &[0xC4, 0xB0];

/// Linear-time case-insensitive multi-needle prefilter over raw Yjs blobs.
pub(super) struct BlobMatcher {
    needles: Vec<String>,
    ascii_only: bool,
    ascii_prefix: Option<Vec<u8>>,
    ascii_ac: Option<AsciiAhoCorasick>,
    ascii_needs_kelvin_guard: bool,
    ascii_needs_turkish_i_guard: bool,
    utf8_prefix: Option<String>,
}

impl BlobMatcher {
    pub(super) fn new(raw_needles: &[String]) -> Self {
        // Deduplicate needles; for the common small set (<= 4, e.g. single-note
        // rename where title is a substring of folder/title), prune superstrings.
        let mut seen = HashSet::with_capacity(raw_needles.len());
        let mut needles: Vec<String> = raw_needles
            .iter()
            .filter(|n| !n.is_empty() && seen.insert(n.as_str()))
            .cloned()
            .collect();
        if needles.len() <= 4 {
            let snapshot = needles.clone();
            needles.retain(|candidate| {
                !snapshot.iter().any(|other| {
                    other.len() < candidate.len() && candidate.contains(other.as_str())
                })
            });
        }

        let ascii_only = needles.iter().all(|n| n.is_ascii());
        if ascii_only {
            let prefix = common_byte_prefix(&needles);
            let ascii_prefix = (prefix.len() >= 2).then_some(prefix);
            let ascii_ac = (needles.len() > 1).then(|| AsciiAhoCorasick::build(&needles));
            let ascii_needs_kelvin_guard = needles.iter().any(|n| n.as_bytes().contains(&b'k'));
            let ascii_needs_turkish_i_guard = needles.iter().any(|n| n.as_bytes().contains(&b'i'));
            Self {
                needles,
                ascii_only: true,
                ascii_prefix,
                ascii_ac,
                ascii_needs_kelvin_guard,
                ascii_needs_turkish_i_guard,
                utf8_prefix: None,
            }
        } else {
            let utf8_prefix = common_utf8_prefix(&needles);
            let ascii_lead: Vec<u8> = utf8_prefix
                .as_bytes()
                .iter()
                .copied()
                .take_while(u8::is_ascii)
                .collect();
            let ascii_prefix = (ascii_lead.len() >= 2).then_some(ascii_lead);
            let ascii_needs_kelvin_guard = ascii_prefix.as_ref().is_some_and(|p| p.contains(&b'k'));
            let ascii_needs_turkish_i_guard =
                ascii_prefix.as_ref().is_some_and(|p| p.contains(&b'i'));
            let utf8_prefix = (!utf8_prefix.is_empty()).then_some(utf8_prefix);
            Self {
                needles,
                ascii_only: false,
                ascii_prefix,
                ascii_ac: None,
                ascii_needs_kelvin_guard,
                ascii_needs_turkish_i_guard,
                utf8_prefix,
            }
        }
    }

    pub(super) fn matches(&self, blob: &[u8]) -> bool {
        if self.needles.is_empty() {
            return false;
        }
        if self.ascii_only {
            let hit = if let Some(prefix) = &self.ascii_prefix {
                if !contains_ascii_ci(blob, prefix) {
                    false
                } else if let Some(ac) = &self.ascii_ac {
                    ac.matches(blob)
                } else {
                    self.needles
                        .iter()
                        .all(|n| n.as_bytes() == prefix.as_slice())
                        || self
                            .needles
                            .iter()
                            .any(|n| contains_ascii_ci(blob, n.as_bytes()))
                }
            } else if let Some(ac) = &self.ascii_ac {
                ac.matches(blob)
            } else {
                contains_ascii_ci(blob, self.needles[0].as_bytes())
            };
            if hit {
                return true;
            }
            if (self.ascii_needs_kelvin_guard && contains_bytes(blob, KELVIN_UTF8))
                || (self.ascii_needs_turkish_i_guard && contains_bytes(blob, TURKISH_CAP_I_UTF8))
            {
                let text = String::from_utf8_lossy(blob).to_lowercase();
                return self.needles.iter().any(|n| text.contains(n.as_str()));
            }
            return false;
        }

        if let Some(prefix) = &self.ascii_prefix
            && !contains_ascii_ci(blob, prefix)
            && !(self.ascii_needs_kelvin_guard && contains_bytes(blob, KELVIN_UTF8))
            && !(self.ascii_needs_turkish_i_guard && contains_bytes(blob, TURKISH_CAP_I_UTF8))
        {
            return false;
        }
        let text = String::from_utf8_lossy(blob).to_lowercase();
        if let Some(prefix) = &self.utf8_prefix
            && !text.contains(prefix.as_str())
        {
            return false;
        }
        self.needles.iter().any(|n| text.contains(n.as_str()))
    }
}

fn common_byte_prefix(needles: &[String]) -> Vec<u8> {
    let Some(first) = needles.first() else {
        return Vec::new();
    };
    let mut prefix = first.as_bytes();
    for needle in &needles[1..] {
        let bytes = needle.as_bytes();
        let shared = prefix
            .iter()
            .zip(bytes.iter())
            .take_while(|(a, b)| a == b)
            .count();
        prefix = &prefix[..shared];
        if prefix.is_empty() {
            break;
        }
    }
    prefix.to_vec()
}

fn common_utf8_prefix(needles: &[String]) -> String {
    let Some(first) = needles.first() else {
        return String::new();
    };
    let mut len = first.len();
    for needle in &needles[1..] {
        let mut shared = 0;
        for (a, b) in first[..len].chars().zip(needle.chars()) {
            if a != b {
                break;
            }
            shared += a.len_utf8();
        }
        len = shared;
        if len == 0 {
            break;
        }
    }
    first[..len].to_owned()
}

/// Exact byte-slice search (`needle` is non-empty).
#[inline]
pub(super) fn contains_bytes(haystack: &[u8], needle: &[u8]) -> bool {
    let n = needle.len();
    if n == 0 || haystack.len() < n {
        return n == 0;
    }
    let first = needle[0];
    let last = needle[n - 1];
    let limit = haystack.len() - n;
    let mut i = 0;
    while i <= limit {
        if haystack[i] == first && haystack[i + n - 1] == last && haystack[i..i + n] == *needle {
            return true;
        }
        i += 1;
    }
    false
}

/// Case-insensitive ASCII substring search (`needle` is already ASCII lowercase).
#[inline]
fn contains_ascii_ci(haystack: &[u8], needle: &[u8]) -> bool {
    let n = needle.len();
    if n == 0 || haystack.len() < n {
        return n == 0;
    }
    let first = needle[0];
    let last = needle[n - 1];
    let limit = haystack.len() - n;
    let mut i = 0;
    while i <= limit {
        if haystack[i].to_ascii_lowercase() == first
            && haystack[i + n - 1].to_ascii_lowercase() == last
            && haystack[i..i + n]
                .iter()
                .zip(needle.iter())
                .all(|(h, &p)| h.to_ascii_lowercase() == p)
        {
            return true;
        }
        i += 1;
    }
    false
}

struct AcNode {
    children: Vec<(u8, u32)>,
    fail: u32,
    matched: bool,
}

/// Compact root-accelerated ASCII case-folding Aho-Corasick automaton.
struct AsciiAhoCorasick {
    root_next: [u32; 128],
    nodes: Vec<AcNode>,
}

impl AsciiAhoCorasick {
    fn build(needles: &[String]) -> Self {
        let mut nodes = vec![AcNode {
            children: Vec::new(),
            fail: 0,
            matched: false,
        }];
        for needle in needles {
            let mut cur = 0usize;
            for &raw in needle.as_bytes() {
                let b = raw.to_ascii_lowercase();
                if let Some(&(_, next)) = nodes[cur].children.iter().find(|&&(ch, _)| ch == b) {
                    cur = next as usize;
                } else {
                    let next = nodes.len() as u32;
                    nodes[cur].children.push((b, next));
                    nodes.push(AcNode {
                        children: Vec::new(),
                        fail: 0,
                        matched: false,
                    });
                    cur = next as usize;
                }
            }
            nodes[cur].matched = true;
        }

        let mut root_next = [0u32; 128];
        let mut queue = VecDeque::new();
        for &(ch, child) in &nodes[0].children {
            if (ch as usize) < 128 {
                root_next[ch as usize] = child;
            }
            queue.push_back(child);
        }

        while let Some(u) = queue.pop_front() {
            let edges: Vec<(u8, u32)> = nodes[u as usize].children.clone();
            let u_fail = nodes[u as usize].fail;
            for (ch, v) in edges {
                let mut f = u_fail;
                let fail_v = loop {
                    if f == 0 {
                        break if (ch as usize) < 128 {
                            root_next[ch as usize]
                        } else {
                            0
                        };
                    }
                    if let Some(&(_, next)) =
                        nodes[f as usize].children.iter().find(|&&(c, _)| c == ch)
                    {
                        break next;
                    }
                    f = nodes[f as usize].fail;
                };
                nodes[v as usize].fail = fail_v;
                if nodes[fail_v as usize].matched {
                    nodes[v as usize].matched = true;
                }
                queue.push_back(v);
            }
        }

        Self { root_next, nodes }
    }

    fn matches(&self, blob: &[u8]) -> bool {
        let mut state = 0u32;
        for &raw in blob {
            if raw >= 128 {
                state = 0;
                continue;
            }
            let b = raw.to_ascii_lowercase();
            state = if state == 0 {
                self.root_next[b as usize]
            } else {
                let mut cur = state;
                loop {
                    if let Some(&(_, next)) = self.nodes[cur as usize]
                        .children
                        .iter()
                        .find(|&&(c, _)| c == b)
                    {
                        break next;
                    }
                    if cur == 0 {
                        break self.root_next[b as usize];
                    }
                    cur = self.nodes[cur as usize].fail;
                }
            };
            if self.nodes[state as usize].matched {
                return true;
            }
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn brute_matches(blob: &[u8], needles: &[String]) -> bool {
        let text = String::from_utf8_lossy(blob).to_lowercase();
        needles.iter().any(|n| text.contains(n.as_str()))
    }

    #[test]
    fn blob_matcher_agrees_with_lowercase_scan_across_ascii_unicode_and_binary() {
        let needle_sets: Vec<Vec<String>> = vec![
            vec!["plan".into()],
            vec!["plan".into(), "work/plan".into()],
            vec![
                "folder-0/note 0".into(),
                "folder-0/note 1".into(),
                "folder-0/note 2".into(),
            ],
            vec!["alpha".into(), "beta".into(), "gamma".into()],
            vec!["café".into(), "work/café".into()],
            vec!["k".into()],
            vec!["i".into()],
        ];
        let blobs: Vec<Vec<u8>> = vec![
            b"\x01\x08wikiLink\x04PLAN\xff\xfe".to_vec(),
            b"\x01\x08wikiLink\x09Work/Plan\x80".to_vec(),
            b"\x01\x08wikiLink\x0fFOLDER-0/NOTE 2\x00".to_vec(),
            b"\x01\x08wikiLink\x0fFOLDER-0/NOTE 9\x00".to_vec(),
            b"\x01\x08wikiLink\x04BETA".to_vec(),
            "prefix \u{00C9} Work/CAFÉ suffix".as_bytes().to_vec(),
            "kelvin \u{212A} sign".as_bytes().to_vec(),
            "turkish \u{0130} letter".as_bytes().to_vec(),
            b"nothing matching here at all".to_vec(),
        ];
        for needles in &needle_sets {
            let matcher = BlobMatcher::new(needles);
            for blob in &blobs {
                let fast = matcher.matches(blob);
                let ref_match = brute_matches(blob, needles);
                if ref_match {
                    assert!(fast, "false negative for needles={needles:?} blob={blob:?}");
                }
            }
        }
        // Single-needle ASCII with no Kelvin/Turkish-I produces no false positives either.
        let m = BlobMatcher::new(&["folder-0/note 0".into(), "folder-0/note 1".into()]);
        assert!(!m.matches(b"FOLDER-0/NOTE 9"));
        assert!(m.matches(b"FOLDER-0/NOTE 1"));
    }
}

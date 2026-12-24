//! Port of `normalizeLinkMentions` in
//! `packages/editor-schema/src/inline/link-mention-normalize.ts`, through the
//! traversal every inline token kind shares ([`super::inline_token_promote`]).
//! The seed turns
//! each `((mention:…))` token into a `linkMention` node, once, in the doc every
//! device receives. Left as text, each device's editor promoted it on open, and
//! two devices doing that before they synced merged into two chips per mention
//! (#3871).
//!
//! Every token `parseLinkMentionToken` accepts is promoted, a legacy one with
//! `_ * ! ~ '` raw included (#4478). The node re-encodes it, so the source
//! record keeps the file's bytes until the token's own paragraph is edited.
//! A token in a run with any active style stays text (#4652).

use std::sync::LazyLock;

use regex::Regex;
use serde_json::{Value as Json, json};

use crate::markdown::frontmatter::js::is_js_whitespace;
use crate::markdown::schema::inline_token_promote::{Promoter, promote_inline_tokens};
use crate::markdown::shared::critic_markup::uri::decode_uri_component;

/// `MENTION_TOKEN_REGEX`.
static MENTION_TOKEN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\(\(mention:([^()\n\r]+)\)\)").expect("static pattern"));

static URL_AUTHORITY: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[A-Za-z][A-Za-z0-9+.-]*://([^/?#]*)").expect("static pattern"));
static IP_LITERAL: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\[[0-9A-Fa-f:.]+\]$").expect("static pattern"));
/// Printable ASCII but `%<>[\]^|`, and every code point from U+0080.
static REG_NAME: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[!-$&-;=?-Z_-{}~\x{80}-\x{10FFFF}]+$").expect("static pattern"));

/// `linkMentionHost`: the host of `scheme://authority`, ASCII-lowercased, with
/// no IDNA, so this and Electron answer alike whatever ada Node ships (#4685).
fn link_mention_host(url: &str) -> Option<String> {
    let authority = URL_AUTHORITY.captures(url)?.get(1)?.as_str();
    let host_port = authority
        .rfind('@')
        .map_or(authority, |at| &authority[at + 1..]);
    let ip_end = if host_port.starts_with('[') {
        host_port.find(']').map_or(0, |end| end + 1)
    } else {
        0
    };
    let (host, port) = match host_port[ip_end..].find(':') {
        Some(colon) => (
            &host_port[..ip_end + colon],
            &host_port[ip_end + colon + 1..],
        ),
        None => (host_port, ""),
    };
    let digits = port.trim_start_matches('0');
    let port_ok = port.bytes().all(|b| b.is_ascii_digit())
        && (digits.is_empty() || digits.parse::<u32>().is_ok_and(|p| p <= 65535));
    let host_ok = if host.starts_with('[') {
        IP_LITERAL.is_match(host)
    } else {
        REG_NAME.is_match(host)
    };
    (port_ok && host_ok).then(|| host.to_ascii_lowercase())
}

/// `extractDomain`: the host without its first `www.`, wherever it sits, or the
/// URL itself when it has no host.
fn extract_domain(url: &str) -> String {
    link_mention_host(url).map_or_else(|| url.to_owned(), |host| host.replacen("www.", "", 1))
}

/// `parseLinkMentionToken`. A payload without whitespace or a backslash is
/// decoded as it is. Otherwise both are stripped, a repair older builds' remark
/// escapes and stray spaces need, and what is left must be in the union of every
/// token alphabet and decode to a URL with a host.
fn parse_link_mention_token(encoded: &str) -> Option<String> {
    let strip = |c: char| is_js_whitespace(c) || c == '\\';
    if !encoded.contains(strip) {
        return decode_uri_component(encoded).filter(|url| !url.is_empty());
    }
    let repaired: String = encoded.chars().filter(|&c| !strip(c)).collect();
    let in_any_alphabet = |b: u8| b.is_ascii_alphanumeric() || b".%!'*~_-".contains(&b);
    if repaired.is_empty() || !repaired.bytes().all(in_any_alphabet) {
        return None;
    }
    let url = decode_uri_component(&repaired)?;
    link_mention_host(&url).map(|_| url)
}

/// Each `((mention:…))` in `text` whose payload parses, as its node.
fn link_mention_nodes(text: &str) -> Vec<(usize, usize, Json)> {
    MENTION_TOKEN
        .captures_iter(text)
        .filter_map(|caps| {
            let full = caps.get(0).expect("whole match");
            let url = parse_link_mention_token(&caps[1])?;
            let domain = extract_domain(&url);
            let node = json!({
                "type": "linkMention",
                "props": {"url": url, "domain": domain, "title": "", "favicon": "", "siteName": ""},
            });
            Some((full.start(), full.end(), node))
        })
        .collect()
}

/// `normalizeLinkMentions(blocks)`, in place.
pub fn normalize_link_mentions(blocks: &mut [Json]) {
    promote_inline_tokens(
        &Promoter::Mention {
            marker: "((mention:",
            nodes: link_mention_nodes,
        },
        blocks,
    );
}

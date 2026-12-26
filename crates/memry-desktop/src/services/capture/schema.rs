//! The `/capture` body, checked as `ArticleCaptureSchema` (`packages/contracts/src/capture-api.ts`,
//! zod 4.3) checks it: unknown keys dropped, an absent optional key allowed and `null` refused,
//! `url` trimmed and parsed as an absolute URL (the trimmed string is what zod outputs), and
//! string bounds counted in UTF-16 code units as zod's `.max()` counts `.length`.

use std::borrow::Cow;

use memry_core::domain::inbox::ingest::{
    InboxArticle, InboxArticleProperties, InboxExtractionStatus,
};
use serde_json::{Map, Value};
use tempfile::NamedTempFile;

use super::schema_de;

/// A capture that passed the schema.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArticleCapture {
    pub article: InboxArticle,
    pub screenshot_data_url: Option<String>,
    pub pdf_data_url: Option<String>,
    pub pdf_filename: Option<String>,
    pub tags: Option<Vec<String>>,
    pub force: bool,
    pub folder: Option<String>,
    pub vault_id: Option<String>,
}

/// Decoded attachment bytes from a data URL: inline when small, spilled to an auto-cleaned temp
/// file when large so multi-megabyte PDFs never occupy a second heap buffer.
pub(super) enum AttachmentBytes {
    Inline(Vec<u8>),
    TempFile { file: NamedTempFile, len: usize },
}

/// Result of decoding an optional `screenshotDataUrl` / `pdfDataUrl` string in place while
/// borrowing the raw request buffer.
pub(super) enum DecodedDataUrl {
    Ready {
        mime: String,
        payload: AttachmentBytes,
    },
    Invalid,
}

/// A validated capture produced by single-pass typed deserialization with data URLs decoded
/// directly from the request slice (no `serde_json::Value` DOM or cloned base64 string).
pub(super) struct ParsedCapture {
    pub(super) article: InboxArticle,
    pub(super) screenshot: Option<DecodedDataUrl>,
    pub(super) pdf: Option<DecodedDataUrl>,
    pub(super) pdf_filename: Option<String>,
    pub(super) tags: Option<Vec<String>>,
    pub(super) force: bool,
    pub(super) folder: Option<String>,
    pub(super) vault_id: Option<String>,
}

pub(super) const MODES: [&str; 4] = ["article", "selection", "screenshot", "pdf"];

/// `json` with every unpaired UTF-16 surrogate escape inside a string (`\ud83d` without its low
/// half, or a low half alone) replaced by `\ufffd`, as `toWellFormed` would. The extension cuts
/// `excerpt` at 200 UTF-16 units, which can split an emoji, and `JSON.stringify` writes the
/// half as an escape; `JSON.parse` accepts it, `serde_json` does not.
pub fn to_well_formed(json: &str) -> Cow<'_, str> {
    let bytes = json.as_bytes();
    let mut out = String::new();
    let (mut copied, mut at, mut in_string) = (0, 0, false);
    while at < bytes.len() {
        match bytes[at] {
            b'"' => {
                in_string = !in_string;
                at += 1;
            }
            b'\\' if in_string => {
                let Some(unit) = escaped_unit(bytes, at) else {
                    at += 2;
                    continue;
                };
                let high = (0xd800..0xdc00).contains(&unit);
                let paired = high && escaped_unit(bytes, at + 6).is_some_and(is_low_surrogate);
                if paired {
                    at += 12;
                } else if high || is_low_surrogate(unit) {
                    out.push_str(&json[copied..at]);
                    out.push_str("\\ufffd");
                    at += 6;
                    copied = at;
                } else {
                    at += 6;
                }
            }
            _ => at += 1,
        }
    }
    if copied == 0 {
        return Cow::Borrowed(json);
    }
    out.push_str(&json[copied..]);
    Cow::Owned(out)
}

fn escaped_unit(bytes: &[u8], at: usize) -> Option<u16> {
    let hex = bytes.get(at..at + 6)?.strip_prefix(b"\\u")?;
    if !hex.iter().all(u8::is_ascii_hexdigit) {
        return None;
    }
    u16::from_str_radix(std::str::from_utf8(hex).ok()?, 16).ok()
}

fn is_low_surrogate(unit: u16) -> bool {
    (0xdc00..0xe000).contains(&unit)
}

pub(super) fn parse_url_str(raw: &str) -> Option<String> {
    let trimmed = raw.trim_matches(is_js_whitespace);
    url::Url::parse(trimmed).ok()?;
    Some(trimmed.to_owned())
}

pub(super) fn parse_bounded_str(text: &str, min: usize, max: usize) -> Option<String> {
    let len = text.encode_utf16().count();
    (min..=max).contains(&len).then(|| text.to_owned())
}

pub(super) fn parse_extraction_status(raw: &str) -> Option<InboxExtractionStatus> {
    match raw {
        "full" => Some(InboxExtractionStatus::Full),
        "partial" => Some(InboxExtractionStatus::Partial),
        "failed" => Some(InboxExtractionStatus::Failed),
        _ => None,
    }
}

/// Single-pass typed JSON deserialization into [`ParsedCapture`], decoding `screenshotDataUrl`
/// and `pdfDataUrl` directly from borrowed slices without building a `serde_json::Value` DOM.
pub(super) fn parse_str_decoded(json: &str) -> Option<ParsedCapture> {
    schema_de::parse_str_decoded(json)
}

/// Single-pass typed JSON deserialization into [`ArticleCapture`] without a `Value` DOM.
pub fn parse_str(json: &str) -> Option<ArticleCapture> {
    schema_de::parse_str_raw(json)
}

/// `None` when `value` is not a valid capture (`422 invalid-capture`).
pub fn parse(value: &Value) -> Option<ArticleCapture> {
    let body = value.as_object()?;
    let url = parse_url_str(body.get("url")?.as_str()?)?;
    let mode = body.get("mode")?.as_str()?;
    if !MODES.contains(&mode) {
        return None;
    }
    let extraction_status = parse_extraction_status(body.get("extractionStatus")?.as_str()?)?;
    let article = InboxArticle {
        url,
        content_markdown: string(body.get("contentMarkdown")?)?,
        excerpt: string(body.get("excerpt")?)?,
        extraction_status,
        properties: properties(body.get("properties")?)?,
        hero_image: optional(body, "heroImage", string)?,
    };
    Some(ArticleCapture {
        article,
        screenshot_data_url: optional(body, "screenshotDataUrl", string)?,
        pdf_data_url: optional(body, "pdfDataUrl", string)?,
        pdf_filename: optional(body, "pdfFilename", |v| {
            parse_bounded_str(v.as_str()?, 0, 255)
        })?,
        tags: optional(body, "tags", tags)?,
        force: optional(body, "force", Value::as_bool)?.unwrap_or(false),
        folder: optional(body, "folder", |v| parse_bounded_str(v.as_str()?, 1, 1024))?,
        vault_id: optional(body, "vaultId", |v| parse_bounded_str(v.as_str()?, 1, 128))?,
    })
}

fn properties(value: &Value) -> Option<InboxArticleProperties> {
    let p = value.as_object()?;
    Some(InboxArticleProperties {
        title: string(p.get("title")?)?,
        source: string(p.get("source")?)?,
        author: optional(p, "author", string)?,
        published: optional(p, "published", string)?,
        created: string(p.get("created")?)?,
        description: optional(p, "description", string)?,
    })
}

fn optional<T>(
    map: &Map<String, Value>,
    key: &str,
    read: impl Fn(&Value) -> Option<T>,
) -> Option<Option<T>> {
    match map.get(key) {
        None => Some(None),
        Some(value) => read(value).map(Some),
    }
}

fn string(value: &Value) -> Option<String> {
    value.as_str().map(str::to_owned)
}

fn tags(value: &Value) -> Option<Vec<String>> {
    value.as_array()?.iter().map(string).collect()
}

/// ECMAScript WhiteSpace and LineTerminator, which `trim` removes. Rust's `char::is_whitespace`
/// differs (it has U+0085 and lacks U+FEFF).
pub(super) fn is_js_whitespace(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202f}'
                | '\u{205f}'
                | '\u{3000}'
                | '\u{feff}'
    )
}

//! String passes over Graph page HTML before it is parsed:
//! `packages/importers/src/onenote/{prepare-page-html,extract-images}.ts`.
//!
//! Electron ran three global regexes. These scanners match what they match, in one pass each:
//! a regex retried at every `<img` or `<p` of a tag that never closes, which V8 did in quadratic
//! time, is answered from the previous attempt here.

use std::cell::Cell;

use serde::Serialize;

use crate::web::extract::utils::js::{is_js_whitespace, trim};

/// One image lifted out of the HTML by [`extract_data_images`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ExtractedImage {
    /// What the `src` now holds: `onenote-img-<n>`.
    pub placeholder: String,
    /// The base64 payload, trimmed.
    pub base64: String,
    /// Lower-cased, e.g. `image/png`.
    pub mime: String,
}

thread_local! {
    static SCANNED: Cell<usize> = const { Cell::new(0) };
}

/// Bytes this thread's passes have examined.
#[doc(hidden)]
pub fn bytes_scanned() -> usize {
    SCANNED.with(Cell::get)
}

/// The first byte at or after `from` that `hit` accepts, the bytes examined counted.
fn seek(s: &[u8], from: usize, hit: impl Fn(u8) -> bool) -> Option<usize> {
    let rest = s.get(from..).unwrap_or_default();
    let found = rest.iter().position(|&b| hit(b));
    let examined = found.map_or(rest.len(), |p| p + 1);
    SCANNED.with(|count| count.set(count.get().saturating_add(examined)));
    found.map(|p| from + p)
}

fn starts_with_ci(s: &str, at: usize, needle: &str) -> bool {
    s.get(at..at + needle.len())
        .is_some_and(|h| h.eq_ignore_ascii_case(needle))
}

fn is_word(b: Option<&u8>) -> bool {
    b.is_some_and(|b| b.is_ascii_alphanumeric() || *b == b'_')
}

/// The next occurrence of a byte at or after `from`, remembered while `from` only grows.
struct NextByte {
    byte: u8,
    cached: Option<Option<usize>>,
}

impl NextByte {
    fn new(byte: u8) -> Self {
        Self { byte, cached: None }
    }

    fn find(&mut self, s: &[u8], from: usize) -> Option<usize> {
        match self.cached {
            Some(None) => return None,
            Some(Some(at)) if at >= from => return Some(at),
            _ => {}
        }
        let byte = self.byte;
        let found = seek(s, from, |b| b == byte);
        self.cached = Some(found);
        found
    }
}

/// `<(object|iframe)([^><]*)\/>` (case-insensitive) to `<$1$2></$1>`: a self-closed object or
/// iframe would swallow its following siblings once parsed.
fn pair_self_closing(html: &str) -> String {
    let s = html.as_bytes();
    let mut out = String::with_capacity(html.len());
    let (mut copied, mut i) = (0, 0);
    while let Some(lt) = seek(s, i, |b| b == b'<') {
        i = lt + 1;
        let Some(name) = ["object", "iframe"]
            .into_iter()
            .find(|n| starts_with_ci(html, lt + 1, n))
        else {
            continue;
        };
        let name_end = lt + 1 + name.len();
        let run_end = seek(s, name_end, |b| matches!(b, b'<' | b'>')).unwrap_or(s.len());
        if s.get(run_end) != Some(&b'>') || run_end == name_end || s[run_end - 1] != b'/' {
            continue;
        }
        let name = &html[lt + 1..name_end];
        out.push_str(&html[copied..lt]);
        out.push('<');
        out.push_str(name);
        out.push_str(&html[name_end..run_end - 1]);
        out.push_str("></");
        out.push_str(name);
        out.push('>');
        copied = run_end + 1;
        i = copied;
    }
    out.push_str(&html[copied..]);
    out
}

/// `(\s|&nbsp;|<br\s*\/?>)*<\/p>` at `from`: where the match ends.
fn blank_then_close(html: &str, mut at: usize) -> Option<usize> {
    loop {
        if let Some(c) = html[at..].chars().next()
            && is_js_whitespace(c)
        {
            at += c.len_utf8();
        } else if starts_with_ci(html, at, "&nbsp;") {
            at += 6;
        } else if starts_with_ci(html, at, "<br") {
            let mut k = at + 3;
            while let Some(c) = html[k..].chars().next().filter(|c| is_js_whitespace(*c)) {
                k += c.len_utf8();
            }
            if html[k..].starts_with('/') {
                k += 1;
            }
            if !html[k..].starts_with('>') {
                break;
            }
            at = k + 1;
        } else {
            break;
        }
    }
    starts_with_ci(html, at, "</p>").then_some(at + 4)
}

/// `<p(?![^>]*\bdata-tag=)[^>]*>(\s|&nbsp;|<br\s*\/?>)*<\/p>` (case-insensitive) removed: empty
/// paragraphs, except checklist rows (`data-tag`) that import as tasks even when empty.
fn drop_empty_paragraphs(html: &str) -> String {
    let s = html.as_bytes();
    let mut out = String::with_capacity(html.len());
    let mut gt = NextByte::new(b'>');
    // The next `\bdata-tag=` at or after a position, and the last `[^>]*>…</p>` tail tried.
    let mut tag_at: Option<Option<usize>> = None;
    let mut tail: Option<(usize, Option<usize>)> = None;
    let (mut copied, mut i) = (0, 0);
    while let Some(lt) = seek(s, i, |b| b == b'<') {
        i = lt + 1;
        if !starts_with_ci(html, lt + 1, "p") {
            continue;
        }
        let from = lt + 2;
        let close = gt.find(s, from);
        if tag_at.is_none_or(|t| t.is_some_and(|t| t < from)) {
            tag_at = Some(next_data_tag(html, from));
        }
        let region_end = close.unwrap_or(s.len());
        if tag_at.flatten().is_some_and(|t| t < region_end) {
            continue;
        }
        let Some(close) = close else { continue };
        let end = match tail {
            Some((at, end)) if at == close => end,
            _ => {
                let end = blank_then_close(html, close + 1);
                tail = Some((close, end));
                end
            }
        };
        let Some(end) = end else { continue };
        out.push_str(&html[copied..lt]);
        copied = end;
        i = end;
    }
    out.push_str(&html[copied..]);
    out
}

/// The next `\bdata-tag=` (case-insensitive) starting at or after `from`.
fn next_data_tag(html: &str, from: usize) -> Option<usize> {
    let s = html.as_bytes();
    let mut at = from;
    while at < s.len() {
        let hit = seek(s, at, |b| b.eq_ignore_ascii_case(&b'd'))?;
        if starts_with_ci(html, hit, "data-tag=") && !is_word(hit.checked_sub(1).map(|p| &s[p])) {
            return Some(hit);
        }
        at = hit + 1;
    }
    None
}

/// `\n[ \t]+\n` to `\n`.
fn drop_blank_lines(html: &str) -> String {
    let s = html.as_bytes();
    let mut out = String::with_capacity(html.len());
    let (mut copied, mut i) = (0, 0);
    while let Some(nl) = seek(s, i, |b| b == b'\n') {
        let run = s[nl + 1..]
            .iter()
            .take_while(|b| matches!(b, b' ' | b'\t'))
            .count();
        if run > 0 && s.get(nl + 1 + run) == Some(&b'\n') {
            out.push_str(&html[copied..nl]);
            out.push('\n');
            copied = nl + run + 2;
            i = copied;
        } else {
            i = nl + 1;
        }
    }
    out.push_str(&html[copied..]);
    out
}

/// `preparePageHtml`: self-closed objects and iframes paired, empty paragraphs and blank-line
/// filler dropped.
pub fn prepare_page_html(html: &str) -> String {
    drop_blank_lines(&drop_empty_paragraphs(&pair_self_closing(html)))
}

/// What `\bsrc=(["'])data:(image\/[a-z0-9.+-]+);base64,([^"']+)\2([^>]*)>` matches at `at`:
/// the mime, where the payload is, and where the match ends.
struct DataSrc {
    mime: String,
    payload: (usize, usize),
    end: usize,
}

fn data_src(html: &str, at: usize, gt: &mut NextByte) -> Option<DataSrc> {
    let s = html.as_bytes();
    if !starts_with_ci(html, at, "src=") || is_word(at.checked_sub(1).map(|p| &s[p])) {
        return None;
    }
    let quote = *s.get(at + 4).filter(|q| matches!(q, b'"' | b'\''))?;
    let mut k = at + 5;
    if !starts_with_ci(html, k, "data:image/") {
        return None;
    }
    let mime_start = k + 5;
    k += 11;
    let run = s[k..]
        .iter()
        .take_while(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'+' | b'-'))
        .count();
    if run == 0 || !starts_with_ci(html, k + run, ";base64,") {
        return None;
    }
    let mime = html[mime_start..k + run].to_ascii_lowercase();
    let payload_start = k + run + 8;
    let payload_end = seek(s, payload_start, |b| matches!(b, b'"' | b'\'')).unwrap_or(s.len());
    if payload_end == payload_start || s.get(payload_end) != Some(&quote) {
        return None;
    }
    let end = gt.find(s, payload_end + 1)?;
    Some(DataSrc {
        mime,
        payload: (payload_start, payload_end),
        end: end + 1,
    })
}

/// `extractDataImages`: each `<img>` whose `src` is a base64 `data:image/…` URI gets
/// `src="onenote-img-<n>"`, and the payload is returned.
pub fn extract_data_images(html: &str) -> (String, Vec<ExtractedImage>) {
    let s = html.as_bytes();
    let mut images = Vec::new();
    let mut out = String::with_capacity(html.len());
    let mut attr_gt = NextByte::new(b'>');
    let mut tail_gt = NextByte::new(b'>');
    // Every `src=` before this failed: whether one matches depends only on where it is.
    let mut scan_from = 0;
    let (mut copied, mut i) = (0, 0);
    while let Some(lt) = seek(s, i, |b| b == b'<') {
        i = lt + 1;
        if !starts_with_ci(html, lt + 1, "img") || is_word(s.get(lt + 4)) {
            continue;
        }
        let region_end = attr_gt.find(s, lt + 4).unwrap_or(s.len());
        // The lazy `[^>]*?`: the first `src=` before the tag's `>` from which the rest matches.
        let mut found = None;
        let mut at = scan_from.max(lt + 4);
        while let Some(hit) = seek(&s[..region_end], at, |b| b.eq_ignore_ascii_case(&b's')) {
            if let Some(src) = data_src(html, hit, &mut tail_gt) {
                found = Some((hit, src));
                break;
            }
            at = hit + 1;
        }
        scan_from = found.as_ref().map_or(region_end, |(hit, _)| *hit);
        let Some((hit, src)) = found else { continue };
        let placeholder = format!("onenote-img-{}", images.len());
        images.push(ExtractedImage {
            placeholder: placeholder.clone(),
            base64: trim(&html[src.payload.0..src.payload.1]).to_owned(),
            mime: src.mime,
        });
        out.push_str(&html[copied..lt]);
        out.push_str("<img");
        out.push_str(&html[lt + 4..hit]);
        out.push_str("src=\"");
        out.push_str(&placeholder);
        out.push('"');
        out.push_str(&html[src.payload.1 + 1..src.end - 1]);
        out.push('>');
        copied = src.end;
        i = copied;
    }
    out.push_str(&html[copied..]);
    (out, images)
}

/// `extensionForMime`: the subtype, lower-cased, without an `x-` vendor prefix; `jpeg` is `jpg`
/// and `svg+xml` is `svg`.
pub fn extension_for_mime(mime: &str) -> String {
    let subtype = mime.split('/').nth(1).unwrap_or("png").to_lowercase();
    let subtype = subtype.strip_prefix("x-").unwrap_or(&subtype);
    match subtype {
        "jpeg" => "jpg".into(),
        "svg+xml" => "svg".into(),
        other => other.to_owned(),
    }
}

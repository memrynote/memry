//! `.enex` parsing: `packages/importers/src/evernote/{parse-enex,dates}.ts`.
//!
//! Electron parsed with fast-xml-parser 5.9.0 and read the object it built. This streams the XML
//! via `quick-xml` over a `BufReader`, keeping only the active `<note>` and decoding
//! `<resource><data>` base64 payloads directly to inline buffers or auto-cleaned temp files so
//! multi-hundred-megabyte exports stay within a few MiB of RAM. Nesting past the tracked depth
//! costs neither stack nor memory. The quirks of fast-xml-parser's object are kept:
//! - an end tag closes the open element whatever its name, and the end of the file closes all;
//! - a field is a string only when it has no attributes, no CDATA and no child elements;
//!   otherwise it is an object, and a title then reads as `Untitled`;
//! - text is trimmed and decodes only `&lt; &gt; &quot; &apos;` (and their `&#..;` forms), then
//!   `&amp;`; other references stay as written.
//!
//! Entities a DOCTYPE declares are not expanded (fast-xml-parser expanded them): an export
//! declares none, and expansion is how a few bytes become gigabytes.

mod base64_sink;
mod builders;
mod stream;

use std::cell::Cell;

use memry_core::markdown::frontmatter::js_trim;

pub use base64_sink::{
    ResourcePayload, StreamError, StreamedEnexNote, StreamedResource, open_enex_file,
};
pub use stream::{prescan_enex_reader, stream_enex_file, stream_enex_reader};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnexResource {
    pub base64: String,
    pub mime: String,
    pub file_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnexNote {
    pub title: String,
    /// The ENML, `<en-note>` wrapper included.
    pub content_html: String,
    pub created: Option<String>,
    pub updated: Option<String>,
    pub tags: Vec<String>,
    pub resources: Vec<EnexResource>,
}

/// A parse that failed the whole file, as a throw inside `parseEnex` did.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{0}")]
pub struct EnexError(pub(crate) String);

thread_local! {
    static BYTES_SCANNED: Cell<usize> = const { Cell::new(0) };
}

/// Bytes this thread's ENEX scans have stepped over: each byte once.
#[doc(hidden)]
pub fn bytes_scanned() -> usize {
    BYTES_SCANNED.with(Cell::get)
}

pub(super) fn scanned(bytes: usize) {
    BYTES_SCANNED.with(|count| count.set(count.get() + bytes));
}

/// `processEntities` as fast-xml-parser applies it to text.
pub(super) fn decode_entities(text: &str) -> String {
    const ENTITIES: [(&[&str], char); 5] = [
        (&["&apos;", "&#39;", "&#x27;"], '\''),
        (&["&gt;", "&#62;", "&#x3E;"], '>'),
        (&["&lt;", "&#60;", "&#x3C;"], '<'),
        (&["&quot;", "&#34;", "&#x22;"], '"'),
        (&["&amp;", "&#38;", "&#x26;"], '&'),
    ];
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let hit = ENTITIES.iter().find_map(|(forms, ch)| {
            forms
                .iter()
                .find(|f| rest.starts_with(**f))
                .map(|f| (f.len(), *ch))
        });
        match hit {
            Some((len, ch)) => {
                out.push(ch);
                rest = &rest[len..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// Decodes one XML entity reference name (`amp`, `#38`, etc.) matching [`decode_entities`].
pub(super) fn decode_single_ref(name: &str) -> String {
    match name {
        "apos" | "#39" | "#x27" => "'".to_owned(),
        "gt" | "#62" | "#x3E" => ">".to_owned(),
        "lt" | "#60" | "#x3C" => "<".to_owned(),
        "quot" | "#34" | "#x22" => "\"".to_owned(),
        "amp" | "#38" | "#x26" => "&".to_owned(),
        other => format!("&{other};"),
    }
}

/// `parseEnexDate`: `YYYYMMDDTHHMMSSZ` as ISO 8601.
pub fn parse_enex_date(raw: &str) -> Option<String> {
    let s = js_trim(raw).as_bytes();
    let digits = |range: std::ops::Range<usize>| s[range].iter().all(u8::is_ascii_digit);
    if s.len() != 16 || !digits(0..8) || s[8] != b'T' || !digits(9..15) || s[15] != b'Z' {
        return None;
    }
    let t = std::str::from_utf8(s).ok()?;
    Some(format!(
        "{}-{}-{}T{}:{}:{}Z",
        &t[0..4],
        &t[4..6],
        &t[6..8],
        &t[9..11],
        &t[11..13],
        &t[13..15]
    ))
}

/// `parseEnex`: one [`EnexNote`] per `<note>` of the `<en-export>` root.
pub fn parse_enex(xml: &str) -> Result<Vec<EnexNote>, EnexError> {
    stream::parse_enex_str(xml)
}

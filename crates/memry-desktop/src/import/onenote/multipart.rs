//! The two parts of a Graph `/pages/{id}/content?includeInkML=true` answer:
//! `packages/importers/src/onenote/multipart.ts`.
//!
//! The answer is a MIME multipart document whose boundary is its first line. One without a
//! boundary (plain HTML, as the endpoint answers for a page without ink) is all HTML.

use crate::web::extract::utils::js::{is_js_whitespace, trim};

/// `OneNotePageContentParts`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PageContentParts {
    pub html: String,
    /// Empty when the page has no ink.
    pub inkml: String,
}

/// A part's content type (before any `;`, lower-cased) and its body after the first blank line.
fn part_body(part: &str) -> (Option<String>, String) {
    let normalized = part.replace("\r\n", "\n");
    let (headers, body) = normalized
        .split_once("\n\n")
        .unwrap_or((normalized.as_str(), ""));
    let content_type = headers
        .split('\n')
        .find(|line| line.to_lowercase().starts_with("content-type"))
        .map(|line| {
            let value = line.split(':').nth(1).unwrap_or("");
            trim(value.split(';').next().unwrap_or("")).to_lowercase()
        });
    (content_type, trim(body).to_owned())
}

/// `splitPageContent`.
pub fn split_page_content(input: &str) -> PageContentParts {
    let plain = || PageContentParts {
        html: input.to_owned(),
        inkml: String::new(),
    };
    let first_line = input.split('\n').next().unwrap_or("");
    let first_line = first_line.strip_suffix('\r').unwrap_or(first_line);
    let boundary = first_line.trim_matches(is_js_whitespace);
    if !boundary.starts_with("--") {
        return plain();
    }
    let mut out = PageContentParts::default();
    for raw in input.split(boundary) {
        let trimmed = trim(raw);
        if trimmed.is_empty() || trimmed == "--" {
            continue;
        }
        match part_body(raw) {
            (Some(t), body) if t == "text/html" => out.html = body,
            (Some(t), body) if t == "application/inkml+xml" => out.inkml = body,
            _ => {}
        }
    }
    // A wrapper without a part this reads: the raw answer still converts to something.
    if out.html.is_empty() && out.inkml.is_empty() {
        return plain();
    }
    out
}

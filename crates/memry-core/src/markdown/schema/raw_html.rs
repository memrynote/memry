//! Port of `maskRawHtml` and `restoreRawHtml`
//! (`packages/editor-schema/src/inline/raw-html.ts`, #5939): raw HTML the
//! editor has no node for stays the text the author wrote. The scan is the
//! seed's ([`crate::crdt::markdown_seed::raw_html::scan`], the same port of
//! `scanRawHtml`); the tokens carry this converter's mask word, which the
//! conformance vectors pin.

use std::sync::LazyLock;

use crate::crdt::markdown_seed::raw_html::{Span, scan};
use crate::markdown::shared::html_comments::{
    HtmlCommentPart, encode_html_comment_token, has_html_comment_token, split_html_comment_tokens,
};
use crate::markdown::shared::mask_word::mask_word;

static PREFIX: LazyLock<String> = LazyLock::new(|| format!(";MEMRYRAW{}", mask_word()));

/// `commentsAsText`: `source` with each `<!--` comment token on one line
/// replaced by the comment, the characters of the tag it sits in.
fn comments_as_text(source: String) -> String {
    if !has_html_comment_token(&source) {
        return source;
    }
    split_html_comment_tokens(&source)
        .into_iter()
        .map(|part| match part {
            HtmlCommentPart::Text { text } => text,
            HtmlCommentPart::Comment { source } => {
                if source.starts_with("<!--") && !source.contains('\n') {
                    source
                } else {
                    encode_html_comment_token(&source)
                }
            }
        })
        .collect()
}

/// `maskRawHtml`: `markdown` with every `<` that opens raw HTML the editor does
/// not handle hidden, and the characters each token replaced, by index.
pub fn mask_raw_html(markdown: &str) -> (String, Vec<String>) {
    let spans = scan(markdown, true);
    if spans.is_empty() {
        return (markdown.to_owned(), Vec::new());
    }
    let chars: Vec<char> = markdown.chars().collect();
    let mut sources = Vec::with_capacity(spans.len());
    let mut out = String::with_capacity(markdown.len());
    let mut last = 0;
    for Span {
        start,
        end,
        escaped,
    } in spans
    {
        // An escaped tag's backslash goes with it: the text is the tag.
        out.extend(&chars[last..if escaped { start - 1 } else { start }]);
        out.push_str(&format!("{}{};", PREFIX.as_str(), sources.len()));
        sources.push(comments_as_text(chars[start..end].iter().collect()));
        last = end;
    }
    out.extend(&chars[last..]);
    (out, sources)
}

/// `restoreRawHtml`: `text` with the tokens [`mask_raw_html`] made turned back
/// into their characters. A token no source matches is left as it is.
pub fn restore_raw_html(text: &str, sources: &[String]) -> String {
    let prefix = PREFIX.as_str();
    if sources.is_empty() || !text.contains(prefix) {
        return text.to_owned();
    }
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find(prefix) {
        out.push_str(&rest[..at]);
        let after = &rest[at + prefix.len()..];
        let digits = after.bytes().take_while(u8::is_ascii_digit).count();
        let source = (digits > 0 && after[digits..].starts_with(';'))
            .then(|| after[..digits].parse::<usize>().ok())
            .flatten()
            .and_then(|index| sources.get(index));
        match source {
            Some(source) => {
                out.push_str(source);
                rest = &after[digits + 1..];
            }
            None => {
                out.push_str(prefix);
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

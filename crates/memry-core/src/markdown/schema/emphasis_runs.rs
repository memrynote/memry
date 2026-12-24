//! `inline/emphasis-runs.ts`: BlockNote writes every text run in its own
//! marks, so a run of bold or italic is turned into one open and one close
//! token around the run, and the tokens become delimiters after the
//! serializer ran. Code spans, link breaks and link addresses travel as tokens
//! too, so the serializer escapes none of their bytes.

use std::sync::LazyLock;

use regex::Regex;
use serde_json::{Map, Value as Json};

use crate::markdown::convert::ConvertError;
use crate::markdown::frontmatter::js::is_js_whitespace;
use crate::markdown::schema::link_code_spans::code_span_ranges;
use crate::markdown::shared::html_comments::random_process_word;

/// A token's meaning: a mark around a run, or a code span's own bytes.
#[derive(Debug, Clone)]
pub enum Span {
    Mark(&'static str),
    Code(String),
}

pub(crate) const MARKS: [(&str, &str); 3] = [("bold", "**"), ("italic", "*"), ("strike", "~~")];

/// Per process, so note text does not hold a token (BBF-30).
pub(crate) static PROCESS_WORD: LazyLock<String> = LazyLock::new(random_process_word);

fn open_token(index: usize) -> String {
    format!("MEMRYEMO{}{index};", *PROCESS_WORD)
}

fn close_token(index: usize) -> String {
    format!("MEMRYEMC{}{index};", *PROCESS_WORD)
}

fn code_token(index: usize) -> String {
    format!("MEMRYEMK{}{index};", *PROCESS_WORD)
}

pub(crate) static TOKEN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(r"MEMRYEM([OCK]){}(\d+);", *PROCESS_WORD)).expect("static pattern")
});

pub(crate) fn push_mark(marks: &mut Vec<Span>, span: Span) -> usize {
    marks.push(span);
    marks.len() - 1
}

fn text_of(item: &Json) -> Option<&str> {
    item.get("text").and_then(Json::as_str)
}

fn holds(item: &Json, mark: &str) -> bool {
    if let Some(content) = item.get("content").and_then(Json::as_array) {
        return !content.is_empty() && content.iter().all(|c| holds(c, mark));
    }
    if item.get("type").and_then(Json::as_str) == Some("text") {
        return item.get("styles").and_then(|s| s.get(mark)) == Some(&Json::Bool(true))
            && text_of(item) != Some("");
    }
    item.get("props").and_then(|s| s.get(mark)) == Some(&Json::Bool(true))
}

pub(crate) fn without(item: &Json, mark: &str) -> Json {
    let mut next = item.clone();
    if let Some(content) = item.get("content").and_then(Json::as_array) {
        next["content"] = Json::Array(content.iter().map(|c| without(c, mark)).collect());
        return next;
    }
    let key = if item.get("type").and_then(Json::as_str) == Some("text") {
        "styles"
    } else {
        "props"
    };
    if let Some(map) = next.get_mut(key).and_then(Json::as_object_mut) {
        map.shift_remove(mark);
    }
    next
}

pub(crate) fn run_length(items: &[Json], from: usize, mark: &str) -> usize {
    items[from..].iter().take_while(|i| holds(i, mark)).count()
}

fn styles_of(item: &Json) -> Vec<(String, Json)> {
    let mut entries: Vec<(String, Json)> = item
        .get("styles")
        .and_then(Json::as_object)
        .map(|m| m.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
        .unwrap_or_default();
    entries.sort_by(|a, b| a.0.cmp(&b.0));
    entries
}

fn is_text(item: &Json) -> bool {
    item.get("type").and_then(Json::as_str) == Some("text")
}

/// Adjacent text of equal styles, joined: BlockNote writes each text run of a
/// link as its own link (BBF-71).
pub(crate) fn join_texts(items: Vec<Json>) -> Vec<Json> {
    let mut out: Vec<Json> = Vec::new();
    for item in items {
        if let Some(last) = out.last_mut()
            && is_text(&item)
            && is_text(last)
            && styles_of(last) == styles_of(&item)
        {
            let joined = format!(
                "{}{}",
                text_of(last).unwrap_or(""),
                text_of(&item).unwrap_or("")
            );
            last["text"] = Json::String(joined);
            continue;
        }
        out.push(item);
    }
    out
}

/// `text.split(/(\n+)/)`: the runs of newlines and what lies between them.
pub(crate) fn split_newline_runs(text: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut start = 0;
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'\n' {
            let mut j = i;
            while j < bytes.len() && bytes[j] == b'\n' {
                j += 1;
            }
            parts.push(&text[start..i]);
            parts.push(&text[i..j]);
            start = j;
            i = j;
        } else {
            i += 1;
        }
    }
    parts.push(&text[start..]);
    parts
}

/// A link whose text holds a break, one link per line, the break outside (BBF-104).
fn split_links_at_breaks(items: Vec<Json>) -> Result<Vec<Json>, ConvertError> {
    let mut needs_split = false;
    for item in &items {
        if item.get("type").and_then(Json::as_str) != Some("link") {
            continue;
        }
        if item
            .get("content")
            .is_some_and(|c| !c.is_null() && !c.is_array())
        {
            return Err(ConvertError::Serialize(
                "link content is not an array".into(),
            ));
        }
        if item
            .get("content")
            .and_then(Json::as_array)
            .is_some_and(|c| {
                c.iter()
                    .any(|child| text_of(child).is_some_and(|t| t.contains('\n')))
            })
        {
            needs_split = true;
        }
    }
    if !needs_split {
        return Ok(items);
    }
    let mut out = Vec::with_capacity(items.len());
    for mut item in items {
        let splits = item.get("type").and_then(Json::as_str) == Some("link")
            && item
                .get("content")
                .and_then(Json::as_array)
                .is_some_and(|c| {
                    c.iter()
                        .any(|child| text_of(child).is_some_and(|t| t.contains('\n')))
                });
        if !splits {
            out.push(item);
            continue;
        }
        let content = item
            .get_mut("content")
            .and_then(Json::as_array_mut)
            .map(std::mem::take);
        let mut line: Vec<Json> = Vec::new();
        let end_line = |line: &mut Vec<Json>, out: &mut Vec<Json>| {
            if !line.is_empty() {
                let mut link = item.clone();
                link["content"] = Json::Array(std::mem::take(line));
                out.push(link);
            }
        };
        for child in content.into_iter().flatten() {
            for part in split_newline_runs(text_of(&child).unwrap_or("")) {
                if part.is_empty() {
                    continue;
                }
                let mut piece = child.clone();
                piece["text"] = Json::String(part.to_owned());
                if !part.starts_with('\n') {
                    line.push(piece);
                    continue;
                }
                end_line(&mut line, &mut out);
                if let Some(styles) = piece.get_mut("styles").and_then(Json::as_object_mut) {
                    styles.shift_remove("code");
                } else if child.get("styles").is_none() {
                    piece["styles"] = Json::Object(Map::new());
                }
                out.push(piece);
            }
            if !is_text(&child) {
                line.push(child);
            }
        }
        end_line(&mut line, &mut out);
    }
    Ok(out)
}

/// Each soft break in a list item's link text, as a token inside the link (BBF-106).
pub fn list_link_break_tokens(mut items: Vec<Json>, marks: &mut Vec<Span>) -> Vec<Json> {
    if !items
        .iter()
        .any(|item| item.get("type").and_then(Json::as_str) == Some("link"))
    {
        return items;
    }
    for item in &mut items {
        if item.get("type").and_then(Json::as_str) != Some("link") {
            continue;
        }
        let Some(Json::Array(content)) = item.get_mut("content") else {
            continue;
        };
        for child in content {
            if let Some(text) = text_of(child).filter(|t| t.contains('\n')) {
                let chars: Vec<char> = text.chars().collect();
                let mut out = String::new();
                for (i, c) in chars.iter().enumerate() {
                    let single = *c == '\n'
                        && (i == 0 || chars[i - 1] != '\n')
                        && chars.get(i + 1) != Some(&'\n');
                    if single {
                        out.push_str(&code_token(push_mark(marks, Span::Code("\n".into()))));
                    } else {
                        out.push(*c);
                    }
                }
                child["text"] = Json::String(out);
            }
        }
    }
    items
}

/// A code span in link text is the link's own text; each travels as a token (BBF-105).
fn code_tokens(items: Vec<Json>, marks: &mut Vec<Span>) -> Vec<Json> {
    items
        .into_iter()
        .map(|mut item| {
            let Some(text) = text_of(&item).filter(|t| t.contains('`')) else {
                return item;
            };
            if !is_text(&item)
                || item.get("styles").and_then(|s| s.get("code")) == Some(&Json::Bool(true))
            {
                return item;
            }
            let mut units: Vec<u16> = text.encode_utf16().collect();
            for (at, length) in code_span_ranges(text).into_iter().rev() {
                let code = String::from_utf16_lossy(&units[at..at + length]);
                let token = code_token(push_mark(marks, Span::Code(code)));
                units.splice(at..at + length, token.encode_utf16());
            }
            item["text"] = Json::String(String::from_utf16_lossy(&units));
            item
        })
        .collect()
}

fn is_href_special(c: char) -> bool {
    matches!(c, '\\' | '(' | ')' | '<' | '>') || is_js_whitespace(c)
}

/// A link address whose parentheses balance is valid as written, so it travels
/// as tokens (BBF-107 to BBF-109).
fn href_paren_tokens(mut item: Json, marks: &mut Vec<Span>) -> Json {
    if item.get("type").and_then(Json::as_str) != Some("link") {
        return item;
    }
    let Some(href) = item
        .get("href")
        .and_then(Json::as_str)
        .filter(|h| !h.is_empty())
    else {
        return item;
    };
    // The serializer writes a link whose text is its address as the bare
    // address, which the parser reads as text, so that address travels as one
    // token and the link keeps its brackets.
    let text: String = item
        .get("content")
        .and_then(Json::as_array)
        .into_iter()
        .flatten()
        .map(|child| text_of(child).unwrap_or(""))
        .collect();
    if text == href {
        let token = code_token(push_mark(marks, Span::Code(href.to_owned())));
        item["href"] = Json::String(token);
        return item;
    }
    if !href.chars().any(is_href_special) {
        return item;
    }
    if href != crate::markdown::frontmatter::js::js_trim(href) || href.contains('\n') {
        return item;
    }
    if !href.chars().any(is_js_whitespace) && href.starts_with('<') {
        return item;
    }
    let chars: Vec<char> = href.chars().collect();
    let mut depth: i64 = 0;
    let mut at = 0;
    while at < chars.len() {
        match chars[at] {
            '\\' => {
                at += 1;
                if at == chars.len() {
                    return item;
                }
            }
            '(' => depth += 1,
            ')' => {
                depth -= 1;
                if depth < 0 {
                    return item;
                }
            }
            _ => {}
        }
        at += 1;
    }
    if depth != 0 {
        return item;
    }
    let mut out = String::new();
    for c in chars {
        if is_href_special(c) {
            out.push_str(&code_token(push_mark(marks, Span::Code(c.to_string()))));
        } else {
            out.push(c);
        }
    }
    item["href"] = Json::String(out);
    item
}

/// `shortFencedCode`: a code run spelled with the shortest fence its backtick
/// runs allow, as a token. The writer fences with one backtick more than the
/// longest run, and three at a line start open a code block: `c``c` came back
/// as one.
fn short_fenced_code(mut item: Json, marks: &mut Vec<Span>) -> Json {
    if !is_text(&item) || item.get("styles").and_then(|s| s.get("code")) != Some(&Json::Bool(true))
    {
        return item;
    }
    let text = text_of(&item).unwrap_or("");
    if !text.contains('`') {
        return item;
    }
    let mut runs: Vec<usize> = Vec::new();
    let mut run = 0;
    for c in text.chars().chain(std::iter::once('\0')) {
        if c == '`' {
            run += 1;
        } else if run > 0 {
            runs.push(run);
            run = 0;
        }
    }
    let mut fence = 1;
    while runs.contains(&fence) {
        fence += 1;
    }
    if fence > runs.iter().copied().max().unwrap_or(0) {
        return item;
    }
    let ticks = "`".repeat(fence);
    let padded = if text.starts_with('`') || text.ends_with('`') {
        format!(" {text} ")
    } else {
        text.to_owned()
    };
    let code = format!("{ticks}{padded}{ticks}");
    item["text"] = Json::String(code_token(push_mark(marks, Span::Code(code))));
    if let Some(styles) = item.get_mut("styles").and_then(Json::as_object_mut) {
        styles.shift_remove("code");
    }
    item
}

fn needs_emphasis_tokenizing(items: &[Json], cell: bool) -> bool {
    items.iter().any(|item| {
        if item.get("content").and_then(Json::as_array).is_some() {
            return true;
        }
        if MARKS.iter().any(|(mark, _)| holds(item, mark)) {
            return true;
        }
        !cell
            && is_text(item)
            && item.get("styles").and_then(|s| s.get("code")) == Some(&Json::Bool(true))
            && text_of(item).is_some_and(|t| t.contains('`'))
    })
}

/// `items` with every run of a mark between tokens; `marks` maps each token to
/// its span. `cell`: the items are a table cell's, whose code the writer
/// escapes the pipes of, a token's too, so it is left to the writer.
pub fn tokenize_emphasis_runs(
    items: Vec<Json>,
    marks: &mut Vec<Span>,
    cell: bool,
) -> Result<Vec<Json>, ConvertError> {
    let mut items = split_links_at_breaks(items)?;
    if !needs_emphasis_tokenizing(&items, cell) {
        return Ok(items);
    }
    let mut out = Vec::with_capacity(items.len());
    let mut at = 0;
    while at < items.len() {
        let mut best: Option<(&'static str, usize)> = None;
        for (mark, _) in MARKS {
            let length = run_length(&items, at, mark);
            if length > 0 && length > best.map_or(0, |b| b.1) {
                best = Some((mark, length));
            }
        }
        let Some((mark, length)) = best else {
            let item = std::mem::replace(&mut items[at], Json::Null);
            at += 1;
            if item.get("content").and_then(Json::as_array).is_some() {
                let mut next = href_paren_tokens(item, marks);
                let children = next
                    .get_mut("content")
                    .and_then(Json::as_array_mut)
                    .map(std::mem::take)
                    .unwrap_or_default();
                let coded = code_tokens(children, marks);
                next["content"] =
                    Json::Array(join_texts(tokenize_emphasis_runs(coded, marks, cell)?));
                out.push(next);
            } else if cell {
                out.push(item);
            } else {
                out.push(short_fenced_code(item, marks));
            }
            continue;
        };
        let index = push_mark(marks, Span::Mark(mark));
        let run: Vec<Json> = items[at..at + length]
            .iter()
            .map(|i| without(i, mark))
            .collect();
        out.push(serde_json::json!({"type": "text", "text": open_token(index), "styles": {}}));
        out.extend(tokenize_emphasis_runs(run, marks, cell)?);
        out.push(serde_json::json!({"type": "text", "text": close_token(index), "styles": {}}));
        at += length;
    }
    Ok(out)
}

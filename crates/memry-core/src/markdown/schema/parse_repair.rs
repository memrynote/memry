//! The repairs `parseMarkdownToBlocksRepaired` makes to the parsed blocks
//! (`packages/editor-schema/src/parse-markdown.ts`): every mask undone in each
//! run and prop, the break artifacts stripped, HTML comment tokens made nodes.

use std::borrow::Cow;

use serde_json::{Map, Value as Json};

use crate::markdown::frontmatter::js::is_js_whitespace;
use crate::markdown::schema::blocks::toggle::restore_details_markup;
use crate::markdown::schema::cell_code_spans::restore_cell_code_spans;
use crate::markdown::schema::emphasis_edges::trim_emphasis_edges;
use crate::markdown::schema::link_destinations::restore_link_destinations;
use crate::markdown::schema::raw_html::restore_raw_html;
use crate::markdown::schema::token_masking::restore_inline_tokens;
use crate::markdown::shared::hard_breaks::{
    drop_hard_break_tokens, restore_hard_break_spelling, unmask_hard_breaks,
};
use crate::markdown::shared::html_comments::{
    HtmlCommentPart, decode_html_comment_tokens, has_html_comment_token, split_html_comment_tokens,
};

/// The spellings each mask replaced, by placeholder index.
pub(super) struct Masks {
    pub(super) breaks: Vec<String>,
    pub(super) tokens: Vec<String>,
    /// The whitespace and pipes masked in table-row code spans.
    pub(super) code_chars: Vec<String>,
    pub(super) destinations: Vec<String>,
    /// The raw HTML the editor has no node for.
    pub(super) html: Vec<String>,
}

impl Masks {
    fn has_no_replacements(&self) -> bool {
        self.code_chars.is_empty()
            && self.html.is_empty()
            && self.tokens.is_empty()
            && self.destinations.is_empty()
    }
}

/// `restoreMasks`: every mask but the hard break's, undone in one string, in
/// the reverse of the order they were applied in. A hidden tag holds the
/// placeholders of the masks that ran before it, and a spaced address was cut
/// from text whose `<details>` markup was already hidden.
fn restore_masks<'a>(value: &'a str, masks: &Masks) -> Cow<'a, str> {
    if masks.has_no_replacements() && !value.contains("MEMRYDLT") {
        return Cow::Borrowed(value);
    }
    let step1 = if masks.code_chars.is_empty() {
        Cow::Borrowed(value)
    } else {
        Cow::Owned(restore_cell_code_spans(value, &masks.code_chars))
    };
    let step2 = if masks.html.is_empty() {
        step1
    } else {
        Cow::Owned(restore_raw_html(&step1, &masks.html))
    };
    let step3 = if masks.tokens.is_empty() {
        step2
    } else {
        Cow::Owned(restore_inline_tokens(&step2, &masks.tokens))
    };
    let step4 = if masks.destinations.is_empty() {
        step3
    } else {
        Cow::Owned(restore_link_destinations(&step3, &masks.destinations))
    };
    if step4.contains("MEMRYDLT") {
        Cow::Owned(restore_details_markup(&step4))
    } else {
        step4
    }
}

/// JS `/\n[^\S\n]/g` replaced by `\n`: a newline followed by one non-newline
/// whitespace character loses that character.
fn strip_break_artifact(text: &str) -> Cow<'_, str> {
    if !text.contains('\n') {
        return Cow::Borrowed(text);
    }
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        out.push(c);
        if c == '\n'
            && let Some(&next) = chars.peek()
            && next != '\n'
            && is_js_whitespace(next)
        {
            chars.next();
        }
    }
    Cow::Owned(out)
}

/// JS `/^[^\S\n]/` replaced by nothing.
fn strip_leading_break_artifact(text: &str) -> &str {
    match text.chars().next() {
        Some(c) if c != '\n' && is_js_whitespace(c) => &text[c.len_utf8()..],
        _ => text,
    }
}

fn str_field<'a>(run: &'a Json, key: &str) -> Option<&'a str> {
    run.get(key).and_then(Json::as_str)
}

fn is_type(run: &Json, ty: &str) -> bool {
    str_field(run, "type") == Some(ty)
}

/// True when `run` ends its line: a link's soft break lands inside its text.
fn ends_line(run: Option<&Json>) -> bool {
    let Some(run) = run else { return false };
    if is_type(run, "link")
        && let Some(content) = run.get("content").and_then(Json::as_array)
    {
        return ends_line(content.last());
    }
    str_field(run, "text").is_some_and(|t| t.ends_with('\n'))
}

fn unmask_run<'a>(text: &'a str, code: bool, breaks: &[String]) -> Cow<'a, str> {
    if breaks.is_empty() {
        return Cow::Borrowed(text);
    }
    if code {
        Cow::Owned(restore_hard_break_spelling(text, breaks))
    } else {
        Cow::Owned(unmask_hard_breaks(text))
    }
}

fn repair_runs(runs: &mut Vec<Json>, code: bool, masks: &Masks, starts_line: bool) {
    let mut emptied = vec![false; runs.len()];
    for index in 0..runs.len() {
        // Link text is prose too, and a hard break in it carries a token.
        if is_type(&runs[index], "link")
            && let Some(href) = str_field(&runs[index], "href")
            && !href.is_empty()
        {
            // A break is no part of an address, so its token is dropped, not spelled.
            let address = if masks.breaks.is_empty() {
                Cow::Borrowed(href)
            } else {
                Cow::Owned(drop_hard_break_tokens(href))
            };
            let restored = restore_masks(&address, masks);
            if restored.as_ref() != href {
                runs[index]["href"] = Json::String(restored.into_owned());
            }
        }
        // An inline node's props: an image in a table cell keeps its address
        // and alt here, and any mask can sit in either.
        restore_string_props(&mut runs[index], &|value| restore_masks(value, masks));
        if is_type(&runs[index], "link")
            && let Some(Json::Array(inner)) = runs[index].get_mut("content")
        {
            repair_runs(inner, code, masks, false);
        }
        if !is_type(&runs[index], "text") {
            continue;
        }
        let code_span = runs[index]
            .get("styles")
            .and_then(|s| s.get("code"))
            .is_some_and(|c| c == &Json::Bool(true));
        // A code span's one-sided leading space is the author's, at a block's start too.
        let opens_line = !code_span
            && ((index == 0 && starts_line) || ends_line(index.checked_sub(1).map(|i| &runs[i])));
        let Some(original) = str_field(&runs[index], "text") else {
            continue;
        };
        let stripped_cow = if !code {
            let s = strip_break_artifact(original);
            if opens_line {
                match s {
                    Cow::Borrowed(b) => Cow::Borrowed(strip_leading_break_artifact(b)),
                    Cow::Owned(o) => {
                        let trimmed = strip_leading_break_artifact(&o);
                        if trimmed.len() == o.len() {
                            Cow::Owned(o)
                        } else {
                            Cow::Owned(trimmed.to_owned())
                        }
                    }
                }
            } else {
                s
            }
        } else {
            Cow::Borrowed(original)
        };
        let was_emptied = stripped_cow.is_empty() && !original.is_empty();
        // A code block gets the spelling back rather than the break, and so
        // does a code span, which reads a line end as a space.
        let unmasked = unmask_run(&stripped_cow, code || code_span, &masks.breaks);
        // A token left after the restore was inside a hidden tag, whose source
        // it just brought back (`<x a="<br>">`): the author's spelling.
        let restored = restore_masks(&unmasked, masks);
        let final_text = if masks.breaks.is_empty() {
            restored
        } else {
            Cow::Owned(restore_hard_break_spelling(&restored, &masks.breaks))
        };
        let changed = final_text.as_ref() != original;
        let replacement = changed.then(|| final_text.into_owned());
        if let Some(new_text) = replacement {
            runs[index]["text"] = Json::String(new_text);
        }
        if was_emptied {
            emptied[index] = true;
        }
    }
    // A run that held only the artifact would split the marks around it.
    if emptied.iter().any(|e| *e) {
        let mut keep = emptied.into_iter().map(|e| !e);
        runs.retain(|_| keep.next().unwrap_or(true));
    }
}

fn run_has_html_comment_token(run: &Json) -> bool {
    if is_type(run, "link") {
        return run
            .get("content")
            .and_then(Json::as_array)
            .is_some_and(|inner| {
                inner
                    .iter()
                    .any(|item| str_field(item, "text").is_some_and(has_html_comment_token))
            });
    }
    is_type(run, "text") && str_field(run, "text").is_some_and(has_html_comment_token)
}

/// Each HTML comment token turned into an `htmlComment` node. Literal text
/// cannot hold a node, and neither can a link's label, so a token there
/// becomes the comment's own text again. So does one in a code span, which a
/// comment reaches when it crosses lines; `literal_html: false` reads it as
/// builds before did, as a node that ends the span.
fn with_html_comment_nodes(runs: Vec<Json>, code: bool, literal_html: bool) -> Vec<Json> {
    if !runs.iter().any(run_has_html_comment_token) {
        return runs;
    }
    let mut out = Vec::with_capacity(runs.len());
    for mut run in runs {
        if is_type(&run, "link")
            && let Some(Json::Array(inner)) = run.get_mut("content")
        {
            for item in inner.iter_mut() {
                if let Some(text) = str_field(item, "text") {
                    item["text"] = Json::String(decode_html_comment_tokens(text));
                }
            }
            out.push(run);
            continue;
        }
        let text = match (is_type(&run, "text"), str_field(&run, "text")) {
            (true, Some(text)) if has_html_comment_token(text) => text.to_string(),
            _ => {
                out.push(run);
                continue;
            }
        };
        let code_span = run
            .get("styles")
            .and_then(|s| s.get("code"))
            .is_some_and(|c| c == &Json::Bool(true));
        if code || (literal_html && code_span) {
            run["text"] = Json::String(decode_html_comment_tokens(&text));
            out.push(run);
            continue;
        }
        for part in split_html_comment_tokens(&text) {
            match part {
                HtmlCommentPart::Text { text } => {
                    let mut copy = run.clone();
                    copy["text"] = Json::String(text);
                    out.push(copy);
                }
                HtmlCommentPart::Comment { source } => {
                    let mut props = Map::new();
                    props.insert("source".into(), Json::String(source));
                    let mut node = Map::new();
                    node.insert("type".into(), Json::String("htmlComment".into()));
                    node.insert("props".into(), Json::Object(props));
                    out.push(Json::Object(node));
                }
            }
        }
    }
    out
}

/// BlockNote's `content: 'plain'` kinds: literal text, where a newline followed
/// by a space is the author's indentation.
fn is_literal_text_block(block: &Json) -> bool {
    matches!(str_field(block, "type"), Some("codeBlock" | "diagram"))
}

/// A table cell is a bare run array in the legacy shape and a
/// `{type: 'tableCell', content}` object in BlockNote 0.47+.
fn cell_runs(cell: &mut Json) -> Option<&mut Vec<Json>> {
    match cell {
        Json::Array(runs) => Some(runs),
        Json::Object(map) => match map.get_mut("content") {
            Some(Json::Array(runs)) => Some(runs),
            _ => None,
        },
        _ => None,
    }
}

pub(super) fn repair_blocks(blocks: &mut [Json], masks: &Masks, literal_html: bool) {
    for block in blocks {
        let code = is_literal_text_block(block);
        // An image's alt text is a prop, not a run: it gets the author's spelling back.
        // The breaks ran first, so a hidden tag or a spaced address holds theirs.
        restore_string_props(block, &|value| {
            let restored = restore_masks(value, masks);
            if masks.breaks.is_empty() {
                restored
            } else {
                Cow::Owned(restore_hard_break_spelling(&restored, &masks.breaks))
            }
        });
        match block.get_mut("content") {
            Some(Json::Array(runs)) => {
                repair_runs(runs, code, masks, true);
                let taken = std::mem::take(runs);
                *runs = with_html_comment_nodes(taken, code, literal_html);
            }
            Some(Json::Object(table)) => {
                // A table: its runs live two levels down, in the cells.
                if let Some(Json::Array(rows)) = table.get_mut("rows") {
                    for row in rows {
                        let Some(Json::Array(cells)) = row.get_mut("cells") else {
                            continue;
                        };
                        for cell in cells {
                            let Some(runs) = cell_runs(cell) else {
                                continue;
                            };
                            repair_runs(runs, false, masks, true);
                            let taken = std::mem::take(runs);
                            *runs = with_html_comment_nodes(taken, false, literal_html);
                        }
                    }
                }
            }
            _ => {}
        }
        if let Some(Json::Array(children)) = block.get_mut("children") {
            repair_blocks(children, masks, literal_html);
        }
    }
}

fn restore_string_props(node: &mut Json, restore: &dyn Fn(&str) -> Cow<'_, str>) {
    if let Some(Json::Object(props)) = node.get_mut("props") {
        for value in props.values_mut() {
            if let Json::String(text) = value {
                let next = restore(text);
                if let Cow::Owned(owned) = next {
                    *text = owned;
                }
            }
        }
    }
}

/// Each block's runs, table cells included, with the whitespace at a bold,
/// italic or strike run's edge outside it, as the writer spells it.
pub(super) fn trim_block_emphasis_edges(blocks: &mut [Json]) {
    for block in blocks {
        if is_literal_text_block(block) {
            continue;
        }
        match block.get_mut("content") {
            Some(Json::Array(runs)) => *runs = trim_emphasis_edges(std::mem::take(runs)),
            Some(Json::Object(table)) => {
                if let Some(Json::Array(rows)) = table.get_mut("rows") {
                    for row in rows {
                        let Some(Json::Array(cells)) = row.get_mut("cells") else {
                            continue;
                        };
                        for cell in cells {
                            if let Some(runs) = cell_runs(cell) {
                                *runs = trim_emphasis_edges(std::mem::take(runs));
                            }
                        }
                    }
                }
            }
            _ => {}
        }
        if let Some(Json::Array(children)) = block.get_mut("children") {
            trim_block_emphasis_edges(children);
        }
    }
}

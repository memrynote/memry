//! Port of `packages/editor-schema/src/blocks/item-children.ts`: a list
//! item's quote, callout or math run, lifted out of the item into the
//! nesting-marker form the writer gives an item's blocks.
//!
//! BlockNote reads `- a\n\n  > [!tip]\n  > b` as an item holding a quote of
//! the text `[!tip]\nb`, and an item's `$$` lines as a paragraph, because the
//! readers that claim callouts, structured quotes and math see only lines at
//! the left edge. The writer puts an item's blocks under nesting markers at
//! the left edge, so lifting the run reads it as the writer writes it. Only a
//! run in a top-level item, after a blank line, is lifted.

use super::block_starts::ends_paragraph_before;
use crate::markdown::frontmatter::js::{is_js_whitespace, js_trim};
use crate::markdown::shared::block_nesting::create_block_nesting_marker;
use crate::markdown::shared::markdown_fences::FenceTracker;

/// `ITEM`: `^([-*+]|\d{1,9}[.)])(?:( {1,4})(?=\S)|[ \t]*$)`. The content
/// column of a top-level item: its marker plus the spaces before its text, or
/// plus one when the item has no text.
fn item_column(line: &str) -> Option<usize> {
    let bytes = line.as_bytes();
    let marker = match bytes.first()? {
        b'-' | b'*' | b'+' => 1,
        _ => {
            let digits = bytes.iter().take_while(|b| b.is_ascii_digit()).count();
            if !(1..=9).contains(&digits) || !matches!(bytes.get(digits), Some(b'.' | b')')) {
                return None;
            }
            digits + 1
        }
    };
    let rest = &line[marker..];
    let spaces = rest.bytes().take_while(|&b| b == b' ').count();
    let opens_text = (1..=4).contains(&spaces)
        && rest[spaces..]
            .chars()
            .next()
            .is_some_and(|c| !is_js_whitespace(c));
    if opens_text {
        return Some(marker + spaces);
    }
    rest.bytes()
        .all(|b| b == b' ' || b == b'\t')
        .then_some(marker + 1)
}

/// `indentOf`: the leading whitespace, in UTF-16 units. Every JS whitespace
/// char is in the BMP, so chars and units agree.
fn indent_of(line: &str) -> usize {
    line.chars().take_while(|&c| is_js_whitespace(c)).count()
}

/// `line.slice(column)` for a column inside the leading whitespace.
fn after_indent(line: &str, column: usize) -> &str {
    line.char_indices()
        .nth(column)
        .map_or("", |(at, _)| &line[at..])
}

fn is_blank(line: &str) -> bool {
    js_trim(line).is_empty()
}

/// `liftItemChildRuns`: `lines` with each lifted run between nesting markers.
pub fn lift_item_child_runs(lines: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::with_capacity(lines.len());
    let mut fence = FenceTracker::new();
    // The open top-level item's content column, or 0 outside a list.
    let mut column = 0;
    let mut i = 0;
    while i < lines.len() {
        let line = lines[i].as_str();
        let after_blank = i > 0 && is_blank(&lines[i - 1]);
        if fence.consume(line) || is_blank(line) {
            out.push(line.to_owned());
            i += 1;
            continue;
        }
        if indent_of(line) == 0 {
            // A line at the edge ends the item unless it continues the item's text.
            if let Some(item) = item_column(line) {
                column = item;
            } else if after_blank || ends_paragraph_before(Some(line), None) {
                column = 0;
            }
            out.push(line.to_owned());
            i += 1;
            continue;
        }
        let lifts = column > 0 && after_blank && indent_of(line) >= column && {
            let inner = after_indent(line, column);
            inner.starts_with('>') || inner == "$$"
        };
        if !lifts {
            out.push(line.to_owned());
            i += 1;
            continue;
        }
        let mut end = i;
        while end < lines.len() && (is_blank(&lines[end]) || indent_of(&lines[end]) >= column) {
            end += 1;
        }
        while is_blank(&lines[end - 1]) {
            end -= 1;
        }
        let run = &lines[i..end];
        for run_line in &run[1..] {
            fence.consume(run_line);
        }
        out.push(create_block_nesting_marker(1.0));
        out.push(String::new());
        out.extend(run.iter().map(|l| after_indent(l, column).to_owned()));
        out.push(String::new());
        out.push(create_block_nesting_marker(0.0));
        if end < lines.len() && !is_blank(&lines[end]) {
            out.push(String::new());
        }
        column = 0;
        i = end;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lift(text: &str) -> String {
        let lines: Vec<String> = text.split('\n').map(str::to_owned).collect();
        lift_item_child_runs(&lines).join("\n")
    }

    #[test]
    fn lifts_a_top_level_items_callout_after_a_blank_line() {
        assert_eq!(
            lift("- a\n\n  > [!tip]\n  > b\nafter"),
            "- a\n\n<!-- memry:block-nesting-level=1 -->\n\n> [!tip]\n> b\n\n<!-- memry:block-nesting-level=0 -->\n\nafter"
        );
    }

    #[test]
    fn leaves_runs_without_a_blank_line_or_in_deeper_items() {
        assert_eq!(lift("- a\n  > b"), "- a\n  > b");
        assert_eq!(lift("text\n\n  $$"), "text\n\n  $$");
        assert_eq!(lift("-     a\n\n      $$"), "-     a\n\n      $$");
    }
}

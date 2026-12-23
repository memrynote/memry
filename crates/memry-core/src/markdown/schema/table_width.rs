//! Port of `packages/editor-schema/src/table-width.ts`: a table as wide as its
//! widest row.
//!
//! BlockNote sizes a table by its header row and drops every cell a body row
//! holds past it. The header row gets an empty cell for each column it lacks
//! before the parse, so the extra cells become columns. Which lines are a
//! table is the tokenizer's decision, so it is asked: the line under each
//! delimiter row whose header would widen gets a marker in its first cell, and
//! only a marker printed in the first row of a table's body sits under that
//! table's header.

use std::sync::LazyLock;

use regex::Regex;

use crate::markdown::bn::md_to_html::markdown_to_html;
use crate::markdown::frontmatter::js::{is_js_whitespace, js_trim};
use crate::markdown::schema::blocks::block_starts::TABLE_DELIMITER;
use crate::markdown::shared::empty_lines::JS_WS;
use crate::markdown::shared::mask_word::mask_word;

static ROW_OPEN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(&format!(r"^[{JS_WS}]*\|?")).expect("a static pattern"));

fn marker(index: usize) -> String {
    format!("MEMRYTBL{}{index}X", mask_word())
}

/// `parsePipeCells`' cell count.
fn cell_count(line: &str) -> usize {
    let trimmed = js_trim(line);
    let inner = trimmed.strip_prefix('|').unwrap_or(trimmed);
    let content = inner.strip_suffix('|').unwrap_or(inner).as_bytes();
    let mut count = 1;
    let mut i = 0;
    while i < content.len() {
        if content[i] == b'\\' && content.get(i + 1) == Some(&b'|') {
            i += 1;
        } else if content[i] == b'|' {
            count += 1;
        }
        i += 1;
    }
    count
}

/// Strips one `^[{JS_WS}]{0,3}>[{JS_WS}]?` blockquote prefix.
fn strip_quote_prefix(line: &str) -> Option<&str> {
    let mut chars = line.chars();
    for _ in 0..=3 {
        match chars.next()? {
            '>' => {
                let after = chars.as_str();
                if let Some(c) = after.chars().next().filter(|&c| is_js_whitespace(c)) {
                    return Some(&after[c.len_utf8()..]);
                }
                return Some(after);
            }
            c if is_js_whitespace(c) => continue,
            _ => return None,
        }
    }
    None
}

fn strip_all_quotes(line: &str) -> (usize, &str) {
    let mut rest = line;
    let mut depth = 0;
    while let Some(next) = strip_quote_prefix(rest) {
        rest = next;
        depth += 1;
    }
    (depth, rest)
}

/// The line as the tokenizer inside `depth` quotes reads it.
fn unquote(line: &str, depth: usize) -> &str {
    let mut rest = line;
    for _ in 0..depth {
        let Some(next) = strip_quote_prefix(rest) else {
            break;
        };
        rest = next;
    }
    rest
}

struct Candidate {
    line: usize,
    depth: usize,
    header: usize,
    /// The cell count of each line that could be a body row, in order.
    rows: Vec<usize>,
}

/// Each header row a wider row below it could widen.
fn candidates(lines: &[String]) -> Vec<Candidate> {
    let mut found = Vec::new();
    let mut line = 0;
    while line + 2 < lines.len() {
        if !lines[line].contains('|') || !lines[line + 1].contains('|') {
            line += 1;
            continue;
        }
        let (depth, header) = strip_all_quotes(&lines[line]);
        let delimiter = unquote(&lines[line + 1], depth);
        if header.contains('|') && delimiter.contains('|') && TABLE_DELIMITER.is_match(delimiter) {
            let rows: Vec<usize> = lines[line + 2..]
                .iter()
                .map(|row| unquote(row, depth))
                .take_while(|body| body.contains('|'))
                .map(cell_count)
                .collect();
            let width = cell_count(header);
            if rows.iter().any(|cells| *cells > width) {
                found.push(Candidate {
                    line,
                    depth,
                    header: width,
                    rows,
                });
            }
        }
        line += 1;
    }
    found
}

/// The row inside `depth` quotes with `text` printed in its first cell.
fn with_marker(line: &str, depth: usize, text: &str) -> String {
    let body = unquote(line, depth);
    let open = ROW_OPEN.find(body).map_or(0, |m| m.end());
    format!(
        "{}{}{text}{}",
        &line[..line.len() - body.len()],
        &body[..open],
        &body[open..]
    )
}

/// How many body rows the table whose first body row printed `text` has, or
/// `None` when none did.
fn body_rows(html: &str, text: &str) -> Option<usize> {
    let at = html.find(text)?;
    let body = html[..at].rfind("<tbody>")?;
    if html[..at]
        .rfind("</tbody>")
        .is_some_and(|close| close > body)
    {
        return None;
    }
    if html[body..at].split("<tr>").count() != 2 {
        return None;
    }
    let end = html[at..]
        .find("</tbody>")
        .map_or(html.len(), |offset| at + offset);
    Some(html[body..end].split("<tr>").count() - 1)
}

/// `widenTables`. A markdown too deep for the tokenizer is left as it is; the
/// parse after this refuses it.
pub fn widen_tables(markdown: &str) -> String {
    if !markdown.contains('|') {
        return markdown.to_owned();
    }
    let mut lines: Vec<String> = markdown.split('\n').map(str::to_owned).collect();
    let found = candidates(&lines);
    if found.is_empty() {
        return markdown.to_owned();
    }
    let mut probe = lines.clone();
    for (index, candidate) in found.iter().enumerate() {
        let row = candidate.line + 2;
        probe[row] = with_marker(&probe[row], candidate.depth, &marker(index));
    }
    let Some(html) = markdown_to_html(&probe.join("\n")) else {
        return markdown.to_owned();
    };
    for (index, candidate) in found.iter().enumerate() {
        let Some(rows) = body_rows(&html, &marker(index)) else {
            continue;
        };
        let width = candidate
            .rows
            .iter()
            .take(rows)
            .copied()
            .fold(candidate.header, usize::max);
        if width == candidate.header {
            continue;
        }
        // The new cells go before the outer pipe, each opening with a space,
        // so a `\` the header ends in never escapes a pipe it did not before.
        let end = lines[candidate.line]
            .trim_end_matches(crate::markdown::frontmatter::js::is_js_whitespace);
        let open = end.strip_suffix('|').unwrap_or(end);
        lines[candidate.line] = format!("{open}{} |", " |".repeat(width - candidate.header));
    }
    lines.join("\n")
}

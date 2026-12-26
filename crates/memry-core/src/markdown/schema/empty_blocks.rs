//! Port of `packages/editor-schema/src/empty-blocks.ts`: a list item or a
//! heading with nothing on its line, read as that empty block.
//!
//! The writer spells an empty bullet `*`, an empty numbered item `1.`, an
//! empty to-do `- [ ]` and an empty heading `#`, but BlockNote's parser wants
//! text after the marker and reads each as a paragraph of the marker. Each
//! such line gets a placeholder word for the parser to hold, and the repair
//! takes it back out.

use std::sync::LazyLock;

use serde_json::Value as Json;

use crate::markdown::frontmatter::js::{is_js_whitespace, js_trim};
use crate::markdown::shared::html_comments::random_process_word;
use crate::markdown::shared::markdown_fences::FenceTracker;

// Per process, so note text does not hold the placeholder.
static PLACEHOLDER: LazyLock<String> =
    LazyLock::new(|| format!("MEMRYEMB{}", random_process_word()));

// Flush left: BlockNote reads an indented `#` as paragraph text (`^#{1,6}[ \t]*$`).
fn is_empty_heading(line: &str) -> bool {
    let b = line.trim_end_matches([' ', '\t']).as_bytes();
    (1..=6).contains(&b.len()) && b.iter().all(|&c| c == b'#')
}

// `^[ \t]*[-*+] \[[ xX]\][ \t]*$`
fn is_empty_todo(line: &str) -> bool {
    let b = line.trim_matches([' ', '\t']).as_bytes();
    b.len() == 5
        && matches!(b[0], b'-' | b'*' | b'+')
        && b[1] == b' '
        && b[2] == b'['
        && matches!(b[3], b' ' | b'x' | b'X')
        && b[4] == b']'
}

// `^[ \t]*(?:[-*+]|[0-9]{1,9}[.)])[ \t]*$` (empty to-do is checked first).
fn is_empty_bare_item(line: &str) -> bool {
    let b = line.trim_matches([' ', '\t']).as_bytes();
    if b.len() == 1 {
        return matches!(b[0], b'-' | b'*' | b'+');
    }
    (2..=10).contains(&b.len())
        && matches!(b[b.len() - 1], b'.' | b')')
        && b[..b.len() - 1].iter().all(u8::is_ascii_digit)
}

// `^[ \t]*(?:[-*+]|[0-9]{1,9}[.)])(?:[ \t]|$)`
fn is_list_item(line: &str) -> bool {
    let b = line.trim_start_matches([' ', '\t']).as_bytes();
    match b.first() {
        Some(b'-' | b'*' | b'+') => b.len() == 1 || matches!(b[1], b' ' | b'\t'),
        Some(b'0'..=b'9') => {
            let digits = b.iter().take_while(|c| c.is_ascii_digit()).count();
            (1..=9).contains(&digits)
                && matches!(b.get(digits), Some(b'.' | b')'))
                && matches!(b.get(digits + 1), None | Some(b' ' | b'\t'))
        }
        _ => false,
    }
}

/// `maskEmptyBlockLines`: `markdown` with a placeholder on each empty item or
/// heading line. An item line counts only after a blank line or another item
/// (after paragraph text, `-` is a setext underline); an empty to-do counts
/// after any line.
pub fn mask_empty_block_lines(markdown: &str) -> String {
    let mut fence = FenceTracker::new();
    let mut out: Option<String> = None;
    let mut prev_line: Option<&str> = None;
    let mut line_start = 0usize;
    for line in markdown.split('\n') {
        let in_fence = fence.consume(line);
        let empty = !in_fence
            && (is_empty_heading(line)
                || is_empty_todo(line)
                || (is_empty_bare_item(line)
                    && prev_line
                        .is_none_or(|prev| js_trim(prev).is_empty() || is_list_item(prev))));
        if empty {
            let newly_created = out.is_none();
            let buf = out.get_or_insert_with(|| {
                let mut s = String::with_capacity(markdown.len() + 32);
                s.push_str(&markdown[..line_start]);
                s
            });
            if !newly_created {
                buf.push('\n');
            }
            buf.push_str(line.trim_end_matches(is_js_whitespace));
            buf.push(' ');
            buf.push_str(PLACEHOLDER.as_str());
        } else if let Some(buf) = out.as_mut() {
            buf.push('\n');
            buf.push_str(line);
        }
        prev_line = Some(line);
        line_start += line.len() + 1;
    }
    out.unwrap_or_else(|| markdown.to_owned())
}

/// `dropEmptyBlockPlaceholders`: `blocks` with every placeholder
/// `mask_empty_block_lines` added taken back out, one the parser left inside
/// text included: a placeholder must never reach the vault file.
pub fn drop_empty_block_placeholders(blocks: &mut [Json]) {
    let spaced = format!(" {}", *PLACEHOLDER);
    for block in blocks {
        if let Some(runs) = block.get_mut("content").and_then(Json::as_array_mut) {
            let alone = runs.len() == 1
                && runs[0].get("type").and_then(Json::as_str) == Some("text")
                && runs[0]
                    .get("text")
                    .and_then(Json::as_str)
                    .is_some_and(|text| js_trim(text) == PLACEHOLDER.as_str());
            if alone {
                runs.clear();
            } else {
                for run in runs.iter_mut() {
                    if let Some(text) = run.get("text").and_then(Json::as_str)
                        && text.contains(PLACEHOLDER.as_str())
                    {
                        let text = text.replace(&spaced, "");
                        run["text"] = Json::String(text);
                    }
                }
            }
        }
        if let Some(children) = block.get_mut("children").and_then(Json::as_array_mut) {
            drop_empty_block_placeholders(children);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::markdown::convert::serialize::serialize_blocks;
    use crate::markdown::schema::callout_types::CalloutTypes;
    use crate::markdown::schema::parse_markdown::parse_markdown_to_blocks_repaired;

    fn reference_mask(markdown: &str) -> String {
        let mut fence = FenceTracker::new();
        let lines: Vec<&str> = markdown.split('\n').collect();
        lines
            .iter()
            .enumerate()
            .map(|(index, line)| {
                if fence.consume(line) {
                    return (*line).to_owned();
                }
                let opens = index == 0
                    || js_trim(lines[index - 1]).is_empty()
                    || is_list_item(lines[index - 1]);
                let empty = is_empty_heading(line)
                    || is_empty_todo(line)
                    || (opens && is_empty_bare_item(line));
                if empty {
                    format!(
                        "{} {}",
                        line.trim_end_matches(is_js_whitespace),
                        *PLACEHOLDER
                    )
                } else {
                    (*line).to_owned()
                }
            })
            .collect::<Vec<_>>()
            .join("\n")
    }

    #[test]
    fn mask_empty_block_lines_keeps_newlines_across_trailing_whitespace() {
        let exact_cases = [
            "#                    \n#",
            "a\n#                    \n#",
            "-                    \n-",
            "- [ ]                    \n- [ ]",
            "1.                    \n1.",
            "a\n\n-                    \n-\n\n#                    \n#",
            "\n#                    \n#",
            "#                    \n",
        ];
        for case in exact_cases {
            let masked = mask_empty_block_lines(case);
            assert_eq!(masked, reference_mask(case), "mismatch on {case:?}");
            assert_eq!(
                masked.split('\n').count(),
                case.split('\n').count(),
                "line count changed on {case:?}"
            );
        }
        // Sweep trailing space counts around `' ' + PLACEHOLDER` length so no
        // trimmed-width coincidence can ever drop a line separator.
        for spaces in 0..=30 {
            let pad = " ".repeat(spaces);
            for case in [
                format!("#{pad}\n#"),
                format!("a\n#{pad}\n#"),
                format!("-{pad}\n-"),
                format!("- [ ]{pad}\n- [ ]"),
                format!("1.{pad}\n1."),
            ] {
                assert_eq!(
                    mask_empty_block_lines(&case),
                    reference_mask(&case),
                    "mismatch at spaces={spaces} on {case:?}"
                );
            }
        }
    }

    #[test]
    fn empty_blocks_with_trailing_spaces_roundtrip_without_placeholder_leak() {
        let callouts = CalloutTypes::default();
        // 41 trailing spaces before a blank line (so `mask_hard_breaks` leaves
        // them intact) followed by two empty blocks makes `buf.len() == line_start`
        // on the final empty line if the newline check compares lengths, fusing
        // two placeholders onto one line and leaking `MEMRYEMB...` into the note.
        let pad41 = " ".repeat(41);
        let pad20 = " ".repeat(20);
        for (case, expected_blocks) in [
            (format!("#{pad41}\n\n#\n#"), 3usize),
            (format!("a\n#{pad41}\n\n#\n#"), 4),
            (format!("-{pad41}\n\n-\n-"), 3),
            (format!("- [ ]{pad41}\n\n- [ ]\n- [ ]"), 3),
            (format!("1.{pad41}\n\n1.\n1."), 3),
            (format!("#{pad20}\n\n#"), 2),
        ] {
            let blocks = parse_markdown_to_blocks_repaired(&case, true, true, true).expect("parse");
            let json = serde_json::to_string(&blocks).expect("json");
            assert!(
                !json.contains("MEMRYEMB"),
                "leaked placeholder in blocks for {case:?}: {json}"
            );
            assert_eq!(
                blocks.len(),
                expected_blocks,
                "wrong block count for {case:?}: {json}"
            );
            let out = serialize_blocks(&blocks, &callouts).expect("serialize");
            assert!(
                !out.contains("MEMRYEMB"),
                "leaked placeholder in serialized markdown for {case:?}: {out:?}"
            );
        }
    }
}

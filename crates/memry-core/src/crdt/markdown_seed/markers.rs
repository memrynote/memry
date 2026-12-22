//! `parseContentWithMarkers` (`blocknote-converter.ts`): the lines of one
//! content piece, read one at a time. A line that opens a construct desktop
//! claims outside BlockNote's parser becomes its block; the lines between go
//! to the parser in one run ([`super::blocks::parse_chunk`]).

use std::borrow::Cow;

use crate::domain::journal_rules::js_trim;

use super::block_starts::{Above, opens_block};
use super::blocks::parse_chunk_with_table_sidecars;
use super::claims::{Claim, callout_at, math_at, quote_at};
use super::comment_nodes::source_lines;
use super::comments::encode;
use super::link_cards;
use super::media::{marker_line, unreadable_file_marker, with_marker_images};
use super::prepare::fence_line;
use super::style::SeedStyle;
use super::table_style::TablePatch;
use super::{SeedBlock, SeedFallback, SeedKind, Unsupported};

enum Sidecar {
    Block(SeedStyle),
    Table(TablePatch),
    Card(link_cards::Display),
}

impl Sidecar {
    fn apply_block_style(self, block: &mut SeedBlock) {
        if let Self::Block(style) = self {
            block.style.merge(style);
        }
    }
}

pub(super) fn parse_content(
    text: &str,
    out: &mut Vec<SeedBlock>,
    fallbacks: &mut Vec<SeedFallback>,
) {
    let mut buffer: Vec<Cow<str>> = Vec::new();
    let mut fence = FenceTracker::default();
    let mut above = Above::default();
    let mut pending = Vec::new();
    let lines: Vec<&str> = text.split('\n').collect();
    let mut index = 0;
    while index < lines.len() {
        let line = lines[index];
        let inside_fence = fence.consume(line);
        // A file marker whose JSON does not read keeps its bytes as a comment,
        // which is no claim and no marker.
        if !inside_fence && let Some(trimmed) = unreadable_file_marker(line) {
            above.take(&lines, index, buffer.is_empty());
            buffer.push(Cow::Owned(line.replacen(trimmed, &encode(trimmed), 1)));
            index += 1;
            continue;
        }
        // Desktop reads style markers even inside a fence: the marker splits
        // the parser buffer, but does not close the line scanner's fence.
        let trimmed = js_trim(line);
        let sidecar = SeedStyle::from_line(trimmed)
            .map(Sidecar::Block)
            .or_else(|| TablePatch::from_line(trimmed).map(Sidecar::Table))
            .or_else(|| link_cards::marker(trimmed).map(Sidecar::Card));
        if let Some(sidecar) = sidecar {
            flush(&mut buffer, out, fallbacks, &mut pending, true);
            pending.push((line, sidecar));
            index += 1;
            continue;
        }
        if !inside_fence {
            let at_paragraph_start = index == 0
                || js_trim(lines[index - 1]).is_empty()
                || (buffer.is_empty() && !pending.is_empty());
            // A claim also stands where BlockNote opens a block of its own
            // (`block_starts`): the canonical form's blank line makes a
            // paragraph start of it on the next seed. A bare `[!info]` still
            // wants one: under text it is that text.
            let at_block_start =
                at_paragraph_start || opens_block(&lines, index, index - buffer.len(), &above);
            let claimed = claim_at(&lines, index, at_paragraph_start, at_block_start);
            if !matches!(claimed, Ok(None)) {
                flush(&mut buffer, out, fallbacks, &mut pending, false);
            }
            match claimed {
                Ok(Some((mut block, end))) => {
                    if matches!(
                        block.kind,
                        SeedKind::File(_)
                            | SeedKind::YoutubeEmbed { .. }
                            | SeedKind::Bookmark { .. }
                            | SeedKind::Whiteboard { .. }
                    ) {
                        pending.clear();
                    }
                    for (_, patch) in pending.drain(..) {
                        patch.apply_block_style(&mut block);
                    }
                    out.push(block);
                    for consumed in &lines[index + 1..end] {
                        fence.consume(consumed);
                    }
                    index = end;
                    continue;
                }
                Ok(None) => {}
                Err((Unsupported(reason), end)) => {
                    let kept: Vec<String> = lines[index..end]
                        .iter()
                        .flat_map(|line| source_lines(line))
                        .collect();
                    let start = out.len();
                    keep_pending_literal(out, fallbacks, start, &mut pending);
                    out.extend(kept.iter().map(|line| SeedBlock::literal(line)));
                    fallbacks.push(SeedFallback {
                        reason,
                        lines: kept,
                    });
                    for consumed in &lines[index + 1..end] {
                        fence.consume(consumed);
                    }
                    index = end;
                    continue;
                }
            }
        }
        above.take(&lines, index, buffer.is_empty());
        buffer.push(Cow::Borrowed(line));
        index += 1;
    }
    flush(&mut buffer, out, fallbacks, &mut pending, false);
}

fn flush<'a>(
    buffer: &mut Vec<Cow<'a, str>>,
    out: &mut Vec<SeedBlock>,
    fallbacks: &mut Vec<SeedFallback>,
    pending: &mut Vec<(&'a str, Sidecar)>,
    before_marker: bool,
) {
    if buffer.is_empty() {
        return;
    }
    let start = out.len();
    let chunk = buffer.join("\n");
    // Trim only the marker seam, not whitespace-only code lines or other
    // buffers whose parsing this path already ships.
    let chunk = if before_marker || !pending.is_empty() {
        chunk.trim_matches('\n')
    } else {
        &chunk
    };
    let first_is_literal = parse_buffer(chunk, out, fallbacks, pending);
    buffer.clear();
    if first_is_literal {
        keep_pending_literal(out, fallbacks, start, pending);
    } else if let Some(first) = out.get_mut(start) {
        // The last card replaces all settings. Scan the paragraph only once.
        if let Some(display) = pending.iter().rev().find_map(|(_, patch)| match patch {
            Sidecar::Card(display) => Some(display),
            _ => None,
        }) {
            link_cards::apply(display, first);
        }
        for (_, patch) in pending.drain(..) {
            patch.apply_block_style(first);
        }
    } else {
        pending.clear();
    }
}

fn keep_pending_literal(
    out: &mut Vec<SeedBlock>,
    fallbacks: &mut Vec<SeedFallback>,
    start: usize,
    pending: &mut Vec<(&str, Sidecar)>,
) {
    if !pending.is_empty() {
        let lines: Vec<String> = pending.drain(..).map(|(line, _)| line.to_owned()).collect();
        out.splice(
            start..start,
            lines.iter().map(|line| SeedBlock::literal(line)),
        );
        fallbacks.push(SeedFallback {
            reason: "style marker above a block kept as text",
            lines,
        });
    }
}

/// One unclaimed buffer: the parser's blocks, with each image that is a marker
/// line made that block. One whose address this port cannot decide keeps the
/// buffer's lines as literal text.
fn parse_buffer(
    chunk: &str,
    out: &mut Vec<SeedBlock>,
    fallbacks: &mut Vec<SeedFallback>,
    pending: &[(&str, Sidecar)],
) -> bool {
    let table_sidecars: Vec<_> = pending
        .iter()
        .filter_map(|(_, sidecar)| match sidecar {
            Sidecar::Table(table) => Some(table),
            Sidecar::Block(_) | Sidecar::Card(_) => None,
        })
        .collect();
    let (mut blocks, mut found) = (Vec::new(), Vec::new());
    let first_is_literal =
        parse_chunk_with_table_sidecars(chunk, &mut blocks, &mut found, &table_sidecars);
    match with_marker_images(&mut blocks) {
        Ok(()) => {
            out.append(&mut blocks);
            fallbacks.append(&mut found);
            first_is_literal
        }
        Err(Unsupported(reason)) => {
            let kept: Vec<String> = chunk.split('\n').flat_map(source_lines).collect();
            let first_is_literal = !kept.is_empty();
            out.extend(kept.iter().map(|line| SeedBlock::literal(line)));
            fallbacks.push(SeedFallback {
                reason,
                lines: kept,
            });
            first_is_literal
        }
    }
}

/// What desktop claims at `lines[index]`, in its order: a callout, a math
/// block, a structured quote, then a one-line marker. An unsupported claim
/// carries the index its run ends at; its lines stay literal. A quoted callout,
/// a quote and a math block want a block start; a bare callout a paragraph's.
fn claim_at(
    lines: &[&str],
    index: usize,
    at_paragraph_start: bool,
    at_block_start: bool,
) -> Result<Option<Claim>, (Unsupported, usize)> {
    let run_end = || {
        let mut end = index + 1;
        while lines.get(end).is_some_and(|line| !js_trim(line).is_empty()) {
            end += 1;
        }
        end
    };
    if let Some(claim) = callout_at(
        lines,
        index,
        if lines[index].starts_with('>') {
            at_block_start
        } else {
            at_paragraph_start
        },
    )
    .map_err(|e| (e, run_end()))?
    {
        return Ok(Some(claim));
    }
    if let Some(claim) = math_at(lines, index, at_block_start) {
        return Ok(Some(claim));
    }
    if at_block_start && let Some(claim) = quote_at(lines, index).map_err(|e| (e, run_end()))? {
        return Ok(Some(claim));
    }
    match marker_line(lines[index]) {
        Ok(found) => Ok(found.map(|block| (block, index + 1))),
        Err(unsupported) => Err((unsupported, index + 1)),
    }
}

/// `createFenceTracker` (`shared/markdown-fences.ts`).
#[derive(Debug, Default)]
pub(super) struct FenceTracker {
    open: Option<(char, usize)>,
}

impl FenceTracker {
    /// Whether `line` is inside a fence, its opening and closing lines
    /// included.
    pub(super) fn consume(&mut self, line: &str) -> bool {
        self.consume_ticked(line, false)
    }

    /// [`Self::consume`], where `ticked_info` opens a backtick fence whose
    /// info string holds a backtick, as BlockNote's parser does where it
    /// starts a block (`createFenceTracker`'s `tickedInfo`).
    pub(super) fn consume_ticked(&mut self, line: &str, ticked_info: bool) -> bool {
        let Some((fence_char, length, rest)) = fence_line(line) else {
            return self.open.is_some();
        };
        match self.open {
            None => {
                if fence_char == '`' && rest.contains('`') && !ticked_info {
                    return false;
                }
                self.open = Some((fence_char, length));
            }
            Some((open_char, open_length)) => {
                if fence_char == open_char && length >= open_length && js_trim(rest).is_empty() {
                    self.open = None;
                }
            }
        }
        true
    }
}

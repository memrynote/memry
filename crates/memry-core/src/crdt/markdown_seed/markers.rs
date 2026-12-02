//! `parseContentWithMarkers` (`blocknote-converter.ts`): the lines of one
//! content piece, read one at a time. A line that opens a construct desktop
//! claims outside BlockNote's parser becomes its block; the lines between go
//! to the parser in one run ([`super::blocks::parse_chunk`]). A colour or
//! alignment marker line sets props on the next block either path writes
//! ([`super::sidecars`]).

use std::borrow::Cow;

use crate::domain::journal_rules::js_trim;

use super::block_starts::{Above, opens_block};
use super::blocks::parse_chunk;
use super::claims::{Claim, callout_at, math_at, quote_at};
use super::comment_nodes::source_lines;
use super::comments::encode;
use super::media::{marker_line, unreadable_file_marker, with_marker_images};
use super::prepare::fence_line;
use super::sidecars::Patch;
use super::{SeedBlock, SeedFallback, SeedKind, Unsupported};

pub(super) fn parse_content(
    text: &str,
    out: &mut Vec<SeedBlock>,
    fallbacks: &mut Vec<SeedFallback>,
) {
    let mut buffer: Vec<Cow<str>> = Vec::new();
    let mut fence = FenceTracker::default();
    let mut above = Above::default();
    let mut pending = Pending::default();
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
        // Not fence-guarded, as desktop's is not (`parseContentWithMarkers`): a
        // marker line inside a fence is read as a marker, and splits the fence.
        if let Some(patch) = Patch::of_line(js_trim(line)) {
            flush(&mut buffer, out, fallbacks, &mut pending);
            pending.push(js_trim(line), patch);
            index += 1;
            continue;
        }
        if !inside_fence {
            let at_paragraph_start = index == 0
                || js_trim(lines[index - 1]).is_empty()
                || (buffer.is_empty() && !pending.lines.is_empty());
            // A claim also stands where BlockNote opens a block of its own
            // (`block_starts`): the canonical form's blank line makes a
            // paragraph start of it on the next seed. A bare `[!info]` still
            // wants one: under text it is that text.
            let at_block_start =
                at_paragraph_start || opens_block(&lines, index, index - buffer.len(), &above);
            let claimed = claim_at(&lines, index, at_paragraph_start, at_block_start);
            if !matches!(claimed, Ok(None)) {
                flush(&mut buffer, out, fallbacks, &mut pending);
            }
            match claimed {
                Ok(Some((block, end))) => {
                    let start = out.len();
                    let marker_line_block = block.kind.is_marker_line_block();
                    out.push(block);
                    if marker_line_block {
                        pending = Pending::default();
                    } else {
                        pending.apply(out, start, false, fallbacks);
                    }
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
                    out.extend(kept.iter().map(|line| SeedBlock::literal(line)));
                    fallbacks.push(SeedFallback {
                        reason,
                        lines: kept,
                    });
                    pending.apply(out, start, true, fallbacks);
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
    flush(&mut buffer, out, fallbacks, &mut pending);
}

impl SeedKind {
    /// A block a marker line makes (a file, YouTube, bookmark or whiteboard
    /// line). Desktop's custom-block-marker branch of `parseContentWithMarkers`
    /// pushes it and clears `pending`, so the colour and alignment lines above
    /// it are dropped, not applied.
    fn is_marker_line_block(&self) -> bool {
        matches!(
            self,
            Self::File(_)
                | Self::YoutubeEmbed { .. }
                | Self::Bookmark { .. }
                | Self::Whiteboard { .. }
        )
    }
}

/// `flushBuffer`: the buffer's blocks, the pending marker lines set on the
/// first of them.
fn flush(
    buffer: &mut Vec<Cow<str>>,
    out: &mut Vec<SeedBlock>,
    fallbacks: &mut Vec<SeedFallback>,
    pending: &mut Pending,
) {
    if buffer.is_empty() {
        return;
    }
    let (start, kept_before) = (out.len(), fallbacks.len());
    // `parseMarkdownWithNestingMarkers` cuts the newlines off both ends of the
    // buffer (`trimEdgeNewlines`), so a lone indented line is one line again
    // for `fenceIndentedCodeBlocks`.
    parse_buffer(buffer.join("\n").trim_matches('\n'), out, fallbacks);
    buffer.clear();
    let kept_literal = fallbacks.len() > kept_before;
    pending.apply(out, start, kept_literal, fallbacks);
}

/// The marker lines read since the last block (`pending` of
/// `parseContentWithMarkers`), each with its patch.
#[derive(Default)]
struct Pending {
    patches: Vec<Patch>,
    lines: Vec<String>,
}

impl Pending {
    fn push(&mut self, line: &str, patch: Patch) {
        self.patches.push(patch);
        self.lines.push(line.to_owned());
    }

    /// `applyPending` on the first block written from `start` on, each patch
    /// in the order its line came. It drops the lines when no block follows;
    /// keeps them literal on `Unsupported` or when the write kept lines
    /// literal.
    fn apply(
        &mut self,
        out: &mut Vec<SeedBlock>,
        start: usize,
        kept_literal: bool,
        fallbacks: &mut Vec<SeedFallback>,
    ) {
        let Pending { patches, lines } = std::mem::take(self);
        if lines.is_empty() || start >= out.len() {
            return;
        }
        let patched = if kept_literal {
            Err(Unsupported("marker line above a block kept as text"))
        } else {
            let mut block = out[start].clone();
            patches
                .into_iter()
                .try_for_each(|patch| patch.apply(&mut block))
                .map(|()| block)
        };
        match patched {
            Ok(block) => out[start] = block,
            Err(Unsupported(reason)) => {
                out.splice(
                    start..start,
                    lines.iter().map(|line| SeedBlock::literal(line)),
                );
                fallbacks.push(SeedFallback { reason, lines });
            }
        }
    }
}

/// One unclaimed buffer: the parser's blocks, with each image that is a marker
/// line made that block. One whose address this port cannot decide keeps the
/// buffer's lines as literal text.
fn parse_buffer(chunk: &str, out: &mut Vec<SeedBlock>, fallbacks: &mut Vec<SeedFallback>) {
    let (mut blocks, mut found) = (Vec::new(), Vec::new());
    parse_chunk(chunk, &mut blocks, &mut found);
    match with_marker_images(&mut blocks) {
        Ok(()) => {
            out.append(&mut blocks);
            fallbacks.append(&mut found);
        }
        Err(Unsupported(reason)) => {
            let kept: Vec<String> = chunk.split('\n').flat_map(source_lines).collect();
            out.extend(kept.iter().map(|line| SeedBlock::literal(line)));
            fallbacks.push(SeedFallback {
                reason,
                lines: kept,
            });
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

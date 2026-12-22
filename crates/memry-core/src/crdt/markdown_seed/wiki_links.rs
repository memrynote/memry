//! `[[target]]` and `[[target|alias]]` text made `wikiLink` nodes once the
//! blocks exist, as Electron 100f1d33f9 does (`normalizeWikiLinks`,
//! `editor-schema/src/inline/wiki-link-normalize.ts`, run by
//! `prepareFragmentSeed`).
//!
//! BlockNote holds a run as one text item, its line breaks as `\n` and adjacent
//! runs of one style merged, so the pieces of one style are read as one run
//! here. An unmarked run promotes every link in it. A marked run promotes only
//! when the link is the whole run, and the node carries the marks; any other
//! marked run stays text (#1439). A link run (`[x](u)`) is a `link` item in
//! BlockNote, not text, and stays as it is.

use crate::domain::journal_rules::js_trim;

use super::link_cards::{LinkSize, WikiLink};
use super::{SeedBlock, SeedInline, SeedKind, SeedMarks};

pub(super) fn promote(blocks: &mut [SeedBlock]) {
    for block in blocks {
        if block.literal {
            continue;
        }
        match &mut block.kind {
            SeedKind::CodeBlock { .. } | SeedKind::Diagram => {}
            SeedKind::Table { rows, .. } => {
                for cell in rows.iter_mut().flat_map(|row| row.cells.iter_mut()) {
                    promote_content(&mut cell.content);
                }
            }
            _ => promote_content(&mut block.content),
        }
        promote(&mut block.children);
    }
}

fn run_piece(piece: &SeedInline) -> Option<(&str, &SeedMarks)> {
    match piece {
        SeedInline::Text { text, marks } if marks.link.is_none() => Some((text, marks)),
        SeedInline::HardBreak { marks } if marks.link.is_none() => Some(("\n", marks)),
        _ => None,
    }
}

fn promote_content(content: &mut Vec<SeedInline>) {
    if !content
        .iter()
        .any(|piece| matches!(piece, SeedInline::Text { text, .. } if text.contains('[')))
    {
        return;
    }
    let pieces = std::mem::take(content);
    let mut at = 0;
    while at < pieces.len() {
        let Some((_, marks)) = run_piece(&pieces[at]) else {
            content.push(pieces[at].clone());
            at += 1;
            continue;
        };
        let end = (at..pieces.len())
            .find(|&index| run_piece(&pieces[index]).is_none_or(|(_, other)| other != marks))
            .unwrap_or(pieces.len());
        let text: String = pieces[at..end]
            .iter()
            .filter_map(run_piece)
            .map(|(text, _)| text)
            .collect();
        match split(&text, marks) {
            Some(split) => push_split(content, split, marks),
            None => content.extend_from_slice(&pieces[at..end]),
        }
        at = end;
    }
}

enum Segment<'a> {
    Text(&'a str),
    Link(WikiLink),
}

/// `splitTextWithWikiLinks`: the run as text and nodes, or `None` when it
/// stays as it is.
fn split<'a>(text: &'a str, marks: &SeedMarks) -> Option<Vec<Segment<'a>>> {
    let whole_run_only = marks.bold || marks.italic || marks.strike || marks.code;
    let mut segments = Vec::new();
    let mut last = 0;
    for (start, end, target, alias) in matches(text, whole_run_only) {
        if start > last {
            segments.push(Segment::Text(&text[last..start]));
        }
        segments.push(Segment::Link(WikiLink {
            target: target.to_owned(),
            alias: alias.to_owned(),
            marks: marks.clone(),
            size: LinkSize::None,
            cover: false,
            preview: false,
        }));
        last = end;
    }
    if segments.is_empty() {
        return None;
    }
    if last < text.len() {
        segments.push(Segment::Text(&text[last..]));
    }
    Some(segments)
}

/// Both seed representations use the same ranges and mark-preservation rule.
pub(crate) fn matches(
    text: &str,
    whole_run_only: bool,
) -> impl Iterator<Item = (usize, usize, &str, &str)> {
    let mut scanner = Scanner::new(text);
    let mut from = 0;
    std::iter::from_fn(move || {
        while let Some(found) = text[from..].find("[[") {
            let start = from + found;
            from = start + 1;
            let Some((end, target, alias)) = scanner.link_at(start) else {
                continue;
            };
            from = end;
            let target = js_trim(target);
            if target.is_empty() {
                continue;
            }
            if whole_run_only && (start, end) != (0, text.len()) {
                return None;
            }
            return Some((start, end, target, js_trim(alias)));
        }
        None
    })
}

/// `[[target]]` or `[[target|alias]]`, the target holding no `]`, `|` or
/// line break and the alias no `]` or line break (`wiki-link-normalize.ts`,
/// `scanWikiLinks`). Every `[[` of a run is tried in turn, so the next `]`,
/// `|` and `\n` are kept and moved only forward: each is found once, and a
/// line of `[[` that never closes is read in linear time.
struct Scanner<'a> {
    text: &'a str,
    close: Next,
    pipe: Next,
    line: Next,
}

/// The first `byte` at or after the last position asked, or the text's end.
/// Asked positions only grow, so a cached answer past the new one is still
/// the first.
struct Next {
    byte: u8,
    at: Option<usize>,
}

#[cfg(test)]
thread_local! {
    static SCANNED: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

impl Next {
    fn from(&mut self, text: &str, from: usize) -> usize {
        match self.at {
            Some(at) if at >= from => at,
            _ => {
                let at = text.as_bytes()[from..]
                    .iter()
                    .position(|&byte| byte == self.byte)
                    .map_or(text.len(), |offset| from + offset);
                #[cfg(test)]
                SCANNED.set(SCANNED.get() + at - from + usize::from(at < text.len()));
                self.at = Some(at);
                at
            }
        }
    }
}

impl<'a> Scanner<'a> {
    fn new(text: &'a str) -> Self {
        let next = |byte| Next { byte, at: None };
        Self {
            text,
            close: next(b']'),
            pipe: next(b'|'),
            line: next(b'\n'),
        }
    }

    /// The link at `start`: its end, target and alias. Every search starts
    /// at the body, so the cached positions only move forward: the alias's
    /// `]` is the first `]` after the body, since the target holds none.
    fn link_at(&mut self, start: usize) -> Option<(usize, &'a str, &'a str)> {
        let text = self.text;
        let body = start + 2;
        let close = self.close.from(text, body);
        let line = self.line.from(text, body);
        let target_end = close.min(self.pipe.from(text, body)).min(line);
        if target_end == body || target_end == line {
            return None;
        }
        let target = &text[body..target_end];
        let rest = &text[target_end..];
        if rest.starts_with("]]") {
            return Some((target_end + 2, target, ""));
        }
        let alias_start = target_end + 1;
        if !rest.starts_with('|')
            || close == alias_start
            || line < close
            || !text[close..].starts_with("]]")
        {
            return None;
        }
        Some((close + 2, target, &text[alias_start..close]))
    }
}

/// The segments as the seed's pieces: each `\n` of a text segment is a hard
/// break with the run's marks again.
fn push_split(content: &mut Vec<SeedInline>, segments: Vec<Segment<'_>>, marks: &SeedMarks) {
    for segment in segments {
        match segment {
            Segment::Link(link) => content.push(SeedInline::WikiLink(link)),
            Segment::Text(text) => {
                for (index, line) in text.split('\n').enumerate() {
                    if index > 0 {
                        content.push(SeedInline::HardBreak {
                            marks: marks.clone(),
                        });
                    }
                    if !line.is_empty() {
                        content.push(SeedInline::Text {
                            text: line.to_owned(),
                            marks: marks.clone(),
                        });
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(text: &str, marks: SeedMarks) -> SeedInline {
        SeedInline::Text {
            text: text.to_owned(),
            marks,
        }
    }

    #[test]
    fn each_delimiter_search_reads_each_byte_at_most_once() {
        for input in [
            "[[a".repeat(2048),
            "[[a|b".repeat(2048),
            "[[a|b".repeat(2048) + "]]",
        ] {
            memry_test_kit::assert_steps_at_most(
                "wiki delimiters",
                || SCANNED.get(),
                3 * input.len(),
                || {
                    let _ = split(&input, &SeedMarks::default());
                },
            );
        }
    }

    fn bold() -> SeedMarks {
        SeedMarks {
            bold: true,
            ..SeedMarks::default()
        }
    }

    fn promoted(mut content: Vec<SeedInline>) -> Vec<SeedInline> {
        promote_content(&mut content);
        content
    }

    fn link(target: &str, alias: &str, marks: SeedMarks) -> SeedInline {
        SeedInline::WikiLink(WikiLink {
            target: target.to_owned(),
            alias: alias.to_owned(),
            marks,
            size: LinkSize::None,
            cover: false,
            preview: false,
        })
    }

    #[test]
    fn an_unmarked_run_promotes_every_link_and_keeps_the_text_around() {
        let content = promoted(vec![text(
            "See [[A]] and [[ B | b ]].",
            SeedMarks::default(),
        )]);
        assert_eq!(
            content,
            vec![
                text("See ", SeedMarks::default()),
                link("A", "", SeedMarks::default()),
                text(" and ", SeedMarks::default()),
                link("B", "b", SeedMarks::default()),
                text(".", SeedMarks::default()),
            ]
        );
    }

    #[test]
    fn a_marked_run_promotes_only_when_the_link_is_the_whole_run() {
        assert_eq!(
            promoted(vec![text("[[A]]", bold())]),
            vec![link("A", "", bold())]
        );
        let phrase = vec![text("See [[A]]", bold())];
        assert_eq!(promoted(phrase.clone()), phrase);
    }

    #[test]
    fn a_line_break_inside_a_marked_run_keeps_the_run_whole() {
        let run = vec![
            text("[[A]]", bold()),
            SeedInline::HardBreak { marks: bold() },
            text("more", bold()),
        ];
        assert_eq!(promoted(run.clone()), run);
    }

    #[test]
    fn a_link_run_and_a_link_without_a_target_stay_text() {
        let linked = SeedMarks {
            link: Some("https://x.example".to_owned()),
            ..SeedMarks::default()
        };
        let run = vec![
            text("[[A]]", linked),
            text(" [[ ]] [[|a]]", SeedMarks::default()),
        ];
        assert_eq!(promoted(run.clone()), run);
    }

    #[test]
    fn the_pattern_takes_a_bracket_inside_the_target_as_desktops_does() {
        let link_at = |text| Scanner::new(text).link_at(0);
        assert_eq!(link_at("[[[A]]"), Some((6, "[A", "")));
        assert_eq!(link_at("[[A|b|c]]"), Some((9, "A", "b|c")));
        assert_eq!(link_at("[[A]b]]"), None);
        assert_eq!(link_at("[[A|]]"), None);
    }

    #[test]
    fn a_code_run_promotes_only_when_the_link_is_the_whole_run() {
        let code = SeedMarks {
            code: true,
            ..SeedMarks::default()
        };
        assert_eq!(
            promoted(vec![text("[[D]]", code.clone())]),
            vec![link("D", "", code.clone())]
        );
        let phrase = vec![text("see [[D]]", code)];
        assert_eq!(promoted(phrase.clone()), phrase);
    }

    #[test]
    fn a_line_break_ends_a_target_or_an_alias() {
        let run = vec![
            text("See [[A", SeedMarks::default()),
            SeedInline::HardBreak {
                marks: SeedMarks::default(),
            },
            text("B]] [[C|d", SeedMarks::default()),
            SeedInline::HardBreak {
                marks: SeedMarks::default(),
            },
            text("e]] x", SeedMarks::default()),
        ];
        assert_eq!(promoted(run.clone()), run);
    }
}

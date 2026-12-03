//! `[[target]]` and `[[target|alias]]` text made `wikiLink` nodes once the
//! blocks exist, as desktop's seed does (`normalizeWikiLinks`,
//! `editor-schema/src/inline/wiki-link-normalize.ts`, run by
//! `prepareFragmentSeed`; chapter 12 §12.1.1.4).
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
        match &mut block.kind {
            SeedKind::CodeBlock { .. } | SeedKind::Diagram => {}
            SeedKind::Table { rows } => {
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
        .any(|piece| matches!(piece, SeedInline::Text { text, .. } if text.contains("[[")))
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
    let mut from = 0;
    while let Some(found) = text[from..].find("[[") {
        let start = from + found;
        let Some((end, target, alias)) = link_at(text, start) else {
            from = start + 1;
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
        if start > last {
            segments.push(Segment::Text(&text[last..start]));
        }
        segments.push(Segment::Link(WikiLink {
            target: target.to_owned(),
            alias: js_trim(alias).to_owned(),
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

/// `WIKI_LINK_PATTERN`, `/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g`, matched at
/// `start`: its end, target and alias. Each class is greedy and cannot hold
/// the character that follows it, so the match needs no backtracking.
fn link_at(text: &str, start: usize) -> Option<(usize, &str, &str)> {
    let body = start + 2;
    let target_end = body + text[body..].find([']', '|']).unwrap_or(text.len() - body);
    if target_end == body {
        return None;
    }
    let target = &text[body..target_end];
    let rest = &text[target_end..];
    if rest.starts_with("]]") {
        return Some((target_end + 2, target, ""));
    }
    let alias_start = target_end + 1;
    if !rest.starts_with('|') {
        return None;
    }
    let alias_end = alias_start + text[alias_start..].find(']')?;
    if alias_end == alias_start || !text[alias_end..].starts_with("]]") {
        return None;
    }
    Some((alias_end + 2, target, &text[alias_start..alias_end]))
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
        assert_eq!(link_at("[[[A]]", 0), Some((6, "[A", "")));
        assert_eq!(link_at("[[A|b|c]]", 0), Some((9, "A", "b|c")));
        assert_eq!(link_at("[[A]b]]", 0), None);
        assert_eq!(link_at("[[A|]]", 0), None);
    }
}

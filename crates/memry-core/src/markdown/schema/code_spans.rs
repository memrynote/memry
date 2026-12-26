//! Port of `packages/editor-schema/src/inline/code-spans.ts`: the code spans
//! BlockNote's inline parser reads in one text, found as it finds them, left to
//! right, one token at a time.
//!
//! At each character the parser tries an escape, a code span, an image, a
//! link, a strike, a bold run and an italic run, in that order, and the first
//! that closes takes everything up to its closer. A run's text and a link's
//! label are then parsed on their own, so a backtick inside one pairs only with
//! a backtick in the same text. A link's address is read as written. Each
//! forward scan of a text is answered from one pass over it ([`Closers`]).
//! Offsets are UTF-16 units, as in the TypeScript; every marker is ASCII.

use std::collections::HashMap;

/// What a backslash escapes in `parseInline`, besides a line break.
const ESCAPABLE: &[u8] = b"\\`*_{}[]()#+-.!~|>";
/// How deep runs and labels nest before the scan stops reading inside them.
const MAX_NESTING: usize = 100;
/// The lengths of a delimiter run `parseInline` tries, longest first.
const RUN_LENGTHS: [usize; 3] = [3, 2, 1];

const fn unit(c: u8) -> u16 {
    c as u16
}

/// JS `/\w/` without the `u` flag: ASCII letters, digits and `_`.
fn is_word(c: u16) -> bool {
    c < 128 && ((c as u8).is_ascii_alphanumeric() || c == unit(b'_'))
}

/// The forward scans of one text, `text[from, to)`.
struct Closers<'a> {
    text: &'a [u16],
    from: usize,
    to: usize,
    escaped: Option<Vec<bool>>,
    pairs: HashMap<u16, Vec<Option<usize>>>,
    delimiters: HashMap<(u16, usize), Vec<Option<usize>>>,
}

impl<'a> Closers<'a> {
    fn new(text: &'a [u16], from: usize, to: usize) -> Self {
        Self {
            text,
            from,
            to,
            escaped: None,
            pairs: HashMap::new(),
            delimiters: HashMap::new(),
        }
    }

    fn escapes(&mut self) -> &[bool] {
        let (text, from, to) = (self.text, self.from, self.to);
        self.escaped.get_or_insert_with(|| {
            let mut escaped = vec![false; to - from];
            let mut at = from;
            while at < to {
                if text[at] == unit(b'\\') && at + 1 < to {
                    escaped[at + 1 - from] = true;
                    at += 2;
                } else {
                    at += 1;
                }
            }
            escaped
        })
    }

    /// `findClosingBracket` or `findClosingParen` from the `open` at `at`.
    fn closing(&mut self, at: usize, open: u8, close: u8) -> Option<usize> {
        if !self.pairs.contains_key(&unit(open)) {
            let (text, from, to) = (self.text, self.from, self.to);
            let escaped = self.escapes().to_vec();
            let mut pairs = vec![None; to - from];
            let mut stack = Vec::new();
            for i in from..to {
                if escaped[i - from] {
                    continue;
                }
                if text[i] == unit(open) {
                    stack.push(i);
                } else if text[i] == unit(close)
                    && let Some(opener) = stack.pop()
                {
                    pairs[opener - from] = Some(i);
                }
            }
            self.pairs.insert(unit(open), pairs);
        }
        self.pairs[&unit(open)][at - self.from]
    }

    /// The closer `parseDelimited` finds for the `len` copies of `char` at `at`.
    fn delimiter(&mut self, at: usize, char: u16, len: usize) -> Option<usize> {
        if !self.delimiters.contains_key(&(char, len)) {
            let (from, to) = (self.from, self.to);
            let escaped = self.escapes().to_vec();
            let mut next = vec![None; to - from + 1];
            for j in (from..to).rev() {
                next[j - from] = if self.closes(j, char, len, &escaped) {
                    Some(j)
                } else {
                    next[j + 1 - from]
                };
            }
            self.delimiters.insert((char, len), next);
        }
        self.delimiters[&(char, len)]
            .get(at + len + 1 - self.from)
            .copied()
            .flatten()
    }

    fn closes(&self, j: usize, char: u16, len: usize, escaped: &[bool]) -> bool {
        let (text, from, to) = (self.text, self.from, self.to);
        if j <= from || j + len > to || escaped[j - from] {
            return false;
        }
        if (0..len).any(|k| text[j + k] != char) {
            return false;
        }
        let before = text[j - 1];
        if before == unit(b' ') || before == unit(b'\t') {
            return false;
        }
        if len > 1 {
            return true;
        }
        let part_of_run = (before == char && !(j - from >= 2 && text[j - 2] == unit(b'\\')))
            || (j + len < to && text[j + len] == char);
        !part_of_run
    }
}

struct SpanScan<'a> {
    text: &'a [u16],
    /// The maximal runs of backticks: their starts, by length, in order.
    runs: HashMap<usize, Vec<usize>>,
    spans: &'a mut Vec<(usize, usize)>,
}

impl SpanScan<'_> {
    /// The start of the first run of exactly `width` backticks at or after
    /// `from` that ends by `to`.
    fn closer_of(&self, width: usize, from: usize, to: usize) -> Option<usize> {
        let starts = self.runs.get(&width)?;
        let low = starts.partition_point(|&start| start < from);
        starts.get(low).copied().filter(|start| start + width <= to)
    }

    /// `parseInlineCode` from the backtick at `at`: pushes the span and returns
    /// where it ends, or returns the end of the run, which is then text.
    fn code(&mut self, at: usize, to: usize) -> usize {
        let mut end = at + 1;
        while end < to && self.text[end] == unit(b'`') {
            end += 1;
        }
        for width in (1..=end - at).rev() {
            if let Some(close) = self.closer_of(width, end, to) {
                self.spans.push((end - width, close + width));
                return close + width;
            }
        }
        end
    }

    /// `tryImage` or `tryLink` at `at` (the `[`): where it ends.
    fn bracketed(
        &mut self,
        closers: &mut Closers,
        at: usize,
        to: usize,
        depth: usize,
        image: bool,
    ) -> Option<usize> {
        let label_end = closers.closing(at, b'[', b']')?;
        if label_end + 1 >= to || self.text[label_end + 1] != unit(b'(') {
            return None;
        }
        let end = closers.closing(label_end + 1, b'(', b')')?;
        if !image && depth < MAX_NESTING {
            self.scan(at + 1, label_end, depth + 1);
        }
        Some(end + 1)
    }

    /// `parseDelimited` for the `len` copies of the character at `at`.
    fn delimited(
        &mut self,
        closers: &mut Closers,
        at: usize,
        len: usize,
        to: usize,
        depth: usize,
    ) -> Option<usize> {
        let open = at + len;
        if open >= to || self.text[open] == unit(b' ') || self.text[open] == unit(b'\t') {
            return None;
        }
        let close = closers.delimiter(at, self.text[at], len)?;
        if depth < MAX_NESTING {
            self.scan(open, close, depth + 1);
        }
        Some(close + len)
    }

    fn run(&self, at: usize, len: usize, to: usize) -> bool {
        at + len <= to && (1..len).all(|k| self.text[at + k] == self.text[at])
    }

    fn intraword(&self, at: usize, len: usize, from: usize, to: usize) -> bool {
        at > from && at + len < to && is_word(self.text[at - 1]) && is_word(self.text[at + len])
    }

    fn scan(&mut self, from: usize, to: usize, depth: usize) {
        let text = self.text;
        let mut closers = Closers::new(text, from, to);
        let mut at = from;
        while at < to {
            let ch = text[at];
            let mut end = None;
            if ch == unit(b'\\') {
                if at + 1 < to {
                    let next = text[at + 1];
                    if next == unit(b'\n') || (next < 128 && ESCAPABLE.contains(&(next as u8))) {
                        end = Some(at + 2);
                    }
                }
            } else if ch == unit(b'`') {
                end = Some(self.code(at, to));
            } else if ch == unit(b'!') && at + 1 < to && text[at + 1] == unit(b'[') {
                end = self.bracketed(&mut closers, at + 1, to, depth, true);
            } else if ch == unit(b'[') {
                end = self.bracketed(&mut closers, at, to, depth, false);
            } else if ch == unit(b'~') {
                if self.run(at, 2, to) {
                    end = self.delimited(&mut closers, at, 2, to, depth);
                }
            } else if ch == unit(b'*') || ch == unit(b'_') {
                for len in RUN_LENGTHS {
                    if !self.run(at, len, to)
                        || (ch == unit(b'_') && self.intraword(at, len, from, to))
                    {
                        continue;
                    }
                    end = self.delimited(&mut closers, at, len, to, depth);
                    if end.is_some() {
                        break;
                    }
                }
            }
            at = end.unwrap_or(at + 1);
        }
    }
}

/// `codeSpansIn`: the code spans of `text[from, to)`, read left to right as
/// BlockNote's parser reads them, pushed in order.
pub fn code_spans_in(text: &[u16], from: usize, to: usize, spans: &mut Vec<(usize, usize)>) {
    let mut runs: HashMap<usize, Vec<usize>> = HashMap::new();
    let mut at = from;
    while at < to {
        if text[at] != unit(b'`') {
            at += 1;
            continue;
        }
        let mut end = at + 1;
        while end < to && text[end] == unit(b'`') {
            end += 1;
        }
        runs.entry(end - at).or_default().push(at);
        at = end;
    }
    if !runs.is_empty() {
        SpanScan { text, runs, spans }.scan(from, to, 0);
    }
}

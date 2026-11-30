//! The code spans of one line as the parser pairs its backtick runs
//! (`nextTick`, `tickRunEnd` and `TickRuns` in
//! `packages/shared/src/markdown-code.ts`). Offsets are bytes of the line; a
//! backtick and the spaces before a fence are one byte and one UTF-16 unit.

use std::collections::HashMap;

/// The first backtick at or after `from` that no backslash escapes. A
/// `legacy` read takes every backtick, as builds before the parser's reading did.
pub(super) fn next_tick(line: &str, from: usize, legacy: bool) -> Option<usize> {
    let bytes = line.as_bytes();
    let mut at = from + line.get(from..)?.find('`')?;
    if legacy {
        return Some(at);
    }
    loop {
        let slashes = bytes[..at]
            .iter()
            .rev()
            .take_while(|b| **b == b'\\')
            .count();
        if slashes % 2 == 0 {
            return Some(at);
        }
        at = at + 1 + line[at + 1..].find('`')?;
    }
}

pub(super) fn tick_run_end(line: &str, tick: usize) -> usize {
    tick + line.as_bytes()[tick..]
        .iter()
        .take_while(|b| **b == b'`')
        .count()
}

/// The backtick runs of one line, found once, so that every opener asks what
/// follows it in log time instead of reading the line again.
pub(super) struct TickRuns {
    starts: Vec<usize>,
    ends: Vec<usize>,
    /// The runs of each width, as indexes into `starts`.
    by_width: HashMap<usize, Vec<usize>>,
    /// Whether the line opens with up to three spaces, then the run at `starts[0]`.
    fence_lead: usize,
    legacy: bool,
}

impl TickRuns {
    pub(super) fn new(line: &str, legacy: bool) -> Self {
        let mut runs = Self {
            starts: Vec::new(),
            ends: Vec::new(),
            by_width: HashMap::new(),
            fence_lead: line.bytes().take_while(|b| *b == b' ').count(),
            legacy,
        };
        let mut from = 0;
        while let Some(found) = line[from..].find('`') {
            let at = from + found;
            let end = tick_run_end(line, at);
            runs.by_width
                .entry(end - at)
                .or_default()
                .push(runs.starts.len());
            runs.starts.push(at);
            runs.ends.push(end);
            from = end;
        }
        runs
    }

    /// The index of the run that holds the backtick at `tick`.
    fn run_at(&self, tick: usize) -> usize {
        self.starts
            .partition_point(|start| *start <= tick)
            .saturating_sub(1)
    }

    /// The first run of `width` backticks after run `k`, as an index.
    fn first_after(&self, width: usize, k: usize) -> Option<usize> {
        let same = self.by_width.get(&width)?;
        same.get(same.partition_point(|index| *index <= k)).copied()
    }

    /// `[start, end)` of the code span that opens in the run of backticks at
    /// `tick`, or `None` when the run is text. The parser reads a run of `n` as
    /// a span closed by the next run of exactly `n`; with none, it retries from
    /// each later backtick of the run against the shorter run left (`a``x b`c`
    /// is `a`, a span `x b`, then `c`). A run of three or more that opens the
    /// line is a fence's, which pairs only with a run of its own length.
    pub(super) fn span_at(&self, tick: usize) -> Option<(usize, usize)> {
        let k = self.run_at(tick);
        let run_end = self.ends[k];
        let length = run_end - tick;
        if self.legacy {
            let close = self.first_after(length, k)?;
            return Some((tick, self.starts[close] + length));
        }
        let fence_opener = length >= 3 && tick <= 3 && self.fence_lead >= tick;
        let shortest = if fence_opener { length } else { 1 };
        (shortest..=length).rev().find_map(|width| {
            let close = self.first_after(width, k)?;
            Some((run_end - width, self.starts[close] + width))
        })
    }
}

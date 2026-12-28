//! The character diff behind `ReplaceText`: which spans of a block's flattened
//! text change, with each inline node (U+FFFC) as an anchor no span crosses
//! unless the user removed that node.

use std::ops::Range;

use super::text::INLINE_NODE_PLACEHOLDER;

/// The span `from` and `to` differ in, by common prefix and suffix: the start,
/// the end of the span in `from`, and the end of the span in `to`.
pub(super) fn changed_span(from: &[char], to: &[char]) -> (usize, usize, usize) {
    let prefix = from
        .iter()
        .zip(to.iter())
        .take_while(|(a, b)| a == b)
        .count();
    let suffix = from[prefix..]
        .iter()
        .rev()
        .zip(to[prefix..].iter().rev())
        .take_while(|(a, b)| a == b)
        .count();
    (prefix, from.len() - suffix, to.len() - suffix)
}

/// The spans that turn `current` into `wanted`, front to back: each pairs a
/// range of `current` to replace with a range of `wanted`.
///
/// One prefix-and-suffix span would cover every node between the first and
/// the last change, and deleting the span deletes those nodes even when the
/// user kept them: `a￼b￼c` to `ab￼cX` is one span `￼b￼c` to `b￼cX`, and a
/// node is never rebuilt from a placeholder, so chip B was lost. Instead the
/// changed middle is split at the nodes both texts keep, and each gap between
/// two kept nodes is its own prefix-and-suffix span. A block without nodes is
/// one span, as before.
pub(super) fn changed_spans(
    current: &[char],
    wanted: &[char],
) -> Vec<(Range<usize>, Range<usize>)> {
    let (start, current_end, wanted_end) = changed_span(current, wanted);
    let kept = kept_nodes(&current[start..current_end], &wanted[start..wanted_end]);
    let mut spans = Vec::new();
    let (mut from_current, mut from_wanted) = (start, start);
    let boundaries = kept
        .into_iter()
        .map(|(at_current, at_wanted)| (start + at_current, start + at_wanted))
        .chain([(current_end, wanted_end)]);
    for (to_current, to_wanted) in boundaries {
        let gap_current = &current[from_current..to_current];
        let gap_wanted = &wanted[from_wanted..to_wanted];
        let (prefix, removed_end, inserted_end) = changed_span(gap_current, gap_wanted);
        if prefix < removed_end || prefix < inserted_end {
            spans.push((
                from_current + prefix..from_current + removed_end,
                from_wanted + prefix..from_wanted + inserted_end,
            ));
        }
        // Past the kept node; the final boundary is the end and is not read.
        (from_current, from_wanted) = (to_current + 1, to_wanted + 1);
    }
    spans
}

/// Above this many table cells the alignment pairs nodes by order instead.
const ALIGNMENT_CELL_LIMIT: usize = 1 << 20;

/// The nodes `current` and `wanted` both keep, as index pairs in order.
fn kept_nodes(current: &[char], wanted: &[char]) -> Vec<(usize, usize)> {
    let cur_nodes: Vec<usize> = current
        .iter()
        .enumerate()
        .filter_map(|(i, c)| is_node(c).then_some(i))
        .collect();
    if cur_nodes.is_empty() {
        return Vec::new();
    }
    let want_nodes: Vec<usize> = wanted
        .iter()
        .enumerate()
        .filter_map(|(i, c)| is_node(c).then_some(i))
        .collect();
    if want_nodes.is_empty() {
        return Vec::new();
    }
    // Every node is `INLINE_NODE_PLACEHOLDER` with weight `min(rows, columns) + 1`,
    // which strictly exceeds the sum of all non-node character weights. When both
    // slices contain the same number of nodes, every optimal alignment in `common`
    // pairs all of them in order, making their positional zip uniquely optimal.
    if cur_nodes.len() == want_nodes.len() {
        return cur_nodes.into_iter().zip(want_nodes).collect();
    }
    common(current, wanted)
        .into_iter()
        .filter(|&(at, _)| is_node(&current[at]))
        .collect()
}

fn is_node(character: &char) -> bool {
    *character == INLINE_NODE_PLACEHOLDER
}

/// The characters `from` and `to` share, as index pairs in order: a longest
/// common subsequence in which one node outweighs every character, so as
/// many nodes are kept as `to` still spells and none is given up to keep a
/// character; the characters then pick which nodes those are. The shell
/// cannot make a node, so `to` never holds more nodes than it saw.
fn common(from: &[char], to: &[char]) -> Vec<(usize, usize)> {
    let (rows, columns) = (from.len(), to.len());
    if (rows + 1).saturating_mul(columns + 1) > ALIGNMENT_CELL_LIMIT {
        // A rewrite this large is a paste, not typing: keep the first nodes
        // in order, so no more nodes are deleted than the shell removed.
        let positions = |text: &[char]| -> Vec<usize> {
            (0..text.len())
                .filter(|&index| is_node(&text[index]))
                .collect()
        };
        return positions(from).into_iter().zip(positions(to)).collect();
    }

    // Bounded by the cell limit: the score fits in u32.
    let node_weight = rows.min(columns) as u32 + 1;
    let weight = |character: &char| if is_node(character) { node_weight } else { 1 };
    let width = columns + 1;
    // best[i * width + j]: the best score aligning from[i..] with to[j..].
    let mut best = vec![0u32; (rows + 1) * width];
    for i in (0..rows).rev() {
        for j in (0..columns).rev() {
            let mut score = best[(i + 1) * width + j].max(best[i * width + j + 1]);
            if from[i] == to[j] {
                score = score.max(weight(&from[i]) + best[(i + 1) * width + j + 1]);
            }
            best[i * width + j] = score;
        }
    }
    let mut pairs = Vec::new();
    let (mut i, mut j) = (0, 0);
    while i < rows && j < columns {
        let here = best[i * width + j];
        if from[i] == to[j] && here == weight(&from[i]) + best[(i + 1) * width + j + 1] {
            pairs.push((i, j));
            (i, j) = (i + 1, j + 1);
        } else if here == best[(i + 1) * width + j] {
            i += 1;
        } else {
            j += 1;
        }
    }
    pairs
}

/// The shell's edit, `base` to `wanted`, replayed on the live block `current`.
///
/// A shell holding unsaved typing does not see a peer's edit that merged in
/// the meantime, so its `wanted` lacks it; diffing `wanted` against the live
/// block would delete it. So this is a three-way merge: each live character
/// is traced to the `base` character it is (`changed_spans`) or marked the
/// peer's (two nodes beside each other cannot be told apart: a placeholder
/// carries no id, so a stale delete of one may take its neighbour), and the
/// user's own edit, `base` to `wanted` as its smallest set of deletes and
/// inserts, is replayed on those. The peer's text and nodes stay where the
/// peer put them, even inside text the user retyped: `hello world` typed to
/// `Ahello worldB` over a peer's link after `hello ` is `Ahello ￼worldB`.
/// A user's delete removes the base text it covered and never the peer's,
/// and a user's insert at the peer's place lands after the peer's text.
pub(super) fn rebase(base: &[char], current: &[char], wanted: &[char]) -> Vec<char> {
    // The base index each live character is, `None` for the peer's.
    let mut origin: Vec<Option<usize>> = Vec::with_capacity(current.len());
    let mut from_base = 0;
    for (removed, inserted) in changed_spans(base, current) {
        origin.extend((from_base..removed.start).map(Some));
        origin.extend(inserted.map(|_| None));
        from_base = removed.end;
    }
    origin.extend((from_base..base.len()).map(Some));

    // The user's edit: which base characters go, and what goes in before
    // which base index.
    let (start, base_end, wanted_end) = changed_span(base, wanted);
    let kept = common(&base[start..base_end], &wanted[start..wanted_end])
        .into_iter()
        .map(|(at_base, at_wanted)| (start + at_base, start + at_wanted));
    let mut deleted = vec![false; base.len()];
    let mut inserts: Vec<(usize, &[char])> = Vec::new();
    let (mut next_base, mut next_wanted) = (start, start);
    for (at_base, at_wanted) in kept.chain([(base_end, wanted_end)]) {
        deleted[next_base..at_base].fill(true);
        if next_wanted < at_wanted {
            inserts.push((next_base, &wanted[next_wanted..at_wanted]));
        }
        (next_base, next_wanted) = (at_base + 1, at_wanted + 1);
    }

    let mut out = Vec::with_capacity(current.len() + wanted.len());
    let mut inserts = inserts.into_iter().peekable();
    for (character, origin) in current.iter().zip(origin) {
        if let Some(at) = origin {
            while let Some((_, text)) = inserts.next_if(|(before, _)| *before <= at) {
                out.extend_from_slice(text);
            }
            if deleted[at] {
                continue;
            }
        }
        out.push(*character);
    }
    for (_, text) in inserts {
        out.extend_from_slice(text);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dp_kept_nodes(current: &[char], wanted: &[char]) -> Vec<(usize, usize)> {
        if !current.iter().any(is_node) || !wanted.iter().any(is_node) {
            return Vec::new();
        }
        common(current, wanted)
            .into_iter()
            .filter(|&(at, _)| is_node(&current[at]))
            .collect()
    }

    struct Rng(u64);

    impl Rng {
        fn next(&mut self) -> u64 {
            let mut x = self.0;
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            self.0 = x;
            x
        }

        fn range(&mut self, bound: usize) -> usize {
            (self.next() as usize) % bound
        }
    }

    const ALPHABET: &[char] = &['a', 'b', 'c', 'd', ' ', 'é', '日', '😀'];

    fn random_slice(rng: &mut Rng, len: usize, node_count: usize) -> Vec<char> {
        let mut out: Vec<char> = (0..len)
            .map(|_| ALPHABET[rng.range(ALPHABET.len())])
            .collect();
        let placed = node_count.min(len);
        let mut positions: Vec<usize> = (0..len).collect();
        for i in 0..placed {
            let pick = i + rng.range(len - i);
            positions.swap(i, pick);
            out[positions[i]] = INLINE_NODE_PLACEHOLDER;
        }
        out
    }

    #[test]
    fn kept_nodes_matches_dp_across_5000_randomized_cases() {
        let mut rng = Rng(0x5EED_0067_CAFE_BABEu64);
        // 3,500 equal-node-count cases (exercising the O(N) zip fast path)
        // plus 1,500 unequal / zero-node cases (exercising the fallback + empty guards).
        for case in 0..5_000usize {
            let cur_len = rng.range(80);
            let want_len = rng.range(80);
            let (cur_nodes, want_nodes) = if case < 3_500 {
                let max_k = cur_len.min(want_len).min(12);
                let k = if max_k == 0 { 0 } else { 1 + rng.range(max_k) };
                (k, k)
            } else {
                let kc = rng.range(cur_len.min(10) + 1);
                let kw = rng.range(want_len.min(10) + 1);
                (kc, kw)
            };
            let cur = random_slice(&mut rng, cur_len, cur_nodes);
            let want = random_slice(&mut rng, want_len, want_nodes);
            assert_eq!(
                kept_nodes(&cur, &want),
                dp_kept_nodes(&cur, &want),
                "case={case} cur={cur:?} want={want:?}"
            );
        }
    }

    #[test]
    fn kept_nodes_handles_adjacent_edge_and_large_equal_node_blocks() {
        let n = INLINE_NODE_PLACEHOLDER;
        for (cur, want) in [
            (vec![], vec![]),
            (vec![n], vec![n]),
            (vec![n, n, n], vec![n, n, n]),
            (vec!['a', n, 'b', n, 'c'], vec!['x', 'y', n, n, 'z']),
            (vec![n, 'a', 'b', 'c'], vec!['a', 'b', 'c', n]),
            (vec![n, n, 'a', 'b'], vec!['a', 'b', n]),
        ] {
            assert_eq!(kept_nodes(&cur, &want), dp_kept_nodes(&cur, &want));
        }
        // Above ALIGNMENT_CELL_LIMIT (1024 * 1024 = 1M): fast path returns exact positions.
        let mut big_a = vec!['a'; 1_200];
        let mut big_b = vec!['b'; 1_300];
        for (a, b) in [(5, 10), (400, 500), (1_199, 1_299)] {
            big_a[a] = n;
            big_b[b] = n;
        }
        assert_eq!(
            kept_nodes(&big_a, &big_b),
            vec![(5, 10), (400, 500), (1_199, 1_299)]
        );
    }
}

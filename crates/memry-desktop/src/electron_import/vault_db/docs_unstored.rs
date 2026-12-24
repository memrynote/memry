//! Electron's unstored write mark (`writeback-baseline.ts`, #5698), as `docs::file_hash` reads
//! it from `note_cache.pending_write_hash`.

use std::collections::BTreeMap;
use std::ops::Range;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use yrs::updates::decoder::Decode as _;
use yrs::{ClientID, Snapshot};

/// The prefix of Electron's unstored mark in `note_cache.pending_write_hash` (`UNSTORED_FILE`,
/// `note-crud.ts:26`): a write-back wrote the file from a doc its store may not hold (#5698).
pub(super) const UNSTORED_FILE: &str = "unstored-file";

/// Electron's `takesUnstoredFile` (`writeback-baseline.ts`): whether the file on disk, under the
/// row's unstored `mark`, may hold text the store lacks. The mark records the snapshot of the
/// doc state serialized into the marked write (`unstored-file:<hash>:<snapshot>:<snapshot of the
/// bytes under content_hash>`). The file is the doc's own only when its hash has a recorded
/// snapshot that `held`, the stored doc, covers; a mark this build cannot read (the bare mark
/// of an earlier build of #5698) takes the file in.
pub(super) fn takes_unstored_file(
    mark: &str,
    cached: &str,
    on_disk: &str,
    held: &Snapshot,
) -> bool {
    let Some((hash, snapshot, baseline)) = parse_unstored_mark(mark) else {
        return true;
    };
    let written = match on_disk {
        _ if on_disk == hash => Some(snapshot),
        _ if on_disk == cached => baseline,
        _ => None,
    };
    written.is_none_or(|written| !covers(held, &written))
}

/// Electron's `parseUnstoredMark`: the marked write's hash, its snapshot and the snapshot of the
/// bytes under `content_hash` (none when the mark's last part is empty).
fn parse_unstored_mark(mark: &str) -> Option<(&str, Snapshot, Option<Snapshot>)> {
    let mut parts = mark.split(':');
    let (Some(UNSTORED_FILE), Some(hash), Some(snapshot), Some(baseline), None) = (
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
    ) else {
        return None;
    };
    if hash.is_empty() {
        return None;
    }
    let baseline = match baseline {
        "" => None,
        part => Some(decode_snapshot(part)?),
    };
    Some((hash, decode_snapshot(snapshot)?, baseline))
}

/// A base64 Yjs snapshot (`Y.encodeSnapshot`: delete set, then state vector, v1).
fn decode_snapshot(part: &str) -> Option<Snapshot> {
    let base64 = |b: u8| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'=');
    if part.len() < 4 || !part.bytes().all(base64) {
        return None;
    }
    Snapshot::decode_v1(&STANDARD.decode(part).ok()?).ok()
}

/// Electron's `docCovers`: whether `held` holds every insert and delete of `marked`.
fn covers(held: &Snapshot, marked: &Snapshot) -> bool {
    let mut deleted: BTreeMap<ClientID, Vec<Range<u32>>> = BTreeMap::new();
    for (client, ranges) in held.delete_set.iter() {
        let mut sorted: Vec<Range<u32>> = ranges.iter().cloned().collect();
        sorted.sort_by_key(|range| range.start);
        let merged = deleted.entry(*client).or_default();
        for range in sorted {
            match merged.last_mut() {
                Some(last) if range.start <= last.end => last.end = last.end.max(range.end),
                _ => merged.push(range),
            }
        }
    }
    marked
        .state_map
        .iter()
        .all(|(client, clock)| held.state_map.get(client) >= *clock)
        && marked.delete_set.iter().all(|(client, ranges)| {
            let held = deleted.get(client).map(Vec::as_slice).unwrap_or_default();
            ranges.iter().all(|range| {
                held.iter()
                    .any(|d| d.start <= range.start && range.end <= d.end)
            })
        })
}

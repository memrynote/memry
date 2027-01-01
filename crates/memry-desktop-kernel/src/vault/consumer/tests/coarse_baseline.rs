//! A whole-second binary's bytes are read under the rows' lane only at a kept size and up to
//! the cap (`Applier::coarse_baseline`): a copy in progress, which grows at every fact, and a
//! large file are never read there.

use super::*;

/// A whole second, as a coarse-mtime disk stamps every write inside it.
const TICK_MS: i64 = 1_700_000_000_000;
/// One byte past `apply::read::BASELINE_MAX_BYTES`.
const PAST_CAP: u64 = 16 * 1024 * 1024 + 1;

fn added(f: &Fixture, rel: &str) -> String {
    let size = std::fs::metadata(f.root.join(rel)).unwrap().len();
    let step = f.applier.apply(VaultEvent::Added {
        path: rel.into(),
        file_type: FileType::Pdf,
        size,
        modified_ms: TICK_MS,
        content_hash: None,
    });
    assert_eq!(step, Step::Done);
    only_note(f, rel)
}

/// The watcher's change of `rel` as it is on disk, stamped in the tick.
fn changed_in_tick(f: &Fixture, note_id: &str, rel: &str) {
    let size = std::fs::metadata(f.root.join(rel)).unwrap().len();
    let step = f.applier.apply(VaultEvent::Changed {
        note_id: note_id.into(),
        path: rel.into(),
        content_hash: None,
        size,
        modified_ms: TICK_MS,
    });
    assert_eq!(step, Step::Done);
}

fn baseline(f: &Fixture, rel: &str) -> Option<String> {
    f.row(rel).expect("a row").file_hash
}

#[test]
fn a_delayed_change_cannot_move_a_note_back_to_its_old_path() {
    for (old, new) in [("Scan.pdf", "Receipt.pdf"), ("Scan.md", "Receipt.md")] {
        let mut f = fixture();
        let id = if old.ends_with(".pdf") {
            f.write(old, "");
            added(&f, old)
        } else {
            f.write(old, "landed");
            assert_eq!(f.added(old), Step::Done);
            only_note(&f, old)
        };
        f.write(old, "landed");
        let delayed = VaultEvent::Changed {
            note_id: id.clone(),
            path: old.into(),
            content_hash: None,
            size: 6,
            modified_ms: TICK_MS,
        };
        std::fs::rename(f.root.join(old), f.root.join(new)).unwrap();
        assert!(f.rows.rename(f.session(), &id, new).unwrap());
        if old.ends_with(".md") {
            // A copy at the old path matches the read-back fast path.
            f.write(old, "landed");
        }
        f.facts();
        assert_eq!(f.applier.apply(delayed), Step::Done);
        assert!(f.row(old).is_none(), "stale change reclaimed {old}");
        assert_eq!(only_note(&f, new), id);
        assert!(f.facts().is_empty());
        {
            let lane = f.rows.lane_of(f.session()).unwrap();
            lane.check_free(old).unwrap();
            assert_eq!(lane.check_free(new).unwrap_err().existing_note_id, id);
        }

        f.write(new, "edited locally");
        changed_in_tick(&f, &id, new);
        assert_eq!(f.row(new).unwrap().file_size, Some(14));
        assert!(matches!(f.facts().as_slice(), [Applied::Changed { path, .. }] if path == new));
    }
}

#[test]
fn a_whole_second_binary_is_read_only_at_a_kept_size_under_the_cap() {
    let mut f = fixture();
    f.write("doc.pdf", "first");
    let id = added(&f, "doc.pdf");
    assert_eq!(baseline(&f, "doc.pdf"), None, "a new file is not read");

    // A copy in progress: each fact has a new size, and none reads the file.
    for bytes in ["first bytes", "first bytes, and more"] {
        f.write("doc.pdf", bytes);
        changed_in_tick(&f, &id, "doc.pdf");
        assert_eq!(baseline(&f, "doc.pdf"), None, "{bytes}");
    }
    f.facts();

    // The size kept: its bytes are read, the row keeps them, and the same bytes again are no
    // change.
    changed_in_tick(&f, &id, "doc.pdf");
    assert!(baseline(&f, "doc.pdf").is_some());
    f.facts();
    changed_in_tick(&f, &id, "doc.pdf");
    assert_eq!(f.facts(), []);

    // Past the cap, a kept size is not read either.
    std::fs::File::create(f.root.join("big.pdf"))
        .unwrap()
        .set_len(PAST_CAP)
        .unwrap();
    let big = added(&f, "big.pdf");
    changed_in_tick(&f, &big, "big.pdf");
    assert_eq!(baseline(&f, "big.pdf"), None);
}

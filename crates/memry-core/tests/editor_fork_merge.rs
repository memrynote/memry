//! A window's edit of a forked body lands behind a merge that copies every later root's blocks to
//! the end of the first and deletes the later roots (`api/editor/fork.rs`). y-prosemirror's first
//! write after a window mounts the note deletes every root but the first; behind the merge that
//! delete takes no text, here or on the device that wrote the later root.

#![cfg(feature = "markdown")]

use std::sync::Arc;

use memry_core::api::editor::{EditorError, Origin};
use memry_core::sync::body_debt;
use memry_test_kit::on_small_stack;
use yrs::updates::decoder::Decode as _;
use yrs::{
    StateVector, Text as _, TransactionMut, XmlFragment as _, XmlFragmentRef, XmlOut, XmlTextRef,
};

use crate::editor_fork_exact::{block, debt, group, listen, server_row};
use crate::editor_support::{Fixture, Replica, fixture};

/// A's seed, B's seed, and the edit B made after it: the server's rows of a forked body.
fn seeds_and_edit() -> [Vec<u8>; 3] {
    let seed_a = Replica::new(9).root(Some("block-a"), "words of a");
    let b = Replica::new(10);
    let (seed_b, text) = b.write(|txn, body| {
        let group = group(txn, body);
        block(txn, &group, "block-b", "words of b")
    });
    let (later, ()) = b.write(|txn, _| text.insert(txn, text.len(txn), " and a week of edits"));
    [seed_a, seed_b, later]
}

fn stored(f: &Fixture, note: &str, rows: &[Vec<u8>]) {
    for (seq, row) in (1..).zip(rows) {
        server_row(f, note, seq, row);
    }
}

/// A window's first write after it mounts `state`: every root after the first deleted.
fn first_write(state: &[u8]) -> Vec<u8> {
    let window = Replica::from_state(1, state);
    window
        .write(|txn, body| {
            let later = body.len(txn) - 1;
            body.remove_range(txn, 1, later);
        })
        .0
}

fn reopened(f: &Fixture, note: &str) -> Replica {
    Replica::from_state(2, &f.editor.open(note, "reader").expect("open").state)
}

/// Red without the merge: the delete took B's root, and B's text with its week of edits was gone
/// here and, once the delete reached it, on B.
#[test]
fn a_windows_delete_of_a_later_root_keeps_its_text_here_and_on_the_other_device() {
    let f = fixture();
    let note = f.note();
    let rows = seeds_and_edit();
    stored(&f, &note, &rows);
    let device_b = Replica::new(12);
    rows.iter().for_each(|row| device_b.apply(row));
    let heard = listen(&f, &note);
    let delete = first_write(&f.editor.open(&note, "main").expect("open").state);

    let applied = f
        .editor
        .apply_update(&note, &delete, "main")
        .expect("lands");

    let here = reopened(&f, &note);
    for words in ["words of a", "words of b and a week of edits"] {
        assert!(here.text().contains(words), "{words}: {}", here.text());
    }
    assert_eq!(here.roots(), 1);
    let local = f.local_blobs(&note);
    for update in local.iter().chain([&delete]) {
        device_b.apply(update);
    }
    // `get_string` and the state vector's encoding follow a `HashMap`'s order: compared by content.
    assert_eq!(device_b.roots(), 1);
    for words in ["words of a", "words of b and a week of edits"] {
        assert!(
            device_b.text().contains(words),
            "{words}: {}",
            device_b.text()
        );
    }
    let held = |replica: &Replica| StateVector::decode_v1(&replica.state_vector()).expect("sv");
    assert_eq!(held(&device_b), held(&here));
    assert!(applied.is_some(), "told as an edit, so the file is written");
    assert_eq!(
        local.len(),
        1,
        "the merge; the delete changes nothing behind it"
    );
    assert_eq!(f.queued(&note), 1);
    let heard = heard.lock().unwrap().clone();
    assert_eq!(heard, vec![(local[0].clone(), Origin::System)]);
}

/// The text of the first block of the first root.
fn first_text(txn: &mut TransactionMut<'_>, body: &XmlFragmentRef) -> XmlTextRef {
    let element = |out: Option<XmlOut>| match out {
        Some(XmlOut::Element(element)) => element,
        _ => panic!("an element"),
    };
    let group = element(body.get(txn, 0));
    let container = element(group.get(txn, 0));
    let paragraph = element(container.get(txn, 0));
    match paragraph.get(txn, 0) {
        Some(XmlOut::Text(text)) => text,
        _ => panic!("a text"),
    }
}

/// A window's edit may wait for an earlier one the host does not hold yet. Its deletes apply at
/// once, so the merge goes ahead of it; once the earlier edit lands, both integrate into the
/// first root, and nothing of either root is lost.
#[test]
fn an_edit_waiting_for_an_earlier_one_is_merged_ahead_of_and_integrates_later() {
    let f = fixture();
    let note = f.note();
    stored(&f, &note, &seeds_and_edit());
    let window = Replica::from_state(1, &f.editor.open(&note, "main").expect("open").state);
    let (earlier, ()) = window.write(|txn, body| {
        let text = first_text(txn, body);
        text.insert(txn, text.len(txn), " typed");
    });
    let (waiting, ()) = window.write(|txn, body| {
        let text = first_text(txn, body);
        text.insert(txn, text.len(txn), " then more");
        let later = body.len(txn) - 1;
        body.remove_range(txn, 1, later);
    });

    f.editor
        .apply_update(&note, &waiting, "main")
        .expect("lands");
    assert_eq!(
        f.local_blobs(&note).len(),
        2,
        "the merge, then the waiting edit"
    );
    let waited = reopened(&f, &note).text();
    assert!(!waited.contains("then more"), "the edit waits: {waited}");
    f.editor
        .apply_update(&note, &earlier, "main")
        .expect("lands");

    let here = reopened(&f, &note);
    assert_eq!(here.roots(), 1);
    for words in [
        "words of a typed then more",
        "words of b and a week of edits",
    ] {
        assert!(here.text().contains(words), "{words}: {}", here.text());
    }
}

/// A pull stores the server's log page by page with the debt standing: B's edit may still be to
/// come, and a merge now would copy B's root without it, the edit landing later in a deleted root.
/// Red without the debt check in `fork::incomplete`: the edit merged on the first rows, and the week of edits was lost.
#[test]
fn an_owed_fork_refuses_the_edit_and_merges_once_the_pull_lands() {
    let f = fixture();
    let note = f.note();
    let rows = seeds_and_edit();
    stored(&f, &note, &rows[..2]);
    debt(&f, &note, body_debt::owe);
    let opened = f.editor.open(&note, "main").expect("open");
    assert_eq!(
        opened.read_only, None,
        "an owed body holding text opens writable"
    );
    let delete = first_write(&opened.state);

    let refused = f.editor.apply_update(&note, &delete, "main");

    assert!(
        matches!(refused, Err(EditorError::BodyNotPulled { .. })),
        "{refused:?}"
    );
    assert!(f.local_blobs(&note).is_empty(), "nothing stored");
    server_row(&f, &note, 3, &rows[2]);
    debt(&f, &note, body_debt::settle);
    // The window opens the note again and sends what it holds beyond it: the same delete.
    f.editor.open(&note, "main").expect("reopen");
    f.editor
        .apply_update(&note, &delete, "main")
        .expect("lands");
    let here = reopened(&f, &note);
    assert_eq!(here.roots(), 1);
    assert!(
        here.text().contains("words of b and a week of edits"),
        "{}",
        here.text()
    );
}

/// B's edit of its root is parked here behind a row this device lacks, so a merge now would copy
/// B's root without it, and the edit would land later in a deleted root. Red without the missing
/// updates check in `fork::incomplete`: the text after the relaunch was `words of a` and
/// `words of b`, and B's edits were lost.
#[test]
fn an_edit_parked_in_a_later_root_survives_the_window_edit() {
    let f = fixture();
    let note = f.note();
    let seed_a = Replica::new(9).root(Some("block-a"), "words of a");
    let b = Replica::new(10);
    let (seed_b, text) = b.write(|txn, body| {
        let g = group(txn, body);
        block(txn, &g, "block-b", "words of b")
    });
    let (missing, ()) = b.write(|txn, _| text.insert(txn, text.len(txn), " then more"));
    let (parked, ()) = b.write(|txn, _| text.insert(txn, text.len(txn), " and more still"));
    server_row(&f, &note, 1, &seed_a);
    server_row(&f, &note, 2, &seed_b);
    server_row(&f, &note, 3, &parked);
    let delete = first_write(&f.editor.open(&note, "main").expect("open").state);
    let _ = f.editor.apply_update(&note, &delete, "main");
    server_row(&f, &note, 4, &missing);
    let f = f.relaunch();
    let here = reopened(&f, &note);
    assert!(
        here.text().contains("words of b then more and more still"),
        "{}",
        here.text()
    );

    // With the row in, the window's next mount merges the whole root ahead of its edit.
    let delete = first_write(&f.editor.open(&note, "main").expect("open").state);
    f.editor
        .apply_update(&note, &delete, "main")
        .expect("lands");
    let here = reopened(&f, &note);
    assert_eq!(here.roots(), 1);
    for words in ["words of a", "words of b then more and more still"] {
        assert!(here.text().contains(words), "{words}: {}", here.text());
    }
}

/// y-prosemirror deletes a first root its schema cannot build. Behind the merge that root holds
/// every root's text: the edit is dropped, the merge kept and told to every other window, and the
/// window that sent it fenced until it opens the note again.
#[test]
fn an_edit_deleting_the_first_root_is_dropped_and_its_window_fenced() {
    let f = fixture();
    let note = f.note();
    stored(&f, &note, &seeds_and_edit());
    let heard = listen(&f, &note);
    let opened = f.editor.open(&note, "main").expect("open");
    let window = Replica::from_state(1, &opened.state);
    let (delete_first, ()) = window.write(|txn, body| body.remove_range(txn, 0, 1));

    let dropped = f.editor.apply_update(&note, &delete_first, "main");

    assert!(
        matches!(dropped, Err(EditorError::Dropped { .. })),
        "{dropped:?}"
    );
    let local = f.local_blobs(&note);
    assert_eq!(local.len(), 1, "the merge alone");
    let heard = heard.lock().unwrap().clone();
    assert_eq!(
        heard,
        vec![(local[0].clone(), Origin::Local("main".into()))]
    );
    let fenced = f
        .editor
        .apply_update(&note, &first_write(&opened.state), "main");
    assert!(
        matches!(fenced, Err(EditorError::Purged { .. })),
        "{fenced:?}"
    );
    let reopened = f.editor.open(&note, "main").expect("reopen");
    let window = Replica::from_state(3, &reopened.state);
    assert_eq!(window.roots(), 1);
    assert!(window.text().contains("words of a"), "{}", window.text());
    assert!(
        window.text().contains("a week of edits"),
        "{}",
        window.text()
    );
    let edit = window.set_foreign("key", "value");
    let applied = f.editor.apply_update(&note, &edit, "main").expect("lands");
    assert!(applied.is_some(), "the reopened window edits again");
}

/// The merge writes under a client hashed from what it copies, never from the device or the note:
/// two devices merging one fork write the same items, and the second merge to arrive adds nothing.
#[test]
fn two_devices_merging_one_fork_write_the_same_merge() {
    let rows = seeds_and_edit();
    let merges: Vec<Vec<u8>> = (0..2)
        .map(|_| {
            let f = fixture();
            let note = f.note();
            stored(&f, &note, &rows);
            let delete = first_write(&f.editor.open(&note, "main").expect("open").state);
            f.editor
                .apply_update(&note, &delete, "main")
                .expect("lands");
            f.local_blobs(&note).remove(0)
        })
        .collect();
    let replica = Replica::new(12);
    rows.iter().for_each(|row| replica.apply(row));

    replica.apply(&merges[0]);
    let once = replica.full_state();
    replica.apply(&merges[1]);

    assert_eq!(replica.full_state(), once, "the second merge adds nothing");
    assert_eq!(replica.roots(), 1);
}

/// A later root that is an exact copy of the first is only deleted; the one that differs is copied.
#[test]
fn an_exact_copy_beside_a_differing_root_is_deleted_and_not_copied() {
    let f = fixture();
    let note = f.note();
    stored(
        &f,
        &note,
        &[
            Replica::new(9).root(Some("block-a"), "same words"),
            Replica::new(10).root(Some("block-c"), "same words"),
            Replica::new(11).root(Some("block-b"), "other words"),
        ],
    );
    let delete = first_write(&f.editor.open(&note, "main").expect("open").state);

    f.editor
        .apply_update(&note, &delete, "main")
        .expect("lands");

    let here = reopened(&f, &note);
    assert_eq!(here.roots(), 1);
    assert_eq!(
        here.text().matches("same words").count(),
        1,
        "{}",
        here.text()
    );
    assert!(here.text().contains("other words"), "{}", here.text());
}

/// The copy recurses once per level: a fork nested past the converter's depth limit is not merged,
/// and the edit lands as before. Overflows the 2 MiB stack without the depth check.
#[test]
fn a_fork_nested_too_deep_takes_the_edit_unmerged_on_a_small_stack() {
    let f = fixture();
    let note = f.note();
    stored(
        &f,
        &note,
        &[
            Replica::new(9).root(Some("block-a"), "first"),
            Replica::new(10).deep_root(20_000, "deep"),
        ],
    );
    let window = Replica::from_state(1, &f.editor.open(&note, "main").expect("open").state);
    // An edit that leaves the deep root: `yrs` deleting it overflows inside `yrs`.
    let edit = window.set_foreign("key", "value");

    let editor = Arc::clone(&f.editor);
    let id = note.clone();
    let applied = on_small_stack(move || editor.apply_update(&id, &edit, "main")).expect("lands");

    assert!(applied.is_some());
    assert_eq!(f.local_blobs(&note).len(), 1, "the edit alone, no merge");
}

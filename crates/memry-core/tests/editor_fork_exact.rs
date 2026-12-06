//! A forked body whose second root is an exact copy of its first (#5375) loses the copy when the
//! editor loads it: the deletion is stored and queued like any repair, and another device that
//! applies it holds one root. A root that differs is left alone.

#![cfg(feature = "markdown")]

use std::sync::{Arc, Mutex};

use memry_core::api::editor::{Notice, Origin};
use memry_core::api::errors::StorageError;
use memry_core::crdt::epoch::HeldBody;
use memry_test_kit::on_small_stack;

use crate::editor_support::{Fixture, Replica, fixture};

/// Two seeds of one file, written apart and merged as server rows: each its own root.
fn forked(f: &Fixture, note: &str, first: Option<&str>, second: (Option<&str>, &str)) -> Replica {
    let a = Replica::new(9).root(first, "same words");
    let b = Replica::new(10).root(second.0, second.1);
    merged(f, note, &a, &b)
}

/// `a` and `b` merged into `note` as server rows; a replica holding both.
fn merged(f: &Fixture, note: &str, a: &[u8], b: &[u8]) -> Replica {
    let peer = Replica::new(11);
    for (seq, update) in [(1, a), (2, b)] {
        f.vault
            .db_handle()
            .call_blocking(|conn| {
                HeldBody::never_purged(conn, note)
                    .and_then(|held| held.append_server_update(seq, update, 1))
                    .map_err(|e| StorageError::Failed {
                        what: e.to_string(),
                    })
            })
            .expect("a merged server row");
        peer.apply(update);
    }
    assert_eq!(peer.roots(), 2, "the fixture is forked");
    peer
}

type Heard = Arc<Mutex<Vec<(Vec<u8>, Origin)>>>;

fn listen(f: &Fixture, note: &str) -> Heard {
    let heard: Heard = Arc::default();
    let sink = Arc::clone(&heard);
    f.editor.subscribe(note, move |notice| {
        if let Notice::Update(bytes, origin) = notice {
            sink.lock().unwrap().push((bytes.to_vec(), origin.clone()));
        }
    });
    heard
}

#[test]
fn an_exact_copy_root_is_deleted_on_open_stored_queued_and_reaches_another_device() {
    let f = fixture();
    let note = f.note();
    let peer = forked(&f, &note, Some("block-a"), (Some("block-b"), "same words"));
    let heard = listen(&f, &note);

    let opened = Replica::from_state(1, &f.editor.open(&note, "main").expect("open").state);

    assert_eq!(opened.roots(), 1, "the copy is gone: {}", opened.text());
    assert!(opened.text().contains("same words"), "{}", opened.text());
    let stored = f.local_blobs(&note);
    assert_eq!(stored.len(), 1, "the deletion is stored");
    assert_eq!(f.queued(&note), 1, "and queued with it");
    let heard = heard.lock().unwrap().clone();
    assert_eq!(heard, vec![(stored[0].clone(), Origin::System)]);
    peer.apply(&stored[0]);
    assert_eq!(peer.roots(), 1);
    assert_eq!(peer.text(), opened.text());

    let f = f.relaunch();
    let reopened = Replica::from_state(2, &f.editor.open(&note, "main").expect("reopen").state);
    assert_eq!(reopened.text(), opened.text());
    assert_eq!(f.local_blobs(&note).len(), 1, "nothing left to delete");
}

/// Red while the load kept only its last authored update: the deletion was lost.
#[test]
fn a_copy_with_blocks_without_ids_stores_and_tells_the_deletion_and_the_repair() {
    let f = fixture();
    let note = f.note();
    let peer = forked(&f, &note, None, (None, "same words"));
    let heard = listen(&f, &note);

    let opened = Replica::from_state(1, &f.editor.open(&note, "main").expect("open").state);

    assert_eq!(opened.roots(), 1, "{}", opened.text());
    assert!(
        opened.text().contains("<blockContainer id="),
        "{}",
        opened.text()
    );
    let stored = f.local_blobs(&note);
    assert_eq!(stored.len(), 2, "the deletion, then the repair");
    assert_eq!(f.queued(&note), 2);
    let heard: Vec<_> = heard.lock().unwrap().clone();
    let told: Vec<_> = stored.iter().map(|b| (b.clone(), Origin::System)).collect();
    assert_eq!(heard, told, "both told, in order");
    for update in &stored {
        peer.apply(update);
    }
    assert_eq!(peer.text(), opened.text());
}

#[test]
fn a_root_that_differs_is_left_untouched() {
    let f = fixture();
    let note = f.note();
    forked(&f, &note, Some("block-a"), (Some("block-b"), "other words"));

    let opened = Replica::from_state(1, &f.editor.open(&note, "main").expect("open").state);

    assert_eq!(opened.roots(), 2, "{}", opened.text());
    assert!(opened.text().contains("other words"), "{}", opened.text());
    assert!(f.local_blobs(&note).is_empty(), "nothing authored");
    assert_eq!(f.queued(&note), 0);
}

/// Copies nested past the converter's depth limit are not compared (the comparison recurses)
/// and stay. Overflows the 2 MiB stack without the depth check.
#[test]
fn copies_nested_too_deep_are_left_on_a_small_stack() {
    let f = fixture();
    let note = f.note();
    let a = Replica::new(9).deep_root(20_000, "deep");
    let b = Replica::new(10).deep_root(20_000, "deep");
    merged(&f, &note, &a, &b);

    let editor = Arc::clone(&f.editor);
    let id = note.clone();
    on_small_stack(move || editor.state_vector(&id).map(drop)).expect("loads");

    assert!(f.local_blobs(&note).is_empty(), "nothing deleted");
}

//! A forked body whose second root is an exact copy of its first (#5375) loses the copy when the
//! editor loads it: the deletion is stored and queued like any repair, and another device that
//! applies it holds one root. A root that differs is left alone, and so is every body whose log
//! may not be all of it (owed, or holding an update it cannot apply yet), a body no shipped
//! writer leaves, and a body on a database that could not store the deletion.

#![cfg(feature = "markdown")]

use std::sync::{Arc, Mutex};

use memry_core::api::editor::{Notice, Origin, ReadOnly};
use memry_core::api::errors::StorageError;
use memry_core::crdt::epoch::HeldBody;
use memry_core::sync::body_debt;
use memry_test_kit::on_small_stack;
use rusqlite::Connection;
use yrs::branch::{Branch, BranchPtr};
use yrs::{
    Array as _, ArrayRef, Text as _, TransactionMut, Xml as _, XmlElementPrelim, XmlElementRef,
    XmlFragment as _, XmlFragmentRef, XmlTextPrelim, XmlTextRef,
};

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
        server_row(f, note, seq, update);
        peer.apply(update);
    }
    assert_eq!(peer.roots(), 2, "the fixture is forked");
    peer
}

/// `update` stored as server row `seq` of `note`, as a body pull stores it.
pub(crate) fn server_row(f: &Fixture, note: &str, seq: i64, update: &[u8]) {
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
}

/// Owes `note` its server body ([`body_debt::owe`]), or settles that debt as a pull that reached
/// the end of the server's log does ([`body_debt::settle`]).
pub(crate) fn debt(
    f: &Fixture,
    note: &str,
    change: fn(&Connection, &str) -> Result<(), StorageError>,
) {
    f.vault
        .db_handle()
        .call_blocking(|conn| change(conn, note))
        .expect("the debt");
}

/// A root appended to `body`: one seed's block group, still empty.
pub(crate) fn group(txn: &mut TransactionMut<'_>, body: &XmlFragmentRef) -> XmlElementRef {
    body.push_back(txn, XmlElementPrelim::empty("blockGroup"))
}

/// A block of one paragraph of `text` appended to `group`; the paragraph's text.
pub(crate) fn block(
    txn: &mut TransactionMut<'_>,
    group: &XmlElementRef,
    id: &str,
    text: &str,
) -> XmlTextRef {
    let block = group.push_back(txn, XmlElementPrelim::empty("blockContainer"));
    block.insert_attribute(txn, "id", id);
    let paragraph = block.push_back(txn, XmlElementPrelim::empty("paragraph"));
    paragraph.push_back(txn, XmlTextPrelim::new(text))
}

/// A child no XML reader yields, appended to `parent`. No shipped writer leaves one.
fn plain_value(txn: &mut TransactionMut<'_>, parent: &Branch) {
    ArrayRef::from(BranchPtr::from(parent)).push_back(txn, "a plain value");
}

/// Opens `note` and asserts the load left it as it was: `roots` top-level children, nothing
/// stored or queued.
fn assert_left_alone(f: &Fixture, note: &str, roots: u32) -> Replica {
    let opened = Replica::from_state(1, &f.editor.open(note, "main").expect("open").state);
    assert_eq!(opened.roots(), roots, "{}", opened.text());
    assert!(f.local_blobs(note).is_empty(), "nothing authored");
    assert_eq!(f.queued(note), 0);
    opened
}

pub(crate) type Heard = Arc<Mutex<Vec<(Vec<u8>, Origin)>>>;

pub(crate) fn listen(f: &Fixture, note: &str) -> Heard {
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

    let opened = assert_left_alone(&f, &note, 2);

    assert!(opened.text().contains("other words"), "{}", opened.text());
}

/// A body pull stores the server's log page by page with the debt standing, and the seeds are
/// its oldest rows: the first page of a forked body is two equal roots, the edits made in the
/// second still to come. Red without the debt check in `Editor::load`: the deletion was stored
/// and queued, and the edit that landed after it was gone with its root, on every device.
#[test]
fn an_owed_body_keeps_its_copy_and_the_edit_pulled_after_it() {
    let f = fixture();
    let note = f.note();
    let seed_a = Replica::new(9).root(Some("block-a"), "same words");
    let b = Replica::new(10);
    let (seed_b, text) = b.write(|txn, body| {
        let group = group(txn, body);
        block(txn, &group, "block-b", "same words")
    });
    let (later, ()) = b.write(|txn, _| text.insert(txn, text.len(txn), " and a week of edits"));
    merged(&f, &note, &seed_a, &seed_b);
    debt(&f, &note, body_debt::owe);

    let opened = f.editor.open(&note, "main").expect("open");
    assert_eq!(
        opened.read_only, None,
        "an owed body that holds text opens writable"
    );
    // The pull's next page lands, and it reached the end of the server's log.
    server_row(&f, &note, 3, &later);
    debt(&f, &note, body_debt::settle);
    let f = f.relaunch();
    let reopened = Replica::from_state(2, &f.editor.open(&note, "main").expect("reopen").state);

    assert!(
        reopened.text().contains("same words and a week of edits"),
        "the edit pulled after the seeds is gone: {}",
        reopened.text()
    );
    assert_eq!(Replica::from_state(1, &opened.state).roots(), 2);
    assert_eq!(reopened.roots(), 2, "the roots differ now");
    assert!(f.local_blobs(&note).is_empty(), "nothing authored");
    assert_eq!(f.queued(&note), 0);
}

/// Red without `has_missing_updates`: an update parked behind one this device does not hold
/// edits the copy, and the deletion would swallow that edit when it applies.
#[test]
fn a_body_holding_an_update_it_cannot_apply_yet_keeps_its_copy() {
    let f = fixture();
    let note = f.note();
    let seed_a = Replica::new(9).root(Some("block-a"), "same words");
    let b = Replica::new(10);
    let (seed_b, text) = b.write(|txn, body| {
        let group = group(txn, body);
        block(txn, &group, "block-b", "same words")
    });
    let (missing, ()) = b.write(|txn, _| text.insert(txn, text.len(txn), " then more"));
    let (parked, ()) = b.write(|txn, _| text.insert(txn, text.len(txn), " and more still"));
    merged(&f, &note, &seed_a, &seed_b);
    server_row(&f, &note, 3, &parked);

    assert_left_alone(&f, &note, 2);

    server_row(&f, &note, 4, &missing);
    let f = f.relaunch();
    let reopened = assert_left_alone(&f, &note, 2);
    assert!(
        reopened
            .text()
            .contains("same words then more and more still"),
        "{}",
        reopened.text()
    );
}

/// Red without the read-only gate in `Editor::load`: the deletion cannot be stored, so the load
/// fails and the note stops opening.
#[test]
fn a_forked_note_on_a_read_only_database_opens_with_both_roots() {
    let f = fixture();
    let note = f.note();
    forked(&f, &note, Some("block-a"), (Some("block-b"), "same words"));
    let f = f.relaunch_with(|dir| {
        let data = dir.join("data.db");
        let mut permissions = std::fs::metadata(&data).expect("data.db").permissions();
        permissions.set_readonly(true);
        std::fs::set_permissions(&data, permissions).expect("write-protect data.db");
    });

    let opened = f.editor.open(&note, "main");

    let data = f.dir.path().join("data.db");
    let mut permissions = std::fs::metadata(&data).expect("data.db").permissions();
    #[allow(
        clippy::permissions_set_readonly_false,
        reason = "undoes the test's own write protection so the scratch directory can go"
    )]
    permissions.set_readonly(false);
    std::fs::set_permissions(&data, permissions).expect("unprotect data.db");
    let opened = opened.expect("a read-only database still opens a forked note");
    assert_eq!(opened.read_only, Some(ReadOnly::Database));
    assert_eq!(Replica::from_state(1, &opened.state).roots(), 2);
    assert!(f.local_blobs(&note).is_empty(), "nothing stored");
}

/// `children` ends at a child that is not an XML node, and `len` counts that child. Red while the
/// comparison zipped the two iterators: it compared only the blocks ahead of such a child, and
/// deleted a root holding a block the first lacks.
#[test]
fn a_root_with_a_block_the_first_lacks_is_kept_beside_a_first_root_holding_a_plain_value() {
    let f = fixture();
    let note = f.note();
    let (a, ()) = Replica::new(9).write(|txn, body| {
        let group = group(txn, body);
        block(txn, &group, "block-a", "same words");
        plain_value(txn, group.as_ref());
    });
    let (b, ()) = Replica::new(10).write(|txn, body| {
        let group = group(txn, body);
        block(txn, &group, "block-b", "same words");
        block(txn, &group, "block-c", "only in the second root");
    });
    merged(&f, &note, &a, &b);

    let opened = assert_left_alone(&f, &note, 2);

    assert!(
        opened.text().contains("only in the second root"),
        "{}",
        opened.text()
    );
}

/// Red without the count of the roots against the body's length: a body holding a top-level
/// child that is not a block group is no seed fork, whatever sits ahead of that child.
#[test]
fn a_copy_is_kept_in_a_body_that_holds_a_plain_value_beside_its_roots() {
    let f = fixture();
    let note = f.note();
    let a = Replica::new(9).root(Some("block-a"), "same words");
    let (b, ()) = Replica::new(10).write(|txn, body| {
        let group = group(txn, body);
        block(txn, &group, "block-b", "same words");
        plain_value(txn, body.as_ref());
    });
    server_row(&f, &note, 1, &a);
    server_row(&f, &note, 2, &b);

    assert_left_alone(&f, &note, 3);
}

/// Red while `id` was dropped ahead of the plain-data check: `yrs` deletes a shared type held as
/// an attribute with its element, and nothing compared or measured it.
#[test]
fn a_copy_whose_block_id_is_a_shared_type_is_kept() {
    let f = fixture();
    let note = f.note();
    let a = Replica::new(9).root(Some("block-a"), "same words");
    let (b, ()) = Replica::new(10).write(|txn, body| {
        let group = group(txn, body);
        let block = group.push_back(txn, XmlElementPrelim::empty("blockContainer"));
        block.insert_attribute(txn, "id", XmlTextPrelim::new("text held in an id"));
        let paragraph = block.push_back(txn, XmlElementPrelim::empty("paragraph"));
        paragraph.push_back(txn, XmlTextPrelim::new("same words"));
    });
    merged(&f, &note, &a, &b);

    assert_left_alone(&f, &note, 2);
}

/// Red while only an element's attributes were compared: a text node holds attributes too.
#[test]
fn a_copy_whose_text_holds_an_attribute_the_first_lacks_is_kept() {
    let f = fixture();
    let note = f.note();
    let a = Replica::new(9).root(Some("block-a"), "same words");
    let (b, ()) = Replica::new(10).write(|txn, body| {
        let group = group(txn, body);
        let text = block(txn, &group, "block-b", "same words");
        text.insert_attribute(txn, "kept", "only on the copy");
    });
    merged(&f, &note, &a, &b);

    assert_left_alone(&f, &note, 2);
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

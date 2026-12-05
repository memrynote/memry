//! Note and journal bodies between two desktop vaults through the real Worker (Step 17, #3534):
//! an edit reaches the other vault on the change feed (chapter 07 §7.17), a body this device owes
//! a pull survives a restart and is settled by the next pass (§7.13.2), and one journal day
//! written on both vaults merges to one document.
//!
//! The owed body stands in for Electron's owed compaction: a compaction that could not merge
//! the remote updates it buffered owes the note a pull (`crdt-provider.ts:3299-3311`,
//! `debts.owe([noteId], 'compaction')`), which is core's `body_debt::owe`.

use memry_core::crdt::body_edit::BlockEdit;
use memry_core::sync::body_debt;

use super::Server;
use super::peers::{Peer, settle};

fn paragraph(after: Option<&str>, text: &str, id: &str) -> BlockEdit {
    BlockEdit::InsertParagraph {
        after_block_id: after.map(str::to_owned),
        text: text.into(),
        new_block_id: id.into(),
    }
}

fn owed(peer: &Peer) -> Vec<String> {
    peer.db().call_blocking(|c| body_debt::owed(c)).unwrap()
}

/// A note whose body both vaults hold, written on A.
async fn shared_note(a: &Peer, b: &Peer) -> String {
    let note = a.notes().create("Plans".into(), None).unwrap();
    assert!(
        a.notes()
            .edit_block(note.clone(), paragraph(None, "first", "block-1"))
            .unwrap()
    );
    settle(&[a, b]).await;
    assert_eq!(b.texts(&note), ["first"], "B pulled the body");
    assert!(owed(b).is_empty(), "{:?}", owed(b));
    note
}

#[tokio::test(flavor = "multi_thread")]
async fn an_edit_on_one_vault_reaches_the_other_through_the_feed() {
    let server = Server::start();
    let a = Peer::new(&server, &server.devices[0], "a").await;
    let b = Peer::new(&server, &server.devices[1], "b").await;
    let note = shared_note(&a, &b).await;

    let typed = paragraph(Some("block-1"), "second", "block-2");
    assert!(a.notes().edit_block(note.clone(), typed).unwrap());
    assert!(a.sync().await.pushed);
    let pulled = b.sync().await;

    assert!(
        pulled.pull.advanced_documents.contains(&note),
        "the feed carried the body: {pulled:?}"
    );
    assert_eq!(b.texts(&note), ["first", "second"]);
    assert!(owed(&b).is_empty(), "nothing was left to a per-note pull");
}

#[tokio::test(flavor = "multi_thread")]
async fn an_owed_body_survives_a_restart_and_the_next_pass_settles_it() {
    let server = Server::start();
    let a = Peer::new(&server, &server.devices[0], "a").await;
    let b = Peer::new(&server, &server.devices[1], "b").await;
    let note = shared_note(&a, &b).await;

    let typed = paragraph(Some("block-1"), "second", "block-2");
    assert!(a.notes().edit_block(note.clone(), typed).unwrap());
    assert!(a.sync().await.pushed);
    // B owes the note a pull and quits before any pass ran.
    let doc = note.clone();
    b.db()
        .call_blocking(move |c| body_debt::owe(c, &doc))
        .unwrap();

    let b = b.restart().await;
    assert_eq!(
        owed(&b),
        std::slice::from_ref(&note),
        "the debt outlived the restart"
    );
    b.sync().await;

    assert!(owed(&b).is_empty(), "the pass settled it: {:?}", owed(&b));
    assert_eq!(b.texts(&note), ["first", "second"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn one_journal_day_written_on_both_vaults_merges_to_one_document() {
    const DAY: &str = "2026-03-14";
    let server = Server::start();
    let a = Peer::new(&server, &server.devices[0], "a").await;
    let b = Peer::new(&server, &server.devices[1], "b").await;

    let on_a = a
        .journal()
        .edit_day(DAY.into(), paragraph(None, "from a", "a-1"))
        .unwrap();
    let on_b = b
        .journal()
        .edit_day(DAY.into(), paragraph(None, "from b", "b-1"))
        .unwrap();
    assert!(on_a.created && on_b.created);
    settle(&[&a, &b]).await;

    let id = a.journal().entry_id(DAY.into()).unwrap().expect("A's day");
    assert_eq!(b.journal().entry_id(DAY.into()).unwrap(), Some(id.clone()));
    let mut text = a.texts(&id);
    assert_eq!(b.texts(&id), text, "one document on both");
    text.sort();
    assert_eq!(text, ["from a", "from b"], "both edits kept");
    assert_eq!(a.records("journal"), b.records("journal"));
    assert!(owed(&a).is_empty() && owed(&b).is_empty());
}

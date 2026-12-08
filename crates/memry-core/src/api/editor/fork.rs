//! A window's edit of a forked body (#3517 stage B, chapter 12 §12.5.0). Two devices that each
//! wrote the first content of one empty body merge into a fragment with two roots, and the
//! editor keeps only the first: y-prosemirror deletes every other root on its first write after
//! a window mounts the note. Before such an edit applies, [`merge`] copies each later root's
//! blocks to the end of the first, after a blank paragraph, and deletes the later roots, in one
//! update stored ahead of the edit. The window's delete of a root the merge deleted then changes
//! nothing, and the text of every root stays. A later root that is an exact copy of the first
//! (`exact_copies.rs`) is only deleted.
//!
//! **Two devices merging one fork write the same items.** The merge writes under a client id
//! hashed from everything that decides what it writes: where it attaches (a probe insert at the
//! end of the first root, encoded, which holds that insert's origins), the roots' ids, and each
//! copied tree in canonical form. The block ids it mints derive from the same inputs. Equal
//! inputs give equal items under one id, which Yjs takes once; any difference gives another
//! client, and the text is appended twice, never lost.
//!
//! **An edit that deletes the first root is dropped** ([`Merge::keeps_edit`]): y-prosemirror
//! deletes a first root its schema cannot build (an empty group), and the merge just put the
//! other roots' text there. The merge is stored, and the editor fences that window.
//!
//! The merge is not made, and the edit goes on as before it, when the body is no fork (a single
//! root, or a top-level child that is not a block group), nests deeper than
//! [`crate::markdown::limits::MAX_NESTING_DEPTH`], holds what a copy could not carry
//! (`tree.rs`), or when the merge's client already writes in it. Each is logged. A body whose log
//! may lack part of a later root is not merged either: [`incomplete`] refuses its edits.

use std::collections::HashSet;

use rusqlite::Connection;
use sha2::{Digest as _, Sha256};
use yrs::branch::{Branch, BranchID};
use yrs::updates::decoder::Decode as _;
use yrs::{
    ClientID, ID, ReadTxn, Transact as _, Update, XmlElementRef, XmlFragment as _, XmlFragmentRef,
    XmlOut,
};

use super::EditorError;
use super::exact_copies::same_tree;
use crate::crdt::BODY_FRAGMENT;
use crate::crdt::errors::CrdtError;
use crate::crdt::registry::Document;
use crate::markdown::limits::fragment_too_deep;
use crate::sync::body_debt;
use tree::Node;

mod author;
#[cfg(test)]
mod tests;
mod tree;

/// Hashed first into every merge's client. Change it with anything that changes what a merge
/// writes for the same inputs (the node order, the format calls, the blank paragraph, the way
/// `yrs` writes them, which `tests.rs` pins in golden bytes): two builds would otherwise write
/// different items under one id.
const TAG: &[u8] = b"memry-fork-merge-v1";

/// The client of the probe, of the edit's trial, and of a merge that only deletes: none of them
/// keeps an item. Also the mask of a client's 53 bits.
const PLACEHOLDER: u64 = (1 << 53) - 1;

const ROOT_TAG: &str = "blockGroup";

/// The update a window's edit needs stored and applied ahead of it.
pub(super) struct Merge {
    pub(super) update: Vec<u8>,
    /// False when the edit deletes the first root, which the merge keeps: the edit is dropped.
    pub(super) keeps_edit: bool,
}

/// A later root of the fork: its id, and the blocks copied from it, the blank paragraph first
/// (`None` for an exact copy of the first root, which is only deleted).
type Victim = (ID, Option<Vec<Node>>);

/// Whether `document` is forked while its log may lack part of a later root: `note_id` is owed
/// its server body (the log may hold a later root's first rows only), or the document holds an
/// update it cannot apply yet (an edit of a later root parked behind a row this device lacks, as
/// `exact_copies::collapse` checks). A merge copies what it holds, and the rest, landing later in
/// the deleted root, is lost. The window's edit is refused instead, as for an empty owed body
/// ([`super::ReadOnly::BodyNotPulled`]), and the next edit after the rows land merges all of it.
/// A row that never lands refuses the first edit after each mount.
pub(super) fn incomplete(
    conn: &Connection,
    note_id: &str,
    document: &Document,
) -> Result<bool, EditorError> {
    let incomplete = document.read(|txn| roots(txn).is_some())?
        && (document.has_missing_updates()? || body_debt::is_owed(conn, note_id)?);
    if incomplete {
        eprintln!("memry editor: {note_id} forked body lacks rows its merge needs; edit refused");
    }
    Ok(incomplete)
}

/// The merge `update`, a window's edit, needs ahead of it; `None` when `document` is no fork, when
/// the edit changes nothing, and when the merge is refused (logged).
pub(super) fn merge(document: &Document, update: &[u8]) -> Result<Option<Merge>, CrdtError> {
    if !document.read(|txn| roots(txn).is_some())? {
        return Ok(None);
    }
    let state = document.encode_state()?;
    let merged = keeps_edit(&state, update).and_then(|keeps_edit| match keeps_edit {
        Some(keeps_edit) => {
            authored(&state, document.client_id()).map(|update| Some(Merge { update, keeps_edit }))
        }
        None => Ok(None),
    });
    Ok(merged.unwrap_or_else(|why| {
        eprintln!(
            "memry editor: {} forked body not merged: {why}",
            document.id()
        );
        None
    }))
}

/// The roots of a fork: two or more live top-level children, every one a block group.
fn roots<T: ReadTxn>(txn: &T) -> Option<(XmlFragmentRef, Vec<XmlElementRef>)> {
    let fragment = txn.get_xml_fragment(BODY_FRAGMENT)?;
    let len = fragment.len(txn);
    if len < 2 {
        return None;
    }
    let roots: Vec<XmlElementRef> = fragment
        .children(txn)
        .map_while(|child| match child {
            XmlOut::Element(root) if root.tag().as_ref() == ROOT_TAG => Some(root),
            _ => None,
        })
        .collect();
    (u32::try_from(roots.len()) == Ok(len)).then_some((fragment, roots))
}

fn id_of(root: &XmlElementRef) -> Result<ID, String> {
    match AsRef::<Branch>::as_ref(root).id() {
        BranchID::Nested(id) => Ok(id),
        BranchID::Root(_) => Err("a root has no item id".to_owned()),
    }
}

/// Whether `update`, applied to a copy of `state`, leaves the first root live; `None` when it
/// changes nothing there. Its deletes apply even while some of its items wait for one this
/// document lacks, so a waiting update is merged ahead of too.
fn keeps_edit(state: &[u8], update: &[u8]) -> Result<Option<bool>, String> {
    let doc = author::scratch(state, PLACEHOLDER)?;
    let mut txn = doc.transact_mut();
    let (_, roots) = roots(&txn).ok_or("not a fork")?;
    let survivor = id_of(&roots[0])?;
    let update = Update::decode_v1(update).map_err(|err| err.to_string())?;
    txn.apply_update(update).map_err(|err| err.to_string())?;
    if txn.insert_set().is_empty() && txn.delete_set().is_empty() && !txn.has_missing_updates() {
        return Ok(None);
    }
    let fragment = txn.get_xml_fragment(BODY_FRAGMENT).ok_or("no body")?;
    let live = fragment.children(&txn).any(|child| match child {
        XmlOut::Element(root) => id_of(&root).is_ok_and(|id| id == survivor),
        _ => false,
    });
    Ok(Some(live))
}

/// The merge of the fork `state` holds, as one update: the blocks of each later root that is no
/// exact copy of the first appended to the first, then every later root deleted.
fn authored(state: &[u8], device: u64) -> Result<Vec<u8>, String> {
    let (survivor, victims, client) = {
        let doc = author::scratch(state, PLACEHOLDER)?;
        let mut txn = doc.transact_mut();
        let (fragment, roots) = roots(&txn).ok_or("not a fork")?;
        // Ahead of every recursion: the reads below and `yrs`'s delete of a root.
        if fragment_too_deep(&txn, &fragment) {
            return Err("the body nests too deep".to_owned());
        }
        let survivor = id_of(&roots[0])?;
        let first = XmlOut::Element(roots[0].clone());
        let mut taken = HashSet::new();
        tree::block_ids(&txn, &roots[0], &mut taken);
        let mut victims: Vec<Victim> = Vec::new();
        for root in &roots[1..] {
            let id = id_of(root)?;
            if same_tree(&txn, &first, &XmlOut::Element(root.clone())) {
                victims.push((id, None));
                continue;
            }
            let mut blocks = tree::blocks(&txn, root)?;
            let blank = tree::blank(&survivor, &id, &mut taken);
            tree::remap(&mut blocks, &survivor, &id, &mut taken);
            blocks.insert(0, blank);
            victims.push((id, Some(blocks)));
        }
        let client = if victims.iter().any(|(_, blocks)| blocks.is_some()) {
            let client = seed(&author::probe(&mut txn, &roots[0]), &survivor, &victims);
            if client == device
                || client == PLACEHOLDER
                || txn.state_vector().get(&ClientID::new(client)) > 0
            {
                return Err(format!("the merge's client {client} already writes here"));
            }
            client
        } else {
            PLACEHOLDER
        };
        (survivor, victims, client)
    };
    let doc = author::scratch(state, client)?;
    let mut txn = doc.transact_mut();
    let (fragment, roots) = roots(&txn).ok_or("not a fork")?;
    if id_of(&roots[0])? != survivor {
        return Err("the first root moved".to_owned());
    }
    for blocks in victims.iter().filter_map(|(_, blocks)| blocks.as_ref()) {
        author::append(&mut txn, &roots[0], blocks);
    }
    let later = fragment.len(&txn) - 1;
    fragment.remove_range(&mut txn, 1, later);
    Ok(txn.encode_update_v1())
}

/// The merge's client: 53 bits of a hash of everything that decides what it writes.
fn seed(probe: &[u8], survivor: &ID, victims: &[Victim]) -> u64 {
    let mut input = Vec::new();
    for part in [TAG, probe] {
        input.extend((part.len() as u64).to_be_bytes());
        input.extend(part);
    }
    input.extend(tree::id_bytes(survivor));
    input.extend((victims.len() as u64).to_be_bytes());
    for (id, blocks) in victims {
        input.extend(tree::id_bytes(id));
        match blocks {
            None => input.push(0),
            Some(blocks) => {
                input.push(1);
                tree::canonical(blocks, &mut input);
            }
        }
    }
    let digest = Sha256::digest(&input);
    let mut head = [0u8; 8];
    head.copy_from_slice(&digest[..8]);
    u64::from_be_bytes(head) & PLACEHOLDER
}

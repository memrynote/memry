//! The merge's scratch documents: copies of the resident document's state, written under a
//! client of the merge's choosing and thrown away. The resident document only applies the bytes
//! they encode, as a durable update, so its update sink never sees the merge.

use std::sync::Arc;

use yrs::types::Attrs;
use yrs::updates::decoder::Decode as _;
use yrs::{
    ClientID, Doc, Options, Text as _, Transact as _, TransactionMut, Update, Xml as _,
    XmlElementPrelim, XmlElementRef, XmlFragment as _, XmlTextPrelim,
};

use super::tree::Node;
use crate::crdt::BODY_FRAGMENT;
use crate::crdt::registry::OFFSET_KIND;

/// A document holding `state`, writing under `client`, with the resident document's offset kind.
pub(super) fn scratch(state: &[u8], client: u64) -> Result<Doc, String> {
    let doc = Doc::with_options(Options {
        offset_kind: OFFSET_KIND,
        ..Options::with_client_id(ClientID::new(client))
    });
    // Typed before anything is applied, as `Document::open` types it.
    doc.get_or_insert_xml_fragment(BODY_FRAGMENT);
    let update = Update::decode_v1(state).map_err(|err| err.to_string())?;
    doc.transact_mut()
        .apply_update(update)
        .map_err(|err| err.to_string())?;
    Ok(doc)
}

/// The encoded insert of one empty block at the end of `survivor`: its clock, its left and right
/// origins (the right one may be a deleted item, which no API shows) or its parent. The merge's
/// first insert lands at the same place, so these bytes pin where the merge attaches.
pub(super) fn probe(txn: &mut TransactionMut<'_>, survivor: &XmlElementRef) -> Vec<u8> {
    let end = survivor.len(txn);
    survivor.insert(txn, end, XmlElementPrelim::empty("blockContainer"));
    txn.encode_update_v1()
}

/// Appends `nodes` to `parent`. Each element's attributes go in name order, and each text is one
/// plain insert, then one format call per mark with a single key, in key order: a call with
/// several keys writes them in a `HashMap`'s order, which differs between two devices.
pub(super) fn append(txn: &mut TransactionMut<'_>, parent: &XmlElementRef, nodes: &[Node]) {
    for node in nodes {
        let at = parent.len(txn);
        match node {
            Node::Element {
                tag,
                attrs,
                children,
            } => {
                let element = parent.insert(txn, at, XmlElementPrelim::empty(tag.as_str()));
                for (name, value) in attrs {
                    element.insert_attribute(txn, name.as_str(), value.clone());
                }
                append(txn, &element, children);
            }
            Node::Text { text, marks } => {
                let run = parent.insert(txn, at, XmlTextPrelim::new(text.as_str()));
                for mark in marks {
                    let attrs = Attrs::from([(Arc::from(mark.key.as_str()), mark.value.clone())]);
                    run.format(txn, mark.start, mark.len, attrs);
                }
            }
        }
    }
}

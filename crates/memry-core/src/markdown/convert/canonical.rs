//! `serializeCanonical`, `yFragmentToBlocks` and `findUnrepresentableNodes`
//! (`blocknote-converter.ts`): the document re-derived into house-style
//! markdown, nothing of the source kept.

use std::collections::HashSet;

use serde_json::Value as Json;
use yrs::updates::decoder::Decode as _;
use yrs::{
    Doc, OffsetKind, Options, ReadTxn, StateVector, Transact as _, Update, Xml as _, XmlFragment,
    XmlFragmentRef, XmlOut,
};

use super::preserve::blocks_to_markdown_preserving;
use super::roots::{MarkdownSourceRecord, read_link_references};
use super::seed::{SeedEnv, SeedTarget, prepare_seed};
use super::serialize::BlockNoteSerializer;
use super::{Env, apply};
use crate::crdt::registry::OFFSET_KIND;
use crate::crdt::table_order;
use crate::markdown::bn::dom_parser::ParseError;
use crate::markdown::bn::node_to_block::node_to_block_with_projected_tables;
use crate::markdown::pm::{Node, Schema};
use crate::markdown::shared::link_references::restore_link_references;
use crate::markdown::shared::stale_mask_tokens::drop_stale_mask_tokens_in;
use crate::markdown::yxml::{read_fragment, read_fragment_with_table_order};

/// The `prosemirror` fragment every note body lives in.
pub const BODY_FRAGMENT: &str = "prosemirror";

/// A detached copy that counts text in UTF-16 code units, the unit of a Yjs
/// item's clock and of every JavaScript index. Only [`detach`] makes one, so
/// code that resolves a `StickyIndex` takes this type and can never be handed
/// a registry document, which counts bytes ([`crate::crdt::registry::OFFSET_KIND`]):
/// `StickyIndex::get_offset` mixes the two kinds on a non-ASCII run.
pub struct Utf16Copy(Doc);

impl std::ops::Deref for Utf16Copy {
    type Target = Doc;

    fn deref(&self) -> &Doc {
        &self.0
    }
}

/// `new Y.Doc()` plus `Y.applyUpdate(snapshot, Y.encodeStateAsUpdate(doc))`: a
/// detached copy a serialization may read and mutate without touching the live
/// document. The writing tools resolve and place anchors on it only.
pub fn detach<T: ReadTxn>(txn: &T) -> Option<Utf16Copy> {
    let snapshot = Doc::with_options(Options {
        offset_kind: OffsetKind::Utf16,
        ..Options::default()
    });
    let update = Update::decode_v1(&txn.encode_state_as_update_v1(&StateVector::default())).ok()?;
    snapshot.transact_mut().apply_update(update).ok()?;
    Some(Utf16Copy(snapshot))
}

/// A copy of the document with the registry's own offset kind, for a
/// rehearsal: running a write on it first shows whether the same write on the
/// live document would fail halfway.
pub fn rehearsal_copy<T: ReadTxn>(txn: &T) -> Option<Doc> {
    let copy = Doc::with_options(Options {
        offset_kind: OFFSET_KIND,
        ..Options::default()
    });
    let update = Update::decode_v1(&txn.encode_state_as_update_v1(&StateVector::default())).ok()?;
    copy.transact_mut().apply_update(update).ok()?;
    Some(copy)
}

/// How many elements the read of `fragment` drops (`ReadFragment::removed`).
pub fn dropped_elements<T: ReadTxn>(txn: &T, fragment: &str) -> usize {
    txn.get_xml_fragment(fragment)
        .and_then(|f| read_fragment(Schema::memry(), txn, &f).ok())
        .map_or(0, |read| read.removed)
}

/// Whether this build reads `fragment` whole: every element, text run, mark and
/// attribute ends up in the document it builds (`ReadFragment::removed` and
/// `ReadFragment::lost` both zero), so a write that rebuilds the fragment from
/// that document deletes nothing. A fragment the read refuses (nested too deep,
/// text at its root) is not, and neither is one with more than one root: the
/// body is the first root's ([`doc_to_blocks`]), and the editor deletes the rest
/// (a body seeded from its file beside the server body it was owed).
pub fn read_is_lossless<T: ReadTxn>(txn: &T, fragment: &str) -> bool {
    read_keeps_all(txn, fragment, 1)
}

/// [`read_is_lossless`] with any number of roots: for a note's first file, where no bytes stand
/// and the body is the first root's. An element, text run, mark or attribute the read loses, in
/// any root, still fails it.
pub fn read_is_lossless_in_roots<T: ReadTxn>(txn: &T, fragment: &str) -> bool {
    read_keeps_all(txn, fragment, usize::MAX)
}

fn read_keeps_all<T: ReadTxn>(txn: &T, fragment: &str, max_roots: usize) -> bool {
    txn.get_xml_fragment(fragment).is_none_or(|f| {
        read_fragment(Schema::memry(), txn, &f).is_ok_and(|read| {
            read.removed == 0 && read.lost == 0 && read.doc.children().len() <= max_roots
        })
    })
}

/// What `find_unrepresentable_nodes` names for a tree nested past `limits::MAX_NESTING_DEPTH`.
pub const TOO_DEEP: &str = "<nesting too deep>";

/// `docToBlocks`: the children of the document's first child, each a bnBlock.
pub fn doc_to_blocks(schema: &Schema, root: &Node) -> Result<Vec<Json>, ParseError> {
    doc_to_blocks_with_projected_tables(schema, root, &HashSet::new())
}

fn doc_to_blocks_with_projected_tables(
    schema: &Schema,
    root: &Node,
    projected: &HashSet<String>,
) -> Result<Vec<Json>, ParseError> {
    match root.children().first() {
        Some(first) => first
            .children()
            .iter()
            .map(|child| node_to_block_with_projected_tables(schema, child, projected))
            .collect(),
        None => Ok(Vec::new()),
    }
}

/// `yXmlFragmentToBlocks`: `None` where the TypeScript throws.
pub fn y_fragment_to_blocks<T: ReadTxn>(txn: &T, fragment: &XmlFragmentRef) -> Option<Vec<Json>> {
    let schema = Schema::memry();
    let read = read_fragment(schema, txn, fragment).ok()?;
    doc_to_blocks(schema, &read.doc).ok()
}

pub(super) fn blocks_for_markdown<T: ReadTxn>(
    txn: &T,
    fragment: &XmlFragmentRef,
    project_table_order: bool,
) -> Option<Vec<Json>> {
    if !project_table_order || txn.get_map(table_order::ROOT).is_none() {
        return y_fragment_to_blocks(txn, fragment);
    }
    let projected: HashSet<_> = fragment
        .successors(txn)
        .filter_map(|child| {
            let XmlOut::Element(container) = child else {
                return None;
            };
            if container.tag().as_ref() != "blockContainer" {
                return None;
            }
            let has_order = container.children(txn).any(|child| match child {
                XmlOut::Element(table) if table.tag().as_ref() == "table" => {
                    table_order::read(&table, txn).is_some()
                }
                _ => false,
            });
            has_order
                .then(|| {
                    container
                        .get_attribute(txn, "id")
                        .map(|id| id.to_string(txn))
                })
                .flatten()
        })
        .collect();
    let schema = Schema::memry();
    let read = read_fragment_with_table_order(schema, txn, fragment, true).ok()?;
    doc_to_blocks_with_projected_tables(schema, &read.doc, &projected).ok()
}

/// True when the fragment holds at least one block, at any depth. Reads only.
fn holds_block_container<F: XmlFragment, T: ReadTxn>(node: &F, txn: &T) -> bool {
    node.children(txn).any(|child| match child {
        XmlOut::Element(element) => {
            element.tag().as_ref() == "blockContainer" || holds_block_container(&element, txn)
        }
        _ => false,
    })
}

/// `serializeCanonical`. `prepare` runs on the detached copy before it is
/// read (the writing tools insert their sentinels there).
pub fn serialize_canonical<T: ReadTxn>(
    txn: &T,
    fragment: &str,
    env: &Env,
    prepare: Option<&mut dyn FnMut(&Utf16Copy)>,
) -> Option<String> {
    // y-prosemirror deletes any element it cannot build. This port never does, so
    // only the writing tools, which edit what they read, need a copy; every other
    // read takes the fragment as it is (the read walks text by chunk, so the copy's
    // UTF-16 offsets change nothing it sees).
    let live = txn.get_xml_fragment(fragment).filter(|_| prepare.is_none());
    let mut blocks = match live {
        Some(frag) => blocks_for_markdown(txn, &frag, env.project_table_order)?,
        None => {
            let snapshot = detach(txn)?;
            if let Some(prepare) = prepare {
                prepare(&snapshot);
            }
            let frag = snapshot.get_or_insert_xml_fragment(fragment);
            let snap_txn = snapshot.transact();
            blocks_for_markdown(&snap_txn, &frag, env.project_table_order)?
        }
    };
    // A token an older build left in a string of the document is no use to this
    // process, which cannot decode another's word, and would be written into
    // the file. Dropped before this process makes tokens of its own.
    blocks.iter_mut().for_each(drop_stale_mask_tokens_in);
    if blocks.is_empty() {
        // `''` is a real body, but only when the fragment is empty too: a
        // fragment that holds a block and converts to none was emptied by the
        // repair on the way out, and writing it would empty the user's file.
        let held = txn
            .get_xml_fragment(fragment)
            .is_some_and(|original| holds_block_container(&original, txn));
        return if held { None } else { Some(String::new()) };
    }
    let body = blocks_to_markdown_preserving(&blocks, env.callout_types).ok()?;
    let (definitions, usages) = read_link_references(txn);
    Some(restore_link_references(&body, &definitions, &usages))
}

/// `canonicalMarkdown`: what a body canonicalizes to, i.e. what a document
/// seeded from it would serialize to with no source record. The proof oracle of
/// the source merge.
pub(super) fn canonical_markdown(
    env: &Env,
    markdown: &str,
    note_path: Option<&str>,
    record: &MarkdownSourceRecord,
    target: SeedTarget,
) -> Option<String> {
    let scratch = Doc::with_options(Options {
        offset_kind: OFFSET_KIND,
        ..Options::default()
    });
    let fragment = scratch.get_or_insert_xml_fragment(BODY_FRAGMENT);
    let seed_env = SeedEnv {
        callout_types: env.callout_types,
        embeds: env.embeds,
        serializer: &BlockNoteSerializer,
        html_comments: record.html_comments,
        lossless_blocks: record.lossless_blocks,
        literal_html: record.literal_html,
    };
    let prepared = prepare_seed(&seed_env, markdown, note_path, None, target).ok()?;
    {
        let mut txn = scratch.transact_mut();
        if !apply::apply_fragment_seed(env, &prepared, &mut txn, &fragment) {
            return None;
        }
    }
    let txn = scratch.transact();
    serialize_canonical(&txn, BODY_FRAGMENT, env, None)
}

/// `findUnrepresentableNodes`: node names in the fragment the schema cannot
/// construct, in first-seen order.
pub fn find_unrepresentable_nodes<T: ReadTxn>(txn: &T, fragment: &str) -> Vec<String> {
    fn visit<F: XmlFragment, T: ReadTxn>(node: &F, txn: &T, unknown: &mut Vec<String>) {
        let schema = Schema::memry();
        for child in node.children(txn) {
            if let XmlOut::Element(element) = child {
                let name = element.tag().to_string();
                if schema.node_type(&name).is_none() && !unknown.contains(&name) {
                    unknown.push(name);
                }
                visit(&element, txn, unknown);
            }
        }
    }
    let mut unknown = Vec::new();
    if let Some(root) = txn.get_xml_fragment(fragment) {
        if crate::markdown::limits::fragment_too_deep(txn, &root) {
            return vec![TOO_DEEP.to_owned()];
        }
        visit(&root, txn, &mut unknown);
    }
    unknown
}

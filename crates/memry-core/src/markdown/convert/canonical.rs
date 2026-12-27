//! `serializeCanonical`, `yFragmentToBlocks` and `findUnrepresentableNodes`
//! (`blocknote-converter.ts`): the document re-derived into house-style
//! markdown, nothing of the source kept.

use std::collections::HashSet;

use serde_json::Value as Json;
use yrs::updates::decoder::Decode as _;
use yrs::{
    Any, Doc, Options, ReadTxn, StateVector, Transact as _, Update, Xml as _, XmlFragment,
    XmlFragmentRef, XmlOut,
};

use super::canonical_cache;
use super::preserve::blocks_to_markdown_preserving;
use super::roots::{MarkdownSourceRecord, read_link_references};
use super::seed::{SeedEnv, SeedTarget, prepare_seed};
use super::serialize::BlockNoteSerializer;
use super::{Env, apply};
use crate::crdt::registry::OFFSET_KIND;
use crate::crdt::table_order;
use crate::markdown::bn::dom_parser::ParseError;
use crate::markdown::bn::node_to_block::node_to_block_with_projected_tables;
use crate::markdown::limits::MAX_NESTING_DEPTH;
use crate::markdown::pm::{Fragment, Node, Schema};
use crate::markdown::shared::link_references::restore_link_references;
use crate::markdown::shared::stale_mask_tokens::drop_stale_mask_tokens_in;
use crate::markdown::yxml::{ReadFragment, read_fragment, read_fragment_with_table_order};

/// Clears the bounded `canonical_markdown` cache (used by cold-path benchmarks).
#[doc(hidden)]
pub fn clear_canonical_markdown_cache() {
    canonical_cache::clear();
}

/// Single-pass metadata collected while reading the live fragment for serialization.
pub(super) struct ReadSummary {
    pub unrepresentable: Vec<String>,
    pub dropped_elements: usize,
    pub lost: usize,
    pub roots: usize,
    pub has_wiki_link: bool,
}

impl ReadSummary {
    fn empty() -> Self {
        Self {
            unrepresentable: Vec::new(),
            dropped_elements: 0,
            lost: 0,
            roots: 0,
            has_wiki_link: false,
        }
    }

    fn from_read(read: ReadFragment) -> (Node, Self) {
        let roots = read.doc.children().len();
        let summary = Self {
            unrepresentable: read.unrepresentable,
            dropped_elements: read.removed,
            lost: read.lost,
            roots,
            has_wiki_link: read.has_wiki_link,
        };
        (read.doc, summary)
    }
}

/// The `prosemirror` fragment every note body lives in.
pub const BODY_FRAGMENT: &str = "prosemirror";

pub use crate::crdt::utf16::{Utf16Copy, detach};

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

/// Single-pass fallback for `unrepresentable`, `dropped_elements`, and losslessness
/// when serialization did not produce a [`ReadSummary`] (e.g. writing ranges or
/// projected table order). Falls back to [`find_unrepresentable_nodes`] only when
/// `read_fragment` fails.
pub(super) fn fallback_read_stats<T: ReadTxn>(
    txn: &T,
    fragment: &str,
    max_roots: usize,
) -> (Vec<String>, usize, bool) {
    let Some(frag) = txn.get_xml_fragment(fragment) else {
        return (Vec::new(), 0, true);
    };
    match read_fragment(Schema::memry(), txn, &frag) {
        Ok(read) => {
            let lossless =
                read.removed == 0 && read.lost == 0 && read.doc.children().len() <= max_roots;
            (read.unrepresentable, read.removed, lossless)
        }
        Err(_) => (find_unrepresentable_nodes(txn, fragment), 0, false),
    }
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
    blocks_for_markdown_with_stats(txn, fragment, project_table_order).map(|(blocks, _)| blocks)
}

fn blocks_for_markdown_with_stats<T: ReadTxn>(
    txn: &T,
    fragment: &XmlFragmentRef,
    project_table_order: bool,
) -> Option<(Vec<Json>, Option<ReadSummary>)> {
    if !project_table_order || txn.get_map(table_order::ROOT).is_none() {
        let schema = Schema::memry();
        let read = read_fragment(schema, txn, fragment).ok()?;
        let (doc, summary) = ReadSummary::from_read(read);
        let blocks = doc_to_blocks(schema, &doc).ok()?;
        return Some((blocks, Some(summary)));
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
    let blocks = doc_to_blocks_with_projected_tables(schema, &read.doc, &projected).ok()?;
    Some((blocks, None))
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
    serialize_canonical_with_stats(txn, fragment, env, prepare).map(|(markdown, _)| markdown)
}

pub(super) fn serialize_canonical_with_stats<T: ReadTxn>(
    txn: &T,
    fragment: &str,
    env: &Env,
    prepare: Option<&mut dyn FnMut(&Utf16Copy)>,
) -> Option<(String, Option<ReadSummary>)> {
    // y-prosemirror deletes any element it cannot build. This port never does, so
    // only the writing tools, which edit what they read, need a copy; every other
    // read takes the fragment as it is (the read walks text by chunk, so the copy's
    // UTF-16 offsets change nothing it sees).
    let (mut blocks, summary) = if prepare.is_none() {
        match txn.get_xml_fragment(fragment) {
            Some(frag) => blocks_for_markdown_with_stats(txn, &frag, env.project_table_order)?,
            None => return Some((String::new(), Some(ReadSummary::empty()))),
        }
    } else {
        let snapshot = detach(txn)?;
        if let Some(prepare) = prepare {
            prepare(&snapshot);
        }
        let frag = snapshot.get_or_insert_xml_fragment(fragment);
        let snap_txn = snapshot.transact();
        let (blocks, _) =
            blocks_for_markdown_with_stats(&snap_txn, &frag, env.project_table_order)?;
        (blocks, None)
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
        return if held {
            None
        } else {
            Some((String::new(), summary))
        };
    }
    let body = blocks_to_markdown_preserving(&blocks, env.callout_types).ok()?;
    let (definitions, usages) = read_link_references(txn);
    Some((
        restore_link_references(&body, &definitions, &usages),
        summary,
    ))
}

/// Applies the exact transformations that `write_fragment` + `read_fragment`
/// perform on a `pm::Node` document (nesting limit, self-excluding marks,
/// dropping `Any::Null` element attributes so `schema.node` restores defaults,
/// and validating content), without allocating a scratch `yrs::Doc`.
fn roundtrip_pm_doc(schema: &Schema, doc: &Node) -> Option<Node> {
    fn visit_element(schema: &Schema, el: &Node, depth: usize) -> Result<Option<Node>, ()> {
        if depth > MAX_NESTING_DEPTH {
            return Err(());
        }
        let raw = el.children();
        let mut children = Vec::with_capacity(raw.len());
        let mut idx = 0;
        while idx < raw.len() {
            if raw[idx].is_text() {
                if depth + 1 > MAX_NESTING_DEPTH {
                    return Err(());
                }
                while idx < raw.len() && raw[idx].is_text() {
                    let text_node = &raw[idx];
                    for mark in &text_node.marks {
                        if !schema.mark_excludes(mark.ty, mark.ty) {
                            return Err(());
                        }
                    }
                    if let Some(text) = text_node.text.as_deref()
                        && !text.is_empty()
                    {
                        let mut marks = text_node.marks.clone();
                        if marks.len() > 1 {
                            marks.sort_by(|a, b| {
                                schema
                                    .mark_ty(a.ty)
                                    .rank
                                    .cmp(&schema.mark_ty(b.ty).rank)
                                    .then_with(|| {
                                        format!("{:?}", a.attrs).cmp(&format!("{:?}", b.attrs))
                                    })
                            });
                        }
                        if let Ok(built) = schema.text(text, marks) {
                            children.push(built);
                        }
                    }
                    idx += 1;
                }
            } else {
                if let Some(child) = visit_element(schema, &raw[idx], depth + 1)? {
                    children.push(child);
                }
                idx += 1;
            }
        }
        let name = schema.node_ty(el.ty).name;
        let has_null = el.attrs.iter().any(|(_, v)| matches!(v, Any::Null));
        let built = if has_null {
            let filtered: Vec<(String, Any)> = el
                .attrs
                .iter()
                .filter(|(_, v)| !matches!(v, Any::Null))
                .cloned()
                .collect();
            schema.node(name, &filtered, children).ok()
        } else {
            schema.node(name, &el.attrs, children).ok()
        };
        Ok(built)
    }

    let mut children = Vec::with_capacity(doc.children().len());
    for child in doc.children() {
        if child.is_text() {
            return None;
        }
        if let Some(node) = visit_element(schema, child, 1).ok()? {
            children.push(node);
        }
    }
    schema
        .create(
            schema.top_node_type(),
            &[],
            Fragment::from_array(children),
            Vec::new(),
        )
        .ok()
}

fn node_holds_block_container(schema: &Schema, node: &Node) -> bool {
    node.children().iter().any(|child| {
        !child.is_text()
            && (schema.node_ty(child.ty).name == "blockContainer"
                || node_holds_block_container(schema, child))
    })
}

/// True when `markdown` contains a `![[` wiki image embed or holds CriticMarkup
/// or HTML/writing marker comments alongside `!` and `[` that preprocessing
/// (`decode_writing_markers` / `parse_critic_markup`) could strip to uncover
/// `![[`, causing `prepare_seed` to consult `note_path` and `env.embeds`.
fn may_resolve_embeds(markdown: &str) -> bool {
    if !markdown.contains('!') || !markdown.contains('[') {
        return false;
    }
    markdown.contains("![[")
        || markdown.contains("{--")
        || markdown.contains("{++")
        || markdown.contains("{~~")
        || markdown.contains("{>>")
        || markdown.contains("{==")
        || markdown.contains("<!--")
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
    // `note_path` and `env.embeds` are only consulted when `![[...]]` wiki image
    // embeds are present or uncovered by writing-marker / CriticMarkup stripping.
    let cacheable = !may_resolve_embeds(markdown);
    if cacheable
        && let Some(cached) = canonical_cache::get(markdown, record, target, env.callout_types)
    {
        return Some(cached);
    }
    let seed_env = SeedEnv {
        callout_types: env.callout_types,
        embeds: env.embeds,
        serializer: &BlockNoteSerializer,
        html_comments: record.html_comments,
        lossless_blocks: record.lossless_blocks,
        literal_html: record.literal_html,
    };
    let prepared = prepare_seed(&seed_env, markdown, note_path, None, target).ok()?;
    let result = if prepared.writing_sentinels.is_empty() {
        let schema = Schema::memry();
        let doc = apply::build_seed_doc(env, &prepared)?;
        let roundtripped = roundtrip_pm_doc(schema, &doc)?;
        let mut blocks = doc_to_blocks(schema, &roundtripped).ok()?;
        blocks.iter_mut().for_each(drop_stale_mask_tokens_in);
        if blocks.is_empty() {
            if node_holds_block_container(schema, &doc) {
                None
            } else {
                Some(String::new())
            }
        } else {
            let body = blocks_to_markdown_preserving(&blocks, env.callout_types).ok()?;
            Some(restore_link_references(
                &body,
                &prepared.definitions,
                &prepared.usages,
            ))
        }
    } else {
        let scratch = Doc::with_options(Options {
            offset_kind: OFFSET_KIND,
            ..Options::default()
        });
        let fragment = scratch.get_or_insert_xml_fragment(BODY_FRAGMENT);
        {
            let mut txn = scratch.transact_mut();
            if !apply::apply_fragment_seed(env, &prepared, &mut txn, &fragment) {
                return None;
            }
        }
        let txn = scratch.transact();
        serialize_canonical(&txn, BODY_FRAGMENT, env, None)
    };
    if cacheable && let Some(ref value) = result {
        canonical_cache::insert(markdown, record, target, env.callout_types, value);
    }
    result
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

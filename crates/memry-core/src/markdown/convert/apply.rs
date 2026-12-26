//! The write half of a seed: `applyFragmentSeed`, `recordMarkdownSourceInYDoc`,
//! `replaceDocBody` (`crdt-feed.ts`), `repairEmptyBlockIds` and
//! `emptyDocumentBlocks`.

use serde_json::{Value as Json, json};
use yrs::{
    Any, GetString as _, Map as _, ReadTxn, StateVector, Transact as _, TransactionMut,
    WriteTxn as _, Xml as _, XmlFragment, XmlFragmentRef, XmlOut,
};

use super::Env;
use super::canonical::{BODY_FRAGMENT, serialize_canonical};
use super::roots::{
    retained_anchors, write_link_references, write_markdown_source, write_seed_marks,
};
use super::seed::{PreparedSeed, SeedEnv, SeedTarget, prepare_fragment_seed, prepare_seed};
use super::serialize::BlockNoteSerializer;
use super::writing_seed::apply_writing_seed;
use crate::crdt::comments::anchors::Layout;
use crate::markdown::bn::block_to_node::{blocks_to_doc, ensure_block_ids};
use crate::markdown::pm::model::json_to_any;
use crate::markdown::pm::{Node, Schema};
use crate::markdown::shared::critic_markup::CriticMarkupMark;
use crate::markdown::shared::markdown_class::{MarkdownClassThresholds, classify_markdown_content};
use crate::markdown::shared::writing_tools::WritingFrontmatter;
use crate::markdown::yxml::write_fragment;
use crate::protocol::envelope::NOTE_SYNC_MAX_BYTES;

/// How much of the pushable snapshot a freshly seeded doc plus its source
/// record may occupy: half of `NOTE_SYNC_MAX_BYTES` (`MARKDOWN_SOURCE_SNAPSHOT_BUDGET_BYTES`).
pub const MARKDOWN_SOURCE_SNAPSHOT_BUDGET_BYTES: usize = NOTE_SYNC_MAX_BYTES / 2;

/// The ProseMirror document `prepared` becomes: every step of
/// [`apply_fragment_seed`] that can fail, before any of it touches a Y.Doc.
pub fn build_seed_doc(env: &Env, prepared: &PreparedSeed) -> Option<Node> {
    let schema = Schema::memry();
    let mut blocks = prepared.blocks.clone();
    ensure_block_ids(&mut blocks, env.ids);
    blocks_to_doc(schema, &blocks, env.ids).ok()
}

/// `blocksToYFragment`, the three side-channel writes of `applyFragmentSeed`
/// and `applyWritingSeed`. `fragment` must be empty (clear it first for a
/// replace). `false` is the TypeScript's `false`: the caller keeps the file.
///
/// The document is built before the first write, but a `false` from a later
/// step leaves what was written. A caller that must keep the document intact
/// on failure runs this on a copy first (`Converter::replace_body`).
pub fn apply_fragment_seed(
    env: &Env,
    prepared: &PreparedSeed,
    txn: &mut TransactionMut,
    fragment: &XmlFragmentRef,
) -> bool {
    let Some(doc) = build_seed_doc(env, prepared) else {
        return false;
    };
    apply_built_seed(prepared, &doc, txn, fragment, CriticMarks::FromMarkdown)
}

pub(super) fn apply_built_seed(
    prepared: &PreparedSeed,
    doc: &Node,
    txn: &mut TransactionMut,
    fragment: &XmlFragmentRef,
    marks: CriticMarks,
) -> bool {
    if write_fragment(Schema::memry(), txn, fragment, doc).is_err() {
        return false;
    }
    write_link_references(txn, &prepared.definitions, &prepared.usages);
    if !apply_writing_seed(
        txn,
        fragment,
        &prepared.writing_sentinels,
        prepared.writing.as_ref(),
    ) {
        return false;
    }
    if marks == CriticMarks::FromMarkdown {
        write_seed_marks(txn, &prepared.marks, Some(&prepared.plain_text));
    }
    true
}

/// `recordMarkdownSourceInYDoc`: remember what the document was just built
/// from, so the write-back can give the author's spelling back. Stores
/// nothing when the source already is house style, or when doc plus source
/// would not fit the snapshot budget.
pub fn record_markdown_source(env: &Env, txn: &mut TransactionMut, source: &str, fragment: &str) {
    if source.len() > MARKDOWN_SOURCE_SNAPSHOT_BUDGET_BYTES {
        write_markdown_source(txn, None);
        return;
    }
    let doc_bytes = txn.encode_state_as_update_v1(&StateVector::default()).len();
    if doc_bytes + source.len() > MARKDOWN_SOURCE_SNAPSHOT_BUDGET_BYTES {
        write_markdown_source(txn, None);
        return;
    }
    let canonical = serialize_canonical(&*txn, fragment, env, None);
    if canonical.as_deref().is_none_or(|c| c == source) {
        write_markdown_source(txn, None);
        return;
    }
    write_markdown_source(txn, Some(source));
}

pub(super) fn prepare_seed_for_fragment(
    env: &Env,
    markdown: &str,
    note_path: Option<&str>,
    writing: Option<WritingFrontmatter>,
) -> Option<(PreparedSeed, Node)> {
    let seed_env = SeedEnv {
        callout_types: env.callout_types,
        embeds: env.embeds,
        serializer: &BlockNoteSerializer,
        html_comments: true,
        lossless_blocks: true,
        literal_html: true,
    };
    let prepared = prepare_fragment_seed(&seed_env, markdown, note_path, writing).ok()?;
    let doc = build_seed_doc(env, &prepared)?;
    Some((prepared, doc))
}

/// `seedFragment` with `recordSource`: parse `markdown`, write it into the
/// empty `fragment`, and record the source.
pub fn seed_fragment(
    env: &Env,
    markdown: &str,
    note_path: Option<&str>,
    writing: Option<WritingFrontmatter>,
    txn: &mut TransactionMut,
    fragment: &XmlFragmentRef,
    record_source: bool,
) -> bool {
    let Some((prepared, doc)) = prepare_seed_for_fragment(env, markdown, note_path, writing) else {
        return false;
    };
    if !apply_built_seed(&prepared, &doc, txn, fragment, CriticMarks::FromMarkdown) {
        return false;
    }
    if record_source {
        record_markdown_source(env, txn, &prepared.plain_text, BODY_FRAGMENT);
    }
    true
}

/// What `replaceDocBody` did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReplaceOutcome {
    Replaced,
    /// Large-file-class markdown (more than 1 MB or a blank-line-free run over 128 KB).
    RefusedLargeFile,
    /// `unlessChangedFrom` no longer matched the fragment.
    Changed,
    /// The markdown did not convert; the document is untouched.
    Failed,
}

/// Who writes the `criticMarkupMarks` root in a replace (#4425).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum CriticMarks {
    /// The markdown's marks replace the root's: a file's text is the note's.
    #[default]
    FromMarkdown,
    /// The root is left as it is, every field of every mark included: an editor window that
    /// holds the note writes it, and its save may be older than the marks.
    Kept,
}

/// BlockNote's empty document: the one empty paragraph a fresh editor holds.
pub fn empty_document_blocks() -> Vec<Json> {
    vec![json!({"type": "paragraph", "props": {}, "content": [], "children": []})]
}

/// The fragment's XML string (`fragment.toJSON()`), which `unless_changed_from`
/// of [`replace_doc_body`] compares.
pub fn fragment_snapshot<T: ReadTxn>(txn: &T, fragment: &str) -> Option<String> {
    let fragment = txn.get_xml_fragment(fragment)?;
    // `get_string` recurses once per level; a deeper tree has no snapshot.
    if crate::markdown::limits::fragment_too_deep(txn, &fragment) {
        return None;
    }
    Some(fragment.get_string(txn))
}

/// `replaceDocBody` over the converter: swap a note's body for new markdown in
/// one transaction. `unless_changed_from` is [`fragment_snapshot`] taken when
/// the caller read the body.
pub fn replace_doc_body(
    env: &Env,
    txn: &mut TransactionMut,
    markdown: &str,
    note_path: Option<&str>,
    writing: Option<WritingFrontmatter>,
    unless_changed_from: Option<&str>,
    marks: CriticMarks,
) -> ReplaceOutcome {
    if classify_markdown_content(markdown, MarkdownClassThresholds::default())
        .large_file
        .is_some()
    {
        return ReplaceOutcome::RefusedLargeFile;
    }
    let seed_env = SeedEnv {
        callout_types: env.callout_types,
        embeds: env.embeds,
        serializer: &BlockNoteSerializer,
        html_comments: true,
        lossless_blocks: true,
        literal_html: true,
    };
    let Ok(mut prepared) = prepare_seed(
        &seed_env,
        markdown,
        note_path,
        writing,
        SeedTarget::NoteBody,
    ) else {
        return ReplaceOutcome::Failed;
    };
    // An open editor always holds at least one block, and its binding stops
    // following the doc once the fragment is emptied under it.
    if prepared.blocks.is_empty() {
        prepared.blocks = empty_document_blocks();
    }
    // Everything that can fail runs before the first write; the fragment is
    // cleared last, so a failure leaves the body as it was.
    let Some(doc) = build_seed_doc(env, &prepared) else {
        return ReplaceOutcome::Failed;
    };
    let fragment = yrs::WriteTxn::get_or_insert_xml_fragment(txn, BODY_FRAGMENT);
    // A peer can send a tree deeper than the stack: `get_string` and
    // `remove_range` both recurse into it, so it is refused before either runs.
    if crate::markdown::limits::fragment_too_deep(&*txn, &fragment) {
        return ReplaceOutcome::Failed;
    }
    if let Some(expected) = unless_changed_from
        && fragment.get_string(&*txn) != expected
    {
        return ReplaceOutcome::Changed;
    }
    // Rebuilding the fragment destroys every text identity. Do not leave a
    // retained suggestion pointing into the old tree or overwrite its generation.
    let held_body = (marks == CriticMarks::Kept).then_some(prepared.plain_text.as_str());
    let Some(retained) = retained_anchors(env, txn, &prepared.marks, held_body) else {
        tracing::warn!("cannot prove the identity of a retained suggestion");
        return ReplaceOutcome::Failed;
    };
    if !retained.is_empty() {
        // Transactions cannot roll back. Prove the exact target after consuming
        // writing markers, before removing anything from the live fragment.
        let target = yrs::Doc::new();
        let mut trial = target.transact_mut();
        let body = trial.get_or_insert_xml_fragment(BODY_FRAGMENT);
        if !apply_built_seed(&prepared, &doc, &mut trial, &body, CriticMarks::Kept)
            || rebound_pairs(env, &trial, &prepared.plain_text, &retained).is_none()
        {
            return ReplaceOutcome::Failed;
        }
    }
    let length = fragment.len(&*txn);
    if length > 0 {
        fragment.remove_range(txn, 0, length);
    }
    if !apply_built_seed(&prepared, &doc, txn, &fragment, marks) {
        return ReplaceOutcome::Failed;
    }
    if !retained.is_empty() {
        let Some(pairs) = rebound_pairs(env, txn, &prepared.plain_text, &retained) else {
            return ReplaceOutcome::Failed;
        };
        let remaps = txn.get_or_insert_map("criticMarkupUndoAnchors");
        for ((key, _), pair) in retained.into_iter().zip(pairs) {
            remaps.insert(txn, key, pair);
        }
    }
    // The file's new bytes are the source from here on. Without the writing
    // markers: a source still holding them would put a deleted range's
    // comments back on the next write.
    record_markdown_source(env, txn, &prepared.plain_text, BODY_FRAGMENT);
    ReplaceOutcome::Replaced
}

fn rebound_pairs(
    env: &Env,
    txn: &impl ReadTxn,
    plain: &str,
    retained: &[(String, &CriticMarkupMark)],
) -> Option<Vec<Any>> {
    let layout = Layout::for_markdown(txn, plain, env)?;
    retained
        .iter()
        .map(|(_, mark)| {
            let (start, end) = layout.bind(
                u32::try_from(mark.start).ok()?,
                u32::try_from(mark.end).ok()?,
                &mark.visible_text,
            )?;
            Some(json_to_any(&json!({"anchorStart":start, "anchorEnd":end})))
        })
        .collect()
}

/// `repairEmptyBlockIds`: a fresh id on every block container, column list and
/// column whose id is missing or empty. Returns how many were repaired.
pub fn repair_empty_block_ids(
    env: &Env,
    txn: &mut TransactionMut,
    fragment: &XmlFragmentRef,
) -> usize {
    fn visit<F: XmlFragment>(env: &Env, txn: &mut TransactionMut, node: &F, repaired: &mut usize) {
        let children: Vec<XmlOut> = node.children(&*txn).collect();
        for child in children {
            let XmlOut::Element(element) = child else {
                continue;
            };
            let tag = element.tag().to_string();
            if matches!(tag.as_str(), "blockContainer" | "columnList" | "column") {
                let missing = match element.get_attribute(&*txn, "id") {
                    None => true,
                    Some(out) => match out {
                        yrs::Out::Any(Any::String(s)) => s.is_empty(),
                        yrs::Out::Any(Any::Null | Any::Undefined) => true,
                        yrs::Out::Any(Any::Bool(b)) => !b,
                        yrs::Out::Any(Any::Number(n)) => n == 0.0 || n.is_nan(),
                        _ => false,
                    },
                };
                if missing {
                    element.insert_attribute(txn, "id", env.ids.next_id());
                    *repaired += 1;
                }
            }
            visit(env, txn, &element, repaired);
        }
    }
    if crate::markdown::limits::fragment_too_deep(&*txn, fragment) {
        return 0;
    }
    let mut repaired = 0;
    visit(env, txn, fragment, &mut repaired);
    repaired
}

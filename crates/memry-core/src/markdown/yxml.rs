//! The Yjs `XmlFragment` and the ProseMirror document it holds, in both
//! directions, with y-prosemirror 1.3.7 semantics (`sync-plugin.js`).
//!
//! **Reading** is `createNodeFromYElement`: every element is built through
//! `schema.node`, and an element the schema cannot build is *removed* (y-prosemirror
//! deletes it from the shared document) together with everything under it.
//! The parent is then built from what is left, so one unbuildable child can
//! take the whole branch with it, e.g. a `tableRow` that ends up childless.
//! This function reads and never deletes: [`ReadFragment::removed`] counts
//! what the TypeScript repair would have deleted, so the caller can read the
//! live fragment where the TypeScript reads a detached copy
//! (`blocknote-converter.ts:365-380`). What the
//! read drops inside the elements it keeps (a run under an unknown mark, an
//! attribute the schema does not declare) is counted in [`ReadFragment::lost`],
//! so the two together say whether the document holds the whole fragment.
//!
//! **Writing** is `prosemirrorToYXmlFragment` into an empty fragment: one
//! element per node with its attributes (an `Undefined` value is written, a
//! `Null` one is skipped), one `XmlText` per run of adjacent text nodes with
//! the marks as formatting attributes.
//!
//! Known divergences, none reachable from a document y-prosemirror wrote: a
//! text run that is not a string insert is dropped like a failed `XmlText`,
//! and two marks of one type on one run are ordered by their attributes
//! instead of their key order in the JavaScript object.

use yrs::types::Delta;
use yrs::types::text::YChange;
use yrs::types::xml::{XmlElementPrelim, XmlTextPrelim};
use yrs::{
    Any, Out, ReadTxn, Text as _, TransactionMut, Xml as _, XmlElementRef, XmlFragment,
    XmlFragmentRef, XmlOut, XmlTextRef,
};

use super::pm::{Fragment, Mark, Node, Schema};
use crate::crdt::table_order;

/// Mark attributes a shipped desktop release wrote into Y formatting that this schema no
/// longer declares, and that nothing ever read back: reading them is not a loss.
///
/// Derived from each release's real `pmSchema` (`apps/desktop/scripts/markdown-oracle/
/// blocknote-history.mts`, committed as `markdown-convert/blocknote-<version>.json`), and
/// checked against it by `tests/markdown_yxml_vectors.rs`:
///
/// - `link.{target, rel, class, title}`: BlockNote 0.47.1 (desktop releases v2026.4.28 to
///   v2026-09-19) built its link mark from `@tiptap/extension-link` 3.19, which declares
///   them with the defaults `_blank`, `noopener noreferrer nofollow`, null, null, so every
///   link those releases wrote carries `target` and `rel`. The release turned a link mark
///   into the block `{ type: "link", href, content }` (`nodeToBlock`) before any markdown
///   was written, so no file ever held them, and 0.54.2 reads past them.
///
/// The AI suggestion marks of 0.47.1 (`insertion`, `deletion`, `modification`) are not
/// here: they lived on a forked document (`ForkYDocExtension`) and were resolved before the
/// merge, so one found in Y is unresolved content, which stays lost.
pub const RETIRED_MARK_ATTRS: &[(&str, &[&str])] =
    &[("link", &["target", "rel", "class", "title"])];

#[derive(Debug, thiserror::Error, PartialEq)]
pub enum YxmlError {
    /// A text node directly under the fragment, or a nested fragment anywhere:
    /// y-prosemirror throws and the whole conversion fails.
    #[error("the fragment holds a node y-prosemirror cannot convert")]
    Unconvertible,
    #[error("the target fragment is not empty")]
    NotEmpty,
    #[error("mark type {0} does not exclude itself; its name needs a content hash")]
    OverlappingMark(String),
}

pub struct ReadFragment {
    /// The document node (`schema.topNodeType.create(null, children)`, which
    /// does not check the content).
    pub doc: Node,
    /// Elements that were in the fragment and are not in `doc`.
    pub removed: usize,
    /// Content the read dropped inside what it kept, which `removed` does not
    /// count: a text run with a mark this schema does not know, a run that is not
    /// plain text, and an attribute of an element, a mark or an `XmlText` the
    /// schema does not declare (a `Null` or `Undefined` value holds nothing, and a
    /// [`RETIRED_MARK_ATTRS`] one was never read; neither is counted). Zero together
    /// with `removed` means the document holds everything the fragment does.
    pub lost: usize,
    /// Node names in the fragment the schema cannot construct, in first-seen order.
    /// Populated by the fused single-pass read (non-projected table mode).
    pub(crate) unrepresentable: Vec<String>,
    /// True when any element in the fragment had tag `wikiLink`.
    pub(crate) has_wiki_link: bool,
}

/// `yXmlFragmentToProseMirrorRootNode`.
pub fn read_fragment<T: ReadTxn>(
    schema: &Schema,
    txn: &T,
    fragment: &XmlFragmentRef,
) -> Result<ReadFragment, YxmlError> {
    read_fragment_with_table_order(schema, txn, fragment, false)
}

#[derive(Default)]
struct FusedAccum {
    total: usize,
    lost: usize,
    unrepresentable: Vec<String>,
    has_wiki_link: bool,
}

pub(crate) fn read_fragment_with_table_order<T: ReadTxn>(
    schema: &Schema,
    txn: &T,
    fragment: &XmlFragmentRef,
    project_table_order: bool,
) -> Result<ReadFragment, YxmlError> {
    if !project_table_order {
        let mut children = Vec::new();
        let mut kept = 0;
        let mut accum = FusedAccum::default();
        for child in fragment.children(txn) {
            match child {
                XmlOut::Element(element) => {
                    if let Some((node, k)) =
                        build_element_fused(schema, txn, &element, 1, &mut accum)?
                    {
                        children.push(node);
                        kept += k;
                    }
                }
                XmlOut::Text(_) | XmlOut::Fragment(_) => return Err(YxmlError::Unconvertible),
            }
        }
        let doc = schema
            .create(
                schema.top_node_type(),
                &[],
                Fragment::from_array(children),
                Vec::new(),
            )
            .map_err(|_| YxmlError::Unconvertible)?;
        return Ok(ReadFragment {
            doc,
            removed: accum.total - kept,
            lost: accum.lost,
            unrepresentable: accum.unrepresentable,
            has_wiki_link: accum.has_wiki_link,
        });
    }
    if crate::markdown::limits::fragment_too_deep(txn, fragment) {
        return Err(YxmlError::Unconvertible);
    }
    let mut children = Vec::new();
    let mut total = 0;
    let mut lost = 0;
    for child in fragment.children(txn) {
        match child {
            XmlOut::Element(element) => {
                total += count_elements(&element, txn);
                if let Some(node) =
                    build_element(schema, txn, &element, &mut lost, project_table_order)?
                {
                    children.push(node);
                }
            }
            XmlOut::Text(_) | XmlOut::Fragment(_) => return Err(YxmlError::Unconvertible),
        }
    }
    let kept: usize = children.iter().map(count_nodes).sum();
    let doc = schema
        .create(
            schema.top_node_type(),
            &[],
            Fragment::from_array(children),
            Vec::new(),
        )
        .map_err(|_| YxmlError::Unconvertible)?;
    Ok(ReadFragment {
        doc,
        removed: total - kept,
        lost,
        unrepresentable: Vec::new(),
        has_wiki_link: false,
    })
}

fn build_element_fused<T: ReadTxn>(
    schema: &Schema,
    txn: &T,
    element: &XmlElementRef,
    depth: usize,
    accum: &mut FusedAccum,
) -> Result<Option<(Node, usize)>, YxmlError> {
    use crate::markdown::limits::MAX_NESTING_DEPTH;
    if depth > MAX_NESTING_DEPTH {
        return Err(YxmlError::Unconvertible);
    }
    accum.total += 1;
    let tag = element.tag();
    let tag_str = tag.as_ref();
    if tag_str == "wikiLink" {
        accum.has_wiki_link = true;
    }
    if schema.node_type(tag_str).is_none() && !accum.unrepresentable.iter().any(|u| u == tag_str) {
        accum.unrepresentable.push(tag_str.to_owned());
    }
    let mut children = Vec::new();
    let mut child_kept = 0;
    for child in element.children(txn) {
        if depth + 1 > MAX_NESTING_DEPTH {
            return Err(YxmlError::Unconvertible);
        }
        match child {
            XmlOut::Element(inner) => {
                if let Some((node, kept)) =
                    build_element_fused(schema, txn, &inner, depth + 1, accum)?
                {
                    children.push(node);
                    child_kept += kept;
                }
            }
            XmlOut::Text(text) => {
                accum.lost += text.attributes(txn).filter(|(_, v)| holds_value(v)).count();
                match text_nodes(schema, txn, &text, &mut accum.lost) {
                    Some(nodes) => children.extend(nodes),
                    None => accum.lost += 1,
                }
            }
            XmlOut::Fragment(_) => return Err(YxmlError::Unconvertible),
        }
    }
    Ok(
        finish_element(schema, txn, element, children, &mut accum.lost)
            .map(|node| (node, 1 + child_kept)),
    )
}

fn count_elements<T: ReadTxn>(element: &XmlElementRef, txn: &T) -> usize {
    1 + element
        .children(txn)
        .map(|child| match child {
            XmlOut::Element(inner) => count_elements(&inner, txn),
            _ => 0,
        })
        .sum::<usize>()
}

fn count_nodes(node: &Node) -> usize {
    if node.is_text() {
        return 0;
    }
    1 + node.children().iter().map(count_nodes).sum::<usize>()
}

/// `createNodeFromYElement`: `None` is the element y-prosemirror deletes.
fn build_element<T: ReadTxn>(
    schema: &Schema,
    txn: &T,
    element: &XmlElementRef,
    lost: &mut usize,
    project_table_order: bool,
) -> Result<Option<Node>, YxmlError> {
    let mut children = Vec::new();
    if project_table_order
        && element.tag().as_ref() == "table"
        && let Some(order) = table_order::read(element, txn)
    {
        for (index, (row, cells)) in order.rows.iter().enumerate() {
            let mut logical = Vec::new();
            let mut start = 0_usize;
            for (column, cell) in cells.iter().enumerate() {
                let end = start.saturating_add(table_order::span(cell, txn, "colspan"));
                if let Some(mut node) = build_element(schema, txn, cell, lost, project_table_order)?
                {
                    let role = if order.is_header(index, column, cell) {
                        "tableHeader"
                    } else {
                        "tableCell"
                    };
                    if let Some(ty) = schema.node_type(role) {
                        node.ty = ty;
                    }
                    if index == 0
                        && let Some(widths) = order
                            .widths
                            .as_ref()
                            .and_then(|values| values.get(start..end))
                        && let Some((_, width)) =
                            node.attrs.iter_mut().find(|(key, _)| key == "colwidth")
                    {
                        *width = Any::Array(widths.to_vec().into());
                    }
                    logical.push(node);
                }
                start = end;
            }
            children.extend(finish_element(schema, txn, row, logical, lost));
        }
        return Ok(finish_element(schema, txn, element, children, lost));
    }
    for child in element.children(txn) {
        match child {
            XmlOut::Element(inner) => children.extend(build_element(
                schema,
                txn,
                &inner,
                lost,
                project_table_order,
            )?),
            XmlOut::Text(text) => {
                // y-prosemirror reads no attribute of an `XmlText` itself.
                *lost += text.attributes(txn).filter(|(_, v)| holds_value(v)).count();
                match text_nodes(schema, txn, &text, lost) {
                    Some(nodes) => children.extend(nodes),
                    None => *lost += 1,
                }
            }
            XmlOut::Fragment(_) => return Err(YxmlError::Unconvertible),
        }
    }
    Ok(finish_element(schema, txn, element, children, lost))
}

fn finish_element<T: ReadTxn>(
    schema: &Schema,
    txn: &T,
    element: &XmlElementRef,
    children: Vec<Node>,
    lost: &mut usize,
) -> Option<Node> {
    let attrs: Vec<(String, Any)> = element
        .attributes(txn)
        .map(|(name, value)| (name.to_owned(), out_to_any(value, txn)))
        .collect();
    let node = schema.node(element.tag(), &attrs, children).ok();
    if let Some(node) = &node {
        *lost += undeclared(&attrs, &node.attrs);
    }
    node
}

/// The given attributes with a value that the built ones do not hold.
fn undeclared(given: &[(String, Any)], built: &[(String, Any)]) -> usize {
    given
        .iter()
        .filter(|(name, value)| {
            !matches!(value, Any::Null | Any::Undefined) && !built.iter().any(|(k, _)| k == name)
        })
        .count()
}

fn retired_attrs(mark: &str) -> &'static [&'static str] {
    RETIRED_MARK_ATTRS
        .iter()
        .find(|(name, _)| *name == mark)
        .map_or(&[], |(_, attrs)| attrs)
}

fn holds_value(value: &Out) -> bool {
    !matches!(value, Out::Any(Any::Null | Any::Undefined))
}

/// `createTextNodesFromYText`: `None` when a mark is unknown (the text is
/// deleted), otherwise one text node per formatting run. A mark attribute the
/// mark type does not declare is counted in `lost`.
fn text_nodes<T: ReadTxn>(
    schema: &Schema,
    txn: &T,
    text: &XmlTextRef,
    lost: &mut usize,
) -> Option<Vec<Node>> {
    let mut nodes = Vec::new();
    for chunk in text.diff(txn, YChange::identity) {
        let Out::Any(Any::String(value)) = &chunk.insert else {
            return None;
        };
        let mut marks = Vec::new();
        if let Some(attributes) = chunk.attributes.as_deref()
            && !attributes.is_empty()
        {
            let mut process = |name: &str, value: &Any| -> Option<()> {
                let canonical = mark_name(name);
                let ty = schema.mark_type(canonical)?;
                let mark = schema.create_mark(ty, value).ok()?;
                if let Any::Map(given) = value
                    && !given.is_empty()
                {
                    let retired = retired_attrs(canonical);
                    *lost += given
                        .iter()
                        .filter(|(k, v)| {
                            !retired.contains(&k.as_str())
                                && !matches!(v, Any::Null | Any::Undefined)
                                && !mark.attrs.iter().any(|(declared, _)| declared == *k)
                        })
                        .count();
                }
                marks.push(mark);
                Some(())
            };
            if attributes.len() == 1 {
                let (k, v) = attributes.iter().next().expect("len == 1");
                process(k.as_ref(), v)?;
            } else {
                let mut entries: Vec<(&str, &Any)> =
                    attributes.iter().map(|(k, v)| (k.as_ref(), v)).collect();
                entries.sort_by(|a, b| a.0.cmp(b.0));
                for (name, value) in entries {
                    process(name, value)?;
                }
            }
        }
        if marks.len() > 1 {
            marks.sort_by(|a, b| {
                schema
                    .mark_ty(a.ty)
                    .rank
                    .cmp(&schema.mark_ty(b.ty).rank)
                    .then_with(|| format!("{:?}", a.attrs).cmp(&format!("{:?}", b.attrs)))
            });
        }
        nodes.push(schema.text(value, marks).ok()?);
    }
    Some(nodes)
}

/// `yattr2markname`: `name--<8 chars of [a-zA-Z0-9+/=]>` is a hashed key.
fn mark_name(attribute: &str) -> &str {
    let Some(split) = attribute.len().checked_sub(10) else {
        return attribute;
    };
    let (name, suffix) = attribute.split_at_checked(split).unwrap_or((attribute, ""));
    let hashed = suffix.len() == 10
        && suffix.starts_with("--")
        && suffix[2..]
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='));
    if hashed { name } else { attribute }
}

fn out_to_any<T: ReadTxn>(value: Out, txn: &T) -> Any {
    match value {
        Out::Any(any) => any,
        other => Any::String(other.to_string(txn).into()),
    }
}

/// `prosemirrorToYXmlFragment(doc, fragment)` for an empty `fragment`: the
/// children of `doc` become the fragment's children.
pub fn write_fragment(
    schema: &Schema,
    txn: &mut TransactionMut,
    fragment: &XmlFragmentRef,
    doc: &Node,
) -> Result<(), YxmlError> {
    if fragment.len(txn) != 0 {
        return Err(YxmlError::NotEmpty);
    }
    write_children(schema, txn, fragment, doc)
}

/// Inserts `node`'s children into an empty `parent`.
///
/// `yrs::Branch` has no tail pointer, so `push_back` walks the sibling linked
/// list from index 0 on every insert (`O(N^2)`). Walking `children` in reverse
/// and calling `push_front` (index 0) hits `Branch::insert_at`'s O(1) fast path
/// while producing the identical XML child order.
fn write_children<F: XmlFragment>(
    schema: &Schema,
    txn: &mut TransactionMut,
    parent: &F,
    node: &Node,
) -> Result<(), YxmlError> {
    let children = node.children();
    let mut end = children.len();
    while end > 0 {
        if children[end - 1].is_text() {
            let mut start = end - 1;
            while start > 0 && children[start - 1].is_text() {
                start -= 1;
            }
            write_text_run(schema, txn, parent, &children[start..end])?;
            end = start;
        } else {
            end -= 1;
            let child = &children[end];
            let name = schema.node_ty(child.ty).name;
            let element = parent.push_front(txn, XmlElementPrelim::empty(name));
            for (key, value) in &child.attrs {
                if !matches!(value, Any::Null) {
                    element.insert_attribute(txn, key.as_str(), value.clone());
                }
            }
            write_children(schema, txn, &element, child)?;
        }
    }
    Ok(())
}

fn write_text_run<F: XmlFragment>(
    schema: &Schema,
    txn: &mut TransactionMut,
    parent: &F,
    run: &[Node],
) -> Result<(), YxmlError> {
    let mut deltas = Vec::with_capacity(run.len());
    for node in run {
        let attributes = mark_attributes(schema, &node.marks)?;
        let content = node.text.as_deref().unwrap_or("");
        if content.is_empty() {
            continue;
        }
        let attrs = (!attributes.is_empty()).then(|| Box::new(attributes));
        deltas.push(Delta::Inserted(Any::from(content), attrs));
    }
    let text = parent.push_front(txn, XmlTextPrelim::new(""));
    if !deltas.is_empty() {
        text.apply_delta(txn, deltas);
    }
    Ok(())
}

/// `marksToAttributes` for marks that exclude themselves, which is every mark
/// of the memry schema. A mark that does not would be keyed
/// `name--<hash of its JSON>`; no such mark exists, so it is an error rather
/// than a guessed key.
fn mark_attributes(schema: &Schema, marks: &[Mark]) -> Result<yrs::types::Attrs, YxmlError> {
    let mut out = yrs::types::Attrs::new();
    for mark in marks {
        let mark_ty = schema.mark_ty(mark.ty);
        if !schema.mark_excludes(mark.ty, mark.ty) {
            return Err(YxmlError::OverlappingMark(mark_ty.name.to_owned()));
        }
        let values: std::collections::HashMap<String, Any> = mark.attrs.iter().cloned().collect();
        out.insert(mark_ty.name.into(), Any::from(values));
    }
    Ok(out)
}

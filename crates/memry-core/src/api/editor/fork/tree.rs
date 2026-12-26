//! A later root of a forked body, read into owned blocks the merge writes again, and their
//! canonical bytes, which the merge hashes.
//!
//! The read fails closed on what a copy could not carry exactly: a child that is not an XML node,
//! a nested fragment, a shared type held as an attribute or embedded in text, a plain value
//! embedded in text, attributes on a text node (no shipped writer leaves one), and a text whose
//! marks would take more than [`MAX_MARKS_PER_TEXT`] format calls. Each format call walks the
//! text from its start, so the cap bounds the writer's cost. The caller checks the depth first
//! ([`crate::markdown::limits::fragment_too_deep`]): the read recurses once per level.

use std::collections::{BTreeSet, HashSet};

use sha2::{Digest as _, Sha256};
use yrs::types::text::YChange;
use yrs::{Any, ID, Out, ReadTxn, Text as _, Xml, XmlElementRef, XmlFragment as _, XmlOut};

use crate::crdt::node_shapes;

/// Format calls one copied text may take.
pub(super) const MAX_MARKS_PER_TEXT: usize = 512;

/// Nesting of arrays and maps in one attribute or mark value. [`canonical`] recurses through it.
const MAX_VALUE_DEPTH: usize = 32;

/// The tags whose `id` names a block. A copy keeps each one unless the first root or an earlier
/// copy holds it; other ids (an inline node's target) are content and never change.
const CONTAINERS: [&str; 3] = ["blockContainer", "columnList", "column"];

/// One copied node.
#[derive(Debug, Clone, PartialEq)]
pub(super) enum Node {
    /// Attributes sorted by name.
    Element {
        tag: String,
        attrs: Vec<(String, Any)>,
        children: Vec<Node>,
    },
    /// The text, and its marks sorted by key, then by start.
    Text { text: String, marks: Vec<Mark> },
}

/// One mark over a byte range of a text: the longest run of chunks that hold `key` at `value`.
#[derive(Debug, Clone, PartialEq)]
pub(super) struct Mark {
    pub(super) key: String,
    pub(super) value: Any,
    pub(super) start: u32,
    pub(super) len: u32,
}

/// `root`'s children, read to be written again.
pub(super) fn blocks<T: ReadTxn>(txn: &T, root: &XmlElementRef) -> Result<Vec<Node>, &'static str> {
    children(txn, root)
}

fn children<T: ReadTxn>(txn: &T, element: &XmlElementRef) -> Result<Vec<Node>, &'static str> {
    let nodes = element
        .children(txn)
        .map(|child| node(txn, child))
        .collect::<Result<Vec<_>, _>>()?;
    // `children` ends at a child that is not an XML node, and `len` counts it.
    if u32::try_from(nodes.len()) != Ok(element.len(txn)) {
        return Err("an element holds a child that is not an XML node");
    }
    Ok(nodes)
}

fn node<T: ReadTxn>(txn: &T, out: XmlOut) -> Result<Node, &'static str> {
    match out {
        XmlOut::Element(element) => Ok(Node::Element {
            tag: element.tag().to_string(),
            attrs: attributes(txn, &element)?,
            children: children(txn, &element)?,
        }),
        XmlOut::Text(text) => {
            if text.attributes(txn).next().is_some() {
                return Err("a text node holds attributes");
            }
            let mut chunks = Vec::new();
            for diff in text.diff(txn, YChange::identity) {
                let Out::Any(Any::String(chunk)) = diff.insert else {
                    return Err("a text embeds a value");
                };
                let mut marks: Vec<(String, Any)> = diff
                    .attributes
                    .map(|attrs| {
                        attrs
                            .iter()
                            .map(|(k, v)| (k.to_string(), v.clone()))
                            .collect()
                    })
                    .unwrap_or_default();
                if !marks.iter().all(|(_, value)| shallow(value)) {
                    return Err("a mark value nests too deep");
                }
                marks.sort_by(|a, b| a.0.cmp(&b.0));
                chunks.push((chunk.to_string(), marks));
            }
            text_node(&chunks)
        }
        XmlOut::Fragment(_) => Err("an element holds a nested fragment"),
    }
}

/// Every attribute, sorted by name; refused when one is a shared type.
fn attributes<T: ReadTxn, X: Xml>(txn: &T, node: &X) -> Result<Vec<(String, Any)>, &'static str> {
    let mut attrs = node
        .attributes(txn)
        .map(|(name, value)| match value {
            Out::Any(value) if shallow(&value) => Ok((name.to_owned(), value)),
            Out::Any(_) => Err("an attribute value nests too deep"),
            _ => Err("an attribute holds a shared type"),
        })
        .collect::<Result<Vec<_>, _>>()?;
    attrs.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(attrs)
}

/// Whether `value` nests at most [`MAX_VALUE_DEPTH`] arrays and maps. Iterative.
fn shallow(value: &Any) -> bool {
    let mut stack = vec![(value, 0)];
    while let Some((value, depth)) = stack.pop() {
        let inner: Box<dyn Iterator<Item = &Any>> = match value {
            Any::Array(values) => Box::new(values.iter()),
            Any::Map(map) => Box::new(map.values()),
            _ => continue,
        };
        if depth >= MAX_VALUE_DEPTH {
            return false;
        }
        stack.extend(inner.map(|value| (value, depth + 1)));
    }
    true
}

/// A text from its chunks, each mark the longest run of chunks holding one key at one value.
pub(super) fn text_node(chunks: &[(String, Vec<(String, Any)>)]) -> Result<Node, &'static str> {
    let keys: BTreeSet<&str> = chunks
        .iter()
        .flat_map(|(_, marks)| marks.iter().map(|(key, _)| key.as_str()))
        .collect();
    let mut marks: Vec<Mark> = Vec::new();
    for key in keys {
        let mut start = 0u32;
        let mut open: Option<Mark> = None;
        for (chunk, chunk_marks) in chunks {
            let len = u32::try_from(chunk.len()).map_err(|_| "a text is too long")?;
            let value = chunk_marks.iter().find(|(k, _)| k == key).map(|(_, v)| v);
            match (&mut open, value) {
                (Some(mark), Some(value)) if mark.value == *value => mark.len += len,
                (_, value) => {
                    marks.extend(open.take());
                    open = value.map(|value| Mark {
                        key: key.to_owned(),
                        value: value.clone(),
                        start,
                        len,
                    });
                }
            }
            start = start.checked_add(len).ok_or("a text is too long")?;
        }
        marks.extend(open);
        if marks.len() > MAX_MARKS_PER_TEXT {
            return Err("a text holds more marks than a merge formats");
        }
    }
    Ok(Node::Text {
        text: chunks.iter().map(|(chunk, _)| chunk.as_str()).collect(),
        marks,
    })
}

/// The block ids `root` holds, added to `taken`. Iterative; the caller checked the depth anyway.
pub(super) fn block_ids<T: ReadTxn>(txn: &T, root: &XmlElementRef, taken: &mut HashSet<String>) {
    let mut stack = vec![root.clone()];
    while let Some(element) = stack.pop() {
        if CONTAINERS.contains(&element.tag().as_ref())
            && let Some(Out::Any(Any::String(id))) = element.get_attribute(txn, "id")
        {
            taken.insert(id.to_string());
        }
        stack.extend(element.children(txn).filter_map(|child| match child {
            XmlOut::Element(child) => Some(child),
            _ => None,
        }));
    }
}

/// The blank paragraph that leads the blocks copied from the root `victim` into `survivor`.
pub(super) fn blank(survivor: &ID, victim: &ID, taken: &mut HashSet<String>) -> Node {
    let id = free_id(taken, &[b"blank", &id_bytes(survivor), &id_bytes(victim)]);
    let mut props: Vec<(String, Any)> = node_shapes::defaults_for("paragraph")
        .unwrap_or_default()
        .iter()
        .map(|prop| (prop.name.to_owned(), prop.value.to_any()))
        .collect();
    props.sort_by(|a, b| a.0.cmp(&b.0));
    Node::Element {
        tag: "blockContainer".to_owned(),
        attrs: vec![("id".to_owned(), Any::String(id.into()))],
        children: vec![Node::Element {
            tag: "paragraph".to_owned(),
            attrs: props,
            children: Vec::new(),
        }],
    }
}

/// Gives each block in `nodes` whose id is taken (by the first root or an earlier copy) an id
/// derived from the roots and the old id, and takes every id the copy then holds.
pub(super) fn remap(nodes: &mut [Node], survivor: &ID, victim: &ID, taken: &mut HashSet<String>) {
    let (survivor, victim) = (id_bytes(survivor), id_bytes(victim));
    let mut stack: Vec<&mut Node> = nodes.iter_mut().rev().collect();
    while let Some(node) = stack.pop() {
        let Node::Element {
            tag,
            attrs,
            children,
        } = node
        else {
            continue;
        };
        if CONTAINERS.contains(&tag.as_str()) {
            for (name, value) in attrs.iter_mut() {
                let Any::String(id) = value else { continue };
                if name != "id" {
                    continue;
                }
                if taken.contains(id.as_ref()) {
                    let new = free_id(taken, &[b"remap", &survivor, &victim, id.as_bytes()]);
                    *value = Any::String(new.into());
                } else {
                    taken.insert(id.to_string());
                }
            }
        }
        stack.extend(children.iter_mut().rev());
    }
}

/// A uuid-shaped id hashed from `parts` and a counter, the first one `taken` lacks; taken.
fn free_id(taken: &mut HashSet<String>, parts: &[&[u8]]) -> String {
    let mut counter = 0u32;
    loop {
        let mut hash = Sha256::new();
        hash.update(b"memry-fork-merge-id");
        for part in parts {
            put(&mut hash, part);
        }
        hash.update(counter.to_be_bytes());
        let id = uuid_shaped(&hash.finalize()[..16]);
        if taken.insert(id.clone()) {
            return id;
        }
        counter += 1;
    }
}

/// BlockNote's block id shape, a lowercase UUID v4, from 16 bytes.
fn uuid_shaped(bytes: &[u8]) -> String {
    let mut bytes = bytes.to_vec();
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex = hex::encode(bytes);
    format!(
        "{}-{}-{}-{}-{}",
        &hex[0..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..32]
    )
}

pub(super) fn id_bytes(id: &ID) -> [u8; 12] {
    let mut out = [0u8; 12];
    out[..8].copy_from_slice(&id.client.get().to_be_bytes());
    out[8..].copy_from_slice(&id.clock.to_be_bytes());
    out
}

fn put(hash: &mut Sha256, bytes: &[u8]) {
    hash.update((bytes.len() as u64).to_be_bytes());
    hash.update(bytes);
}

/// The canonical bytes of `nodes`: tags, attributes and mark values with map keys sorted, every
/// length prefixed, numbers by their bits. Two reads of equal trees give equal bytes, whatever
/// order a decoded map holds its keys in.
pub(super) fn canonical(nodes: &[Node], out: &mut Vec<u8>) {
    out.extend((nodes.len() as u64).to_be_bytes());
    for node in nodes {
        match node {
            Node::Element {
                tag,
                attrs,
                children,
            } => {
                out.push(1);
                bytes(out, tag.as_bytes());
                out.extend((attrs.len() as u64).to_be_bytes());
                for (name, value) in attrs {
                    bytes(out, name.as_bytes());
                    any(out, value);
                }
                canonical(children, out);
            }
            Node::Text { text, marks } => {
                out.push(2);
                bytes(out, text.as_bytes());
                out.extend((marks.len() as u64).to_be_bytes());
                for mark in marks {
                    bytes(out, mark.key.as_bytes());
                    any(out, &mark.value);
                    out.extend(mark.start.to_be_bytes());
                    out.extend(mark.len.to_be_bytes());
                }
            }
        }
    }
}

fn bytes(out: &mut Vec<u8>, value: &[u8]) {
    out.extend((value.len() as u64).to_be_bytes());
    out.extend(value);
}

fn any(out: &mut Vec<u8>, value: &Any) {
    match value {
        Any::Null => out.push(0),
        Any::Undefined => out.push(1),
        Any::Bool(value) => out.extend([2, u8::from(*value)]),
        Any::Number(value) => {
            out.push(3);
            out.extend(value.to_bits().to_be_bytes());
        }
        Any::BigInt(value) => {
            out.push(4);
            out.extend(value.to_be_bytes());
        }
        Any::String(value) => {
            out.push(5);
            bytes(out, value.as_bytes());
        }
        Any::Buffer(value) => {
            out.push(6);
            bytes(out, value);
        }
        Any::Array(values) => {
            out.push(7);
            out.extend((values.len() as u64).to_be_bytes());
            values.iter().for_each(|value| any(out, value));
        }
        Any::Map(map) => {
            out.push(8);
            let mut entries: Vec<_> = map.iter().collect();
            entries.sort_by(|a, b| a.0.cmp(b.0));
            out.extend((entries.len() as u64).to_be_bytes());
            for (key, value) in entries {
                bytes(out, key.as_bytes());
                any(out, value);
            }
        }
    }
}

//! An arena DOM and the HTML fragment parser that fills it.
//!
//! BlockNote's HTML path runs on jsdom: `div.innerHTML = html` (parse5's
//! fragment algorithm with a `div` context), then tree edits
//! (`nestedListsToBlockNoteStructure`), then ProseMirror's `DOMParser` reading
//! the result. This module is the slice of the DOM those steps use: nodes in a
//! `Vec` addressed by index, html5ever as the tree builder (also a WHATWG
//! parser, so the same tree for the same input), the selector subset the parse
//! rules need and a CSS declaration reader for `element.style`.

mod build;
mod select;
mod style;

use std::borrow::Cow;
use std::fmt::Write as _;

pub use build::parse_fragment_in_div;
pub use select::Selector;
pub use style::Style;

pub type NodeId = usize;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ns {
    Html,
    Svg,
    MathMl,
}

#[derive(Debug, Clone)]
pub struct Element {
    /// The local name as parsed: lower case for HTML elements.
    pub name: String,
    pub ns: Ns,
    pub attrs: Vec<(String, String)>,
    /// A `<template>`'s content is a separate fragment, not a child list.
    pub template_content: Option<NodeId>,
}

#[derive(Debug, Clone)]
pub enum NodeData {
    Document,
    Element(Element),
    Text(String),
    Comment(String),
}

#[derive(Debug, Clone)]
struct Node {
    data: NodeData,
    parent: Option<NodeId>,
    prev_sibling: Option<NodeId>,
    next_sibling: Option<NodeId>,
    children: Vec<NodeId>,
    depth: usize,
}

#[derive(Debug, Default, Clone)]
pub struct Dom {
    nodes: Vec<Node>,
    too_deep: bool,
    has_comments: bool,
}

impl Dom {
    pub fn new() -> Dom {
        Dom::default()
    }

    fn alloc(&mut self, data: NodeData) -> NodeId {
        if matches!(data, NodeData::Comment(_)) {
            self.has_comments = true;
        }
        self.nodes.push(Node {
            data,
            parent: None,
            prev_sibling: None,
            next_sibling: None,
            children: Vec::new(),
            depth: 0,
        });
        self.nodes.len() - 1
    }

    pub fn has_comments(&self) -> bool {
        self.has_comments
    }

    pub fn create_document(&mut self) -> NodeId {
        self.alloc(NodeData::Document)
    }

    pub fn create_element(&mut self, name: &str) -> NodeId {
        self.alloc(NodeData::Element(Element {
            name: name.to_ascii_lowercase(),
            ns: Ns::Html,
            attrs: Vec::new(),
            template_content: None,
        }))
    }

    pub fn create_text(&mut self, text: &str) -> NodeId {
        self.alloc(NodeData::Text(text.to_owned()))
    }

    pub fn data(&self, id: NodeId) -> &NodeData {
        &self.nodes[id].data
    }

    pub fn element(&self, id: NodeId) -> Option<&Element> {
        match &self.nodes[id].data {
            NodeData::Element(el) => Some(el),
            _ => None,
        }
    }

    pub fn is_element(&self, id: NodeId) -> bool {
        self.element(id).is_some()
    }

    /// `Node.nodeName`: upper case for an HTML element, the local name otherwise.
    pub fn node_name(&self, id: NodeId) -> String {
        match &self.nodes[id].data {
            NodeData::Element(el) if el.ns == Ns::Html => el.name.to_ascii_uppercase(),
            NodeData::Element(el) => el.name.clone(),
            NodeData::Text(_) => "#text".into(),
            NodeData::Comment(_) => "#comment".into(),
            NodeData::Document => "#document".into(),
        }
    }

    /// `nodeName.toLowerCase()` without allocating for HTML elements.
    pub fn node_name_lower_cow(&self, id: NodeId) -> Cow<'_, str> {
        match &self.nodes[id].data {
            NodeData::Element(el) if el.ns == Ns::Html => Cow::Borrowed(&el.name),
            NodeData::Element(el) => Cow::Owned(el.name.to_lowercase()),
            NodeData::Text(_) => Cow::Borrowed("#text"),
            NodeData::Comment(_) => Cow::Borrowed("#comment"),
            NodeData::Document => Cow::Borrowed("#document"),
        }
    }

    /// True when `node_name(id) == upper` (where `upper` is an ASCII uppercase HTML tag).
    pub fn is_node_name_upper(&self, id: NodeId, upper: &str) -> bool {
        match &self.nodes[id].data {
            NodeData::Element(el) if el.ns == Ns::Html => el.name.eq_ignore_ascii_case(upper),
            NodeData::Element(el) => el.name == upper,
            _ => false,
        }
    }

    /// `nodeName.toLowerCase()`.
    pub fn node_name_lower(&self, id: NodeId) -> String {
        self.node_name_lower_cow(id).into_owned()
    }

    /// True for an HTML element called `name` (lower case).
    pub fn is_html(&self, id: NodeId, name: &str) -> bool {
        self.element(id)
            .is_some_and(|el| el.ns == Ns::Html && el.name == name)
    }

    pub fn parent(&self, id: NodeId) -> Option<NodeId> {
        self.nodes[id].parent
    }

    pub fn parent_element(&self, id: NodeId) -> Option<NodeId> {
        self.parent(id).filter(|p| self.is_element(*p))
    }

    pub fn children(&self, id: NodeId) -> &[NodeId] {
        &self.nodes[id].children
    }

    pub fn first_child(&self, id: NodeId) -> Option<NodeId> {
        self.nodes[id].children.first().copied()
    }

    pub fn next_sibling(&self, id: NodeId) -> Option<NodeId> {
        self.nodes[id].next_sibling
    }

    pub fn previous_sibling(&self, id: NodeId) -> Option<NodeId> {
        self.nodes[id].prev_sibling
    }

    pub fn previous_element_sibling(&self, id: NodeId) -> Option<NodeId> {
        let mut at = self.previous_sibling(id);
        while let Some(n) = at {
            if self.is_element(n) {
                return Some(n);
            }
            at = self.previous_sibling(n);
        }
        None
    }

    pub fn next_element_sibling(&self, id: NodeId) -> Option<NodeId> {
        let mut at = self.next_sibling(id);
        while let Some(n) = at {
            if self.is_element(n) {
                return Some(n);
            }
            at = self.next_sibling(n);
        }
        None
    }

    pub fn first_element_child(&self, id: NodeId) -> Option<NodeId> {
        self.children(id)
            .iter()
            .copied()
            .find(|c| self.is_element(*c))
    }

    pub fn child_element_count(&self, id: NodeId) -> usize {
        self.children(id)
            .iter()
            .filter(|c| self.is_element(**c))
            .count()
    }

    pub fn detach(&mut self, id: NodeId) {
        if let Some(parent) = self.nodes[id].parent.take() {
            let prev = self.nodes[id].prev_sibling.take();
            let next = self.nodes[id].next_sibling.take();
            if let Some(p) = prev {
                self.nodes[p].next_sibling = next;
            }
            if let Some(n) = next {
                self.nodes[n].prev_sibling = prev;
            }
            self.nodes[parent].children.retain(|c| *c != id);
        }
    }

    pub fn append_child(&mut self, parent: NodeId, child: NodeId) {
        self.detach(child);
        let prev = self.nodes[parent].children.last().copied();
        if let Some(p) = prev {
            self.nodes[p].next_sibling = Some(child);
        }
        self.nodes[child].prev_sibling = prev;
        self.nodes[child].next_sibling = None;
        self.nodes[child].parent = Some(parent);
        self.nodes[parent].children.push(child);
        self.note_depth(parent, child);
    }

    /// Moves every child of `from` to the end of `to` in O(children) without
    /// scanning `from`'s child list on each move.
    pub fn move_children(&mut self, from: NodeId, to: NodeId) {
        if from == to {
            return;
        }
        let moved = std::mem::take(&mut self.nodes[from].children);
        for child in moved {
            self.nodes[child].parent = None;
            self.nodes[child].prev_sibling = None;
            self.nodes[child].next_sibling = None;
            self.append_child(to, child);
        }
    }

    pub(super) fn insert_before(&mut self, sibling: NodeId, node: NodeId) {
        self.detach(node);
        let parent = self.nodes[sibling].parent.expect("sibling has a parent");
        let prev = self.nodes[sibling].prev_sibling;
        self.nodes[sibling].prev_sibling = Some(node);
        self.nodes[node].next_sibling = Some(sibling);
        self.nodes[node].prev_sibling = prev;
        if let Some(p) = prev {
            self.nodes[p].next_sibling = Some(node);
        }
        let at = self.nodes[parent]
            .children
            .iter()
            .position(|c| *c == sibling)
            .expect("sibling is a child");
        self.nodes[parent].children.insert(at, node);
        self.nodes[node].parent = Some(parent);
        self.note_depth(parent, node);
    }

    /// Records the depth `child` has under `parent`. A tree deeper than the
    /// limit is flagged, not cut: the caller fails closed.
    fn note_depth(&mut self, parent: NodeId, child: NodeId) {
        let depth = self.nodes[parent].depth + 1;
        self.nodes[child].depth = depth;
        if depth > crate::markdown::limits::MAX_NESTING_DEPTH {
            self.too_deep = true;
        }
    }

    /// True when the parse built a tree deeper than `limits::MAX_NESTING_DEPTH`.
    pub fn too_deep(&self) -> bool {
        self.too_deep
    }

    /// `insertAdjacentElement("afterend")`: `node` becomes the next sibling of `anchor`.
    pub fn insert_after(&mut self, anchor: NodeId, node: NodeId) {
        let parent = self.nodes[anchor].parent.expect("anchor has a parent");
        self.detach(node);
        let next = self.nodes[anchor].next_sibling;
        self.nodes[anchor].next_sibling = Some(node);
        self.nodes[node].prev_sibling = Some(anchor);
        self.nodes[node].next_sibling = next;
        if let Some(n) = next {
            self.nodes[n].prev_sibling = Some(node);
        }
        let at = self.nodes[parent]
            .children
            .iter()
            .position(|c| *c == anchor)
            .expect("anchor is a child of its parent");
        self.nodes[parent].children.insert(at + 1, node);
        self.nodes[node].parent = Some(parent);
    }

    pub fn attr(&self, id: NodeId, name: &str) -> Option<&str> {
        self.element(id)?
            .attrs
            .iter()
            .find(|(n, _)| n == name)
            .map(|(_, v)| v.as_str())
    }

    pub fn has_attr(&self, id: NodeId, name: &str) -> bool {
        self.attr(id, name).is_some()
    }

    pub fn set_attr(&mut self, id: NodeId, name: &str, value: &str) {
        if let NodeData::Element(el) = &mut self.nodes[id].data {
            match el.attrs.iter_mut().find(|(n, _)| n == name) {
                Some((_, v)) => *v = value.to_owned(),
                None => el.attrs.push((name.to_owned(), value.to_owned())),
            }
        }
    }

    pub fn text_value(&self, id: NodeId) -> Option<&str> {
        match &self.nodes[id].data {
            NodeData::Text(t) => Some(t),
            _ => None,
        }
    }

    pub fn set_text_value(&mut self, id: NodeId, value: String) {
        if let NodeData::Text(t) = &mut self.nodes[id].data {
            *t = value;
        }
    }

    pub fn comment_value(&self, id: NodeId) -> Option<&str> {
        match &self.nodes[id].data {
            NodeData::Comment(t) => Some(t),
            _ => None,
        }
    }

    /// True when any descendant text node holds a character that is not JS whitespace.
    pub fn has_non_whitespace_text(&self, id: NodeId) -> bool {
        match &self.nodes[id].data {
            NodeData::Text(t) => !crate::markdown::frontmatter::js::js_trim(t).is_empty(),
            NodeData::Comment(_) => false,
            _ => self.nodes[id]
                .children
                .iter()
                .any(|&child| self.has_non_whitespace_text(child)),
        }
    }

    /// `Node.textContent`: the text of every descendant text node.
    pub fn text_content(&self, id: NodeId) -> String {
        let mut out = String::new();
        self.collect_text(id, &mut out);
        out
    }

    fn collect_text(&self, id: NodeId, out: &mut String) {
        match &self.nodes[id].data {
            NodeData::Text(t) => out.push_str(t),
            NodeData::Comment(_) => {}
            _ => {
                for child in &self.nodes[id].children {
                    self.collect_text(*child, out);
                }
            }
        }
    }

    /// Every node under `root` in document order, `root` excluded.
    pub fn descendants(&self, root: NodeId) -> Vec<NodeId> {
        let mut out = Vec::new();
        let mut stack: Vec<NodeId> = self.nodes[root].children.iter().rev().copied().collect();
        while let Some(id) = stack.pop() {
            out.push(id);
            stack.extend(self.nodes[id].children.iter().rev().copied());
        }
        out
    }

    /// `Node.contains`.
    pub fn contains(&self, root: NodeId, node: NodeId) -> bool {
        let mut at = Some(node);
        while let Some(n) = at {
            if n == root {
                return true;
            }
            at = self.parent(n);
        }
        false
    }

    /// `Node.cloneNode(true)`: a deep copy, detached.
    pub fn clone_deep(&mut self, id: NodeId) -> NodeId {
        let data = self.nodes[id].data.clone();
        let copy = self.alloc(data);
        for child in self.nodes[id].children.clone() {
            let child_copy = self.clone_deep(child);
            self.append_child(copy, child_copy);
        }
        copy
    }

    /// `Element.matches`.
    pub fn matches(&self, id: NodeId, selector: &Selector) -> bool {
        selector.matches(self, id, None)
    }

    /// `Element.querySelector`: the first descendant of `root` that matches.
    pub fn query_selector(&self, root: NodeId, selector: &Selector) -> Option<NodeId> {
        self.descendants(root)
            .into_iter()
            .find(|d| self.is_element(*d) && selector.matches(self, *d, Some(root)))
    }

    /// `Element.querySelectorAll`, in document order.
    pub fn query_selector_all(&self, root: NodeId, selector: &Selector) -> Vec<NodeId> {
        self.descendants(root)
            .into_iter()
            .filter(|d| self.is_element(*d) && selector.matches(self, *d, Some(root)))
            .collect()
    }

    /// `Element.closest`: the element itself or its nearest matching ancestor.
    pub fn closest(&self, id: NodeId, selector: &Selector) -> Option<NodeId> {
        let mut at = Some(id);
        while let Some(n) = at {
            if self.is_element(n) && selector.matches(self, n, None) {
                return Some(n);
            }
            at = self.parent(n);
        }
        None
    }

    /// Normalizes text and attribute values of an exporter-built DOM to match
    /// `inner_html` + `clean_html_to_markdown` (`\r\n`/`\r` -> `\n`, stripping
    /// `U+FFFC`). Returns `false` without modifying the DOM if any string
    /// contains `NUL`, in which case the caller falls back to HTML
    /// serialization + html5ever re-parse.
    pub(crate) fn normalize_exported_for_markdown(&mut self) -> bool {
        let has_nul = self.nodes.iter().any(|node| match &node.data {
            NodeData::Text(t) => t.contains('\0'),
            NodeData::Element(el) => el.attrs.iter().any(|(_, v)| v.contains('\0')),
            _ => false,
        });
        if has_nul {
            return false;
        }
        fn clean(s: &mut String) {
            if s.contains('\r') || s.contains('\u{FFFC}') {
                *s = s
                    .replace('\u{FFFC}', "")
                    .replace("\r\n", "\n")
                    .replace('\r', "\n");
            }
        }
        for node in &mut self.nodes {
            match &mut node.data {
                NodeData::Text(t) => clean(t),
                NodeData::Element(el) => {
                    for (_, value) in &mut el.attrs {
                        clean(value);
                    }
                }
                _ => {}
            }
        }
        true
    }

    /// `element.style`.
    pub fn style(&self, id: NodeId) -> Style {
        Style::parse(self.attr(id, "style").unwrap_or(""))
    }

    /// The tree as HTML, for debugging and tests.
    pub fn outer_html(&self, id: NodeId) -> String {
        let mut out = String::new();
        self.write_html(id, &mut out);
        out
    }

    pub fn inner_html(&self, id: NodeId) -> String {
        let mut out = String::new();
        for child in &self.nodes[id].children {
            self.write_html(*child, &mut out);
        }
        out
    }

    fn write_html(&self, id: NodeId, out: &mut String) {
        match &self.nodes[id].data {
            NodeData::Text(t) => out.push_str(&escape_text(t)),
            NodeData::Comment(c) => {
                let _ = write!(out, "<!--{c}-->");
            }
            NodeData::Document => {
                for child in &self.nodes[id].children {
                    self.write_html(*child, out);
                }
            }
            NodeData::Element(el) => {
                let _ = write!(out, "<{}", el.name);
                for (name, value) in &el.attrs {
                    let _ = write!(out, " {name}=\"{}\"", escape_attr(value));
                }
                out.push('>');
                if el.ns == Ns::Html && VOID.contains(&el.name.as_str()) {
                    return;
                }
                for child in &self.nodes[id].children {
                    self.write_html(*child, out);
                }
                let _ = write!(out, "</{}>", el.name);
            }
        }
    }
}

const VOID: &[&str] = &[
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track",
    "wbr",
];

fn escape_text(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('\u{a0}', "&nbsp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn escape_attr(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('\u{a0}', "&nbsp;")
        .replace('"', "&quot;")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_exported_leaves_dom_untouched_on_nul() {
        let mut dom = Dom::new();
        let p = dom.create_element("p");
        let first = dom.create_text("a\r\n\u{FFFC}b");
        let second = dom.create_text("bad\0text");
        dom.append_child(p, first);
        dom.append_child(p, second);
        assert!(!dom.normalize_exported_for_markdown());
        assert_eq!(dom.text_content(first), "a\r\n\u{FFFC}b");
    }
}

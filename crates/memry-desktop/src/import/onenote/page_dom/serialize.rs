//! `outerHTML` for [`super::PageDom`]'s formulas.

use crate::web::extract::dom::{Document, NodeId, NodeKind};

/// HTML elements a serializer writes without content or end tag.
const VOID: [&str; 18] = [
    "area", "base", "basefont", "bgsound", "br", "col", "embed", "frame", "hr", "img", "input",
    "keygen", "link", "meta", "param", "source", "track", "wbr",
];

/// `outerHTML` as jsdom writes it (the HTML fragment serialization): the input of
/// [`crate::import::onenote::mathml::mathml_to_latex`]. A `<template>`'s content is not written
/// (jsdom writes it); only a hostile page puts one inside a formula.
pub(super) fn outer_html(doc: &Document, root: NodeId) -> String {
    enum Step {
        /// A node, and whether its parent writes text raw.
        Open(NodeId, bool),
        Close(NodeId),
    }
    let mut out = String::new();
    let mut stack = vec![Step::Open(root, false)];
    while let Some(step) = stack.pop() {
        let (node, raw) = match step {
            Step::Close(node) => {
                out.push_str("</");
                out.push_str(doc.local_name(node).unwrap_or(""));
                out.push('>');
                continue;
            }
            Step::Open(node, raw) => (node, raw),
        };
        match &doc.node(node).kind {
            NodeKind::Element(el) => {
                out.push('<');
                out.push_str(&el.name);
                for attr in &el.attrs {
                    out.push(' ');
                    out.push_str(&attr.name);
                    out.push_str("=\"");
                    escape(&attr.value, true, &mut out);
                    out.push('"');
                }
                out.push('>');
                if !el.svg && VOID.contains(&el.name.as_str()) {
                    continue;
                }
                stack.push(Step::Close(node));
                let raw = !el.svg
                    && matches!(
                        el.name.as_str(),
                        "style"
                            | "script"
                            | "xmp"
                            | "iframe"
                            | "noembed"
                            | "noframes"
                            | "plaintext"
                    );
                for child in doc.child_nodes(node).into_iter().rev() {
                    stack.push(Step::Open(child, raw));
                }
            }
            NodeKind::Text(t) if raw => out.push_str(t),
            NodeKind::Text(t) => escape(t, false, &mut out),
            NodeKind::Comment(c) => {
                out.push_str("<!--");
                out.push_str(c);
                out.push_str("-->");
            }
            _ => {}
        }
    }
    out
}

fn escape(text: &str, attribute: bool, out: &mut String) {
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '\u{a0}' => out.push_str("&nbsp;"),
            '"' if attribute => out.push_str("&quot;"),
            '<' if !attribute => out.push_str("&lt;"),
            '>' if !attribute => out.push_str("&gt;"),
            c => out.push(c),
        }
    }
}

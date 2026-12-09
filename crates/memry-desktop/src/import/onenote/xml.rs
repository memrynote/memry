//! The XML that `inkml-to-svg.ts` and `mathml-to-latex.ts` read, as fast-xml-parser 5.12.1 builds
//! it with `removeNSPrefix`, `trimValues` and no value parsing, and the `XMLValidator.validate`
//! the MathML path runs first.
//!
//! The parser's quirks are kept, since a page reads the same either way:
//! - an end tag closes the open element whatever its name, and the end of the input leaves the
//!   open ones in place;
//! - text is trimmed, saved only at the next tag and dropped at the top level; a comment does not
//!   split it; CDATA is kept raw;
//! - text and attribute values decode only `&lt; &gt; &amp; &quot; &apos;`;
//! - more than [`MAX_OPEN`] open elements, an unclosed tag, comment, CDATA or instruction, and the
//!   tag names `__proto__`, `constructor` and `prototype` fail the parse.
//!
//! Entities a DOCTYPE declares are not expanded (fast-xml-parser expanded them): OneNote sends
//! none, and expansion is how a few bytes become gigabytes. A DOCTYPE is skipped without the
//! checks fast-xml-parser ran on it (a second DOCTYPE, `SYSTEM` entities, unknown declarations),
//! and the element names `#text` and `@_`-prefixed ones parse, where fast-xml-parser's object
//! keys collided or it threw: only hostile input reads differently.

mod validate;

pub use validate::{attribute_probes, is_valid};

use crate::web::extract::utils::js::{is_js_whitespace, trim};

/// Open elements fast-xml-parser allows (`maxNestedTags` 100, checked before the push).
pub const MAX_OPEN: usize = 101;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum XNode {
    Element(XElement),
    Text(String),
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct XElement {
    pub name: String,
    pub attrs: Vec<(String, String)>,
    pub children: Vec<XNode>,
}

impl XElement {
    /// The value of the last attribute named `name`: a later duplicate overwrote the earlier.
    pub fn attr(&self, name: &str) -> Option<&str> {
        self.attrs
            .iter()
            .rev()
            .find(|(n, _)| n == name)
            .map(|(_, v)| v.as_str())
    }
}

fn decode(text: &str) -> String {
    const ENTITIES: [(&str, char); 5] = [
        ("&lt;", '<'),
        ("&gt;", '>'),
        ("&amp;", '&'),
        ("&quot;", '"'),
        ("&apos;", '\''),
    ];
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        match ENTITIES.iter().find(|(e, _)| rest.starts_with(e)) {
            Some((e, ch)) => {
                out.push(*ch);
                rest = &rest[e.len()..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// `resolveNameSpace` for an attribute name: `xmlns` declarations drop, `a:b` becomes `b`.
fn attr_name(raw: &str) -> &str {
    let parts: Vec<&str> = raw.split(':').collect();
    match parts.as_slice() {
        ["xmlns", ..] => "",
        [_, local] => local,
        _ => raw,
    }
}

/// `buildAttributesMap` over `([^\s=]+)\s*(=\s*(?:"([^"]*)"|'([^']*)'))?`: valued attributes,
/// trimmed and decoded.
fn attributes(exp: &str) -> Vec<(String, String)> {
    let chars: Vec<char> = exp.chars().collect();
    let mut attrs = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        if is_js_whitespace(chars[i]) || chars[i] == '=' {
            i += 1;
            continue;
        }
        let start = i;
        while i < chars.len() && !is_js_whitespace(chars[i]) && chars[i] != '=' {
            i += 1;
        }
        let name: String = chars[start..i].iter().collect();
        let mut j = i;
        while j < chars.len() && is_js_whitespace(chars[j]) {
            j += 1;
        }
        if chars.get(j) != Some(&'=') {
            continue;
        }
        j += 1;
        while j < chars.len() && is_js_whitespace(chars[j]) {
            j += 1;
        }
        let Some(&quote) = chars.get(j).filter(|c| matches!(c, '"' | '\'')) else {
            continue;
        };
        let Some(len) = chars[j + 1..].iter().position(|&c| c == quote) else {
            continue;
        };
        let value: String = chars[j + 1..j + 1 + len].iter().collect();
        i = j + len + 2;
        let name = attr_name(&name);
        if !name.is_empty() {
            attrs.push((name.to_owned(), decode(trim(&value))));
        }
    }
    attrs
}

/// `tagExpWithClosingIndex`: the tag's text up to `close` outside quotes, tabs as spaces, and
/// where it ends. `None` for an unclosed quote or tag.
fn tag_exp(xml: &str, from: usize, close: &str) -> Option<(String, usize)> {
    let bytes = xml.as_bytes();
    let mut out = String::new();
    let mut i = from;
    while i < bytes.len() {
        match bytes[i] {
            q @ (b'"' | b'\'') => {
                let end = i + 1 + xml[i + 1..].find(q as char)?;
                out.push_str(&xml[i..=end]);
                i = end + 1;
                continue;
            }
            _ if xml[i..].starts_with(close) => return Some((out, i)),
            b'\t' => out.push(' '),
            _ => {
                let ch = xml[i..].chars().next()?;
                out.push(ch);
                i += ch.len_utf8();
                continue;
            }
        }
        i += 1;
    }
    None
}

struct Builder {
    root: XElement,
    open: Vec<XElement>,
    text: String,
}

impl Builder {
    fn current(&mut self) -> &mut XElement {
        match self.open.last_mut() {
            Some(open) => open,
            None => &mut self.root,
        }
    }

    /// `saveTextToParentTag`.
    fn save_text(&mut self) {
        let text = trim(&self.text);
        if !text.is_empty() {
            let text = decode(text);
            self.current().children.push(XNode::Text(text));
        }
        self.text.clear();
    }

    fn close(&mut self) {
        if let Some(done) = self.open.pop() {
            self.current().children.push(XNode::Element(done));
        }
    }
}

/// `new XMLParser(...).parse(xml)`: the top-level nodes, or `None` where it throws.
pub fn parse(xml: &str) -> Option<Vec<XNode>> {
    let xml = xml.replace("\r\n", "\n").replace('\r', "\n");
    let mut b = Builder {
        root: XElement::default(),
        open: Vec::new(),
        text: String::new(),
    };
    let mut i = 0;
    while i < xml.len() {
        let Some(lt) = xml[i..].find('<').map(|at| i + at) else {
            break;
        };
        b.text.push_str(&xml[i..lt]);
        let rest = &xml[lt..];
        i = if rest.starts_with("</") {
            let gt = lt + rest.find('>')?;
            b.save_text();
            b.close();
            gt + 1
        } else if rest.starts_with("<?") {
            let (_, end) = tag_exp(&xml, lt + 1, "?>")?;
            b.save_text();
            end + 2
        } else if rest.starts_with("<!--") {
            lt + 4 + xml[lt + 4..].find("-->")? + 3
        } else if rest.starts_with("<!D") {
            declaration_end(&xml, lt) + 1
        } else if rest.starts_with("<![") {
            let close = lt + rest.find("]]>")?;
            b.save_text();
            // `substring(i + 9, close)`, which swaps its ends: `<![x[a]]>` keeps `]]>`.
            let start = xml[lt..]
                .char_indices()
                .scan(0, |units, (at, c)| {
                    let before = *units;
                    *units += c.len_utf16();
                    Some((before, at))
                })
                .find(|&(units, _)| units >= 9)
                .map_or(xml.len(), |(_, at)| lt + at);
            let raw = &xml[start.min(close)..start.max(close)];
            if !raw.is_empty() {
                b.current().children.push(XNode::Text(raw.to_owned()));
            }
            close + 3
        } else {
            open_tag(&xml, lt, &mut b)?
        };
    }
    while !b.open.is_empty() {
        b.close();
    }
    Some(b.root.children)
}

/// The opening-tag branch of `parseXml`; returns where scanning resumes.
fn open_tag(xml: &str, lt: usize, b: &mut Builder) -> Option<usize> {
    let (data, gt) = tag_exp(xml, lt + 1, ">")?;
    let (mut name, mut exp) = match data.find(is_js_whitespace) {
        Some(at) => {
            let sep = data[at..].chars().next().map_or(1, char::len_utf8);
            (
                data[..at].to_owned(),
                data[at + sep..]
                    .trim_start_matches(is_js_whitespace)
                    .to_owned(),
            )
        }
        None => (data.clone(), data.clone()),
    };
    let mut attrs_present = true;
    if let Some(colon) = name.find(':') {
        name = name[colon + 1..].to_owned();
        attrs_present = name != data[colon + 1..];
    }
    if !b.open.is_empty() {
        b.save_text();
    }
    b.text.clear();
    let self_closing = exp.ends_with('/');
    if self_closing {
        if name.ends_with('/') {
            name.pop();
            exp.clone_from(&name);
        } else {
            exp.pop();
        }
        attrs_present = name != exp;
    }
    if matches!(name.as_str(), "__proto__" | "constructor" | "prototype") {
        return None;
    }
    let attrs = if name != exp && attrs_present {
        attributes(&exp)
    } else {
        Vec::new()
    };
    let element = XElement {
        name,
        attrs,
        children: Vec::new(),
    };
    if self_closing {
        b.current().children.push(XNode::Element(element));
    } else {
        if b.open.len() >= MAX_OPEN {
            return None;
        }
        b.open.push(element);
    }
    Some(gt + 1)
}

/// Where a declaration (`<!DOCTYPE ... [ ... ]>`) that opens at `from` ends.
fn declaration_end(xml: &str, from: usize) -> usize {
    let mut subset = false;
    for (at, b) in xml.as_bytes()[from..].iter().enumerate() {
        match b {
            b'[' => subset = true,
            b']' => subset = false,
            b'>' if !subset => return from + at,
            _ => {}
        }
    }
    xml.len()
}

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
//! none, and expansion is how a few bytes become gigabytes.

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
            let raw = xml.get(lt + 9..close).unwrap_or("");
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

/// `isName`: fast-xml-parser's XML name pattern over UTF-16 units, so an astral character never
/// matches.
fn is_name(name: &[char]) -> bool {
    fn start(c: char) -> bool {
        matches!(c, ':' | 'A'..='Z' | 'a'..='z' | '_' | '\u{C0}'..='\u{D6}' | '\u{D8}'..='\u{F6}'
            | '\u{F8}'..='\u{2FF}' | '\u{370}'..='\u{37D}' | '\u{37F}'..='\u{1FFF}'
            | '\u{200C}'..='\u{200D}' | '\u{2070}'..='\u{218F}' | '\u{2C00}'..='\u{2FEF}'
            | '\u{3001}'..='\u{D7FF}' | '\u{F900}'..='\u{FDCF}' | '\u{FDF0}'..='\u{FFFD}')
    }
    fn rest(c: char) -> bool {
        start(c)
            || matches!(c, '-' | '.' | '0'..='9' | '\u{B7}' | '\u{300}'..='\u{36F}' | '\u{203F}'..='\u{2040}')
    }
    name.first().is_some_and(|&c| start(c)) && name[1..].iter().all(|&c| rest(c))
}

fn xml_space(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\n' | '\r')
}

/// `validateAttributeString` over `scanAttributeTokens`.
fn valid_attributes(s: &[char]) -> bool {
    let mut seen: Vec<&[char]> = Vec::new();
    let mut i = 0;
    while i < s.len() {
        let token_start = i;
        while i < s.len() && xml_space(s[i]) {
            i += 1;
        }
        if i >= s.len() {
            break;
        }
        if s[i] == '=' {
            i += 1;
            continue;
        }
        let leading = i - token_start;
        let name_start = i;
        while i < s.len() && !xml_space(s[i]) && s[i] != '=' {
            i += 1;
        }
        let name = &s[name_start..i];
        let mut j = i;
        while j < s.len() && xml_space(s[j]) {
            j += 1;
        }
        let equals = s.get(j) == Some(&'=');
        if equals {
            i = j + 1;
        }
        let mut k = i;
        while k < s.len() && xml_space(s[k]) {
            k += 1;
        }
        let mut quoted = false;
        if let Some(&q) = s.get(k).filter(|c| matches!(c, '"' | '\''))
            && let Some(len) = s[k + 1..].iter().position(|&c| c == q)
        {
            quoted = true;
            i = k + len + 2;
        }
        if leading == 0 || (equals && !quoted) || !equals || !is_name(name) || seen.contains(&name)
        {
            return false;
        }
        // `attrNames.__proto__ = 1` sets the prototype, so that name is never seen twice.
        if name != ['_', '_', 'p', 'r', 'o', 't', 'o', '_', '_'] {
            seen.push(name);
        }
    }
    true
}

/// `readAttributeStr`: the tag's rest up to `>` outside quotes, its end, and whether `>` closed
/// it. `None` for an open quote.
fn attribute_str(s: &[char], mut i: usize) -> Option<(Vec<char>, usize, bool)> {
    let mut out = Vec::new();
    let mut quote = None;
    let mut closed = false;
    while i < s.len() {
        let c = s[i];
        if c == '"' || c == '\'' {
            match quote {
                None => quote = Some(c),
                Some(q) if q == c => quote = None,
                Some(_) => {}
            }
        } else if c == '>' && quote.is_none() {
            closed = true;
            break;
        }
        out.push(c);
        i += 1;
    }
    quote.is_none().then_some((out, i, closed))
}

/// `readPI`: where the instruction at `i` (after `<?`) ends, or `None` for a misplaced `<?xml`.
fn read_pi(s: &[char], mut i: usize) -> Option<usize> {
    let start = i;
    while i < s.len() {
        if s[i] == '?' || s[i] == ' ' {
            if i > 5 && s[start..i] == ['x', 'm', 'l'] {
                return None;
            }
            if s[i] == '?' && s.get(i + 1) == Some(&'>') {
                return Some(i + 1);
            }
        }
        i += 1;
    }
    Some(i)
}

/// `readCommentAndCDATA`.
fn read_comment_or_cdata(s: &[char], mut i: usize) -> usize {
    let at = |k: usize, text: &str| {
        text.chars()
            .enumerate()
            .all(|(n, c)| s.get(k + n) == Some(&c))
    };
    if s.len() > i + 5 && at(i + 1, "--") {
        i += 3;
        while i < s.len() {
            if at(i, "-->") {
                return i + 2;
            }
            i += 1;
        }
    } else if s.len() > i + 8 && at(i + 1, "DOCTYPE") {
        let mut depth = 1;
        i += 8;
        while i < s.len() {
            match s[i] {
                '<' => depth += 1,
                '>' => {
                    depth -= 1;
                    if depth == 0 {
                        return i;
                    }
                }
                _ => {}
            }
            i += 1;
        }
    } else if s.len() > i + 9 && at(i + 1, "[CDATA[") {
        i += 8;
        while i < s.len() {
            if at(i, "]]>") {
                return i + 2;
            }
            i += 1;
        }
    }
    i
}

/// `validateAmpersand`: where a valid reference at `i` ends, or `None`.
fn read_ampersand(s: &[char], mut i: usize) -> Option<usize> {
    i += 1;
    match s.get(i) {
        Some(';') => return None,
        Some('#') => {
            i += 1;
            let hex = s.get(i) == Some(&'x');
            if hex {
                i += 1;
            }
            while i < s.len() {
                if s[i] == ';' {
                    return Some(i);
                }
                let ok = if hex {
                    s[i].is_ascii_hexdigit()
                } else {
                    s[i].is_ascii_digit()
                };
                if !ok {
                    break;
                }
                i += 1;
            }
            return None;
        }
        _ => {}
    }
    let mut count = 0;
    while i < s.len() {
        if (s[i].is_ascii_alphanumeric() || s[i] == '_') && count < 20 {
            i += 1;
            count += 1;
            continue;
        }
        return (s[i] == ';').then_some(i);
    }
    Some(i)
}

/// `XMLValidator.validate(xml) === true`.
pub fn is_valid(xml: &str) -> bool {
    let mut s: Vec<char> = xml.chars().collect();
    if s.first() == Some(&'\u{feff}') {
        s.remove(0);
    }
    validate(&s).is_some()
}

fn validate(s: &[char]) -> Option<()> {
    let mut tags: Vec<Vec<char>> = Vec::new();
    let mut tag_found = false;
    let mut reached_root = false;
    let mut i = 0;
    while i < s.len() {
        if s[i] == '<' && s.get(i + 1) == Some(&'?') {
            i = read_pi(s, i + 2)?;
        } else if s[i] == '<' {
            i += 1;
            if s.get(i) == Some(&'!') {
                i = read_comment_or_cdata(s, i);
                i += 1;
                continue;
            }
            let closing = s.get(i) == Some(&'/');
            if closing {
                i += 1;
            }
            let start = i;
            while i < s.len() && !matches!(s[i], '>' | ' ' | '\t' | '\n' | '\r') {
                i += 1;
            }
            let mut name: Vec<char> = s[start..i].to_vec();
            if name.last() == Some(&'/') {
                name.pop();
                i -= 1;
            }
            if !is_name(&name) {
                return None;
            }
            let (mut attrs, end, closed) = attribute_str(s, i)?;
            i = end;
            if attrs.last() == Some(&'/') {
                attrs.pop();
                if !valid_attributes(&attrs) {
                    return None;
                }
                tag_found = true;
            } else if closing {
                if !closed || attrs.iter().any(|&c| !is_js_whitespace(c)) {
                    return None;
                }
                if tags.pop()? != name {
                    return None;
                }
                if tags.is_empty() {
                    reached_root = true;
                }
            } else {
                if !valid_attributes(&attrs) || reached_root {
                    return None;
                }
                tags.push(name);
                tag_found = true;
            }
            i += 1;
            while i < s.len() {
                if s[i] == '<' {
                    match s.get(i + 1) {
                        Some('!') => {
                            i = read_comment_or_cdata(s, i + 1);
                        }
                        // `readPI(xmlData, ++i)` starts at the `?`, so `<?xml` passes here.
                        Some('?') => {
                            i = read_pi(s, i + 1)?;
                        }
                        _ => break,
                    }
                } else if s[i] == '&' {
                    i = read_ampersand(s, i)?;
                } else if reached_root && !xml_space(s[i]) {
                    return None;
                }
                i += 1;
            }
            if s.get(i) == Some(&'<') {
                i -= 1;
            }
        } else if !xml_space(s[i]) {
            return None;
        }
        i += 1;
    }
    (tag_found && tags.is_empty()).then_some(())
}

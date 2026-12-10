//! `XMLValidator.validate`, which the MathML path runs before it parses.

use std::cell::Cell;
use std::collections::HashSet;

use crate::web::extract::utils::js::is_js_whitespace;

thread_local! {
    static PROBES: Cell<usize> = const { Cell::new(0) };
}

/// Attribute-name comparisons this thread's validations have made, for the guard that a tag
/// with many attributes validates in linear time.
pub fn attribute_probes() -> usize {
    PROBES.get()
}

/// An attribute name whose every equality comparison counts in [`attribute_probes`].
#[derive(Hash)]
struct Name<'a>(&'a [char]);

impl PartialEq for Name<'_> {
    fn eq(&self, other: &Self) -> bool {
        PROBES.set(PROBES.get() + 1);
        self.0 == other.0
    }
}

impl Eq for Name<'_> {}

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
    let mut seen: HashSet<Name> = HashSet::new();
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
        if leading == 0
            || (equals && !quoted)
            || !equals
            || !is_name(name)
            || seen.contains(&Name(name))
        {
            return false;
        }
        // `attrNames.__proto__ = 1` sets the prototype, so that name is never seen twice.
        if name != ['_', '_', 'p', 'r', 'o', 't', 'o', '_', '_'] {
            seen.insert(Name(name));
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

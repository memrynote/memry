//! `element.style.fontFamily` as jsdom's cssstyle 5.3 reads an inline `style`, for the Consolas
//! test of `page-dom.ts`. cssstyle keeps one declaration per property name as written: the first
//! `!important` one, else the last one its grammar accepts. A `font` shorthand its parser then
//! rejects (`small-caps`, which it compares to `small-cap`) is kept but sets no family. The kept
//! declarations apply in order of first appearance, and a lower-case `font` places its
//! `font-family` before itself, so it overrides any `font-family`. cssstyle's full CSS grammar
//! is not ported: malformed shorthands (repeated prefix words, `!important` inside a list) and
//! values OneNote never writes (functions, `calc()`, `var()`) can read differently.

use crate::web::extract::utils::js::{is_js_whitespace, trim};

/// Splits `s` at `sep` outside quotes and parentheses.
fn split_top(s: &str, sep: impl Fn(char) -> bool) -> Vec<&str> {
    let mut parts = Vec::new();
    let (mut quote, mut depth, mut start) = (None, 0usize, 0);
    for (at, c) in s.char_indices() {
        match (quote, c) {
            (Some(q), _) if c == q => quote = None,
            (Some(_), _) => {}
            (None, '"' | '\'') => quote = Some(c),
            (None, '(') => depth += 1,
            (None, ')') => depth = depth.saturating_sub(1),
            (None, _) if depth == 0 && sep(c) => {
                parts.push(&s[start..at]);
                start = at + c.len_utf8();
            }
            _ => {}
        }
    }
    parts.push(&s[start..]);
    parts
}

fn strip_comments(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(at) = rest.find("/*") {
        out.push_str(&rest[..at]);
        rest = rest[at + 2..]
            .find("*/")
            .map_or("", |end| &rest[at + 2 + end + 2..]);
    }
    out.push_str(rest);
    out
}

fn is_ident(word: &str) -> bool {
    let body = word.strip_prefix('-').unwrap_or(word);
    let mut chars = body.chars();
    chars
        .next()
        .is_some_and(|c| c.is_ascii_alphabetic() || c == '_' || c == '\\' || !c.is_ascii())
        && chars
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '\\') || !c.is_ascii())
}

/// A family list: names quoted, or idents separated by white space.
fn valid_family(value: &str) -> bool {
    split_top(value, |c| c == ',').into_iter().all(|name| {
        let name = trim(name);
        let quoted = name.len() >= 2
            && ((name.starts_with('"') && name.ends_with('"'))
                || (name.starts_with('\'') && name.ends_with('\'')));
        quoted
            || (!name.is_empty()
                && name
                    .split(is_js_whitespace)
                    .filter(|w| !w.is_empty())
                    .all(is_ident))
    })
}

/// A CSS `<number>` at the start of `s` (sign, digits, fraction, exponent): its value and
/// length.
fn css_number(s: &str) -> Option<(f64, usize)> {
    let b = s.as_bytes();
    let digits = |from: usize| b[from..].iter().take_while(|c| c.is_ascii_digit()).count();
    let mut at = usize::from(matches!(b.first(), Some(b'+' | b'-')));
    let int = digits(at);
    at += int;
    let mut frac = 0;
    if b.get(at) == Some(&b'.') {
        frac = digits(at + 1);
        if frac > 0 {
            at += 1 + frac;
        }
    }
    if int + frac == 0 {
        return None;
    }
    if matches!(b.get(at), Some(b'e' | b'E')) {
        let sign = usize::from(matches!(b.get(at + 1), Some(b'+' | b'-')));
        let exp = digits(at + 1 + sign);
        if exp > 0 {
            at += 1 + sign + exp;
        }
    }
    Some((s[..at].parse().ok()?, at))
}

/// A whole token that is a CSS number.
fn number(token: &str) -> Option<f64> {
    css_number(token)
        .filter(|&(_, len)| len == token.len())
        .map(|(n, _)| n)
}

fn is_size(token: &str) -> bool {
    const KEYWORDS: [&str; 9] = [
        "xx-small", "x-small", "small", "medium", "large", "x-large", "xx-large", "larger",
        "smaller",
    ];
    if KEYWORDS.contains(&token.to_ascii_lowercase().as_str()) {
        return true;
    }
    let Some((n, len)) = css_number(token) else {
        return false;
    };
    let unit = &token[len..];
    n >= 0.0
        && (token == "0"
            || unit == "%"
            || !unit.is_empty() && unit.chars().all(|c| c.is_ascii_alphabetic()))
}

/// `normal`, a non-negative number, or a size.
fn is_line_height(token: &str) -> bool {
    token.eq_ignore_ascii_case("normal")
        || number(token).is_some_and(|n| n >= 0.0)
        || is_size(token)
}

/// A numeric `font-weight`: a CSS number from 1 to 1000.
fn is_weight(token: &str) -> bool {
    number(token).is_some_and(|n| (1.0..=1000.0).contains(&n))
}

/// What cssstyle makes of a `font` shorthand.
enum Shorthand<'a> {
    /// The grammar rejects it: the declaration is dropped.
    Invalid,
    /// The grammar accepts it but cssstyle's parser does not: kept, sets no family.
    Unparsed,
    Family(&'a str),
}

/// A `font` shorthand: style, variant and weight words, a size with an optional
/// `/line-height`, then the family list.
fn shorthand(value: &str) -> Shorthand<'_> {
    const PREFIX: [&str; 6] = ["normal", "italic", "oblique", "bold", "bolder", "lighter"];
    const CSS_WIDE: [&str; 5] = ["inherit", "initial", "unset", "revert", "revert-layer"];
    const SYSTEM: [&str; 6] = [
        "caption",
        "icon",
        "menu",
        "message-box",
        "small-caption",
        "status-bar",
    ];
    let mut rest = trim(value);
    // A lone CSS-wide keyword sets every longhand, the family included, to itself; a system
    // font is valid CSS that cssstyle's parser rejects.
    let whole = rest.to_ascii_lowercase();
    if CSS_WIDE.contains(&whole.as_str()) {
        return Shorthand::Family(rest);
    }
    if SYSTEM.contains(&whole.as_str()) {
        return Shorthand::Unparsed;
    }
    let mut small_caps = false;
    loop {
        let end = rest.find(is_js_whitespace).unwrap_or(rest.len());
        let token = &rest[..end];
        let after = trim(&rest[end..]);
        let lower = token.to_ascii_lowercase();
        if PREFIX.contains(&lower.as_str()) || lower == "small-caps" || is_weight(token) {
            small_caps |= lower == "small-caps";
            rest = after;
            continue;
        }
        // `size`, then `/line-height` with white space on either side of the slash or none.
        let size_end = token.find('/').unwrap_or(token.len());
        if !is_size(&token[..size_end]) {
            return Shorthand::Invalid;
        }
        let after_size = trim(&rest[size_end..]);
        let family = match after_size.strip_prefix('/') {
            Some(lh) => {
                let lh = trim(lh);
                let end = lh.find(is_js_whitespace).unwrap_or(lh.len());
                if !is_line_height(&lh[..end]) {
                    return Shorthand::Invalid;
                }
                trim(&lh[end..])
            }
            None => after_size,
        };
        return match (valid_family(family), small_caps) {
            (false, _) => Shorthand::Invalid,
            (true, true) => Shorthand::Unparsed,
            (true, false) => Shorthand::Family(family),
        };
    }
}

/// A declaration's value without a trailing `!important` (`! important` and any case too), and
/// whether it had one.
fn split_important(value: &str) -> (&str, bool) {
    let value = trim(value);
    let lower = value.to_ascii_lowercase();
    if let Some(head) = lower.strip_suffix("important")
        && let Some(head) = head.trim_end_matches(is_js_whitespace).strip_suffix('!')
    {
        return (trim(&value[..head.len()]), true);
    }
    (value, false)
}

/// The declaration cssstyle keeps for one property name: the first important one, else the
/// last. `Some(family)` sets the family, `None` sets nothing.
struct Kept<'a> {
    name: &'a str,
    family: Option<&'a str>,
    important: bool,
}

/// `element.style.fontFamily` for a `style` attribute value (`""` when none is set).
pub fn font_family(style: &str) -> String {
    let style = strip_comments(style);
    let mut kept: Vec<Kept> = Vec::new();
    for declaration in split_top(&style, |c| c == ';') {
        let Some((name, value)) = declaration.split_once(':') else {
            continue;
        };
        let name = trim(name);
        let (value, important) = split_important(value);
        let family = match name.to_ascii_lowercase().as_str() {
            "font-family" if valid_family(value) => Some(value),
            "font" => match shorthand(value) {
                Shorthand::Invalid => continue,
                Shorthand::Unparsed => None,
                Shorthand::Family(f) => Some(f),
            },
            _ => continue,
        };
        match kept.iter_mut().find(|k| k.name == name) {
            Some(k) if k.important => {}
            Some(k) => (k.family, k.important) = (family, important),
            None => kept.push(Kept {
                name,
                family,
                important,
            }),
        }
    }
    // cssstyle then applies the kept declarations in order of first appearance, a `font`
    // shorthand (named in lower case) after placing its longhands, `font-family` among them,
    // at its own position. The last one applied that sets a family wins.
    let mut applied: Vec<(&str, Option<&str>)> = Vec::new();
    let mut place = |name, family| match applied.iter_mut().find(|(n, _)| *n == name) {
        Some(slot) => slot.1 = family,
        None => applied.push((name, family)),
    };
    for k in &kept {
        if k.name == "font" && k.family.is_some() {
            place("font-family", k.family);
        }
        place(k.name, k.family);
    }
    applied
        .into_iter()
        .rev()
        .find_map(|(_, family)| family)
        .unwrap_or_default()
        .to_owned()
}

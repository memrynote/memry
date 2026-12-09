//! `element.style.fontFamily` as jsdom's cssstyle 5.3 reads an inline `style`, for the Consolas
//! test of `page-dom.ts`: the last valid `font-family`, or the family of the last valid `font`
//! shorthand. A declaration cssstyle rejects (a family list with an empty or numeric name, a
//! shorthand without a size, or with `small-caps`, which cssstyle compares to `small-cap`)
//! leaves the earlier one in place. cssstyle's full CSS grammar check is not ported: values
//! OneNote never writes (functions, `calc()`, `var()`) can read differently.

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

fn is_size(token: &str) -> bool {
    const KEYWORDS: [&str; 9] = [
        "xx-small", "x-small", "small", "medium", "large", "x-large", "xx-large", "larger",
        "smaller",
    ];
    if KEYWORDS.contains(&token.to_ascii_lowercase().as_str()) {
        return true;
    }
    let digits = token
        .find(|c: char| !(c.is_ascii_digit() || c == '.'))
        .unwrap_or(token.len());
    let (number, unit) = token.split_at(digits);
    !number.is_empty()
        && number.parse::<f64>().is_ok()
        && (unit.is_empty() && number.parse::<f64>() == Ok(0.0)
            || unit == "%"
            || unit.chars().all(|c| c.is_ascii_alphabetic()) && !unit.is_empty())
}

/// `normal`, a number, or a size.
fn is_line_height(token: &str) -> bool {
    token.eq_ignore_ascii_case("normal") || token.parse::<f64>().is_ok() || is_size(token)
}

/// The family of a `font` shorthand: style, variant and weight words, a size with an optional
/// `/line-height`, then the family list.
fn shorthand_family(value: &str) -> Option<&str> {
    const PREFIX: [&str; 6] = ["normal", "italic", "oblique", "bold", "bolder", "lighter"];
    let mut rest = trim(value);
    loop {
        let end = rest.find(is_js_whitespace).unwrap_or(rest.len());
        let token = &rest[..end];
        let after = trim(&rest[end..]);
        let lower = token.to_ascii_lowercase();
        let weight = lower.len() == 3
            && lower.ends_with("00")
            && lower.starts_with(|c: char| ('1'..='9').contains(&c));
        if PREFIX.contains(&lower.as_str()) || weight {
            rest = after;
            continue;
        }
        let (size, line_height) = token.split_once('/').unwrap_or((token, ""));
        if !is_size(size) || (token.contains('/') && !is_line_height(line_height)) {
            return None;
        }
        let family = match after.strip_prefix('/') {
            Some(lh) => {
                let lh = trim(lh);
                let end = lh.find(is_js_whitespace).unwrap_or(lh.len());
                if !is_line_height(&lh[..end]) {
                    return None;
                }
                trim(&lh[end..])
            }
            None => after,
        };
        return valid_family(family).then_some(family);
    }
}

/// `element.style.fontFamily` for a `style` attribute value (`""` when none is set).
pub fn font_family(style: &str) -> String {
    let style = strip_comments(style);
    let mut family = String::new();
    for declaration in split_top(&style, |c| c == ';') {
        let Some((name, value)) = declaration.split_once(':') else {
            continue;
        };
        let mut value = trim(value);
        if let Some(at) = value.to_ascii_lowercase().rfind("!important") {
            value = trim(&value[..at]);
        }
        match trim(name).to_ascii_lowercase().as_str() {
            "font-family" if valid_family(value) => family = value.to_owned(),
            "font" => {
                if let Some(f) = shorthand_family(value) {
                    family = f.to_owned();
                }
            }
            _ => {}
        }
    }
    family
}

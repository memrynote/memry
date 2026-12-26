//! `preview/format.ts`: how a value prints in a field row, and the word count and excerpt of a
//! delete's loss list. JavaScript's whitespace is not Rust's, so `\s` and `trim` are spelled out.

use serde_json::Value;

use super::ChangePreviewField;

/// `excerpt`'s `maxChars`, in UTF-16 code units as `String.length` counts them.
const EXCERPT_UNITS: usize = 240;

/// `field` (`format.ts:49`): no row when the write would not move the value. `None` is a key the
/// call or the item does not have, which prints as unset.
pub(super) fn field(
    key: &str,
    before: Option<&Value>,
    after: Option<&Value>,
) -> Option<ChangePreviewField> {
    let (before, after) = (
        before.and_then(display_value),
        after.and_then(display_value),
    );
    (before != after).then(|| ChangePreviewField {
        key: key.to_owned(),
        before,
        after,
    })
}

/// `optionalField` (`format.ts:60`): no row for a key the call left out.
pub(super) fn optional_field(
    key: &str,
    before: Option<&Value>,
    after: Option<&Value>,
) -> Option<ChangePreviewField> {
    field(key, before, Some(after?))
}

/// `displayValue` (`format.ts:26`): a value as a field row prints it, `None` for unset.
pub(super) fn display_value(value: &Value) -> Option<String> {
    match value {
        Value::Null | Value::Object(_) => None,
        Value::String(text) => Some(js_trim(text).to_owned()).filter(|text| !text.is_empty()),
        Value::Number(number) => Some(js_number(number)),
        Value::Bool(flag) => Some(flag.to_string()),
        Value::Array(entries) => {
            let parts: Vec<String> = entries.iter().filter_map(display_value).collect();
            (!parts.is_empty()).then(|| parts.join(", "))
        }
    }
}

/// `countWords` (`format.ts:85`): the runs of non-whitespace.
pub(super) fn count_words(text: &str) -> usize {
    words(text).count()
}

/// `excerpt` (`format.ts:91`): the body on one line, cut to 240 UTF-16 units with an ellipsis.
pub(super) fn excerpt(text: &str) -> Option<String> {
    let collapsed = words(text).collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() {
        return None;
    }
    if collapsed.encode_utf16().count() <= EXCERPT_UNITS {
        return Some(collapsed);
    }
    // `slice(0, maxChars - 1)`. A pair the cut would split is left out whole: a Rust string
    // cannot hold the lone half JavaScript keeps.
    let mut units = 0;
    let mut cut: String = collapsed
        .chars()
        .take_while(|c| {
            units += c.len_utf16();
            units < EXCERPT_UNITS
        })
        .collect();
    cut.push('\u{2026}');
    Some(cut)
}

fn words(text: &str) -> impl Iterator<Item = &str> {
    text.split(is_js_space).filter(|word| !word.is_empty())
}

/// JavaScript's `\s` and `trim`: Unicode `White_Space` without U+0085, plus U+FEFF.
fn is_js_space(c: char) -> bool {
    c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}')
}

fn js_trim(text: &str) -> &str {
    text.trim_matches(is_js_space)
}

/// `String(n)` for a JSON number: an integral float prints without its `.0`.
fn js_number(number: &serde_json::Number) -> String {
    match number.as_f64() {
        Some(float) if number.is_f64() && float.fract() == 0.0 && float.abs() < 1e15 => {
            format!("{}", float as i64)
        }
        _ => number.to_string(),
    }
}

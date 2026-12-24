//! Hash of the parsed frontmatter a note file reads as (`note_cache.frontmatter_hash`, #6766).
//!
//! Computed from the YAML map `gray_matter_data` parses the file's block into (never from the
//! raw YAML lines or a caller's input map), so formatting-only drift (comments, whitespace,
//! quoting, flow vs block style) keeps the same hash, and unquoted YAML dates hash as the
//! `Date` ISO string the file parses to rather than a caller's raw string.
//!
//! Alias expansion is bounded by the same node budget `property_values` uses, so a YAML alias
//! bomb never exhausts memory and reads as unreadable (`None`).

use std::collections::HashSet;
use std::sync::Arc;

use serde_json::{Map, Number, Value};

use crate::domain::content_hash::content_hash;
use crate::domain::property_values::{ALIAS_NODES_BASE, ALIAS_NODES_PER_NODE};
use crate::markdown::frontmatter::js::iso_string;
use crate::markdown::frontmatter::{YamlMap, YamlValue, gray_matter_data, split_frontmatter_block};

/// Hash of the parsed frontmatter of `text` (a full markdown note file).
///
/// Returns `Some(hash)` when the file has no frontmatter block, an empty block, or a valid
/// YAML mapping block within the alias budget; `None` when the block does not parse, is not a
/// mapping (e.g. a YAML list or scalar), or exceeds the alias expansion budget.
pub fn frontmatter_hash(text: &str) -> Option<String> {
    frontmatter_hash_of_block(split_frontmatter_block(text).block)
}

/// [`frontmatter_hash`] over an already-split frontmatter block (`None` for a file with no
/// block).
pub fn frontmatter_hash_of_block(block: Option<&str>) -> Option<String> {
    match block.map(gray_matter_data) {
        None | Some(Ok(YamlValue::Null)) => Some(content_hash("{}")),
        Some(Ok(YamlValue::Map(map))) => frontmatter_hash_of_map(&map),
        Some(_) => None,
    }
}

/// [`frontmatter_hash`] over an already-parsed frontmatter map.
pub(super) fn frontmatter_hash_of_map(map: &YamlMap) -> Option<String> {
    let mut walk = Walk::over(map.iter().map(|(_, value)| value));
    let mut object = Map::with_capacity(map.len());
    for (key, value) in map.iter() {
        object.insert(key.to_owned(), json_of(value, &mut walk, false)?);
    }
    // `parseNote` turns a lone truthy `tags` or `aliases` scalar into a one-item string array.
    for key in ["tags", "aliases"] {
        if let Some(value) = object.get_mut(key)
            && !value.is_array()
            && truthy(value)
        {
            *value = Value::Array(vec![Value::String(scalar_text(value))]);
        }
    }
    let json = serde_json::to_string(&Value::Object(object)).ok()?;
    Some(content_hash(&json))
}

fn truthy(value: &Value) -> bool {
    match value {
        Value::Null | Value::Bool(false) => false,
        Value::Number(n) => n.as_f64().is_some_and(|x| x != 0.0),
        Value::String(text) => !text.is_empty(),
        _ => true,
    }
}

fn scalar_text(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        other => other.to_string(),
    }
}

struct Walk {
    seen: HashSet<usize>,
    budget: usize,
}

impl Walk {
    fn over<'a>(values: impl Iterator<Item = &'a YamlValue>) -> Self {
        Self {
            seen: HashSet::new(),
            budget: ALIAS_NODES_PER_NODE
                .saturating_mul(distinct_nodes(values))
                .saturating_add(ALIAS_NODES_BASE),
        }
    }
}

fn distinct_nodes<'a>(values: impl Iterator<Item = &'a YamlValue>) -> usize {
    let mut seen = HashSet::new();
    let mut stack: Vec<&YamlValue> = values.collect();
    let mut nodes = stack.len();
    while let Some(value) = stack.pop() {
        let children: Vec<&YamlValue> = match value {
            YamlValue::Seq(items) if seen.insert(Arc::as_ptr(items) as usize) => {
                items.iter().collect()
            }
            YamlValue::Map(map) if seen.insert(Arc::as_ptr(map) as *const u8 as usize) => {
                map.iter().map(|(_, value)| value).collect()
            }
            _ => continue,
        };
        nodes += children.len();
        stack.extend(children);
    }
    nodes
}

/// JavaScript `JSON.stringify` representation of a parsed YAML value.
fn json_of(value: &YamlValue, walk: &mut Walk, repeat: bool) -> Option<Value> {
    let repeat = repeat
        || match value {
            YamlValue::Seq(items) => !walk.seen.insert(Arc::as_ptr(items) as usize),
            YamlValue::Map(map) => !walk.seen.insert(Arc::as_ptr(map) as *const u8 as usize),
            _ => false,
        };
    if repeat {
        walk.budget = walk.budget.checked_sub(1)?;
    }
    Some(match value {
        YamlValue::Null => Value::Null,
        YamlValue::Bool(b) => Value::Bool(*b),
        YamlValue::Number(x) => number(*x),
        YamlValue::String(text) => Value::String(text.clone()),
        YamlValue::Date(ms) => Value::String(iso_string(*ms)),
        YamlValue::Binary(bytes) => {
            let mut buffer = Map::new();
            buffer.insert("type".into(), Value::String("Buffer".into()));
            let data = bytes.iter().map(|byte| Value::from(*byte)).collect();
            buffer.insert("data".into(), Value::Array(data));
            Value::Object(buffer)
        }
        YamlValue::Seq(items) => Value::Array(
            items
                .iter()
                .map(|item| json_of(item, walk, repeat))
                .collect::<Option<_>>()?,
        ),
        YamlValue::Map(map) => Value::Object(
            map.iter()
                .map(|(key, value)| Some((key.to_owned(), json_of(value, walk, repeat)?)))
                .collect::<Option<_>>()?,
        ),
    })
}

fn number(x: f64) -> Value {
    const SAFE: f64 = 9_007_199_254_740_992.0;
    if x.fract() == 0.0 && x.abs() <= SAFE {
        #[allow(clippy::cast_possible_truncation, reason = "integral and within 2^53")]
        return Value::from(x as i64);
    }
    Number::from_f64(x).map_or(Value::Null, Value::Number)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formatting_drift_and_body_changes_keep_the_same_hash() {
        let a = "---\ntags: [alpha]\nstatus: draft\n---\nBody one\n";
        let b = "---\n# comment\ntags:\n  - alpha\nstatus: \"draft\"\n---\nBody two\n";
        assert_eq!(frontmatter_hash(a), frontmatter_hash(b));
        assert!(frontmatter_hash(a).is_some());
    }

    #[test]
    fn no_block_and_empty_block_share_the_empty_map_hash() {
        assert_eq!(frontmatter_hash("Body only\n"), Some(content_hash("{}")));
        assert_eq!(
            frontmatter_hash("---\n---\nBody\n"),
            Some(content_hash("{}"))
        );
    }

    #[test]
    fn unquoted_yaml_date_hashes_as_parsed_iso_date() {
        let unquoted = "---\ndate: 2026-05-11\n---\nBody\n";
        let iso = "---\ndate: '2026-05-11T00:00:00.000Z'\n---\nBody\n";
        let plain_string = "---\ndate: '2026-05-11'\n---\nBody\n";
        assert_eq!(frontmatter_hash(unquoted), frontmatter_hash(iso));
        assert_ne!(frontmatter_hash(unquoted), frontmatter_hash(plain_string));
    }

    #[test]
    fn cover_and_framing_changes_move_the_hash() {
        let none = "---\ntags: [alpha]\n---\nBody\n";
        let cover_a =
            "---\ntags: [alpha]\ncover: https://example.com/a.jpg\ncoverFocus: 30\n---\nBody\n";
        let cover_b =
            "---\ntags: [alpha]\ncover: https://example.com/a.jpg\ncoverFocus: 70\n---\nBody\n";
        assert_ne!(frontmatter_hash(none), frontmatter_hash(cover_a));
        assert_ne!(frontmatter_hash(cover_a), frontmatter_hash(cover_b));
    }

    #[test]
    fn broken_or_non_map_frontmatter_returns_none() {
        assert_eq!(frontmatter_hash("---\ntags: [broken\n---\nBody\n"), None);
        assert_eq!(frontmatter_hash("---\n- a\n- b\n---\nBody\n"), None);
    }

    #[test]
    fn lone_tags_scalar_matches_one_item_list() {
        let lone = "---\ntags: alpha\n---\nBody\n";
        let list = "---\ntags: [alpha]\n---\nBody\n";
        assert_eq!(frontmatter_hash(lone), frontmatter_hash(list));
    }
}

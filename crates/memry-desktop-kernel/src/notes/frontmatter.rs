//! What a note file's frontmatter means to the app (`vault/frontmatter.ts`, protocol 12.4):
//! `tags` and `aliases` are the only keys Memry manages; every other key is a user property,
//! except the legacy nested `properties` envelope and the cover and writing keys while their
//! values are theirs (`isReservedFrontmatterKey`).

use std::cell::Cell;
use std::collections::HashMap;

use memry_core::domain::note_stats::header_tags;
use memry_core::domain::property_values::expands_within_alias_budget;
use memry_core::markdown::frontmatter::{YamlMap, YamlValue, json_to_yaml, number_to_string};
use memry_core::markdown::shared::cover_image::{
    COVER_CREDIT_FRONTMATTER_KEY, COVER_CREDIT_URL_FRONTMATTER_KEY, COVER_FOCUS_FRONTMATTER_KEY,
    COVER_FOCUS_X_FRONTMATTER_KEY, COVER_FRONTMATTER_KEY, COVER_HEIGHT_FRONTMATTER_KEY,
    COVER_ZOOM_FRONTMATTER_KEY, is_cover_key_value,
};
use memry_core::markdown::shared::writing_tools::{
    WRITING_FRONTMATTER_KEY, is_writing_frontmatter_value,
};
use memry_core::storage::repositories::instants::to_iso8601;
use serde_json::{Map, Value};

use super::error::NotesError;
use super::service::NotesService;
use super::update::Edit;
use crate::session::OpenVault;

impl NotesService {
    /// A late import cover must not replace a key added during the download.
    /// The note's write turn checks the key and keeps the current body.
    pub fn set_initial_cover(
        &self,
        open: &OpenVault,
        id: String,
        cover: String,
    ) -> Result<(), NotesError> {
        let edit = Edit {
            id,
            initial_cover: Some(cover),
            ignore_inline_tags: true,
            ..Edit::default()
        };
        self.apply(open, &edit, &HashMap::new(), &mut || {})
            .map(drop)
    }
}

/// `isReservedFrontmatterKey`.
pub fn is_reserved_key(name: &str, value: &Value) -> bool {
    match name {
        "tags" | "aliases" | "properties" => true,
        WRITING_FRONTMATTER_KEY => is_writing_frontmatter_value(value),
        _ => is_cover_key_value(name, value),
    }
}

/// [`is_reserved_key`] for a frontmatter value as the file holds it. The name decides first, and
/// only the `writing` and cover keys' values are converted to be read: any other value is never
/// walked, so a few lines of nested aliases under it cost nothing here. A `writing` value is
/// converted only when its aliases expand within the budget the property read gives them, and
/// a collection is never a cover value.
pub fn is_reserved_yaml(name: &str, value: &YamlValue) -> bool {
    match name {
        "tags" | "aliases" | "properties" => true,
        WRITING_FRONTMATTER_KEY => {
            expands_within_alias_budget(value) && is_writing_frontmatter_value(&to_json(value))
        }
        _ if name.starts_with(COVER_FRONTMATTER_KEY) => {
            !matches!(value, YamlValue::Seq(_) | YamlValue::Map(_))
                && is_cover_key_value(name, &to_json(value))
        }
        _ => false,
    }
}

/// `extractProperties`: the legacy nested envelope first, then the top level, which wins.
pub fn user_properties(frontmatter: &YamlMap) -> YamlMap {
    let mut out = YamlMap::new();
    if let Some(YamlValue::Map(nested)) = frontmatter.get("properties") {
        for (name, value) in nested.iter() {
            if !is_reserved_yaml(name, value) {
                out.insert(name.to_owned(), value.clone());
            }
        }
    }
    for (name, value) in frontmatter.iter() {
        if !is_reserved_yaml(name, value) {
            out.insert(name.to_owned(), value.clone());
        }
    }
    out
}

/// The frontmatter of a new note file (`createNote`): `tags` when there are any, then the
/// properties in their order, reserved keys left out (`writePropertiesToRoot`). Empty when
/// there is neither, so the file has no block.
pub fn new_file_frontmatter(tags: &[String], properties: &Map<String, Value>) -> YamlMap {
    let mut map = YamlMap::new();
    if !tags.is_empty() {
        let items = tags.iter().cloned().map(YamlValue::String).collect();
        map.insert("tags".to_owned(), YamlValue::seq(items));
    }
    for (name, value) in properties {
        if !is_reserved_key(name, value) {
            map.insert(name.clone(), json_to_yaml(value));
        }
    }
    map
}

/// What `parseNote` and the index read off a note file's frontmatter.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct FileFields {
    /// The frontmatter `tags` list alone (`extractTags`).
    pub header_tags: Vec<String>,
    /// `frontmatter.aliases`, a lone value as a one-item list.
    pub aliases: Vec<String>,
    /// The user properties (`extractProperties`).
    pub properties: Map<String, Value>,
    /// The whole frontmatter.
    pub frontmatter: Map<String, Value>,
}

/// The fields of a parsed frontmatter; a top level that is not a map has none. A lone `tags`
/// or `aliases` value reads as a one-item list, in the frontmatter too (`parseNote`).
pub fn file_fields(yaml: &YamlValue) -> FileFields {
    let (YamlValue::Map(map), Value::Object(mut frontmatter)) = (yaml, to_json(yaml)) else {
        return FileFields::default();
    };
    for key in ["tags", "aliases"] {
        if let Some(value) = frontmatter.get_mut(key)
            && !value.is_array()
            && truthy(value)
        {
            *value = Value::Array(vec![Value::String(scalar_text(value))]);
        }
    }
    FileFields {
        // The index's reader, so a note's header tags read the same wherever they are read.
        header_tags: header_tags(map),
        aliases: match frontmatter.get("aliases") {
            Some(Value::Array(items)) => items.iter().map(scalar_text).collect(),
            _ => Vec::new(),
        },
        properties: user_properties(map)
            .iter()
            .map(|(name, value)| (name.to_owned(), to_json(value)))
            .collect(),
        frontmatter,
    }
}

/// `extractAliases` of the frontmatter `parseNote` reads, before it is normalized: a lone value
/// as a one-item list (`stringifyScalar`), and each item of a list that is a string or a number
/// as its text (`String(n)`), any other as `""`, which `normalize_aliases` drops. A list's items are read
/// without converting them, so nested aliases under one cost nothing.
pub fn aliases(frontmatter: &YamlMap) -> Vec<String> {
    match frontmatter.get("aliases") {
        None => Vec::new(),
        Some(YamlValue::Seq(items)) => items
            .iter()
            .map(|item| match item {
                YamlValue::String(text) => text.clone(),
                YamlValue::Number(x) => number_to_string(*x),
                _ => String::new(),
            })
            .collect(),
        // `stringifyScalar` of a truthy number is `String(n)`; JSON has no `Infinity`.
        Some(YamlValue::Number(x)) => match *x != 0.0 && !x.is_nan() {
            true => vec![number_to_string(*x)],
            false => Vec::new(),
        },
        Some(value) => {
            let value = match expands_within_alias_budget(value) {
                true => to_json(value),
                false => Value::Null,
            };
            match truthy(&value) {
                true => vec![scalar_text(&value)],
                false => Vec::new(),
            }
        }
    }
}

/// The cover keys of a frontmatter as JSON, for `cover_image::cover_sync`: only the seven keys,
/// and only a scalar under one, since a collection is never a cover value.
pub fn cover_fields(frontmatter: &YamlMap) -> Map<String, Value> {
    [
        COVER_FRONTMATTER_KEY,
        COVER_FOCUS_FRONTMATTER_KEY,
        COVER_FOCUS_X_FRONTMATTER_KEY,
        COVER_ZOOM_FRONTMATTER_KEY,
        COVER_HEIGHT_FRONTMATTER_KEY,
        COVER_CREDIT_FRONTMATTER_KEY,
        COVER_CREDIT_URL_FRONTMATTER_KEY,
    ]
    .into_iter()
    .filter_map(|key| match frontmatter.get(key)? {
        YamlValue::Seq(_) | YamlValue::Map(_) => None,
        value => Some((key.to_owned(), to_json(value))),
    })
    .collect()
}

fn truthy(value: &Value) -> bool {
    match value {
        Value::Null | Value::Bool(false) => false,
        Value::Number(n) => n.as_f64().is_some_and(|x| x != 0.0),
        Value::String(text) => !text.is_empty(),
        _ => true,
    }
}

/// `stringifyScalar`.
fn scalar_text(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        other => other.to_string(),
    }
}

thread_local! {
    static VISITS: Cell<usize> = const { Cell::new(0) };
}

/// Values this module has turned into JSON on this thread, for tests that bound its work by
/// steps rather than by the clock.
#[doc(hidden)]
pub fn json_visits() -> usize {
    VISITS.with(Cell::get)
}

/// The value as the renderer reads it over IPC: a YAML date is its ISO text, bytes and a
/// number that is not finite are `null`.
pub fn to_json(value: &YamlValue) -> Value {
    VISITS.with(|visits| visits.set(visits.get() + 1));
    match value {
        YamlValue::Null | YamlValue::Binary(_) => Value::Null,
        YamlValue::Bool(b) => Value::Bool(*b),
        YamlValue::Number(x) => number(*x),
        YamlValue::String(text) => Value::String(text.clone()),
        YamlValue::Date(ms) => to_iso8601(*ms).map_or(Value::Null, Value::String),
        YamlValue::Seq(items) => Value::Array(items.iter().map(to_json).collect()),
        YamlValue::Map(map) => Value::Object(
            map.iter()
                .map(|(key, value)| (key.to_owned(), to_json(value)))
                .collect(),
        ),
    }
}

fn number(x: f64) -> Value {
    // 2^53: an integral value within it is a JSON integer, as JavaScript prints it.
    const SAFE: f64 = 9_007_199_254_740_992.0;
    if x.fract() == 0.0 && x.abs() <= SAFE {
        #[allow(clippy::cast_possible_truncation, reason = "integral and within 2^53")]
        return Value::from(x as i64);
    }
    serde_json::Number::from_f64(x).map_or(Value::Null, Value::Number)
}

#[cfg(test)]
mod tests {
    use super::*;
    use memry_core::markdown::frontmatter::parse_markdown_note;
    use serde_json::json;

    fn fields(raw: &str) -> FileFields {
        file_fields(&parse_markdown_note(raw).unwrap().frontmatter)
    }

    #[test]
    fn a_cover_value_is_not_a_property_and_prose_under_its_key_is() {
        let f = fields("---\ncover: wash:sage\ncoverCredit: Ann\n---\n");
        assert!(f.properties.is_empty(), "{:?}", f.properties);
        let f = fields("---\ncover: Hardback\n---\n");
        assert_eq!(
            f.properties,
            *json!({ "cover": "Hardback" }).as_object().unwrap()
        );
    }

    #[test]
    fn tags_and_aliases_read_as_parse_note_reads_them() {
        let f = fields("---\ntags: [ ' A ', a, '', 3, B ]\naliases: Solo\n---\n");
        assert_eq!(f.header_tags, ["A", "B"]);
        assert_eq!(f.aliases, ["Solo"]);
        let f = fields("---\ntags: one\n---\n");
        assert_eq!(f.header_tags, ["one"]);
        assert_eq!(f.frontmatter["tags"], json!(["one"]));
        let f = fields("---\ntags: 0\naliases: false\n---\n");
        assert!(f.header_tags.is_empty() && f.aliases.is_empty());
    }

    #[test]
    fn aliases_read_as_extract_aliases_reads_them() {
        let map = |raw: &str| match parse_markdown_note(raw).unwrap().frontmatter {
            YamlValue::Map(map) => (*map).clone(),
            other => panic!("{other:?}"),
        };
        let list = map("---\naliases: [AI, 3, true, 2025-01-01, ~, [x]]\n---\n");
        assert_eq!(aliases(&list), ["AI", "3", "", "", "", ""]);
        assert_eq!(aliases(&map("---\naliases: Solo\n---\n")), ["Solo"]);
        assert_eq!(aliases(&map("---\naliases: 7\n---\n")), ["7"]);
        // `String(n)`: no JSON `null` for `Infinity`, no exponent below 1e21.
        assert_eq!(aliases(&map("---\naliases: .inf\n---\n")), ["Infinity"]);
        assert_eq!(
            aliases(&map(
                "---\naliases: [.inf, -.inf, 12345678901234567890, 1e21]\n---\n"
            )),
            ["Infinity", "-Infinity", "12345678901234567000", "1e+21"]
        );
        assert!(aliases(&map("---\naliases: 0\n---\n")).is_empty());
        assert!(aliases(&map("---\naliases: false\n---\n")).is_empty());
        assert!(aliases(&map("---\ntitle: x\n---\n")).is_empty());
    }

    #[test]
    fn the_top_level_wins_over_the_nested_envelope_and_dates_read_as_iso_text() {
        let f = fields("---\nproperties:\n  a: 1\n  b: 2\nb: 3\ndue: 2026-10-07\n---\n");
        assert_eq!(
            f.properties,
            *json!({ "a": 1, "b": 3, "due": "2026-10-07T00:00:00.000Z" })
                .as_object()
                .unwrap()
        );
    }

    #[test]
    fn a_frontmatter_that_is_not_a_map_has_no_fields() {
        assert_eq!(fields("---\n- a\n---\nBody"), FileFields::default());
    }
}

//! `journal properties` (`journalPropertyRows`, `apps/cli/src/app-core/journal-properties.ts`):
//! the days in `from..=to` with their frontmatter properties, oldest first, and every property
//! any journal day carries with its resolved type and usage count.
//!
//! Satisfied from `index.db` `note_properties` when fresh, falling back to parallel
//! frontmatter-only disk reads only for stale/unindexed days or ambiguous indexed values.

use std::collections::{BTreeMap, HashMap};

use memry_core::api::auth::LocalDevice;
use memry_core::domain::note_properties::StoredProperty;
use memry_core::domain::property_values::property_type;
use memry_core::domain::task_filter::locale_compare;
use memry_core::markdown::frontmatter::{YamlValue, json_to_yaml};
use memry_desktop::notes::properties::definition_types;
use memry_desktop::vault::device::Device;
use serde_json::{Map, Value, json};

use crate::CliError;
use crate::context::{VaultContext, storage_error};
use crate::note_record::{frontmatter_properties, read_parallel};

/// Counts by key, in first-seen order (a JavaScript `Map`).
type Counts = Vec<(String, u64)>;

fn bump(counts: &mut Counts, key: &str) {
    match counts.iter_mut().find(|(seen, _)| seen == key) {
        Some((_, count)) => *count += 1,
        None => counts.push((key.to_owned(), 1)),
    }
}

/// Reconstructs the exact `to_json` value of a fresh `index.db` `note_properties` row when its
/// stored `(value, type)` uniquely determines the raw YAML value; returns `None` when a disk
/// frontmatter read is needed to disambiguate.
fn unambiguous_row_value(
    prop: &StoredProperty,
    typed_with: Option<&BTreeMap<String, String>>,
) -> Option<Value> {
    let Some(text) = prop.text.as_deref() else {
        return Some(Value::Null);
    };
    if text.starts_with('[') || text.starts_with('{') {
        return None;
    }
    let has_definition =
        prop.name == "project" || typed_with.is_none_or(|defs| defs.contains_key(&prop.name));
    if !has_definition {
        return match prop.type_name.as_str() {
            "checkbox" if text == "true" => Some(Value::Bool(true)),
            "checkbox" if text == "false" => Some(Value::Bool(false)),
            "number" => {
                if matches!(text, "NaN" | "Infinity" | "-Infinity") {
                    return Some(Value::Null);
                }
                let x: f64 = text.parse().ok()?;
                x.is_finite().then(|| json_number(x))
            }
            "url" | "text" => Some(Value::String(text.to_owned())),
            _ => None,
        };
    }
    if matches!(prop.type_name.as_str(), "number" | "checkbox" | "date") {
        return None;
    }
    if text == "true"
        || text == "false"
        || text.trim().parse::<f64>().is_ok()
        || property_type(&prop.name, &YamlValue::String(text.to_owned()), None) == "date"
    {
        return None;
    }
    Some(Value::String(text.to_owned()))
}

/// Returns `Some(inferred_type)` when a fresh `index.db` `note_properties` row uniquely
/// determines `property_type(name, &json_to_yaml(value), None)` for the summary, or `None` when
/// disk frontmatter is needed.
fn unambiguous_summary_type(
    prop: &StoredProperty,
    typed_with: Option<&BTreeMap<String, String>>,
) -> Option<&'static str> {
    if prop.name == "project" {
        return Some("project");
    }
    let Some(text) = prop.text.as_deref() else {
        return Some("text");
    };
    let has_definition = typed_with.is_none_or(|defs| defs.contains_key(&prop.name));
    if !has_definition {
        return match prop.type_name.as_str() {
            "checkbox" => Some("checkbox"),
            "url" => Some("url"),
            "relation" => Some("relation"),
            "text" => Some("text"),
            "number" if !matches!(text, "NaN" | "Infinity" | "-Infinity") => Some("number"),
            "date"
                if property_type(&prop.name, &YamlValue::String(text.to_owned()), None)
                    == "date" =>
            {
                Some("date")
            }
            _ => None,
        };
    }
    if text.starts_with('[')
        || matches!(prop.type_name.as_str(), "number" | "checkbox" | "date")
        || text == "true"
        || text == "false"
        || text.trim().parse::<f64>().is_ok()
    {
        return None;
    }
    match property_type(&prop.name, &YamlValue::String(text.to_owned()), None).as_str() {
        "date" => Some("date"),
        "url" => Some("url"),
        "text" => Some("text"),
        _ => None,
    }
}

fn json_number(x: f64) -> Value {
    const SAFE: f64 = 9_007_199_254_740_992.0;
    if x.fract() == 0.0 && x.abs() <= SAFE {
        #[allow(clippy::cast_possible_truncation, reason = "integral and within 2^53")]
        return Value::from(x as i64);
    }
    serde_json::Number::from_f64(x).map_or(Value::Null, Value::Number)
}

/// `journalPropertyRows`: the days in `from..=to` with their properties, oldest first, and every
/// property any day has, its type (the definition's, else the type most of its values infer)
/// and how many days carry it, most used first.
pub(super) fn run(
    vault: &VaultContext,
    device: &LocalDevice,
    from: &str,
    to: &str,
    day_limit: usize,
) -> Result<Value, CliError> {
    for (label, value) in [("from", from), ("to", to)] {
        let digits =
            |range: std::ops::Range<usize>| value.as_bytes()[range].iter().all(u8::is_ascii_digit);
        let dated = value.len() == 10
            && value.as_bytes()[4] == b'-'
            && value.as_bytes()[7] == b'-'
            && digits(0..4)
            && digits(5..7)
            && digits(8..10);
        if !dated {
            return Err(format!("Invalid {label} date (YYYY-MM-DD): {value}").into());
        }
    }
    let loaded = vault
        .vault
        .journal_note_properties(day_limit as i64)
        .map_err(storage_error)?;
    let mut days = loaded.rows;
    days.sort_by(|a, b| a.journal_date.cmp(&b.journal_date));
    let typed_with = loaded.typed_with.as_ref();
    let defined: HashMap<String, String> =
        definition_types(&vault.root, &vault.vault, &Device::Public(device.clone()));

    let mut disk_indices: Vec<usize> = Vec::new();
    for (idx, row) in days.iter().enumerate() {
        let Some(indexed) = &row.indexed_properties else {
            disk_indices.push(idx);
            continue;
        };
        let in_range = (from..=to).contains(&row.journal_date.as_str());
        let needs_disk = if in_range {
            indexed
                .iter()
                .any(|prop| unambiguous_row_value(prop, typed_with).is_none())
        } else {
            indexed.iter().any(|prop| {
                !defined.contains_key(&prop.name)
                    && unambiguous_summary_type(prop, typed_with).is_none()
            })
        };
        if needs_disk {
            disk_indices.push(idx);
        }
    }
    let mut disk_props: HashMap<usize, Map<String, Value>> = if disk_indices.is_empty() {
        HashMap::new()
    } else {
        let parsed = read_parallel(&disk_indices, |&idx| {
            frontmatter_properties(&vault.root, &days[idx].path)
        })?;
        disk_indices.into_iter().zip(parsed).collect()
    };

    let mut rows = Vec::new();
    // name -> type -> count, each in first-seen order with O(1) name lookup.
    let mut by_name_idx: HashMap<String, usize> = HashMap::new();
    let mut by_name: Vec<(String, Counts)> = Vec::new();
    let mut record_type = |name: &str, type_name: &str| {
        let index = match by_name_idx.get(name) {
            Some(&index) => index,
            None => {
                let index = by_name.len();
                by_name_idx.insert(name.to_owned(), index);
                by_name.push((name.to_owned(), Vec::new()));
                index
            }
        };
        bump(&mut by_name[index].1, type_name);
    };

    for (idx, row) in days.iter().enumerate() {
        let in_range = (from..=to).contains(&row.journal_date.as_str());
        if let Some(properties) = disk_props.remove(&idx) {
            for (name, value) in &properties {
                let type_name = property_type(name, &json_to_yaml(value), None);
                record_type(name, &type_name);
            }
            if in_range {
                rows.push(json!({
                    "id": row.id,
                    "date": row.journal_date,
                    "path": row.path,
                    "title": row.title,
                    "properties": properties,
                }));
            }
        } else if let Some(indexed) = &row.indexed_properties {
            let mut row_map = if in_range {
                Map::with_capacity(indexed.len())
            } else {
                Map::new()
            };
            for prop in indexed {
                if in_range {
                    let value = unambiguous_row_value(prop, typed_with)
                        .expect("ambiguous in-range rows were read from disk");
                    let type_name = property_type(&prop.name, &json_to_yaml(&value), None);
                    record_type(&prop.name, &type_name);
                    row_map.insert(prop.name.clone(), value);
                } else if defined.contains_key(&prop.name) {
                    record_type(&prop.name, "");
                } else {
                    let type_name = unambiguous_summary_type(prop, typed_with)
                        .expect("ambiguous summary rows were read from disk");
                    record_type(&prop.name, type_name);
                }
            }
            if in_range {
                rows.push(json!({
                    "id": row.id,
                    "date": row.journal_date,
                    "path": row.path,
                    "title": row.title,
                    "properties": row_map,
                }));
            }
        }
    }

    let mut summary: Vec<(String, String, u64)> = by_name
        .into_iter()
        .map(|(name, mut types)| {
            let total = types.iter().map(|(_, count)| count).sum();
            types.sort_by_key(|(_, count)| std::cmp::Reverse(*count));
            let inferred = types.into_iter().next().map(|(type_name, _)| type_name);
            let type_name = defined.get(&name).cloned().or(inferred).unwrap_or_default();
            (name, type_name, total)
        })
        .collect();
    summary.sort_by(|a, b| b.2.cmp(&a.2).then_with(|| locale_compare(&a.0, &b.0)));
    let summary = summary
        .into_iter()
        .map(|(name, type_name, count)| json!({ "name": name, "type": type_name, "count": count }));
    Ok(json!({ "rows": rows, "properties": summary.collect::<Vec<_>>() }))
}

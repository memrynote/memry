//! `decorateToolResultWithAgentSources` (`source-refs.ts:110-139`): a vault tool's MCP reply with
//! the refs it names, so a client can link back to them. An object gains `href` and `source_ref`
//! when a ref matches it, the same on the items of its `items`, `events` and `event`, and the
//! whole `sources` list. An array keeps its shape and each matching element gains the two fields.
//! A reply that names no ref is returned as it is.

use serde_json::Value;

use super::{Record, SourceRef, extract_source_refs, first};

pub(crate) fn decorate_tool_result(tool: &str, args: &Value, result: Value) -> Value {
    let sources = extract_source_refs(tool, args, &result);
    if sources.is_empty() {
        return result;
    }
    match result {
        Value::Array(items) => Value::Array(
            items
                .into_iter()
                .map(|item| decorate_item(item, &sources))
                .collect(),
        ),
        Value::Object(mut record) => {
            if let Some(source) = matching(&record, &sources) {
                tag(&mut record, source);
            }
            record.insert("sources".to_owned(), ref_values(&sources));
            for key in ["events", "items"] {
                if let Some(Value::Array(items)) = record.get_mut(key) {
                    for item in items.iter_mut() {
                        *item = decorate_item(item.take(), &sources);
                    }
                }
            }
            if let Some(event) = record.get_mut("event").filter(|event| event.is_object()) {
                *event = decorate_item(event.take(), &sources);
            }
            Value::Object(record)
        }
        other => other,
    }
}

/// `decorateRecordWithMatchingSource`.
fn decorate_item(item: Value, sources: &[SourceRef]) -> Value {
    let Value::Object(mut record) = item else {
        return item;
    };
    if let Some(source) = matching(&record, sources) {
        tag(&mut record, source);
    }
    Value::Object(record)
}

/// `findMatchingSource`: the first ref whose id is the record's `id`, `sourceId`, `path` or
/// `date`, the first of those that is set.
fn matching<'a>(record: &Record, sources: &'a [SourceRef]) -> Option<&'a SourceRef> {
    let r = Some(record);
    let id = first(&[(r, "id"), (r, "sourceId"), (r, "path"), (r, "date")])?;
    sources.iter().find(|source| source.id == id)
}

fn tag(record: &mut Record, source: &SourceRef) {
    record.insert("href".to_owned(), Value::from(source.href.clone()));
    record.insert("source_ref".to_owned(), ref_value(source));
}

fn ref_values(sources: &[SourceRef]) -> Value {
    Value::Array(sources.iter().map(ref_value).collect())
}

/// `SourceRef` serializes with string keys only, so `to_value` cannot fail on it.
fn ref_value(source: &SourceRef) -> Value {
    serde_json::to_value(source).unwrap_or(Value::Null)
}

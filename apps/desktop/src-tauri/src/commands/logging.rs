//! Renderer log forwarding: `log_write` puts a renderer record into `main.log`, where the log
//! pipeline redacts and ships it with `origin = "renderer"` and structured fields.

use memry_desktop::redact::{cap, utf16_len};
use serde::Deserialize;
use serde_json::{Map, Value};
use tracing::Level;

use super::error::CommandError;

#[derive(Debug, Clone, Copy, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum LogLevel {
    Error,
    Warn,
    Info,
    Verbose,
    Debug,
}

/// Caps for renderer-supplied log payloads so a runaway webview cannot grow a log line unbounded.
const MESSAGE_CAP: usize = 4000;
const FIELDS_JSON_CAP: usize = 4000;
const MAX_FIELDS: usize = 32;
const MAX_KEY_LEN: usize = 64;
const MAX_VALUE_LEN: usize = 1000;

fn cap_value(value: Value) -> Option<Value> {
    match value {
        Value::Null => None,
        Value::Bool(_) | Value::Number(_) => Some(value),
        Value::String(text) => Some(Value::String(cap(&text, MAX_VALUE_LEN))),
        other => Some(Value::String(cap(&other.to_string(), MAX_VALUE_LEN))),
    }
}

/// Sanitizes `fields` into a valid JSON object string capped at [`FIELDS_JSON_CAP`] UTF-16 units.
fn sanitize_fields(fields: Option<Value>) -> Option<String> {
    let entries: Vec<(String, Value)> = match fields? {
        Value::Null => return None,
        Value::Object(map) => map.into_iter().collect(),
        other => vec![("detail".to_owned(), other)],
    };

    let mut clean = Map::new();
    for (raw_key, raw_val) in entries {
        if clean.len() >= MAX_FIELDS {
            break;
        }
        let key = cap(&raw_key, MAX_KEY_LEN);
        if key.is_empty() {
            continue;
        }
        let Some(value) = cap_value(raw_val) else {
            continue;
        };
        clean.insert(key.clone(), value);
        if let Ok(serialized) = serde_json::to_string(&clean)
            && utf16_len(&serialized) > FIELDS_JSON_CAP
        {
            clean.remove(&key);
            break;
        }
    }

    if clean.is_empty() {
        return None;
    }
    serde_json::to_string(&clean).ok()
}

#[tauri::command]
#[specta::specta]
pub async fn log_write(
    level: LogLevel,
    scope: String,
    message: String,
    fields: Option<Value>,
) -> Result<(), CommandError> {
    let scope = cap(&scope, MAX_KEY_LEN);
    let message = cap(&message, MESSAGE_CAP);
    let fields_json = sanitize_fields(fields);

    match (level, fields_json) {
        (LogLevel::Error, Some(fields_json)) => tracing::event!(
            Level::ERROR,
            scope = %scope,
            origin = "renderer",
            fields_json = %fields_json,
            "{message}"
        ),
        (LogLevel::Error, None) => {
            tracing::event!(Level::ERROR, scope = %scope, origin = "renderer", "{message}")
        }
        (LogLevel::Warn, Some(fields_json)) => tracing::event!(
            Level::WARN,
            scope = %scope,
            origin = "renderer",
            fields_json = %fields_json,
            "{message}"
        ),
        (LogLevel::Warn, None) => {
            tracing::event!(Level::WARN, scope = %scope, origin = "renderer", "{message}")
        }
        (LogLevel::Info, Some(fields_json)) => tracing::event!(
            Level::INFO,
            scope = %scope,
            origin = "renderer",
            fields_json = %fields_json,
            "{message}"
        ),
        (LogLevel::Info, None) => {
            tracing::event!(Level::INFO, scope = %scope, origin = "renderer", "{message}")
        }
        (LogLevel::Verbose | LogLevel::Debug, Some(fields_json)) => tracing::event!(
            Level::DEBUG,
            scope = %scope,
            origin = "renderer",
            fields_json = %fields_json,
            "{message}"
        ),
        (LogLevel::Verbose | LogLevel::Debug, None) => {
            tracing::event!(Level::DEBUG, scope = %scope, origin = "renderer", "{message}")
        }
    }
    Ok(())
}

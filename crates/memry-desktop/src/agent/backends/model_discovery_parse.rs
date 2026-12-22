//! Pure parsers and sanitization helpers for live CLI model discovery output.

use std::collections::HashSet;

use serde_json::Value;

use super::models::{AgentBackendModelOption, CLAUDE_ALIAS_MODELS};

/// Upper bound on models returned by a single discovery probe.
const MAX_DISCOVERY_MODELS: usize = 256;

/// Upper bound on characters kept in a model's display label.
const MAX_MODEL_LABEL_CHARS: usize = 120;

/// Parses a `codex app-server` `model/list` JSON-RPC response. Hidden entries are dropped,
/// duplicates and invalid ids are skipped, and the account's default model (`isDefault: true`)
/// is placed first.
pub(crate) fn parse_codex_model_list(response: &Value) -> Vec<AgentBackendModelOption> {
    let Some(items) = response
        .get("result")
        .and_then(|result| result.get("data").or_else(|| result.get("models")))
        .and_then(Value::as_array)
    else {
        return Vec::new();
    };
    let mut seen = HashSet::new();
    let mut defaults = Vec::new();
    let mut rest = Vec::new();
    for item in items {
        if defaults.len() + rest.len() >= MAX_DISCOVERY_MODELS {
            break;
        }
        if item.get("hidden").and_then(Value::as_bool) == Some(true) {
            continue;
        }
        let id = item
            .get("id")
            .or_else(|| item.get("model"))
            .or_else(|| item.get("slug"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|id| is_valid_model_id(id));
        let Some(id) = id else {
            continue;
        };
        if !seen.insert(id.to_owned()) {
            continue;
        }
        let raw_label = item
            .get("displayName")
            .or_else(|| item.get("display_name"))
            .and_then(Value::as_str)
            .unwrap_or(id);
        let label = sanitize_label(raw_label, id);
        let option = AgentBackendModelOption {
            id: id.to_owned(),
            label,
        };
        if item.get("isDefault").and_then(Value::as_bool) == Some(true) {
            defaults.push(option);
        } else {
            rest.push(option);
        }
    }
    defaults.extend(rest);
    defaults
}

/// Parses `agy models` stdout (`<id>\t<label>` when piped, or `<id>  <label>` aligned columns).
pub(crate) fn parse_agy_models_output(stdout: &str) -> Vec<AgentBackendModelOption> {
    let mut seen = HashSet::new();
    let mut models = Vec::new();
    for raw_line in stdout.lines() {
        if models.len() >= MAX_DISCOVERY_MODELS {
            break;
        }
        // Spinner updates may precede the first model on the same line via `\r`.
        let segment = raw_line.rsplit('\r').next().unwrap_or(raw_line);
        let clean = strip_ansi(segment);
        let trimmed = clean.trim();
        if trimmed.is_empty() {
            continue;
        }
        let parsed = if let Some((id, label)) = trimmed.split_once('\t') {
            Some((id.trim(), label.trim()))
        } else {
            split_aligned_columns(trimmed)
        };
        let Some((id, label)) = parsed else {
            continue;
        };
        if !is_valid_model_id(id) || label.is_empty() || !seen.insert(id.to_owned()) {
            continue;
        }
        models.push(AgentBackendModelOption {
            id: id.to_owned(),
            label: sanitize_label(label, id),
        });
    }
    models
}

/// Merges a `claude` `control_response` for `initialize` into [`CLAUDE_ALIAS_MODELS`]. Rolling
/// aliases stay in place (headless discovery can hide Pro/Max tiers on some org setups), their
/// labels update to live `displayName` strings when present, and any additional non-overflow
/// models (other than `"default"`) are appended. Returns `None` when the response carries no
/// live models so callers can treat it as a probe failure with a short cooldown.
pub(crate) fn merge_claude_live_models(response: &Value) -> Option<Vec<AgentBackendModelOption>> {
    let live_entries = response
        .get("response")
        .and_then(|resp| resp.get("response").or(Some(resp)))
        .and_then(|resp| resp.get("models"))
        .and_then(Value::as_array)
        .filter(|entries| !entries.is_empty())?;
    let mut result: Vec<AgentBackendModelOption> = CLAUDE_ALIAS_MODELS
        .iter()
        .map(|(id, label)| AgentBackendModelOption {
            id: (*id).to_owned(),
            label: (*label).to_owned(),
        })
        .collect();
    for entry in live_entries {
        if entry.get("overflow").and_then(Value::as_bool) == Some(true) {
            continue;
        }
        let Some(value) = entry
            .get("value")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|v| is_valid_model_id(v))
        else {
            continue;
        };
        if value == "default" {
            continue;
        }
        let raw_display = entry
            .get("displayName")
            .and_then(Value::as_str)
            .unwrap_or(value);
        let display = sanitize_label(raw_display, value);
        if let Some(existing) = result.iter_mut().find(|option| option.id == value) {
            existing.label = display;
        } else if result.len() < MAX_DISCOVERY_MODELS {
            result.push(AgentBackendModelOption {
                id: value.to_owned(),
                label: display,
            });
        }
    }
    Some(result)
}

/// Splits `<id>   <label>` on the first run of two or more spaces.
fn split_aligned_columns(line: &str) -> Option<(&str, &str)> {
    let at = line.find("  ")?;
    let id = line[..at].trim();
    let label = line[at..].trim();
    (!id.is_empty() && !label.is_empty()).then_some((id, label))
}

/// Validates a model id from CLI output. Rejects leading `-` so a discovered id can never be
/// parsed as a CLI option after `--model`.
pub(crate) fn is_valid_model_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && !id.starts_with('-')
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b':' | b'/'))
}

fn sanitize_label(raw: &str, fallback: &str) -> String {
    let cleaned: String = strip_ansi(raw)
        .chars()
        .filter(|ch| !ch.is_control())
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return fallback.to_owned();
    }
    trimmed.chars().take(MAX_MODEL_LABEL_CHARS).collect()
}

/// Strips ANSI CSI (`ESC [ ... <final>`) and OSC (`ESC ] ... BEL/ST`) escape sequences and C0
/// control characters (except `\t`) from CLI output.
pub(crate) fn strip_ansi(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\x1b' {
            match chars.peek().copied() {
                Some('[') => {
                    chars.next();
                    for next in chars.by_ref() {
                        if ('@'..='~').contains(&next) {
                            break;
                        }
                    }
                    continue;
                }
                Some(']') => {
                    chars.next();
                    while let Some(next) = chars.next() {
                        if next == '\x07' {
                            break;
                        }
                        if next == '\x1b' && chars.peek() == Some(&'\\') {
                            chars.next();
                            break;
                        }
                    }
                    continue;
                }
                _ => continue,
            }
        }
        if ch.is_control() && ch != '\t' {
            continue;
        }
        out.push(ch);
    }
    out
}

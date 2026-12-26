//! Port of `packages/shared/src/plain-checkbox.ts`: a `- [ ] Passport {check}`
//! line stays a checkbox and is never converted to a task, and a
//! `- [ ] Old errand {canceled}` line is a checkbox canceled without being
//! deleted (#5989). The trailing `{check}` and `{canceled}` markers are the
//! `plain` and `canceled` props of a `checkListItem` block.

use serde_json::{Value as Json, json};

use super::block_colors::js_value::{js_trim_end, prop, spread_all};

pub const PLAIN_CHECKBOX_MARKER: &str = "{check}";
pub const CANCELED_CHECKBOX_MARKER: &str = "{canceled}";

/// `stripMarkers`: the block's inline content without its trailing `{check}`
/// and `{canceled}` markers, in either order, and which of them it had; `None`
/// when the last run ends with neither. Only the last run is read.
fn strip_markers(content: &Json) -> Option<(Vec<Json>, bool, bool)> {
    let runs = content.as_array()?;
    let last = runs.last()?;
    if prop(last, "type").and_then(Json::as_str) != Some("text") {
        return None;
    }
    let mut rest = js_trim_end(prop(last, "text")?.as_str()?);
    let (mut plain, mut canceled) = (false, false);
    loop {
        if !canceled && let Some(before) = rest.strip_suffix(CANCELED_CHECKBOX_MARKER) {
            canceled = true;
            rest = js_trim_end(before);
            continue;
        }
        if !plain && let Some(before) = rest.strip_suffix(PLAIN_CHECKBOX_MARKER) {
            plain = true;
            rest = js_trim_end(before);
            continue;
        }
        break;
    }
    if !plain && !canceled {
        return None;
    }
    let mut next: Vec<Json> = runs[..runs.len() - 1].to_vec();
    if !rest.is_empty() {
        let mut run = last.clone();
        if let Some(map) = run.as_object_mut() {
            map.insert("text".to_owned(), json!(rest));
        }
        next.push(run);
    }
    Some((next, plain, canceled))
}

/// True when a plain checkbox's line text ends with `{check}`, optionally
/// followed by `{canceled}`.
pub fn has_plain_checkbox_marker(text: &str) -> bool {
    let trimmed = js_trim_end(text);
    let without_canceled = trimmed
        .strip_suffix(CANCELED_CHECKBOX_MARKER)
        .map_or(trimmed, js_trim_end);
    without_canceled.ends_with(PLAIN_CHECKBOX_MARKER)
}

fn has_children(block: &Json) -> bool {
    prop(block, "children")
        .and_then(Json::as_array)
        .is_some_and(|children| !children.is_empty())
}

fn is_type(block: &Json, name: &str) -> bool {
    prop(block, "type").and_then(Json::as_str) == Some(name)
}

/// Parse side: every `checkListItem` whose line ends with `{check}` and/or
/// `{canceled}` loses the markers from its text and gains `plain: true` and/or
/// `canceled: true`, at every depth. Returns whether anything changed.
pub fn normalize_plain_checkboxes(blocks: &mut [Json]) -> bool {
    let mut did_change = false;
    for block in blocks {
        if is_type(block, "checkListItem")
            && let Some((content, plain, canceled)) = prop(block, "content").and_then(strip_markers)
        {
            let props = block.get("props").cloned().unwrap_or(Json::Null);
            let mut merged = spread_all(&[&props]);
            if plain {
                merged.insert("plain".to_owned(), Json::Bool(true));
            }
            if canceled {
                merged.insert("canceled".to_owned(), Json::Bool(true));
            }
            if let Some(map) = block.as_object_mut() {
                map.insert("content".to_owned(), Json::Array(content));
                map.insert("props".to_owned(), Json::Object(merged));
            }
            did_change = true;
        }
        if has_children(block)
            && let Some(children) = block.get_mut("children").and_then(Json::as_array_mut)
            && normalize_plain_checkboxes(children)
        {
            did_change = true;
        }
    }
    did_change
}

/// Serialize side: every plain and/or canceled `checkListItem` gets its
/// markers as a last, unstyled run, so the line is written
/// `- [ ] Passport {check}`, `- [ ] Old errand {canceled}` or
/// `- [ ] Passport {check} {canceled}`.
pub fn with_plain_checkbox_markers(blocks: &mut [Json]) {
    for block in blocks {
        let flag = |name: &str| {
            prop(block, "props")
                .and_then(|props| prop(props, name))
                .is_some_and(|value| value == &Json::Bool(true))
        };
        let (plain, canceled) = (flag("plain"), flag("canceled"));
        if is_type(block, "checkListItem") && (plain || canceled) {
            let mut content = block
                .get("content")
                .and_then(Json::as_array)
                .cloned()
                .unwrap_or_default();
            let tokens: Vec<&str> = [
                plain.then_some(PLAIN_CHECKBOX_MARKER),
                canceled.then_some(CANCELED_CHECKBOX_MARKER),
            ]
            .into_iter()
            .flatten()
            .collect();
            let suffix = tokens.join(" ");
            let marker = if content.is_empty() {
                suffix
            } else {
                format!(" {suffix}")
            };
            content.push(json!({"type": "text", "text": marker, "styles": {}}));
            if let Some(map) = block.as_object_mut() {
                map.insert("content".to_owned(), Json::Array(content));
            }
        }
        if has_children(block)
            && let Some(children) = block.get_mut("children").and_then(Json::as_array_mut)
        {
            with_plain_checkbox_markers(children);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn marker_round_trips_through_the_plain_prop() {
        let mut blocks = vec![json!({
            "type": "checkListItem", "props": {"checked": false},
            "content": [{"type": "text", "text": "Passport {check}", "styles": {}}]
        })];
        assert!(normalize_plain_checkboxes(&mut blocks));
        assert_eq!(blocks[0]["props"], json!({"checked": false, "plain": true}));
        with_plain_checkbox_markers(&mut blocks);
        assert_eq!(blocks[0]["content"][1]["text"], json!(" {check}"));
    }

    #[test]
    fn both_markers_in_either_order_round_trip_through_plain_and_canceled() {
        for text in ["Passport {check} {canceled}", "Passport {canceled}{check} "] {
            let mut blocks = vec![json!({
                "type": "checkListItem", "props": {"checked": false},
                "content": [{"type": "text", "text": text, "styles": {}}]
            })];
            assert!(normalize_plain_checkboxes(&mut blocks), "{text}");
            assert_eq!(
                blocks[0]["props"],
                json!({"checked": false, "plain": true, "canceled": true}),
                "{text}"
            );
            assert_eq!(blocks[0]["content"][0]["text"], json!("Passport"), "{text}");
            with_plain_checkbox_markers(&mut blocks);
            assert_eq!(
                blocks[0]["content"][1]["text"],
                json!(" {check} {canceled}")
            );
        }
        assert!(has_plain_checkbox_marker("Passport {check} {canceled}"));
        assert!(!has_plain_checkbox_marker("Old errand {canceled}"));
    }
}

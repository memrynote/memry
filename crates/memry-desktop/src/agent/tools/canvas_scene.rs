//! The agent's two reads of a stored Excalidraw scene, ports of Electron's `canvas/summary.ts`
//! (what is on a canvas: its cards and the text typed on it) and `canvas/elements.ts` (where
//! things are, for an agent that draws). Plain JSON, never the raw scene: an empty or
//! unparseable scene reads as empty, so a corrupt document never breaks a read.

use std::collections::{HashMap, HashSet};

use serde_json::{Map, Value, json};

/// `MAX_SUMMARY_TEXTS`: most text elements returned for one canvas.
pub const MAX_SUMMARY_TEXTS: usize = 200;
/// `MAX_SUMMARY_TEXT_CHARS`: most text characters (UTF-16 units) returned for one canvas.
pub const MAX_SUMMARY_TEXT_CHARS: usize = 20_000;
/// `MAX_ELEMENT_VIEWS`: most elements returned for one canvas.
pub const MAX_ELEMENT_VIEWS: usize = 1000;

/// `CANVAS_ENTITY_TYPES` of `@memry/contracts/canvas-api`.
const ENTITY_TYPES: [&str; 5] = ["note", "task", "calendar_event", "project", "file"];

/// A card's entity: `(entity_type, entity_id)`.
pub type EntityRef = (String, String);

/// `CanvasSceneSummary`.
#[derive(Debug, Default, PartialEq)]
pub struct SceneSummary {
    pub items: Vec<EntityRef>,
    pub texts: Vec<String>,
    /// Live (non-deleted) elements in the scene.
    pub element_count: usize,
    /// Either cap stopped text collection.
    pub texts_truncated: bool,
}

/// `CanvasSceneElements`, each element a `CanvasElementView`.
#[derive(Debug, Default, PartialEq)]
pub struct SceneElements {
    pub elements: Vec<Value>,
    /// Live (non-deleted) elements, before the cap.
    pub element_count: usize,
    pub truncated: bool,
}

/// `parsed.elements` of the scene, `None` when the scene is empty, not JSON or has no array.
fn scene_elements(scene: &str) -> Option<Vec<Value>> {
    if scene.is_empty() {
        return None;
    }
    let parsed: Value = serde_json::from_str(scene).ok()?;
    match parsed {
        Value::Object(mut object) => match object.remove("elements") {
            Some(Value::Array(elements)) => Some(elements),
            _ => None,
        },
        _ => None,
    }
}

fn deleted(element: &Value) -> bool {
    element.get("isDeleted") == Some(&Value::Bool(true))
}

/// `str`: a non-empty string.
fn text_of(value: Option<&Value>) -> Option<&str> {
    value
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
}

/// `String.prototype.trim`: JS whitespace and line terminators, which add the BOM and leave
/// out U+0085 against Rust's `char::is_whitespace`.
fn js_trim(text: &str) -> &str {
    text.trim_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{FEFF}')
}

/// `entityRef` / `cardRef`'s check: a known entity type and a non-empty id.
fn entity_of(custom: Option<&Value>) -> Option<EntityRef> {
    let custom = custom?.as_object()?;
    let entity_type = text_of(custom.get("entityType"))?;
    let entity_id = text_of(custom.get("entityId"))?;
    ENTITY_TYPES
        .contains(&entity_type)
        .then(|| (entity_type.to_owned(), entity_id.to_owned()))
}

/// `summarizeScene`: the cards (once each, a card is a `rectangle` with an entity in
/// `customData`) and the trimmed texts, within the caps.
pub fn summarize(scene: &str) -> SceneSummary {
    let Some(elements) = scene_elements(scene) else {
        return SceneSummary::default();
    };
    let mut summary = SceneSummary::default();
    let mut seen = HashSet::new();
    let mut text_units = 0;
    for element in &elements {
        if deleted(element) {
            continue;
        }
        summary.element_count += 1;
        let kind = element.get("type").and_then(Value::as_str);
        if kind == Some("rectangle")
            && let Some(card) = entity_of(element.get("customData"))
        {
            if seen.insert(card.clone()) {
                summary.items.push(card);
            }
            continue;
        }
        let Some(raw) = element.get("text").and_then(Value::as_str) else {
            continue;
        };
        if kind != Some("text") {
            continue;
        }
        let text = js_trim(raw);
        if text.is_empty() {
            continue;
        }
        let units = text.encode_utf16().count();
        if summary.texts.len() >= MAX_SUMMARY_TEXTS || text_units + units > MAX_SUMMARY_TEXT_CHARS {
            summary.texts_truncated = true;
            continue;
        }
        summary.texts.push(text.to_owned());
        text_units += units;
    }
    summary
}

/// `num`: a finite number as the scene holds it, else 0.
fn number(value: Option<&Value>) -> Value {
    value
        .filter(|value| value.is_number())
        .cloned()
        .unwrap_or_else(|| json!(0))
}

/// The `elementId` of an arrow binding.
fn binding(value: Option<&Value>) -> Option<&str> {
    text_of(value?.as_object()?.get("elementId"))
}

/// `labelsByContainer`: bound text, keyed by the element it labels.
fn labels(elements: &[Value]) -> HashMap<&str, &str> {
    let mut labels = HashMap::new();
    for element in elements {
        if deleted(element) || element.get("type").and_then(Value::as_str) != Some("text") {
            continue;
        }
        if let (Some(container), Some(text)) = (
            text_of(element.get("containerId")),
            text_of(element.get("text")),
        ) {
            labels.insert(container, text);
        }
    }
    labels
}

/// `readSceneElements`: each live element's geometry, entity, label and bindings, without the
/// bookkeeping. A label's own text element is reported through its container only.
pub fn read_elements(scene: &str) -> SceneElements {
    let Some(elements) = scene_elements(scene) else {
        return SceneElements::default();
    };
    let labels = labels(&elements);
    let mut read = SceneElements::default();
    for element in &elements {
        if deleted(element) {
            continue;
        }
        read.element_count += 1;
        let (Some(id), Some(kind)) = (text_of(element.get("id")), text_of(element.get("type")))
        else {
            continue;
        };
        if kind == "text" && text_of(element.get("containerId")).is_some() {
            continue;
        }
        if read.elements.len() >= MAX_ELEMENT_VIEWS {
            continue;
        }
        read.elements.push(view(element, id, kind, &labels));
    }
    read.truncated =
        read.elements.len() >= MAX_ELEMENT_VIEWS && read.element_count > read.elements.len();
    read
}

fn view(element: &Value, id: &str, kind: &str, labels: &HashMap<&str, &str>) -> Value {
    let mut view = Map::new();
    view.insert("id".to_owned(), json!(id));
    view.insert("type".to_owned(), json!(kind));
    for key in ["x", "y", "width", "height"] {
        view.insert(key.to_owned(), number(element.get(key)));
    }
    let custom = element.get("customData");
    if let Some((entity_type, entity_id)) = entity_of(custom) {
        view.insert("entityType".to_owned(), json!(entity_type));
        view.insert("entityId".to_owned(), json!(entity_id));
    }
    if let Some(angle) = element
        .get("angle")
        .filter(|angle| angle.as_f64().is_some_and(|a| a != 0.0))
    {
        view.insert("angle".to_owned(), angle.clone());
    }
    let mut put = |key: &str, value: Option<&str>| {
        if let Some(value) = value {
            view.insert(key.to_owned(), json!(value));
        }
    };
    put("text", text_of(element.get("text")));
    put("label", labels.get(id).copied());
    put("strokeColor", text_of(element.get("strokeColor")));
    put("backgroundColor", text_of(element.get("backgroundColor")));
    // A mind-map box keeps its `memry://` href in `customData.memryHref`, not `link`.
    let href = custom
        .and_then(Value::as_object)
        .and_then(|custom| text_of(custom.get("memryHref")));
    put("link", text_of(element.get("link")).or(href));
    put("startElementId", binding(element.get("startBinding")));
    put("endElementId", binding(element.get("endBinding")));
    put("frameId", text_of(element.get("frameId")));
    put("name", text_of(element.get("name")));
    Value::Object(view)
}

#[cfg(test)]
#[path = "canvas_scene_tests.rs"]
mod tests;

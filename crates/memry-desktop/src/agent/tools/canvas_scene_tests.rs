use serde_json::{Value, json};

use super::{
    MAX_ELEMENT_VIEWS, MAX_SUMMARY_TEXT_CHARS, MAX_SUMMARY_TEXTS, read_elements, summarize,
};

fn scene(elements: Value) -> String {
    json!({ "type": "excalidraw", "elements": elements }).to_string()
}

fn card(id: &str, entity_type: &str, entity_id: &str) -> Value {
    json!({ "id": id, "type": "rectangle", "x": 1, "y": 2, "width": 3, "height": 4,
        "customData": { "entityType": entity_type, "entityId": entity_id } })
}

#[test]
fn summary_lists_each_card_once_and_the_trimmed_texts() {
    let summary = summarize(&scene(json!([
        card("a", "note", "n1"),
        card("b", "note", "n1"),
        card("c", "task", "t1"),
        card("d", "widget", "w1"),
        { "type": "text", "text": "  hello\u{FEFF} " },
        { "type": "text", "text": "   " },
        { "type": "text", "text": "gone", "isDeleted": true },
        { "type": "ellipse", "text": "not a text element" },
    ])));
    let items: Vec<(&str, &str)> = summary
        .items
        .iter()
        .map(|(kind, id)| (kind.as_str(), id.as_str()))
        .collect();
    assert_eq!(items, [("note", "n1"), ("task", "t1")]);
    assert_eq!(summary.texts, ["hello"]);
    assert_eq!(summary.element_count, 7);
    assert!(!summary.texts_truncated);
}

#[test]
fn summary_caps_the_texts_by_count_and_by_characters() {
    let many: Vec<Value> = (0..MAX_SUMMARY_TEXTS + 3)
        .map(|n| json!({ "type": "text", "text": format!("t{n}") }))
        .collect();
    let summary = summarize(&scene(Value::Array(many)));
    assert_eq!(summary.texts.len(), MAX_SUMMARY_TEXTS);
    assert!(summary.texts_truncated);

    let long = "x".repeat(MAX_SUMMARY_TEXT_CHARS);
    let summary = summarize(&scene(json!([
        { "type": "text", "text": long },
        { "type": "text", "text": "y" },
    ])));
    assert_eq!(summary.texts.len(), 1);
    assert!(summary.texts_truncated);
}

#[test]
fn an_empty_corrupt_or_odd_scene_reads_as_empty() {
    for bad in ["", "not json", "[]", "{\"elements\":{}}", "null"] {
        assert_eq!(summarize(bad), Default::default(), "{bad}");
        assert_eq!(read_elements(bad), Default::default(), "{bad}");
    }
}

#[test]
fn a_deeply_nested_scene_reads_as_empty_on_a_small_stack() {
    let deep = format!(
        "{{\"elements\":[{}{}]}}",
        "[".repeat(200_000),
        "]".repeat(200_000)
    );
    std::thread::Builder::new()
        .stack_size(2 * 1024 * 1024)
        .spawn(move || {
            assert_eq!(summarize(&deep), Default::default());
            assert_eq!(read_elements(&deep), Default::default());
        })
        .unwrap()
        .join()
        .unwrap();
}

#[test]
fn elements_carry_geometry_entity_label_link_and_bindings() {
    let read = read_elements(&scene(json!([
        card("box", "note", "n1"),
        { "id": "lbl", "type": "text", "text": "Chapter 3", "containerId": "box" },
        { "id": "arrow", "type": "arrow", "x": 1.5, "angle": 0.5, "strokeColor": "#000",
          "startBinding": { "elementId": "box" }, "endBinding": { "elementId": "free" },
          "frameId": "f1", "name": "", "seed": 7, "version": 3 },
        { "id": "map", "type": "rectangle", "customData": { "memryHref": "memry://note/x" } },
        { "id": "linked", "type": "rectangle", "link": "https://a", "customData": { "memryHref": "memry://b" } },
        { "id": "gone", "type": "rectangle", "isDeleted": true },
        { "type": "rectangle" },
    ])));
    assert_eq!(
        read.elements,
        [
            json!({ "id": "box", "type": "rectangle", "x": 1, "y": 2, "width": 3, "height": 4,
                "entityType": "note", "entityId": "n1", "label": "Chapter 3" }),
            json!({ "id": "arrow", "type": "arrow", "x": 1.5, "y": 0, "width": 0, "height": 0,
                "angle": 0.5, "strokeColor": "#000", "startElementId": "box",
                "endElementId": "free", "frameId": "f1" }),
            json!({ "id": "map", "type": "rectangle", "x": 0, "y": 0, "width": 0, "height": 0,
                "link": "memry://note/x" }),
            json!({ "id": "linked", "type": "rectangle", "x": 0, "y": 0, "width": 0, "height": 0,
                "link": "https://a" }),
        ]
    );
    assert_eq!(read.element_count, 6);
    assert!(!read.truncated);
}

#[test]
fn elements_stop_at_the_cap_and_say_so() {
    let many: Vec<Value> = (0..=MAX_ELEMENT_VIEWS)
        .map(|n| json!({ "id": format!("e{n}"), "type": "rectangle" }))
        .collect();
    let read = read_elements(&scene(Value::Array(many)));
    assert_eq!(read.elements.len(), MAX_ELEMENT_VIEWS);
    assert_eq!(read.element_count, MAX_ELEMENT_VIEWS + 1);
    assert!(read.truncated);
}

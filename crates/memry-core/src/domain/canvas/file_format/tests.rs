//! Electron's own output (`scene-file.ts`, `library-file.ts`), written by its
//! code into `scene_file.json` and `library.excalidrawlib`, reproduced byte for
//! byte.

use serde_json::Value;

use super::{
    FileMeta, format_compact_object, format_file_with_meta, library_text, parse_canonical_scene,
    read_file_meta, strip_file_meta, with_file_meta,
};

const SCENE_FILE: &str = include_str!("scene_file.json");
const LIBRARY_ITEMS: &str = include_str!("library_items.json");
const LIBRARY_FILE: &str = include_str!("library.excalidrawlib");

fn fixture() -> Value {
    serde_json::from_str(SCENE_FILE).expect("fixture")
}

fn meta_of(value: &Value) -> FileMeta {
    FileMeta {
        id: value["id"].as_str().expect("id").to_owned(),
        created_at: value["createdAt"].as_i64().expect("createdAt"),
        updated_at: value["updatedAt"].as_i64().expect("updatedAt"),
    }
}

#[test]
fn with_file_meta_writes_electrons_bytes_for_every_fixture_scene() {
    let fixture = fixture();
    let meta = meta_of(&fixture["meta"]);
    for case in fixture["cases"].as_array().expect("cases") {
        let scene = case["scene"].as_str().expect("scene");
        assert_eq!(
            with_file_meta(scene, &meta),
            case["file"].as_str().expect("file"),
            "case {}",
            case["name"]
        );
    }
}

#[test]
fn strip_file_meta_matches_electron_on_its_files_and_on_raw_scenes() {
    let fixture = fixture();
    for case in fixture["cases"].as_array().expect("cases") {
        let name = &case["name"];
        let file = case["file"].as_str().expect("file");
        let scene = case["scene"].as_str().expect("scene");
        assert_eq!(
            strip_file_meta(file),
            case["strippedFile"],
            "file of {name}"
        );
        assert_eq!(
            strip_file_meta(scene),
            case["strippedScene"],
            "scene {name}"
        );
    }
}

#[test]
fn a_rewrite_of_an_unchanged_electron_file_is_byte_identical() {
    let fixture = fixture();
    let meta = meta_of(&fixture["meta"]);
    for case in fixture["cases"].as_array().expect("cases") {
        let file = case["file"].as_str().expect("file");
        assert_eq!(
            with_file_meta(&strip_file_meta(file), &meta),
            file,
            "case {}",
            case["name"]
        );
    }
}

#[test]
fn read_file_meta_matches_electron() {
    const NOW: i64 = 42;
    let fixture = fixture();
    for case in fixture["cases"].as_array().expect("cases") {
        let file = case["file"].as_str().expect("file");
        assert_eq!(
            read_file_meta(file, NOW),
            Some(meta_of(&case["meta"])),
            "case {}",
            case["name"]
        );
    }
    for case in fixture["metaCases"].as_array().expect("metaCases") {
        let content = case["content"].as_str().expect("content");
        let expected = case["meta"].as_object().map(|meta| {
            let instant = |key: &str| meta[key].as_f64().map_or(NOW, |ms| ms as i64);
            FileMeta {
                id: meta["id"].as_str().expect("id").to_owned(),
                created_at: instant("createdAt"),
                updated_at: instant("updatedAt"),
            }
        });
        assert_eq!(read_file_meta(content, NOW), expected, "{content}");
    }
}

#[test]
fn library_text_writes_electrons_library_file() {
    let items: Vec<Value> = serde_json::from_str(LIBRARY_ITEMS).expect("items");
    assert_eq!(library_text(&items), LIBRARY_FILE);
}

#[test]
fn single_parse_formatters_match_with_and_strip_file_meta_byte_for_byte() {
    let fixture = fixture();
    let meta = meta_of(&fixture["meta"]);
    for case in fixture["cases"].as_array().expect("cases") {
        let scene = case["scene"].as_str().expect("scene");
        let Ok(map) = parse_canonical_scene(scene) else {
            continue;
        };
        let expected_compact = if scene.trim().is_empty() {
            crate::domain::canvas::EMPTY_SCENE
        } else {
            case["strippedScene"].as_str().expect("strippedScene")
        };
        assert_eq!(
            format_compact_object(&map, scene.len()),
            expected_compact,
            "compact case {}",
            case["name"]
        );
        assert_eq!(
            format_file_with_meta(&map, &meta, scene.len()),
            case["file"].as_str().expect("file"),
            "pretty case {}",
            case["name"]
        );
    }
}

#[test]
fn read_file_meta_handles_duplicate_keys_and_trailing_invalid_json() {
    let dup = r#"{"memry":{"id":"first","createdAt":1,"updatedAt":2},"elements":[],"memry":{"id":"second","createdAt":3,"updatedAt":4}}"#;
    assert_eq!(
        read_file_meta(dup, 99),
        Some(FileMeta {
            id: "second".to_owned(),
            created_at: 3,
            updated_at: 4,
        })
    );
    let broken = r#"{"memry":{"id":"ok","createdAt":1,"updatedAt":2},"elements":[1,2"#;
    assert_eq!(read_file_meta(broken, 99), None);
}

#[test]
fn write_js_f64_matches_number_to_string_for_every_edge_float() {
    use crate::markdown::frontmatter::js::number_to_string;

    let samples = [
        0.0_f64,
        -0.0,
        1.0,
        -1.0,
        100.0,
        60.0,
        120.5,
        -80.25,
        0.000001,
        1e-7,
        1e21,
        1.2345e-10,
        0.1 + 0.2,
        123456789012345680000.0,
        ((1_i64 << 53) as f64),
        (-(1_i64 << 53) as f64),
        ((1_i64 << 53) as f64) + 2.0,
        f64::MIN_POSITIVE,
        f64::MAX,
        -f64::MAX,
    ];
    for x in samples {
        let mut out = String::new();
        super::write_js_f64(x, &mut out);
        assert_eq!(out, number_to_string(x), "mismatch for {x:?}");
    }
}

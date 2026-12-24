//! Seed the synthetic vault and the protocol 12.6–12.8 grammar notes, then
//! compare read-back to Electron. An omitted markdown or canonical is unchanged.

#![cfg(feature = "markdown")]

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;

use crate::support::doc_case::roundtrip_of;
use crate::support::vector_compare::{Failures, bytes_equal};
use crate::support::vector_file;
use serde_json::Value as Json;

#[test]
fn the_synthetic_vault_converts_like_the_oracle() {
    let file = vector_file("markdown-convert/seed-corpus");
    let mut failures = Failures::default();
    for case in file["cases"].as_array().expect("cases") {
        let id = case["id"].as_str().expect("id");
        let markdown = case["input"]["markdown"].as_str().expect("markdown");
        failures.check(id, check_conversion(markdown, &case["expected"]));
    }
    failures.finish("seed-corpus.json");
}

#[test]
fn every_grammar_rule_converts_like_the_oracle() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../packages/contracts/test-vectors/markdown-convert/corpus");
    let manifest: Vec<Json> = serde_json::from_slice(
        &fs::read(dir.join("manifest.json")).expect("read corpus/manifest.json"),
    )
    .expect("grammar manifest");
    assert!(manifest.len() >= 200, "grammar rule coverage");
    let mut sections = BTreeSet::new();
    let mut rules = BTreeSet::new();
    for rule in &manifest {
        let id = rule["id"].as_str().expect("rule id");
        assert!(rules.insert(id), "duplicate rule {id}");
        sections.insert(rule["section"].as_str().expect("section"));
    }
    assert_eq!(sections, BTreeSet::from(["12.6", "12.7", "12.8"]));

    let file = vector_file("markdown-convert/grammar-corpus");
    let cases = file["cases"].as_array().expect("cases");
    assert_eq!(file["meta"]["caseCount"], cases.len());
    assert_eq!(cases.len(), 454);
    assert_eq!(cases.len(), rules.len() * 2);
    let mut by_id = BTreeMap::new();
    for case in cases {
        let id = case["id"].as_str().expect("case id");
        assert_eq!(case["op"], "corpus-note", "{id}");
        assert!(by_id.insert(id, case).is_none(), "duplicate case {id}");
    }

    let mut notes = BTreeSet::new();
    for entry in fs::read_dir(&dir).expect("list corpus") {
        let entry = entry.expect("corpus entry");
        let name = entry.file_name().into_string().expect("UTF-8 name");
        if name.ends_with(".md") {
            assert!(entry.file_type().expect("file type").is_file(), "{name}");
            notes.insert(name);
        }
    }
    let mut failures = Failures::default();
    for rule in rules {
        assert!(
            !rule.is_empty()
                && rule.bytes().all(|b| b.is_ascii_lowercase()
                    || b.is_ascii_digit()
                    || matches!(b, b'.' | b'-')),
            "invalid grammar rule id {rule:?}"
        );
        let [positive, negative] = ["pos", "neg"].map(|kind| {
            let stem = format!("{rule}.{kind}");
            let id = format!("grammar-corpus/corpus-note/{stem}");
            let case = by_id
                .remove(id.as_str())
                .unwrap_or_else(|| panic!("missing {id}"));
            let name = format!("{stem}.md");
            assert!(notes.remove(&name), "missing {name}");
            let body =
                fs::read_to_string(dir.join(&name)).unwrap_or_else(|e| panic!("{name}: {e}"));
            let input = case["input"]["markdown"].as_str().expect("markdown");
            let result = bytes_equal(input, &body)
                .map_err(|e| format!("{name} differs from vector: {e}"))
                .and_then(|()| check_conversion(&body, &case["expected"]));
            failures.check(&id, result);
            body
        });
        assert_ne!(positive, negative, "{rule}: identical notes");
    }
    assert!(notes.is_empty(), "unindexed notes: {notes:?}");
    failures.finish("grammar-corpus.json");
}

fn check_conversion(markdown: &str, expected: &Json) -> Result<(), String> {
    match expected["status"].as_str() {
        Some("error") => {
            return match roundtrip_of(markdown) {
                Err(_) => Ok(()),
                Ok(_) => Err("the oracle failed closed, the Rust did not".to_owned()),
            };
        }
        Some("ok") => (),
        status => return Err(format!("invalid oracle status {status:?}")),
    }
    let got = roundtrip_of(markdown)?;
    let want = &expected["output"];
    for key in ["markdown", "canonical"] {
        let expected = match want.get(key) {
            None => markdown,
            Some(value) => value.as_str().ok_or_else(|| format!("invalid {key}"))?,
        };
        let actual = got[key]
            .as_str()
            .ok_or_else(|| format!("{key}: failed closed"))?;
        bytes_equal(expected, actual).map_err(|e| format!("{key}: {e}"))?;
    }
    for key in ["seeded", "outcome"] {
        if want[key] != got[key] {
            return Err(format!("{key}: {} vs {}", got[key], want[key]));
        }
    }
    Ok(())
}

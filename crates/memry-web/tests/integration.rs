//! Every integration test of this crate, built as one test binary, as in memry-desktop. A file
//! that needs its own process gets a `[[test]]` target in Cargo.toml instead.
//! `every_test_file_is_built` keeps a new file from being left out of both: with
//! `autotests = false` it would never compile.

#[path = "article_constants.rs"]
mod article_constants;
#[path = "article_dom.rs"]
mod article_dom;
#[path = "article_guards.rs"]
mod article_guards;
#[path = "article_map.rs"]
mod article_map;
#[path = "article_markdown.rs"]
mod article_markdown;
#[path = "article_mathml.rs"]
mod article_mathml;
#[path = "article_metadata.rs"]
mod article_metadata;
#[path = "article_mutations.rs"]
mod article_mutations;
#[path = "article_perf_parity.rs"]
mod article_perf_parity;
#[path = "article_pipeline.rs"]
mod article_pipeline;
#[path = "article_removals.rs"]
mod article_removals;
#[path = "article_standardize.rs"]
mod article_standardize;
#[path = "article_temml.rs"]
mod article_temml;
#[path = "article_vectors.rs"]
mod article_vectors;
#[path = "turndown_guards.rs"]
mod turndown_guards;

#[test]
fn every_test_file_is_built() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    let this =
        std::fs::read_to_string(root.join("tests/integration.rs")).expect("read integration.rs");
    let manifest = std::fs::read_to_string(root.join("Cargo.toml")).expect("read Cargo.toml");
    let mut missing = Vec::new();
    for entry in std::fs::read_dir(root.join("tests")).expect("list tests/") {
        let name = entry
            .expect("dir entry")
            .file_name()
            .into_string()
            .expect("utf-8 name");
        let Some(stem) = name.strip_suffix(".rs") else {
            continue;
        };
        let built = stem == "integration"
            || this.contains(&format!("#[path = \"{name}\"]"))
            || this.contains(&format!("mod {stem};"))
            || manifest.contains(&format!("path = \"tests/{name}\""));
        if !built {
            missing.push(name);
        }
    }
    assert!(
        missing.is_empty(),
        "add these to tests/integration.rs, or give them a [[test]] target in Cargo.toml: {missing:?}"
    );
}

//! The converter's time budget (issue #3522, "Performance"). Ignored by default
//! because the numbers mean something in a release build only:
//!
//! `cargo test -p memry-core --features markdown --release --test markdown_perf
//! markdown_perf_budget -- --ignored --nocapture`
//!
//! Budgets, release build on an Apple M1: `doc_to_markdown` of the 49 KB note at
//! most 60 ms p95, of a 2 KB note at most 3 ms p95, `prepare_seed` of the 49 KB
//! note at most 80 ms p95, `first_body` of a 2 KB note (what a vault's first open
//! pays per new note, #3530) at most 3 ms p95. The test prints p50 and p95 and
//! only reports a miss; `MEMRY_PERF_ENFORCE=1` turns a miss into a failure, and
//! `MEMRY_PERF_FACTOR` scales the budgets (Windows and Linux runs may take twice
//! as long).

#![cfg(feature = "markdown")]

mod support;

use std::time::{Duration, Instant};

use memry_core::domain::external_feed::{FeedInput, first_body};
use memry_core::markdown::convert::NoEmbeds;
use memry_core::markdown::convert::canonical::clear_canonical_markdown_cache;
use memry_core::markdown::convert::restore::SerializeOptions;
use memry_core::markdown::frontmatter::{YamlMap, YamlValue, safe_dump};
use support::doc_case::{FRAGMENT, build_document, converter_for, files_of};

const SECTION: &str = "## Weekly review {n}

A paragraph with **bold**, *italic*, `code`, a [link](https://example.com/{n}) and a [[Wiki Link {n}]] #tag{n}, long enough to wrap in the editor and to cost something to parse.

- first item with some words
  - nested item {n}
    - deeper item
- [ ] open task {n}
- [x] done task

1. numbered one
2. numbered two

> A quote about week {n}, kept short.

| Name | Value |
| --- | --- |
| alpha | {n} |
| beta | two |

```rust
fn week_{n}() -> u32 {
    {n}
}
```

";

fn note(bytes: usize) -> String {
    let mut out = String::new();
    let mut n = 0;
    while out.len() < bytes {
        out.push_str(&SECTION.replace("{n}", &n.to_string()));
        n += 1;
    }
    out
}

fn percentiles(mut samples: Vec<Duration>) -> (Duration, Duration) {
    samples.sort();
    (
        samples[samples.len() / 2],
        samples[samples.len() * 95 / 100],
    )
}

fn measure(iterations: usize, mut work: impl FnMut()) -> (Duration, Duration) {
    measure_with_setup(iterations, || {}, &mut work)
}

fn measure_with_setup(
    iterations: usize,
    mut setup: impl FnMut(),
    mut work: impl FnMut(),
) -> (Duration, Duration) {
    setup();
    work();
    let samples = (0..iterations)
        .map(|_| {
            setup();
            let start = Instant::now();
            work();
            start.elapsed()
        })
        .collect();
    percentiles(samples)
}

#[test]
#[ignore = "timing: run in a release build, see the module docs"]
fn markdown_perf_budget() {
    let factor: f64 = std::env::var("MEMRY_PERF_FACTOR")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(1.0);
    let big = note(49_000);
    let small = note(2_000);
    let input = serde_json::json!({});
    let converter = converter_for(&input);
    let files = files_of(&input);
    let options = SerializeOptions::default();
    let mut failures = Vec::new();
    let mut report = |what: &str, (p50, p95): (Duration, Duration), budget_ms: f64| {
        println!("{what}: p50 {p50:?}, p95 {p95:?} (budget {budget_ms} ms x {factor})");
        if p95.as_secs_f64() * 1000.0 > budget_ms * factor {
            failures.push(format!(
                "{what}: p95 {p95:?} over {budget_ms} ms x {factor}"
            ));
        }
    };

    for (label, markdown, budget) in [("49 KB", &big, 60.0), ("2 KB", &small, 3.0)] {
        let input = serde_json::json!({ "markdown": markdown });
        let document = build_document(&converter, &input, &files).expect("seed");
        // Cold (uncached): clears the canonical_markdown cache before every sample so
        // the budget holds on first-time/post-edit serializations as well as steady state.
        let cold = measure_with_setup(200, clear_canonical_markdown_cache, || {
            let body = converter
                .doc_to_markdown(&document, FRAGMENT, &options)
                .expect("serialize");
            assert_eq!(body.markdown.len(), markdown.len());
        });
        report(&format!("doc_to_markdown {label} (cold)"), cold, budget);

        let warm = measure(200, || {
            let body = converter
                .doc_to_markdown(&document, FRAGMENT, &options)
                .expect("serialize");
            assert_eq!(body.markdown.len(), markdown.len());
        });
        report(&format!("doc_to_markdown {label} (warm)"), warm, budget);
    }
    let times = measure(200, || {
        let prepared = converter
            .prepare_seed(&big, None, None, &NoEmbeds)
            .expect("prepare");
        assert!(!prepared.blocks.is_empty());
    });
    report("prepare_seed 49 KB", times, 80.0);
    let times = measure(200, || {
        let input = FeedInput {
            note_id: "0123456789abcdef0123456789abcdef",
            markdown: &small,
            note_path: Some("Folder/Note.md"),
            writing: None,
            frontmatter: None,
            embeds: Some(&NoEmbeds),
        };
        let body = std::hint::black_box(first_body(&converter, input, "device-a").expect("a body"));
        assert!(body.update_bytes() > 0);
    });
    report("first_body 2 KB", times, 3.0);
    if std::env::var("MEMRY_PERF_ENFORCE").is_ok_and(|v| v == "1") {
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    } else if !failures.is_empty() {
        println!("over budget (not enforced):\n{}", failures.join("\n"));
    }
}

/// Shapes that once cost more than their size (quadratic scans in `yrs`,
/// arena DOM siblings, unclosed emphasis, link references, `yaml_dump`, and
/// deep/large block structures). Report only, tracked in #3600.
#[test]
#[ignore = "timing: run in a release build, see the module docs"]
fn markdown_perf_pathological_shapes() {
    let converter = converter_for(&serde_json::json!({}));
    let references: String = (0..5000)
        .map(|i| format!("[l{i}][r{i}] x\n\n"))
        .chain((0..5000).map(|i| format!("[r{i}]: https://example.com/{i}\n")))
        .collect();
    let definitions: String = (0..4000)
        .map(|i| format!("see [l{i}][r{i}]\n\n"))
        .chain((0..4000).map(|i| format!("[r{i}]: https://example.com/{i}\n")))
        .collect();
    let deep_quotes = format!("{}x", "> ".repeat(20_000));
    let mut nested_list_1mb = String::with_capacity(1_050_000);
    let mut item_index = 0usize;
    while nested_list_1mb.len() < 1_000_000 {
        let depth = item_index % 16;
        for _ in 0..depth {
            nested_list_1mb.push_str("  ");
        }
        nested_list_1mb.push_str(&format!("- nested item {item_index} with text\n"));
        item_index += 1;
    }

    for (label, markdown, expect_seeded) in [
        (
            "4000 link-reference usages and definitions",
            definitions,
            true,
        ),
        (
            "4000 unclosed nested emphasis (`**a *b `)",
            "**a *b ".repeat(4000),
            true,
        ),
        (
            "5000 bold spans in one paragraph",
            "**a** ".repeat(5000),
            true,
        ),
        ("5000 link references", references, true),
        ("5000 list items", "- a\n".repeat(5000), true),
        ("20000 deep quotes (`> ` x20000)", deep_quotes, false),
        ("1 MB nested list", nested_list_1mb, true),
    ] {
        let document = support::doc_case::open_document();
        let started = Instant::now();
        let seeded = converter.seed_body(&document, &markdown, None, None, &NoEmbeds);
        println!(
            "{label}: {} bytes, seeded={seeded}, {:?}",
            markdown.len(),
            started.elapsed()
        );
        assert_eq!(seeded, expect_seeded, "{label} unexpected seed outcome");
    }

    let mut wide = YamlMap::new();
    let shared = YamlValue::seq(vec![YamlValue::String("x".into())]);
    for i in 0..5_000 {
        let value = if i % 5 == 0 {
            shared.clone()
        } else {
            YamlValue::seq(vec![YamlValue::Number(i as f64)])
        };
        wide.insert(format!("k{i}"), value);
    }
    let root = YamlValue::map(wide);
    let started = Instant::now();
    let dumped = safe_dump(&root).expect("wide yaml_dump");
    println!(
        "wide yaml_dump (5000 collections + aliases): {} bytes, {:?}",
        dumped.len(),
        started.elapsed()
    );
}

//! The `markdown-seed` conformance class (spec 005-journal JP022a).
//!
//! Each case is template markdown and the canonical `prosemirror` fragment
//! desktop's `markdownToYFragment` builds from it (proven by
//! `apps/desktop/src/main/sync/markdown-seed-vectors.test.ts`). The core's
//! seed must build the same document. Block ids are random on both sides, so
//! both renderings drop the `id` of every `blockContainer`.

#[allow(unused_imports)]
use crate::support;

use std::sync::Arc;

use memry_core::crdt::blocks::extract_blocks;
use memry_core::crdt::canonical::canonical_fragment;
use memry_core::crdt::markdown_seed::{SeedInline, plan, seed_document};
use memry_core::crdt::registry::{Document, UpdateSink};
use memry_core::crdt::{DocumentRegistry, extract_text};
use support::{str_field, vector_file};

fn fresh(label: &str) -> Arc<Document> {
    let sink: UpdateSink = Arc::new(|_, _| {});
    DocumentRegistry::new("device-seed", sink)
        .get_or_open("j2099-06-15")
        .unwrap_or_else(|error| panic!("{label}: open: {error}"))
}

/// `withoutBlockIds` of the generator: ` id="…"` off each container line.
fn without_block_ids(canonical: &str) -> String {
    canonical
        .lines()
        .map(|line| {
            let Some(at) = line.find(" id=\"") else {
                return line.to_owned();
            };
            if !line[..at].ends_with("element blockContainer") {
                return line.to_owned();
            }
            let rest = &line[at + 5..];
            let close = rest.find('"').expect("a closing quote");
            format!("{}{}", &line[..at], &rest[close + 1..])
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Cases desktop builds and the core keeps as literal text, because claiming
/// them needs desktop's serialization of a block the core does not write: a
/// table, a code block or an image under a quote, a comment node, a quoted list, the
/// `<details>` markup a quote, a callout or a heading now keeps as text, a
/// callout, quote or math block indented under a list item, a quote body the
/// writer's underscore spelling stops settling (desktop reads a flat quote,
/// which the core does not build). A
/// fallback is lossless (every line stays text), so each must fall back, and
/// the run it keeps literal is checked below.
const KEPT_LITERAL: [&str; 14] = [
    "comment: %% in a callout body and a quote",
    "callout: a body holding a table",
    "quote: a run opening on a table",
    "quote: a line, a blank and a table",
    "lazy quote line: an image on the line after a quote",
    "quote: a quoted fence then a lazy line",
    "list item child: a callout",
    "list item child: a math block",
    "list item child: a structured quote",
    "list item child: a numbered item's callout",
    "writer: a code span with an underscore before touching runs",
    // Desktop pops the colour marker above a toggle whether or not its JSON
    // reads, and spreads any value into the props; the core builds only
    // string `textColor` and `backgroundColor` values.
    "toggle colour: a colour marker that is not JSON above a toggle",
    "toggle colour: a colour marker with a non-string value above a toggle",
    // An unclosed fence makes the toggle's lines code, and the raw `<details>`
    // tag in it is HTML the core does not decide.
    "fence marker: a marker line inside a fence that never closes, then a toggle",
];

#[test]
fn every_case_seeds_the_document_desktop_builds() {
    let file = vector_file("markdown-seed");
    let cases = file["cases"].as_array().expect("cases");
    assert!(cases.len() >= 20, "the class lost cases");
    for case in cases {
        let name = str_field(case, "name");
        let markdown = str_field(case, "markdown");
        let document = fresh(name);
        let seeded = seed_document(&document, markdown)
            .unwrap_or_else(|error| panic!("{name}: seed: {error}"));
        if KEPT_LITERAL.contains(&name) {
            assert!(
                !seeded.fallbacks.is_empty(),
                "{name}: the core now builds it, so it is not kept literal"
            );
            let kept: Vec<&str> = seeded
                .fallbacks
                .iter()
                .flat_map(|fallback| fallback.lines.iter().map(String::as_str))
                .collect();
            assert!(
                kept.iter().all(|line| markdown.contains(line)),
                "{name}: a fallback holds a line the source does not: {kept:?}"
            );
            continue;
        }
        assert!(
            seeded.fallbacks.is_empty(),
            "{name}: a vector case fell back: {:?}",
            seeded.fallbacks
        );
        let canonical = canonical_fragment(&document).expect("canonical");
        assert_eq!(
            without_block_ids(&canonical),
            case["expectedWikiCanonical"]
                .as_str()
                .unwrap_or_else(|| str_field(case, "expectedCanonical")),
            "{name}"
        );
    }
}

/// Desktop keeps `<details>` markup behind quote markers or a heading's `#`s
/// as text (`escapePrefixedDetailsMarkup`), and raw HTML the editor has no
/// node for is text anywhere. The core builds the quote, callout or heading
/// with the tag as its text; a nested quote or a tab after the marker is a
/// claim it does not prove, so those keep their lines as literal text.
#[test]
fn details_markup_behind_quote_markers_or_hashes_is_text() {
    use memry_core::crdt::markdown_seed::SeedKind;
    for (markdown, text) in [
        ("> <details>", "<details>"),
        ("# <summary>O</summary>", "<summary>O</summary>"),
        ("### </details>", "</details>"),
        ("> [!tip]\n> <details>", "<details>"),
    ] {
        let planned = plan(markdown);
        assert!(planned.fallbacks.is_empty(), "{markdown}");
        let [block] = planned.blocks.as_slice() else {
            panic!("{markdown}: one block");
        };
        assert_ne!(block.kind, SeedKind::Paragraph, "{markdown}");
        assert!(
            matches!(block.content.as_slice(), [SeedInline::Text { text: built, .. }] if built == text),
            "{markdown}"
        );
    }
    for markdown in [">> <details open>", ">\t<summary>O</summary>"] {
        let planned = plan(markdown);
        assert!(!planned.fallbacks.is_empty(), "{markdown}");
        assert!(
            planned
                .blocks
                .iter()
                .all(|block| block.kind == SeedKind::Paragraph),
            "{markdown}"
        );
    }
}

/// A block nesting marker changes the level of the text after it
/// (`parseMarkdownWithNestingMarkers`), and desktop lifts a callout, quote or
/// math run indented under a top-level item into the marker form
/// (`liftItemChildRuns`). The core builds neither, so a source holding one
/// keeps every line as literal text.
#[test]
fn nesting_markers_and_lifted_item_runs_keep_the_whole_source_literal() {
    use memry_core::crdt::markdown_seed::SeedKind;
    for markdown in [
        "- a\n\n<!-- memry:block-nesting-level=1 -->\n\n$$\nx\n$$\n\npara\n\n<!-- memry:block-nesting-level=0 -->",
        "# t\n\n<!--  memry:block-nesting-level=2  -->\n\ntext",
        "- a\n\n  > [!info]\n  > c",
        "- a\n\n  $$\n  x\n  $$",
        "1. a\n\n   > x\n   >\n   > y\n\nafter",
        "-\n\n  > q",
    ] {
        let planned = plan(markdown);
        assert_eq!(planned.fallbacks.len(), 1, "{markdown}");
        assert!(
            planned
                .blocks
                .iter()
                .all(|block| block.kind == SeedKind::Paragraph),
            "{markdown}"
        );
    }
    // Not a lift: no blank line above, an item nested deeper, a fence, a quote
    // at the left edge, indented less than the item's text.
    for markdown in [
        "- a\n  > x",
        "- a\n  - b\n\n    > x",
        "```\n- a\n\n  > x\n```",
        "1. a\n\n> q",
        "- a\n\n > q",
        "text\n\n  > q",
        "* a\n\n    more\n\n   > q",
    ] {
        let planned = plan(markdown);
        assert!(
            !planned
                .fallbacks
                .iter()
                .any(|f| f.reason == "list item holding a callout, quote or math block"),
            "{markdown}: {:?}",
            planned.fallbacks
        );
    }
}

#[test]
fn a_seeded_document_reads_through_the_block_and_text_walks() {
    let markdown =
        "## Morning\n- [ ] Stretch\n- [x] Read **one chapter**\n\n> Quote\n\n```ts\nx\n```";
    let document = fresh("walks");
    seed_document(&document, markdown).expect("seed");

    let blocks = extract_blocks(&document).expect("blocks");
    let kinds: Vec<&str> = blocks.iter().map(|block| block.kind.as_str()).collect();
    assert_eq!(
        kinds,
        [
            "heading",
            "checkListItem",
            "checkListItem",
            "quote",
            "codeBlock"
        ]
    );
    assert!(
        blocks
            .iter()
            .all(|block| block.id.as_deref().is_some_and(|id| id.len() == 36))
    );
    let bold = &blocks[2].inline[1];
    assert_eq!(bold.text, "one chapter");
    assert!(bold.marks.iter().any(|mark| mark == "bold"));

    let text = extract_text(&document).expect("text");
    for expected in ["Morning", "Stretch", "one chapter", "Quote", "x"] {
        assert!(text.contains(expected), "{expected} missing from {text:?}");
    }
}

#[test]
fn wiki_promotion_preserves_card_settings_and_template_text() {
    let document = fresh("wiki template");
    let markdown = concat!(
        "<!-- link-card:{\"size\":\"medium\",\"cover\":true,\"preview\":true} -->\n",
        "[[Target|Alias]]\n\n",
        "{{date}} **[[Roadmap]]** and [[ Next | go ]] #journal\n\n",
        "```\n[[literal]]\n```"
    );
    let seeded = seed_document(&document, markdown).expect("seed");
    assert!(seeded.fallbacks.is_empty(), "{:?}", seeded.fallbacks);
    let canonical = canonical_fragment(&document).expect("canonical");
    let links: Vec<_> = canonical
        .lines()
        .filter(|line| line.contains(" element wikiLink "))
        .collect();
    assert_eq!(links.len(), 3, "{canonical}");
    for prop in [
        "target=\"Target\"",
        "alias=\"Alias\"",
        "size=\"medium\"",
        "cover=true",
        "preview=true",
    ] {
        assert!(links[0].contains(prop), "{canonical}");
    }
    assert!(links[1].contains("target=\"Roadmap\"") && links[1].contains("bold=true"));
    assert!(links[2].contains("target=\"Next\"") && links[2].contains("alias=\"go\""));
    assert!(canonical.contains("{{date}}") && canonical.contains("#journal"));
    assert!(canonical.contains("[[literal]]"));
}

#[test]
fn a_literal_fallback_does_not_normalize_wiki_link_bytes() {
    let source = "<b>keep [[ Target | Alias ]]</b>";
    let document = fresh("literal wiki fallback");
    let seeded = seed_document(&document, &format!("{source}\n\n[[Supported]]")).expect("seed");
    assert_eq!(seeded.fallbacks[0].lines, [source]);
    let canonical = canonical_fragment(&document).expect("canonical");
    assert!(canonical.contains(source), "{canonical}");
    assert!(canonical.contains("target=\"Supported\""), "{canonical}");
}

#[test]
fn a_body_with_content_is_never_seeded_again() {
    let document = fresh("twice");
    seed_document(&document, "first").expect("seed");
    let before = document.encode_state().expect("existing body");
    assert!(seed_document(&document, "second [[New]]").is_err());
    assert_eq!(document.encode_state().expect("unchanged body"), before);
    let text = extract_text(&document).expect("text");
    assert!(text.contains("first") && !text.contains("second"));
}

#[test]
fn unsupported_block_marker_inputs_keep_their_text() {
    for (marker, content) in [
        (
            r#"<!-- colors:{"textColor":5} -->"#,
            "<details data-memry-toggle>\n<summary>More</summary>\nbody\n</details>",
        ),
        ("<!-- align:center -->", "<b>keep me</b>"),
        (r#"<!-- link-card:{"cover":tru} -->"#, "[[Target]]"),
        (
            r#"<!-- link-card:{"cover":true,"x":"\ud800"} -->"#,
            "[[Target]]",
        ),
        ("<!-- link-card:{", "[[Target]]"),
        ("<!-- link-card:{\"cover\":true}", "-->\n[[Target]]"),
        ("%%", "<!-- link-card:{\"cover\":true} -->\n[[Target]]\n%%"),
        (
            "<!-- link-card:{\"size\":\"small\"} -->",
            "<!-- note -->\n[[Target]]",
        ),
        (
            r#"<!-- table-layout:{"columnWidths":[120]} -->"#,
            "<b>keep me</b>",
        ),
        (
            r#"<!-- table-layout:{"columnWidths":[120,0]} -->"#,
            "| H |\n| --- |\n| body |",
        ),
        (
            r#"<!-- table-colors:{"0:0":{"colspan":2,"textColor":"red"}} -->"#,
            "| H |\n| --- |\n| body |",
        ),
    ] {
        let document = fresh("unsupported marker");
        seed_document(&document, &format!("{marker}\n{content}")).expect("seed");
        let blocks = extract_blocks(&document).expect("blocks");
        assert!(
            blocks.iter().all(|block| block.kind == "paragraph"),
            "{blocks:?}"
        );
        for line in std::iter::once(marker).chain(content.lines()) {
            assert!(
                blocks
                    .iter()
                    .any(|block| block.inline.iter().any(|run| run.text == line)),
                "lost {line:?}: {blocks:?}"
            );
        }
    }
}

#[test]
fn a_later_literal_block_does_not_take_the_table_width() {
    let marker = r#"<!-- table-layout:{"columnWidths":[120]} -->"#;
    let document = fresh("table before a literal block");
    let seeded = seed_document(
        &document,
        &format!("{marker}\n| Heading |\n| --- |\n| body |\n\n<b>later</b>"),
    )
    .expect("seed");
    assert_eq!(seeded.fallbacks.len(), 1);
    assert_eq!(seeded.fallbacks[0].lines, ["<b>later</b>"]);
    let canonical = canonical_fragment(&document).expect("canonical");
    assert_eq!(
        canonical.matches("colwidth=[120]").count(),
        2,
        "{canonical}"
    );
    assert!(!canonical.contains(marker), "{canonical}");
}

/// The fallback for constructs outside the supported set: the block's source
/// lines stay as literal paragraphs, and the plan says which and why.
#[test]
fn unsupported_constructs_keep_their_text_as_literal_paragraphs() {
    let seeded = plan(
        "## Log\n<b>Ctrl</b> raw\n\n- [ ] Call {task:abc}\n\n- item ![photo](a.png)\n\nsee ((mention:n1|Note))",
    );
    let reasons: Vec<&str> = seeded.fallbacks.iter().map(|f| f.reason).collect();
    assert_eq!(reasons, ["HTML", "task block", "image in a list or quote"]);
    assert_eq!(seeded.fallbacks[0].lines, ["<b>Ctrl</b> raw"]);

    let document = fresh("fallback");
    seed_document(&document, "<div>html</div>\n\nafter").expect("seed");
    let blocks = extract_blocks(&document).expect("blocks");
    let texts: Vec<&str> = blocks
        .iter()
        .map(|block| block.inline[0].text.as_str())
        .collect();
    assert_eq!(texts, ["<div>html</div>", "after"]);
}

/// A colour marker holding another key or a value that is not a string is no
/// marker the seed builds, and a marker above a block kept as literal text
/// stays a literal line above it: neither loses the marker's bytes.
#[test]
fn a_marker_the_seed_cannot_set_stays_a_literal_line() {
    for (markdown, kept) in [
        (
            "<!-- colors:{\"textColor\":\"red\",\"x\":\"y\"} -->\n# H",
            vec!["<!-- colors:{\"textColor\":\"red\",\"x\":\"y\"} -->", "# H"],
        ),
        (
            "<!-- colors:{\"textColor\":1} -->\n# H",
            vec!["<!-- colors:{\"textColor\":1} -->", "# H"],
        ),
        (
            "<!-- align:center -->\n<b>Ctrl</b> raw",
            vec!["<!-- align:center -->", "<b>Ctrl</b> raw"],
        ),
    ] {
        let planned = plan(markdown);
        assert!(!planned.fallbacks.is_empty(), "{markdown}");
        let texts: Vec<&str> = planned
            .blocks
            .iter()
            .map(|block| match block.content.as_slice() {
                [SeedInline::Text { text, .. }] => text.as_str(),
                other => panic!("{markdown}: not one literal run: {other:?}"),
            })
            .collect();
        assert_eq!(texts, kept, "{markdown}");
    }
}

/// An older build writes a colour or underline run that ends in a backslash with
/// the backslash before the closing tag (`<span style="color:red">C:\</span>`),
/// and reads the tag as the run's close. Desktop reads those bytes that way on a
/// device with no record of the note (`blocknote-converter.old-run-bytes.test.ts`),
/// and the core builds neither the run nor its marks, so the line stays literal
/// for desktop's read.
#[test]
fn a_run_an_older_build_closed_after_a_backslash_is_left_to_desktop() {
    for markdown in [
        r#"<span style="color:red">C:\</span> tail"#,
        r#"<span style="text-decoration:underline">C:\\\</span> tail"#,
        r#"<span style="color:red"><span style="text-decoration:underline">C:\</span></span> tail"#,
        r"<u>C:\</u> tail",
        r"<b>C:\</b> tail",
        r#"<a href="x">C:\</a> tail"#,
    ] {
        let planned = plan(markdown);
        assert_eq!(planned.fallbacks.len(), 1, "{markdown}");
        assert_eq!(planned.fallbacks[0].lines, [markdown], "{markdown}");
    }
}

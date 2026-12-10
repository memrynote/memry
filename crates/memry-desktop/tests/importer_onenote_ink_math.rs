//! `import::onenote::{inkml, mathml}` against
//! `packages/contracts/test-vectors/importers/onenote-ink-math.json`, which the TypeScript mappers
//! recorded (`apps/desktop/src/main/import/__vectors__/onenote-ink-math-vectors.test.ts`), and
//! their guards: nesting past fast-xml-parser's cap fails the ink or formula instead of the
//! stack, the ink's SVG stays within a multiple of the InkML, and a formula tag with many
//! attributes validates in linear time.

use memry_desktop::import::onenote::inkml::{MAX_OUTPUT_RATIO, OUTPUT_SLACK, inkml_to_svg};
use memry_desktop::import::onenote::mathml::{attribute_probes, mathml_to_latex};
use memry_test_kit::{assert_steps_at_most, on_small_stack};
use std::fs;

use serde_json::{Value, json};

const VECTORS: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../packages/contracts/test-vectors/importers/onenote-ink-math.json"
);

fn vectors() -> Value {
    serde_json::from_str(&fs::read_to_string(VECTORS).unwrap()).unwrap()
}

/// Runs `f` over each case's `input` of `class` and lists the cases whose output differs.
fn check(class: &str, f: impl Fn(&Value) -> Value) {
    let vectors = vectors();
    let cases = vectors[class].as_array().unwrap();
    assert!(!cases.is_empty(), "{class} has cases");
    let failures: Vec<String> = cases
        .iter()
        .filter_map(|case| {
            let got = f(&case["input"]);
            (got != case["output"]).then(|| {
                format!(
                    "{class} {}\n  want {}\n  got  {got}",
                    case["input"], case["output"]
                )
            })
        })
        .collect();
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

fn text(v: &Value) -> &str {
    v.as_str().unwrap()
}

#[test]
fn mathml_matches_the_typescript() {
    check("mathml", |v| json!(mathml_to_latex(text(v))));
}

#[test]
fn inkml_matches_the_typescript() {
    check("inkml", |v| json!(inkml_to_svg(text(v))));
}

fn nested(open: &str, close: &str, depth: usize, inner: &str) -> String {
    format!("{}{inner}{}", open.repeat(depth), close.repeat(depth))
}

#[test]
fn ink_and_formulas_nested_past_the_cap_fail_on_a_small_stack() {
    on_small_stack(|| {
        let ink = |depth| {
            format!(
                "<ink>{}</ink>",
                nested("<g>", "</g>", depth, "<trace>1 1, 2 2</trace>")
            )
        };
        // `<ink>` plus 99 groups puts the trace at the 101st open element, the last allowed.
        assert!(inkml_to_svg(&ink(99)).is_some());
        assert_eq!(inkml_to_svg(&ink(100)), None);
        assert_eq!(inkml_to_svg(&ink(100_000)), None);
        assert_eq!(inkml_to_svg(&"<g>".repeat(100_000)), None);

        let math = |depth| {
            format!(
                "<math>{}</math>",
                nested("<mrow>", "</mrow>", depth, "<mi>x</mi>")
            )
        };
        assert_eq!(mathml_to_latex(&math(99)).as_deref(), Some("x"));
        assert_eq!(mathml_to_latex(&math(100)), None);
        assert_eq!(mathml_to_latex(&math(100_000)), None);
    });
}

#[test]
fn ink_svg_stays_within_its_output_bound() {
    let bound = |input: usize| input * MAX_OUTPUT_RATIO + OUTPUT_SLACK;
    // One long brush colour shared by many one-point traces: each circle repeats it, 10 MB of
    // SVG from 40 KB of InkML.
    let color = "a".repeat(10_000);
    let ink = format!(
        "<ink><definitions><brush xml:id=\"b\"><brushProperty name=\"color\" value=\"{color}\"/></brush></definitions>{}</ink>",
        "<trace brushRef=\"#b\">1 1</trace>".repeat(1000)
    );
    assert_eq!(inkml_to_svg(&ink), None);

    // Real ink: long strokes of fractional points convert.
    let points: Vec<String> = (0..20_000)
        .map(|i| format!("{}.{} {}", i, i % 7, i * 3))
        .collect();
    let ink = format!(
        "<ink><trace>{}</trace><trace>5 5</trace></ink>",
        points.join(", ")
    );
    let svg = inkml_to_svg(&ink).expect("real ink converts");
    assert!(
        svg.len() <= bound(ink.len()),
        "{} from {}",
        svg.len(),
        ink.len()
    );
}

#[test]
fn a_formula_tag_with_many_attributes_validates_in_linear_comparisons() {
    let attributes: String = (0..20_000).map(|i| format!(" a{i}=\"\"")).collect();
    let math = format!("<math><mi{attributes}>x</mi></math>");
    assert_steps_at_most(
        "attribute name comparisons",
        attribute_probes,
        40_000,
        || {
            assert_eq!(mathml_to_latex(&math).as_deref(), Some("x"));
        },
    );
    let duplicate = format!("<math><mi{attributes} a7=\"\">x</mi></math>");
    assert_eq!(mathml_to_latex(&duplicate), None);
}

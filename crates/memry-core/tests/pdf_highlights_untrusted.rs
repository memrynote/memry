//! Untrusted-input guards for PDF highlight anchor matcher and vault sidecar
//! parser using `memry-test-kit` (#1726, #8040).

use memry_core::domain::pdf_highlights::{
    HighlightKind, NormalizedRect, PdfAnchorQuery, PdfPageTextInput,
    anchor::{anchor_steps, match_anchor, normalize_anchor_text},
    sidecar::{MAX_SIDECAR_BYTES, MAX_SIDECAR_DEPTH, parse_sidecar_json, sidecar_steps},
};
use memry_test_kit::{
    assert_output_bounded, assert_steps_at_most, on_small_stack, proptest_config,
};
use proptest::prelude::*;

#[test]
fn sidecar_parser_fails_closed_on_deeply_nested_json_on_2mib_stack() {
    on_small_stack(|| {
        let depth = MAX_SIDECAR_DEPTH + 20_000;
        let mut payload = Vec::with_capacity(depth * 2);
        payload.extend(std::iter::repeat_n(b'[', depth));
        payload.extend(std::iter::repeat_n(b']', depth));
        let err = parse_sidecar_json(&payload).expect_err("deeply nested JSON must fail closed");
        assert!(
            err.to_string().contains("max depth"),
            "unexpected error: {err}"
        );
    });
}

#[test]
fn sidecar_parser_rejects_oversized_payload_before_parsing() {
    let payload = vec![b' '; MAX_SIDECAR_BYTES + 1];
    assert_steps_at_most(
        "oversized sidecar rejected in O(1)",
        sidecar_steps,
        4,
        || {
            let err = parse_sidecar_json(&payload).expect_err("oversized sidecar must fail");
            assert!(err.to_string().contains("byte cap"), "{err}");
        },
    );
}

#[test]
fn sidecar_parser_steps_stay_linear_on_valid_sidecar() {
    let highlights: Vec<String> = (0..500)
        .map(|i| {
            format!(
                r#"{{"id":"hl-{i}","kind":"text","color":"yellow","page":1,"quote":"q","rects":[{{"x":0.1,"y":0.2,"width":0.3,"height":0.04}}],"anchorState":"anchored","createdAt":1,"modifiedAt":1}}"#
            )
        })
        .collect();
    let json = format!(
        r#"{{"version":1,"sourceKind":"file_note","sourceId":"note-1","sourceFilename":"a.pdf","highlights":[{}]}}"#,
        highlights.join(",")
    );
    let bytes = json.as_bytes();
    assert_steps_at_most(
        "sidecar parse linear in byte size",
        sidecar_steps,
        bytes.len() * 2 + 2_000,
        || {
            let parsed = parse_sidecar_json(bytes).expect("valid sidecar");
            assert_eq!(parsed.highlights.len(), 500);
        },
    );
}

#[test]
fn anchor_matcher_stays_linear_on_repetitive_adversarial_text() {
    let n = 40_000usize;
    let haystack = "a".repeat(n);
    let needle = format!("{}b", "a".repeat(500));
    let query = PdfAnchorQuery {
        kind: HighlightKind::Text,
        target_page: 1,
        quote: Some(needle.clone()),
        prefix: None,
        suffix: None,
        rects: Vec::new(),
    };
    let pages = vec![PdfPageTextInput {
        page: 1,
        text: haystack,
        spans: Vec::new(),
    }];

    // KMP guarantees O(n + m); quadratic naive search would take ~20,000,000 steps.
    assert_steps_at_most(
        "KMP anchor match linear on adversarial input",
        anchor_steps,
        8 * (n + needle.len()) + 1_000,
        || {
            let result = match_anchor(&query, &pages);
            assert!(result.candidates.is_empty());
        },
    );
}

#[test]
fn fuzzy_anchor_matcher_stays_linear_on_multi_token_adversarial_inputs() {
    // 1) Repeated common token with long non-matching multi-token needle:
    // old O(n * m) scan ran ~20,000 * 5,000 = 100,000,000 steps.
    let hay_tokens = 20_000usize;
    let needle_x = 5_000usize;
    let haystack = "a ".repeat(hay_tokens);
    let needle = format!("a {}", "x ".repeat(needle_x));
    let query = PdfAnchorQuery {
        kind: HighlightKind::Text,
        target_page: 1,
        quote: Some(needle.clone()),
        prefix: None,
        suffix: None,
        rects: Vec::new(),
    };
    let pages = vec![PdfPageTextInput {
        page: 1,
        text: haystack.clone(),
        spans: Vec::new(),
    }];
    assert_steps_at_most(
        "fuzzy anchor match linear on repeated common token",
        anchor_steps,
        16 * (haystack.len() + needle.len()) + 2_000,
        || {
            let result = match_anchor(&query, &pages);
            assert!(result.candidates.is_empty());
        },
    );

    // 2) Scrambled bag-of-words with 100% multiset overlap at every window but
    // failing ordered match: verify_budget still keeps total work O(n + m).
    let scrambled_hay = "b a ".repeat(5_000);
    let scrambled_needle = format!("{}{}", "a ".repeat(400), "b ".repeat(400));
    let scrambled_query = PdfAnchorQuery {
        kind: HighlightKind::Text,
        target_page: 1,
        quote: Some(scrambled_needle.clone()),
        prefix: None,
        suffix: None,
        rects: Vec::new(),
    };
    let scrambled_pages = vec![PdfPageTextInput {
        page: 1,
        text: scrambled_hay.clone(),
        spans: Vec::new(),
    }];
    assert_steps_at_most(
        "fuzzy anchor match linear on scrambled high-overlap tokens",
        anchor_steps,
        24 * (scrambled_hay.len() + scrambled_needle.len()) + 2_000,
        || {
            let _ = match_anchor(&scrambled_query, &scrambled_pages);
        },
    );
}

#[test]
fn anchor_normalization_output_is_bounded() {
    let input = "\u{FB03}\u{FB04}\u{00AD}mead-\n  ow ".repeat(1_000);
    let norm = normalize_anchor_text(&input);
    assert_output_bounded("normalized anchor text", input.len(), norm.text.len());
}

proptest! {
    #![proptest_config(proptest_config(256))]

    #[test]
    fn anchor_normalizer_never_panics_and_keeps_output_bounded(input in ".{0,512}") {
        let norm = normalize_anchor_text(&input);
        prop_assert!(norm.text.len() <= memry_test_kit::output_bound(input.len()));
        prop_assert_eq!(norm.text.chars().count(), norm.start_map.len());
        prop_assert_eq!(norm.start_map.len(), norm.end_map.len());
    }

    #[test]
    fn sidecar_parser_never_panics_on_arbitrary_bytes(raw in prop::collection::vec(any::<u8>(), 0..512)) {
        let _ = parse_sidecar_json(&raw);
    }

    #[test]
    fn anchor_matcher_never_panics_on_arbitrary_pages(
        quote in ".{0,64}",
        page_text in ".{0,256}",
    ) {
        let query = PdfAnchorQuery {
            kind: HighlightKind::Text,
            target_page: 1,
            quote: Some(quote),
            prefix: None,
            suffix: None,
            rects: vec![NormalizedRect { x: 0.1, y: 0.2, width: 0.3, height: 0.05 }],
        };
        let pages = vec![PdfPageTextInput {
            page: 1,
            text: page_text,
            spans: Vec::new(),
        }];
        let result = match_anchor(&query, &pages);
        prop_assert!(result.candidates.len() <= 64);
    }
}

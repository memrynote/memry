//! Conformance vector verifier for `pdf-highlight-anchors.json` (#1726, #8040).
//!
//! Holds Rust's cross-engine text normalizer, PDF geometry normalizer, and
//! anchor matcher byte-for-byte equal to the TypeScript oracle generated from
//! `packages/contracts/src/pdf-highlight-anchor.ts`.

#[allow(unused_imports)]
use crate::support;

use memry_core::domain::pdf_highlights::{
    AnchorState, HighlightKind, NormalizedRect, PdfAnchorCandidate, PdfAnchorMatchResult,
    PdfAnchorQuery, PdfPageTextInput, PdfPageTextSpan, PdfPointRect, match_anchor,
    normalize_anchor_text, normalize_pdf_rect,
};
use serde_json::Value;
use support::*;

fn parse_rect(v: &Value) -> NormalizedRect {
    NormalizedRect {
        x: v["x"].as_f64().unwrap(),
        y: v["y"].as_f64().unwrap(),
        width: v["width"].as_f64().unwrap(),
        height: v["height"].as_f64().unwrap(),
    }
}

fn parse_point_rect(v: &Value) -> PdfPointRect {
    PdfPointRect {
        x0: v["x0"].as_f64().unwrap(),
        y0: v["y0"].as_f64().unwrap(),
        x1: v["x1"].as_f64().unwrap(),
        y1: v["y1"].as_f64().unwrap(),
    }
}

fn parse_candidate(v: &Value) -> PdfAnchorCandidate {
    PdfAnchorCandidate {
        page: v["page"].as_u64().unwrap() as u32,
        char_start: v["charStart"].as_u64().unwrap() as u32,
        char_end: v["charEnd"].as_u64().unwrap() as u32,
        score: v["score"].as_i64().unwrap() as i32,
        excerpt: v["excerpt"].as_str().unwrap().to_owned(),
        rects: v["rects"]
            .as_array()
            .unwrap()
            .iter()
            .map(parse_rect)
            .collect(),
    }
}

#[test]
fn pdf_highlight_anchor_vectors() {
    let file = vector_file("pdf-highlight-anchors");
    let mut checked = 0usize;

    for case in file["normalization"].as_array().unwrap() {
        let name = str_field(case, "name");
        let input = str_field(case, "input");
        let expected = &case["expected"];
        let actual = normalize_anchor_text(input);
        assert_eq!(
            actual.text,
            str_field(expected, "text"),
            "normalize: {name}"
        );
        let exp_start: Vec<usize> = expected["startMap"]
            .as_array()
            .unwrap()
            .iter()
            .map(|n| n.as_u64().unwrap() as usize)
            .collect();
        let exp_end: Vec<usize> = expected["endMap"]
            .as_array()
            .unwrap()
            .iter()
            .map(|n| n.as_u64().unwrap() as usize)
            .collect();
        assert_eq!(actual.start_map, exp_start, "startMap: {name}");
        assert_eq!(actual.end_map, exp_end, "endMap: {name}");
        checked += 1;
    }

    for case in file["geometry"].as_array().unwrap() {
        let name = str_field(case, "name");
        let rect = parse_point_rect(&case["rect"]);
        let crop_box = parse_point_rect(&case["cropBox"]);
        let rotation = case["rotationDeg"].as_i64().unwrap() as i32;
        let expected = parse_rect(&case["expected"]);
        let actual = normalize_pdf_rect(rect, crop_box, rotation);
        assert_eq!(actual, expected, "geometry: {name}");
        checked += 1;
    }

    for case in file["matching"].as_array().unwrap() {
        let name = str_field(case, "name");
        let q = &case["query"];
        let query = PdfAnchorQuery {
            kind: HighlightKind::parse(str_field(q, "kind")).unwrap(),
            target_page: q["targetPage"].as_u64().unwrap() as u32,
            quote: q["quote"].as_str().map(str::to_owned),
            prefix: q["prefix"].as_str().map(str::to_owned),
            suffix: q["suffix"].as_str().map(str::to_owned),
            rects: q["rects"]
                .as_array()
                .unwrap()
                .iter()
                .map(parse_rect)
                .collect(),
        };
        let pages: Vec<PdfPageTextInput> = case["pages"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| PdfPageTextInput {
                page: p["page"].as_u64().unwrap() as u32,
                text: str_field(p, "text").to_owned(),
                spans: p
                    .get("spans")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .map(|s| PdfPageTextSpan {
                                char_start: s["charStart"].as_u64().unwrap() as u32,
                                char_end: s["charEnd"].as_u64().unwrap() as u32,
                                rect: parse_rect(&s["rect"]),
                            })
                            .collect()
                    })
                    .unwrap_or_default(),
            })
            .collect();

        let exp = &case["expected"];
        let expected = PdfAnchorMatchResult {
            state: AnchorState::parse(str_field(exp, "state")).unwrap(),
            matched_page: exp["matchedPage"].as_u64().map(|p| p as u32),
            best: exp
                .get("best")
                .filter(|v| !v.is_null())
                .map(parse_candidate),
            candidates: exp["candidates"]
                .as_array()
                .unwrap()
                .iter()
                .map(parse_candidate)
                .collect(),
        };

        let actual = match_anchor(&query, &pages);
        assert_eq!(actual, expected, "match: {name}");
        if name.contains("disambiguated by prefix and suffix") {
            assert_eq!(actual.state, AnchorState::Anchored, "{name}");
            let best = actual.best.as_ref().expect("best candidate");
            assert_eq!((best.page, best.char_start, best.char_end), (1, 45, 58));
            assert!(
                best.score > 640,
                "expected non-zero context score: {}",
                best.score
            );
        }
        if name.contains("PDFKit ligatures, soft hyphens, and line-break hyphenation") {
            assert_eq!(actual.state, AnchorState::Anchored, "{name}");
            let best = actual.best.as_ref().expect("best candidate");
            assert_eq!(best.page, 4);
            assert!(
                best.score > 640,
                "expected non-zero context score: {}",
                best.score
            );
        }
        checked += 1;
    }

    assert_eq!(
        checked,
        file["meta"]["caseCount"].as_u64().unwrap() as usize
    );
}

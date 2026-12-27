//! Regression tests for quadratic-loop elimination in `content_patterns` and `scoring`:
//! - Exact first-occurrence `indexOf` parity on repeated text near the start and end.
//! - Exact layout-table center-cell parity for nested tables, `<th>`, and edge counts.
//! - Deterministic linear-complexity bounds (step counts, never wall-clock timers).

use memry_test_kit::assert_steps_at_most;
use memry_web::web::extract::dom::Document;
use memry_web::web::extract::removals::content_patterns::remove_by_content_pattern;
use memry_web::web::extract::removals::scoring::{
    find_best_element, score_element, table_layout_scans,
};
use memry_web::web::extract::utils::js::{Utf16Text, utf16_prefix, utf16_scan_units};

/// Reference oracle for `score_element`'s layout-table center-cell bonus using the original
/// `getElementsByTagName("td").indexOf(el)` rule.
fn oracle_is_layout_center_td(doc: &Document, el: memry_web::web::extract::dom::NodeId) -> bool {
    if doc.tag_name(el).as_deref() != Some("TD") {
        return false;
    }
    let Some(table) = doc.closest(el, "table").unwrap() else {
        return false;
    };
    let width = doc
        .get_attribute(table, "width")
        .and_then(|v| memry_web::web::extract::utils::js::parse_int(&v))
        .unwrap_or(0);
    let align = doc.get_attribute(table, "align").unwrap_or_default();
    let class = doc.class_name(table).to_lowercase();
    if !(width > 400 || align == "center" || class.contains("content") || class.contains("article"))
    {
        return false;
    }
    let cells = doc.get_elements_by_tag_name(table, "td");
    matches!(cells.iter().position(|c| *c == el), Some(i) if i > 0 && i + 1 < cells.len())
}

#[test]
fn patterns_c_preserves_first_occurrence_index_of_for_repeated_author_and_tags() {
    let filler = "<p>Substantial prose paragraph separating the top of the document from the trailing blocks by well over three hundred UTF-16 code units.</p>".repeat(8);
    let html = format!(
        "<article>\
            <h1>Title</h1>\
            <div class=\"early-author\"><span>Contact</span> Repeated Author repeat@example.com</div>\
            <div class=\"early-tag\"><a href=\"/t/dup\">DuplicateTag</a></div>\
            <div class=\"early-social\">42 Likes</div>\
            {filler}\
            <div class=\"late-dup-author\"><span>Contact</span> Repeated Author repeat@example.com</div>\
            <div class=\"late-dup-tag\"><a href=\"/t/dup\">DuplicateTag</a></div>\
            <div class=\"late-dup-social\">42 Likes</div>\
            <div class=\"late-unique-social\">99 Likes</div>\
            <div class=\"late-unique-tag\"><a href=\"/t/uniq\">UniqueTrailTag</a></div>\
            <div class=\"late-unique-author\"><span>Contact</span> Unique Author unique@example.com</div>\
        </article>"
    );
    let mut doc = Document::parse_html(&html).expect("parse");
    let main = doc.query_selector(doc.root(), "article").unwrap().unwrap();
    remove_by_content_pattern(&mut doc, main, "https://example.com/post", "Title", "").unwrap();

    // Repeated contact, tag, and social blocks have their FIRST occurrence near index 0
    // (distance > 300 / > 200), so the trailing copies MUST survive.
    assert!(
        doc.query_selector(main, ".late-dup-author")
            .unwrap()
            .is_some(),
        "repeated author/contact block at end must not be removed when earlier occurrence exists"
    );
    assert!(
        doc.query_selector(main, ".late-dup-tag").unwrap().is_some(),
        "repeated tag block at end must not be removed when earlier occurrence exists"
    );
    assert!(
        doc.query_selector(main, ".late-dup-social")
            .unwrap()
            .is_some(),
        "repeated social counter at end must not be removed when earlier occurrence exists"
    );
    // Unique trailing contact, tag, and social blocks have their first occurrence within the tail
    // window, so all three MUST be removed.
    assert!(
        doc.query_selector(main, ".late-unique-author")
            .unwrap()
            .is_none(),
        "unique author/contact block at end must be removed"
    );
    assert!(
        doc.query_selector(main, ".late-unique-tag")
            .unwrap()
            .is_none(),
        "unique tag block at end must be removed"
    );
    assert!(
        doc.query_selector(main, ".late-unique-social")
            .unwrap()
            .is_none(),
        "unique social counter at end must be removed"
    );
}

#[test]
fn patterns_c_author_prefix_60_surrogate_and_repeated_prefix_parity() {
    // 59 ASCII chars + 1 emoji (2 UTF-16 code units) => UTF-16 prefix(60) cuts through the
    // surrogate pair and keeps the leading high surrogate (0xD83D).
    let shared_prefix = format!(
        "{}\u{1f600}",
        "Written by PrefixMatch Author contact prefix@example.com XX"
    );
    assert_eq!(utf16_prefix(&shared_prefix, 60).len(), 60);

    let filler = "<p>Long middle prose paragraph separating the prefix occurrence from the tail of the article cleanly.</p>".repeat(8);
    let html = format!(
        "<article>\
            <h1>Prefix Parity</h1>\
            <p>{shared_prefix} early suffix text</p>\
            {filler}\
            <div class=\"late-same-prefix\"><span>Written by</span> {shared_prefix} completely different tail contact other@example.com</div>\
        </article>"
    );
    let mut doc = Document::parse_html(&html).expect("parse");
    let main = doc.query_selector(doc.root(), "article").unwrap().unwrap();
    remove_by_content_pattern(&mut doc, main, "https://example.com/p", "Prefix Parity", "")
        .unwrap();

    // `remove_author_blocks` trims the div text; here the div starts with "Written by Written by..."
    // so its 60-unit prefix does NOT match the <p>. Now verify the exact shared-prefix case:
    let html_exact = format!(
        "<article>\
            <h1>Prefix Parity</h1>\
            <p>{shared_prefix} early suffix text</p>\
            {filler}\
            <div class=\"late-exact-prefix\"><span>{shared_prefix}</span> tail contact tail@example.com</div>\
        </article>"
    );
    let mut doc2 = Document::parse_html(&html_exact).expect("parse");
    let main2 = doc2
        .query_selector(doc2.root(), "article")
        .unwrap()
        .unwrap();
    // Add a label child inside so `has_label` would pass if distance check passed.
    let late = doc2
        .query_selector(main2, ".late-exact-prefix")
        .unwrap()
        .unwrap();
    let label = doc2.create_element("span");
    doc2.set_text_content(label, "Contact").unwrap();
    doc2.append_child(late, label).unwrap();
    remove_by_content_pattern(
        &mut doc2,
        main2,
        "https://example.com/p",
        "Prefix Parity",
        "",
    )
    .unwrap();
    assert!(
        doc2.query_selector(main2, ".late-exact-prefix")
            .unwrap()
            .is_some(),
        "author block whose first 60 UTF-16 units appeared early must not be removed"
    );
}

#[test]
fn utf16_index_of_in_matches_full_index_of_across_boundaries() {
    let text = Utf16Text::new("ab\u{1f600}cdab\u{1f600}cd");
    let needle = utf16_prefix("ab\u{1f600}", 3); // lone high surrogate at index 2
    assert_eq!(text.index_of(&needle), 0);
    assert_eq!(text.index_of_in(&needle, 0, 12), Some(0));
    assert_eq!(text.index_of_in(&needle, 1, 12), Some(6));
    assert_eq!(text.index_of_in(&needle, 1, 6), None);
    assert_eq!(text.index_of_in(&needle, 6, 7), Some(6));
    assert_eq!(text.index_of_in(&needle, 7, 12), None);
    assert_eq!(text.index_of_in(&[], 0, 0), None);
    assert_eq!(text.index_of_in(&[], 0, 1), Some(0));
}

#[test]
fn scoring_nested_tables_and_th_match_oracle_exactly() {
    let html = "\
        <html><body>\
        <table id=\"t-outer\" width=\"800\">\
            <tr>\
                <th>Header Only</th>\
                <td id=\"outer-first\">First cell\
                    <table id=\"t-inner-1\" width=\"500\">\
                        <tr>\
                            <td id=\"inner1-first\">Alpha</td>\
                            <td id=\"inner1-mid\">Beta center cell</td>\
                            <td id=\"inner1-last\">Gamma</td>\
                        </tr>\
                    </table>\
                </td>\
                <td id=\"outer-mid\">Middle cell</td>\
                <td id=\"outer-last-with-nested\">Last outer td\
                    <table id=\"t-inner-2\" align=\"center\">\
                        <tr>\
                            <td id=\"inner2-first\">Nested tail A</td>\
                            <td id=\"inner2-last\">Nested tail B</td>\
                        </tr>\
                    </table>\
                </td>\
                <th>Trailing Header</th>\
            </tr>\
        </table>\
        <table id=\"t-narrow\" width=\"200\">\
            <tr><td id=\"narrow-0\">A</td><td id=\"narrow-1\">B</td><td id=\"narrow-2\">C</td></tr>\
        </table>\
        <table id=\"t-two\" class=\"article-layout\">\
            <tr><td id=\"two-0\">A</td><td id=\"two-1\">B</td></tr>\
        </table>\
        </body></html>";
    let doc = Document::parse_html(html).expect("parse");

    // Verify first/last element helpers match get_elements_by_tag_name on every table.
    for table in doc.get_elements_by_tag_name(doc.root(), "table") {
        let cells = doc.get_elements_by_tag_name(table, "td");
        assert_eq!(
            doc.first_element_by_local_name(table, "td"),
            cells.first().copied()
        );
        assert_eq!(
            doc.last_element_by_local_name(table, "td"),
            cells.last().copied()
        );
    }

    // Check subtle nested-table cases against the reference oracle:
    // - `outer-last-with-nested` IS a center cell of `t-outer` because `inner2-first` and
    //   `inner2-last` follow it in `t-outer.getElementsByTagName("td")`!
    // - `inner2-first` and `inner2-last` are NOT center cells of `t-inner-2` (only 2 cells).
    // - `inner1-mid` IS a center cell of `t-inner-1`.
    let by_id = |id: &str| doc.get_element_by_id(doc.root(), id).expect(id);
    assert!(!oracle_is_layout_center_td(&doc, by_id("outer-first")));
    assert!(oracle_is_layout_center_td(&doc, by_id("outer-mid")));
    assert!(oracle_is_layout_center_td(
        &doc,
        by_id("outer-last-with-nested")
    ));
    assert!(oracle_is_layout_center_td(&doc, by_id("inner1-mid")));
    assert!(!oracle_is_layout_center_td(&doc, by_id("inner2-first")));
    assert!(!oracle_is_layout_center_td(&doc, by_id("inner2-last")));
    assert!(!oracle_is_layout_center_td(&doc, by_id("narrow-1")));
    assert!(!oracle_is_layout_center_td(&doc, by_id("two-0")));
    assert!(!oracle_is_layout_center_td(&doc, by_id("two-1")));

    // Compare `score_element` score on every `<td>` when table is a layout table vs non-layout
    // (removing width/align/class changes the score by +10.0 * (1 - link_density) iff oracle says true).
    let mut plain_doc = Document::parse_html(html).expect("parse");
    for table in plain_doc.get_elements_by_tag_name(plain_doc.root(), "table") {
        plain_doc.remove_attribute(table, "width");
        plain_doc.remove_attribute(table, "align");
        plain_doc.remove_attribute(table, "class");
    }
    let layout_tds = doc.get_elements_by_tag_name(doc.root(), "td");
    let plain_tds = plain_doc.get_elements_by_tag_name(plain_doc.root(), "td");
    assert_eq!(layout_tds.len(), plain_tds.len());
    for (&l_td, &p_td) in layout_tds.iter().zip(&plain_tds) {
        let s_layout = score_element(&doc, l_td).unwrap();
        let s_plain = score_element(&plain_doc, p_td).unwrap();
        let expected_bonus = if oracle_is_layout_center_td(&doc, l_td) {
            10.0
        } else {
            0.0
        };
        assert!(
            ((s_layout - s_plain) - expected_bonus).abs() < 1e-9,
            "id={}: layout={s_layout} plain={s_plain} expected_bonus={expected_bonus}",
            doc.id_attr(l_td)
        );
    }

    // `find_best_element` (cached path) must pick the exact same cell as uncached `score_element`.
    let best_cached = find_best_element(&doc, &layout_tds, 0.0).unwrap();
    let mut best_uncached = None;
    let mut best_score = 0.0;
    for &td in &layout_tds {
        let s = score_element(&doc, td).unwrap();
        if s > best_score {
            best_score = s;
            best_uncached = Some(td);
        }
    }
    assert_eq!(best_cached, best_uncached);
}

#[test]
fn content_patterns_scales_linearly_on_unique_and_repeated_cards() {
    let cards = 1_500usize;
    let mut unique_html = String::from("<article><h1>Feed</h1><p>Intro prose sentence here.</p>");
    for i in 0..cards {
        unique_html.push_str(&format!(
            "<div><div>Card title item {i}</div><div><a href=\"/i/{i}\">Tag {i}</a></div></div>"
        ));
    }
    unique_html.push_str("</article>");

    // With O(N^2) scanning, 3,000 divs over ~60k UTF-16 units would inspect ~90,000,000 units.
    // With tail-window prefiltering, each div scans at most ~(300 + el_len) units (~350).
    let mut doc = Document::parse_html(&unique_html).expect("parse");
    let main = doc.query_selector(doc.root(), "article").unwrap().unwrap();
    assert_steps_at_most(
        "unique-cards utf16 scan units",
        utf16_scan_units,
        cards * 3_000,
        || {
            remove_by_content_pattern(&mut doc, main, "https://example.com/feed", "Feed", "")
                .unwrap();
        },
    );

    // Repeated cards after 100 KB of prose: naive tail-prefilter without memoization would rescan
    // the 100 KB prefix for every repeated card (~300,000,000 units). With memoization it scans
    // the prefix once per distinct tail string.
    let mut repeated_html = String::from("<article><h1>Repeated</h1>");
    for _ in 0..500 {
        repeated_html.push_str("<p>Long filler prose paragraph before repeated cards so the prefix is large and non-trivial to scan repeatedly.</p>");
    }
    for _ in 0..cards {
        repeated_html.push_str(
            "<div><div>Identical card text</div><div><a href=\"/x\">Same tag</a></div></div>",
        );
    }
    repeated_html.push_str("</article>");
    let mut doc2 = Document::parse_html(&repeated_html).expect("parse");
    let main2 = doc2
        .query_selector(doc2.root(), "article")
        .unwrap()
        .unwrap();
    assert_steps_at_most(
        "repeated-cards utf16 scan units",
        utf16_scan_units,
        cards * 2_000 + repeated_html.len() * 4,
        || {
            remove_by_content_pattern(&mut doc2, main2, "https://example.com/rep", "Repeated", "")
                .unwrap();
        },
    );
}

#[test]
fn find_best_element_scans_each_layout_table_once() {
    let rows = 400usize;
    let cols = 5usize;
    let mut html = String::from("<html><body><table width=\"800\">");
    for r in 0..rows {
        html.push_str("<tr>");
        for c in 0..cols {
            html.push_str(&format!("<td>R{r}C{c}</td>"));
        }
        html.push_str("</tr>");
    }
    html.push_str("</table></body></html>");
    let doc = Document::parse_html(&html).expect("parse");
    let cells = doc.get_elements_by_tag_name(doc.root(), "td");
    assert_eq!(cells.len(), rows * cols);

    // Must scan the single table once across all 2,000 <td>s, not 2,000 times.
    assert_steps_at_most("table layout scans", table_layout_scans, 1, || {
        let _ = find_best_element(&doc, &cells, 50.0).unwrap();
    });
}

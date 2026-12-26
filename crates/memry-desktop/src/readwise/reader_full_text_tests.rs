//! What `reader-full-text.test.ts` checks beyond the conversions `tests/readwise_vectors.rs`
//! holds to `reader-full-text.json`: the article feeds the planner, and the `srcset` rules.

use std::collections::HashSet;

use super::*;
use crate::readwise::reader::{PlanReaderNoteOptions, plan_reader_note};
use crate::readwise::types::{FolderLayout, ReaderDocument};

const HTML: &str = r#"
<h1>Why notes compound</h1>
<p>First <strong>paragraph</strong> with a <a href="https://example.com/a">link</a> and <em>emphasis</em>.</p>
<img src="https://cdn.example.com/hero.jpg" alt="hero">
<blockquote><p>A quote worth keeping.</p></blockquote>
<h2>Steps</h2>
<ol><li>Capture</li><li>Connect <code>links</code></li></ol>
<ul><li>One</li><li>Two<ul><li>Nested</li></ul></li></ul>
<pre><code>const x = 1</code></pre>
<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>
<script>alert(1)</script>
"#;

#[test]
fn feeds_the_mapper_and_the_text_stays_below_the_section() {
    let full_text = ReaderFullText::prepare(HTML, None)
        .unwrap()
        .render(&SavedImages::new())
        .unwrap();
    let document: ReaderDocument = serde_json::from_value(serde_json::json!({
        "id": "a1", "category": "article", "title": "Why notes compound", "parent_id": null
    }))
    .unwrap();
    let (images, external) = (SavedImages::new(), HashSet::new());
    let options = PlanReaderNoteOptions {
        root: "Readwise",
        folder_layout: FolderLayout::ByCategory,
        images: &images,
        full_text: Some(&full_text),
        book_external_ids: &external,
    };
    let plan = plan_reader_note(&document, &options).unwrap().unwrap();
    assert_eq!(plan.full_text.as_deref(), Some(full_text.as_str()));
    assert!(!plan.note.section.contains("Why notes compound"));
}

/// `largestSrcsetUrl` and the `srcset` split, on the shapes `/,\s+|,$/` reads.
#[test]
fn srcset_picks_the_widest_candidate_and_the_first_on_a_tie() {
    assert_eq!(largest_srcset_url("a 1w, b 3w, c 2w").as_deref(), Some("b"));
    assert_eq!(largest_srcset_url("a 2x, b 1x").as_deref(), Some("a"));
    assert_eq!(largest_srcset_url("a,b 9w").as_deref(), Some("a,b"));
    assert_eq!(largest_srcset_url("a 5w,").as_deref(), Some("a"));
    assert_eq!(largest_srcset_url("a xw, b 1w").as_deref(), Some("b"));
    assert_eq!(largest_srcset_url("").as_deref(), None);
}

//! `reader-full-text.test.ts`, case for case.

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

/// The snapshot `reader-full-text.test.ts.snap` holds.
const SNAPSHOT: &str = "# Why notes compound

First **paragraph** with a [link](https://example.com/a) and *emphasis*.

![hero](../../attachments/n1/rw-0.png)

> A quote worth keeping.

## Steps

1. Capture
2. Connect `links`

- One
- Two
  - Nested

```
const x = 1
```

| A | B |
| --- | --- |
| 1 | 2 |";

fn saved(urls: &[String]) -> SavedImages {
    let refs = urls.iter().enumerate();
    refs.map(|(i, url)| (url.clone(), format!("../../attachments/n1/rw-{i}.png")))
        .collect()
}

fn prepare(html: &str, base: Option<&str>) -> ReaderFullText {
    ReaderFullText::prepare(html, base).expect("the article converts")
}

#[test]
fn converts_an_html_heavy_article_keeps_the_saved_image_and_no_remote_url() {
    let text = prepare(HTML, None);
    assert_eq!(text.image_urls, ["https://cdn.example.com/hero.jpg"]);
    let markdown = text.render(&saved(&text.image_urls)).unwrap();
    assert_eq!(markdown, SNAPSHOT);
    assert!(!markdown.contains("cdn.example.com"));
    assert!(!markdown.contains("alert(1)"));
}

#[test]
fn leaves_an_image_out_when_it_was_not_saved() {
    let text = prepare(HTML, None);
    assert!(!text.render(&SavedImages::new()).unwrap().contains("hero"));
}

#[test]
fn keeps_a_figure_caption_under_the_image_as_the_editor_writes_it() {
    let text = prepare(
        "<figure><img alt=\"Notes in MemryNote\" src=\"https://cdn.example.com/n.webp\" srcset=\"https://cdn.example.com/n-1100.webp 1100w,\"/><figcaption>Notes in MemryNote</figcaption></figure>\
         <figure><img alt=\"No caption\" src=\"https://cdn.example.com/b.webp\"/></figure>",
        None,
    );
    assert_eq!(
        text.image_urls,
        [
            "https://cdn.example.com/n.webp",
            "https://cdn.example.com/b.webp"
        ]
    );
    assert_eq!(
        text.render(&saved(&text.image_urls)).unwrap(),
        "<figure><img src=\"../../attachments/n1/rw-0.png\"><figcaption>Notes in MemryNote</figcaption></figure>\n\n![No caption](../../attachments/n1/rw-1.png)"
    );
}

#[test]
fn finds_the_image_behind_lazy_attributes_srcset_picture_and_relative_urls() {
    let text = prepare(
        "<img src=\"data:image/gif;base64,R0lGOD\" data-src=\"https://cdn.example.com/lazy.png\">\
         <img srcset=\"/img/small.png 400w, /img/large.png 1200w\">\
         <picture><source srcset=\"https://cdn.example.com/p.webp 2x\"><img></picture>\
         <img src=\"blob:nope\">",
        Some("https://example.com/post/1"),
    );
    assert_eq!(
        text.image_urls,
        [
            "https://cdn.example.com/lazy.png",
            "https://example.com/img/large.png",
            "https://cdn.example.com/p.webp"
        ]
    );
}

#[test]
fn never_fetches_from_this_machine_or_its_network_and_caps_the_image_count() {
    let local = [
        "http://127.0.0.1:8080/a.png",
        "http://localhost/b.png",
        "http://192.168.1.5/c.png",
        "http://169.254.169.254/d.png",
        "http://[::1]/e.png",
        "file:///etc/passwd",
        "https://cdn.example.com/ok.png",
    ];
    let html: String = local
        .iter()
        .map(|src| format!("<img src=\"{src}\">"))
        .collect();
    assert_eq!(
        prepare(&html, None).image_urls,
        ["https://cdn.example.com/ok.png"]
    );

    let many: String = (0..80)
        .map(|i| format!("<img src=\"https://cdn.example.com/{i}.png\">"))
        .collect();
    assert_eq!(prepare(&many, None).image_urls.len(), MAX_ARTICLE_IMAGES);
}

#[test]
fn feeds_the_mapper_and_the_text_stays_below_the_section() {
    let full_text = prepare(HTML, None).render(&SavedImages::new()).unwrap();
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

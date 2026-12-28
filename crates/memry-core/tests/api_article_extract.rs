//! Native article extraction (`extract_article_html`) via `memry-web` across
//! normal articles, metadata extraction, malformed/empty/non-HTML inputs,
//! Unicode/CJK/RTL, relative URLs, size caps, and adversarial DOMs.

use memry_core::api::inbox_ingest::{MAX_ARTICLE_HTML_BYTES, extract_article_html};
use memry_core::domain::inbox::ingest::InboxExtractionStatus;
use memry_web::web::extract::markdown::turndown::parse::PAGE_MAX_DEPTH;

const URL: &str = "https://linear.app/method";
const NOW: &str = "2026-06-15T12:00:00Z";

fn repeated_paragraph(count: usize) -> String {
    "<p>Small teams ship in short cycles and write down what they learn as they go.</p>"
        .repeat(count)
}

#[test]
fn extracts_article_markdown_metadata_and_relative_urls() {
    let html = format!(
        r#"<!DOCTYPE html><html><head>
        <title>How we build</title>
        <meta name="author" content="Kaan">
        <meta name="description" content="Short cycles and clear writing.">
        <meta property="article:published_time" content="2026-05-01">
        <meta property="og:image" content="https://linear.app/hero.png">
        </head><body>
        <nav><a href="/">Home</a></nav>
        <article><h1>How we build</h1><h2>Cycles</h2>
        {}
        <p><a href="/docs/guide">Read guide</a> and <img src="/chart.png" alt="Chart"></p>
        </article></body></html>"#,
        repeated_paragraph(12)
    );

    let article = extract_article_html(html, URL.to_owned(), NOW.to_owned())
        .expect("readable article extracts");
    assert_eq!(article.url, URL);
    assert_eq!(article.extraction_status, InboxExtractionStatus::Full);
    assert!(article.content_markdown.contains("## Cycles"));
    assert!(
        article
            .content_markdown
            .contains("https://linear.app/chart.png")
    );
    assert!(
        article
            .content_markdown
            .contains("https://linear.app/docs/guide")
    );
    assert!(!article.content_markdown.contains("[Home]"));
    assert_eq!(article.excerpt, "Short cycles and clear writing.");
    assert_eq!(article.properties.title, "How we build");
    assert_eq!(article.properties.source, URL);
    assert_eq!(article.properties.author.as_deref(), Some("Kaan"));
    assert_eq!(article.properties.published.as_deref(), Some("2026-05-01"));
    assert_eq!(article.properties.created, NOW);
    assert_eq!(
        article.properties.description.as_deref(),
        Some("Short cycles and clear writing.")
    );
    assert_eq!(
        article.hero_image.as_deref(),
        Some("https://linear.app/hero.png")
    );
}

#[test]
fn short_article_marks_partial_and_falls_back_to_markdown_excerpt() {
    let html = "<html><head><title>Brief Note</title></head><body>\
        <article><h1>Brief Note</h1><p>Just a few words in this short post.</p></article>\
        </body></html>"
        .to_owned();

    let article = extract_article_html(html, URL.to_owned(), NOW.to_owned())
        .expect("short article extracts as partial");
    assert_eq!(article.extraction_status, InboxExtractionStatus::Partial);
    assert!(
        article
            .content_markdown
            .contains("Just a few words in this short post.")
    );
    assert!(!article.excerpt.is_empty());
    assert_eq!(article.properties.author, None);
    assert_eq!(article.properties.published, None);
    assert_eq!(article.properties.description, None);
}

#[test]
fn empty_whitespace_and_non_html_fail_cleanly() {
    for input in [
        "",
        "   \n\t  ",
        "<html><body></body></html>",
        "<html><head><title>Empty</title></head><body>   </body></html>",
        "plain text without any html tags at all",
    ] {
        assert_eq!(
            extract_article_html(input.to_owned(), URL.to_owned(), NOW.to_owned()),
            None,
            "expected None for {input:?}"
        );
    }
}

#[test]
fn malformed_unclosed_html_extracts_readable_content() {
    let html = format!(
        "<article><h1>Broken Markup</h1><p>Unclosed paragraph with <b>bold and <i>italic{}",
        repeated_paragraph(8)
    );
    let article = extract_article_html(html, URL.to_owned(), NOW.to_owned())
        .expect("malformed html still extracts");
    assert!(article.content_markdown.contains("Unclosed paragraph"));
    assert_eq!(article.extraction_status, InboxExtractionStatus::Full);
}

#[test]
fn unicode_cjk_rtl_and_turkish_diacritics_survive_intact() {
    let html = format!(
        r#"<!DOCTYPE html><html lang="tr"><head><meta charset="utf-8">
        <title>İstanbul &amp; 東京 العربية</title>
        <meta name="author" content="Şükrü Özdemir">
        </head><body><article><h1>İstanbul &amp; 東京 العربية</h1>
        {}
        <p><img src="/assets/diagram.png" alt="Şekil"></p>
        </article></body></html>"#,
        "<p>Türkçe karakterler: ğüşiöç ĞÜŞİÖÇ. 日本語のテキストと漢字の抽出テスト。\
         النص العربي من اليمين إلى اليسار مع الرموز 🚀✨.</p>"
            .repeat(10)
    );

    let article = extract_article_html(html, URL.to_owned(), NOW.to_owned())
        .expect("unicode article extracts");
    assert_eq!(article.properties.title, "İstanbul & 東京 العربية");
    assert_eq!(article.properties.author.as_deref(), Some("Şükrü Özdemir"));
    assert!(article.content_markdown.contains("ğüşiöç ĞÜŞİÖÇ"));
    assert!(article.content_markdown.contains("日本語のテキストと漢字"));
    assert!(article.content_markdown.contains("النص العربي"));
    assert!(article.content_markdown.contains("🚀✨"));
    assert!(
        article
            .content_markdown
            .contains("https://linear.app/assets/diagram.png")
    );
}

#[test]
fn rejects_html_past_ten_mib_cap_before_parsing() {
    let oversized = "a".repeat(MAX_ARTICLE_HTML_BYTES + 1);
    assert_eq!(
        extract_article_html(oversized, URL.to_owned(), NOW.to_owned()),
        None
    );
}

#[test]
fn adversarial_deep_nesting_fails_closed_without_stack_overflow() {
    for open in ["<div>", "<caption>"] {
        let too_deep = format!(
            "<html><head><title>Deep</title></head><body>{}x</body></html>",
            open.repeat(20_000)
        );
        assert_eq!(
            extract_article_html(too_deep, URL.to_owned(), NOW.to_owned()),
            None,
            "deep {open} must fail closed"
        );

        let at_cap = format!("{}deep", open.repeat(PAGE_MAX_DEPTH));
        // Must not overflow stack; either None or non-full capture is valid.
        if let Some(article) = extract_article_html(at_cap, URL.to_owned(), NOW.to_owned()) {
            assert_ne!(article.extraction_status, InboxExtractionStatus::Full);
        }
    }
}

#[test]
fn adversarial_card_grid_and_layout_table_extract_cleanly() {
    let mut cards = String::from(
        "<!DOCTYPE html><html><head><title>Feed</title></head><body><div class=\"feed\">",
    );
    for i in 0..2_000 {
        cards.push_str(&format!(
            "<div class=\"card\"><h3>Item {i}</h3><p>By Author {i} · 3 min read</p></div>"
        ));
    }
    cards.push_str("</div><article><h1>Featured Post</h1>");
    cards.push_str(&repeated_paragraph(10));
    cards.push_str("</article></body></html>");

    let card_article = extract_article_html(cards, URL.to_owned(), NOW.to_owned())
        .expect("card grid article extracts");
    assert_eq!(card_article.extraction_status, InboxExtractionStatus::Full);
    assert!(card_article.content_markdown.contains("Small teams ship"));

    let mut table = String::from(
        "<!DOCTYPE html><html><head><title>Table</title></head><body>\
         <table cellpadding=\"0\" cellspacing=\"0\" border=\"0\"><tbody>",
    );
    for r in 0..500 {
        table.push_str(&format!(
            "<tr><td>Row {r} col 1</td><td>Row {r} col 2</td><td>Row {r} col 3</td>\
             <td>Row {r} col 4</td><td>Row {r} col 5</td></tr>"
        ));
    }
    table.push_str("</tbody></table></body></html>");

    let table_article =
        extract_article_html(table, URL.to_owned(), NOW.to_owned()).expect("layout table extracts");
    assert_eq!(table_article.extraction_status, InboxExtractionStatus::Full);
    assert!(table_article.content_markdown.contains("Row 0 col 1"));
}

#[test]
fn empty_url_uses_about_blank_for_relative_resolution_without_panicking() {
    let html = format!(
        "<html><head><title>No URL</title></head><body><article>{}</article></body></html>",
        repeated_paragraph(10)
    );
    let article =
        extract_article_html(html, String::new(), NOW.to_owned()).expect("extracts with empty url");
    assert_eq!(article.properties.title, "No URL");
    assert_eq!(article.extraction_status, InboxExtractionStatus::Full);
}

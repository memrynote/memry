//! The cases of `packages/editor-schema/src/html-export.test.ts`.

use super::{mask_raw_html_for_export, sanitize_export_html};

/// The markdown through the mask and the sanitizer with an identity renderer.
fn through(markdown: &str) -> String {
    let mask = mask_raw_html_for_export(markdown);
    mask.finish(&mask.markdown)
}

#[test]
fn hides_a_construct_the_editor_shows_as_text_and_gives_it_back_escaped() {
    let mask = mask_raw_html_for_export("a <script>x</script> b <kbd>k</kbd>");
    assert!(!mask.markdown.contains('<'), "{}", mask.markdown);
    assert_eq!(
        mask.finish(&mask.markdown),
        "a &lt;script&gt;x&lt;/script&gt; b &lt;kbd&gt;k&lt;/kbd&gt;"
    );
}

#[test]
fn leaves_the_markdown_alone_when_nothing_is_hidden() {
    assert_eq!(
        mask_raw_html_for_export("**b** `<script>`").markdown,
        "**b** `<script>`"
    );
}

#[test]
fn keeps_toggle_markup_and_hides_a_details_block_that_is_no_toggle() {
    assert_eq!(
        through(
            "<details data-memry-toggle>\n<summary>T <kbd>k</kbd></summary>\n\nb\n\n</details>"
        ),
        "<details data-memry-toggle>\n<summary>T &lt;kbd&gt;k&lt;/kbd&gt;</summary>\n\nb\n\n</details>"
    );
    assert_eq!(
        through("<details>\n<summary>T</summary>\n\nb\n\n</details>"),
        "&lt;details&gt;\n&lt;summary&gt;T&lt;/summary&gt;\n\nb\n\n&lt;/details&gt;"
    );
}

#[test]
fn leaves_the_lt_of_an_autolink_to_the_renderer_and_hides_an_escaped_one() {
    assert_eq!(
        mask_raw_html_for_export("a <https://e.com> <me@x.y> \\\\<https://e.com> é😀<x.y:z>")
            .markdown,
        "a <https://e.com> <me@x.y> \\\\<https://e.com> é😀<x.y:z>"
    );
    assert!(
        !mask_raw_html_for_export("\\<https://e.com> x")
            .markdown
            .contains('<')
    );
}

#[test]
fn reads_a_summary_outside_a_toggle_as_text() {
    assert_eq!(
        through("<summary>T</summary>"),
        "&lt;summary&gt;T&lt;/summary&gt;"
    );
}

#[test]
fn escapes_a_tag_the_export_does_not_carry_with_its_attributes() {
    assert_eq!(
        sanitize_export_html("<p>a<script src=x>alert(1)</script></p>"),
        "<p>a&lt;script src=x&gt;alert(1)&lt;/script&gt;</p>"
    );
    assert_eq!(
        sanitize_export_html("<svg onload=alert(1)>"),
        "&lt;svg onload=alert(1)&gt;"
    );
}

#[test]
fn escapes_a_lt_that_opens_no_whole_tag() {
    assert_eq!(
        sanitize_export_html("<img src=\"x\" onerror=alert(1)"),
        "&lt;img src=\"x\" onerror=alert(1)"
    );
    assert_eq!(sanitize_export_html("1 < 2"), "1 &lt; 2");
}

#[test]
fn drops_handlers_and_attributes_outside_the_allowlist() {
    assert_eq!(
        sanitize_export_html(
            "<img src=\"a.png\" alt=\"a\" onerror=\"alert(1)\" srcset=\"b.png\" ONLOAD=x>"
        ),
        "<img src=\"a.png\" alt=\"a\">"
    );
    assert_eq!(
        sanitize_export_html("<a href=\"https://a.example\" target=\"_blank\" ping=\"x\">a</a>"),
        "<a href=\"https://a.example\">a</a>"
    );
}

#[test]
fn drops_a_script_address() {
    for href in [
        "javascript:alert(1)",
        " JaVaScRiPt:alert(1)",
        "jav&#x09;ascript:alert(1)",
        "java&Tab;script:alert(1)",
        "&#106;avascript:alert(1)",
        "javascript&colon;alert(1)",
        "vbscript:x",
        "data:text/html;base64,PHNjcmlwdD4=",
    ] {
        assert_eq!(
            sanitize_export_html(&format!("<a href=\"{href}\">x</a>")),
            "<a>x</a>",
            "{href}"
        );
    }
}

#[test]
fn keeps_ordinary_addresses_and_a_data_image_on_an_img_only() {
    assert_eq!(
        sanitize_export_html("<a href=\"mailto:a@b.example\">x</a><a href=\"#fn-1\">y</a>"),
        "<a href=\"mailto:a@b.example\">x</a><a href=\"#fn-1\">y</a>"
    );
    assert!(
        sanitize_export_html("<a href=\"obsidian://open?vault=a&amp;file=b\">x</a>")
            .contains("href=")
    );
    let long = format!("data:image/png;base64,{}", "A".repeat(5000));
    assert_eq!(
        sanitize_export_html(&format!("<img src=\"{long}\">")),
        format!("<img src=\"{long}\">")
    );
    assert_eq!(
        sanitize_export_html(&format!("<a href=\"{long}\">x</a>")),
        "<a>x</a>"
    );
    assert_eq!(
        sanitize_export_html("<img src=\"data:text/html,<b>\">"),
        "<img>"
    );
}

#[test]
fn keeps_a_colour_or_decoration_and_drops_the_rest_of_a_style() {
    for (style, kept) in [
        ("color:red", "<span style=\"color:red\">a</span>"),
        (
            "color: rgb(1, 2, 3); position:fixed",
            "<span style=\"color:rgb(1, 2, 3)\">a</span>",
        ),
        (
            "color:red;background:url(x)",
            "<span style=\"color:red\">a</span>",
        ),
        ("background-color:expression(alert(1))", "<span>a</span>"),
        ("color:&#117;rl(x)", "<span>a</span>"),
    ] {
        assert_eq!(
            sanitize_export_html(&format!("<span style=\"{style}\">a</span>")),
            kept,
            "{style}"
        );
    }
}

#[test]
fn keeps_a_closed_comment_and_escapes_one_a_browser_would_end_early_or_never_end() {
    assert_eq!(sanitize_export_html("a<!---->b"), "a<!---->b");
    assert_eq!(sanitize_export_html("<!--> <b>x</b>"), "&lt;!--> <b>x</b>");
    assert_eq!(sanitize_export_html("<!-- never"), "&lt;!-- never");
}

#[test]
fn keeps_a_task_checkbox_the_renderer_writes() {
    let input = "<li><input checked=\"\" disabled=\"\" type=\"checkbox\"> a</li>";
    assert_eq!(sanitize_export_html(input), input);
    assert_eq!(
        sanitize_export_html("<input type=\"text\" onfocus=x>"),
        "&lt;input type=&quot;text&quot; onfocus=x&gt;"
    );
}

use super::{NOTE_TITLE_MAX_CHARS, split_note};

#[test]
fn split_note_keeps_short_titles_and_headings_out_of_body() {
    assert_eq!(
        split_note("Groceries\n- oat milk\n- bread"),
        ("Groceries".to_owned(), "- oat milk\n- bread".to_owned())
    );
    assert_eq!(split_note("Idea"), ("Idea".to_owned(), String::new()));
    assert_eq!(
        split_note("### Key findings\n\n- Listener started\n- Production host"),
        (
            "Key findings".to_owned(),
            "- Listener started\n- Production host".to_owned()
        )
    );
    assert_eq!(
        split_note("**Key findings:**\n\n- Listener started"),
        ("Key findings:".to_owned(), "- Listener started".to_owned())
    );
}

#[test]
fn split_note_derives_short_title_and_keeps_full_body_for_long_paragraphs() {
    let sentence = "Meeting notes from Friday. We reviewed the deployment checklist, confirmed the rollout window, and assigned owners.\n\n- Check alerts";
    assert_eq!(
        split_note(sentence),
        ("Meeting notes from Friday".to_owned(), sentence.to_owned())
    );

    let single = "Possible explanations include a planned service stub, container test, healthcheck, debugging session, shell script, or authorized security check.";
    let (title, body) = split_note(single);
    assert!(title.chars().count() <= NOTE_TITLE_MAX_CHARS);
    assert_eq!(
        title,
        "Possible explanations include a planned service stub, container test…"
    );
    assert_eq!(body, single);
}

#[test]
fn split_note_preserves_lists_code_fences_urls_and_wikilinks_in_body() {
    let list = "- oat milk\n- sourdough bread";
    assert_eq!(split_note(list), ("oat milk".to_owned(), list.to_owned()));

    let fenced = "```ts\nconst port = env.PORT || 8080\nconsole.log(port)\n```";
    assert_eq!(
        split_note(fenced),
        (
            "const port = env.PORT || 8080".to_owned(),
            fenced.to_owned()
        )
    );

    let url = "https://example.com/docs/guide?tab=paste\nUseful reference";
    assert_eq!(
        split_note(url),
        ("example.com docs guide".to_owned(), url.to_owned())
    );

    let bullet_url = "- https://example.com/docs/guide?tab=paste\n- next";
    assert_eq!(
        split_note(bullet_url),
        ("example.com docs guide".to_owned(), bullet_url.to_owned())
    );

    let wiki = "See [[Sprint Planning 2026|the sprint plan]]\nMore notes";
    assert_eq!(
        split_note(wiki),
        ("See the sprint plan".to_owned(), wiki.to_owned())
    );

    assert_eq!(
        split_note("---\n\n---"),
        ("Untitled".to_owned(), "---\n\n---".to_owned())
    );
}

#[test]
fn split_note_preserves_identifiers_math_and_avoids_false_sentence_breaks() {
    assert_eq!(
        split_note("### Update sticky_note_title_limit\n\nDetails"),
        (
            "Update sticky_note_title_limit".to_owned(),
            "Details".to_owned()
        )
    );
    assert_eq!(
        split_note("### Check `__init__` and `foo_bar_baz`\n\nDetails"),
        (
            "Check __init__ and foo_bar_baz".to_owned(),
            "Details".to_owned()
        )
    );
    assert_eq!(
        split_note("### Check *important_file\n\nDetails"),
        ("Check *important_file".to_owned(), "Details".to_owned())
    );

    let expr = "```ts\nconst ok = 2 * 3 * 4 && a == b == c\n```";
    assert_eq!(
        split_note(expr),
        (
            "const ok = 2 * 3 * 4 && a == b == c".to_owned(),
            expr.to_owned()
        )
    );

    let decimal = format!(
        "{} 1.2 is now released across all regions today.",
        "x".repeat(77)
    );
    let (title, body) = split_note(&decimal);
    assert!(title.chars().count() <= NOTE_TITLE_MAX_CHARS);
    assert!(title.ends_with('…'));
    assert_eq!(body, decimal);

    let ellipsis =
        "Wait for the deployment... and then check the logs in production after rollout finishes.";
    let (title, body) = split_note(ellipsis);
    assert!(!title.ends_with(".."));
    assert!(title.chars().count() <= NOTE_TITLE_MAX_CHARS);
    assert_eq!(body, ellipsis);

    let token = "a".repeat(120);
    let (title, body) = split_note(&token);
    assert_eq!(title.chars().count(), NOTE_TITLE_MAX_CHARS);
    assert!(title.ends_with('…'));
    assert_eq!(body, token);
}

#[test]
fn split_note_handles_code_wrapped_in_links_or_bold_local_images_and_block_edge_cases() {
    let code_link = "See [`useEffect`](https://react.dev/reference)\nMore";
    assert_eq!(
        split_note(code_link),
        ("See useEffect".to_owned(), code_link.to_owned())
    );

    assert_eq!(
        split_note("### Fix **`sticky_send`** and ``__init__``\n\nDetails"),
        (
            "Fix sticky_send and __init__".to_owned(),
            "Details".to_owned()
        )
    );

    let local_img = "Photo ![](local.png)\nSecond line";
    assert_eq!(
        split_note(local_img),
        ("Photo".to_owned(), local_img.to_owned())
    );

    let spaced_img = "Photo ![cat](my folder/cat.png)\nSecond line";
    assert_eq!(
        split_note(spaced_img),
        ("Photo".to_owned(), spaced_img.to_owned())
    );

    let embed = "![[photo.png]]\nCaption";
    assert_eq!(
        split_note(embed),
        ("photo.png".to_owned(), embed.to_owned())
    );

    let wiki_parens =
        "Read [Rust](https://en.wikipedia.org/wiki/Rust_(programming_language))\nNotes";
    assert_eq!(
        split_note(wiki_parens),
        ("Read Rust".to_owned(), wiki_parens.to_owned())
    );

    assert_eq!(
        split_note("> ### Quoted heading\n> details"),
        (
            "Quoted heading".to_owned(),
            "> ### Quoted heading\n> details".to_owned()
        )
    );

    assert_eq!(
        split_note("- [ ]\n- [ ] Real task"),
        ("Real task".to_owned(), "- [ ]\n- [ ] Real task".to_owned())
    );

    assert_eq!(
        split_note("|  |  |\n| --- | --- |\n| Alice | 30 |"),
        (
            "Alice 30".to_owned(),
            "|  |  |\n| --- | --- |\n| Alice | 30 |".to_owned()
        )
    );

    assert_eq!(
        split_note("Step _ 1 _ done\nNext"),
        ("Step _ 1 _ done".to_owned(), "Next".to_owned())
    );

    assert_eq!(
        split_note("### ___bold italic___\n\nDetails"),
        ("bold italic".to_owned(), "Details".to_owned())
    );

    assert_eq!(
        split_note("https://www."),
        ("www.".to_owned(), "https://www.".to_owned())
    );

    let citation = "See [\\[1\\]](https://example.com/ref) for details\nBody";
    assert_eq!(
        split_note(citation),
        ("See [1] for details".to_owned(), citation.to_owned())
    );

    let relative_escaped = "[PR \\[123\\]](pr.md)\nNotes";
    assert_eq!(
        split_note(relative_escaped),
        ("PR [123]".to_owned(), relative_escaped.to_owned())
    );

    let paren_img = "Photo ![Rust](https://upload.wikimedia.org/Rust_(logo).png)\nSecond line";
    assert_eq!(
        split_note(paren_img),
        ("Photo".to_owned(), paren_img.to_owned())
    );

    let local_paren_img = "Photo ![](Screenshot (1).png)\nSecond line";
    assert_eq!(
        split_note(local_paren_img),
        ("Photo".to_owned(), local_paren_img.to_owned())
    );

    let escaped_pipe_table = "| a \\| b | c |\n| --- | --- |\n| 1 | 2 |";
    assert_eq!(
        split_note(escaped_pipe_table),
        ("a | b c".to_owned(), escaped_pipe_table.to_owned())
    );

    let escaped_backslash_link = "[C:\\\\](https://example.com)\nNotes";
    assert_eq!(
        split_note(escaped_backslash_link),
        ("C:\\".to_owned(), escaped_backslash_link.to_owned())
    );

    let mailto_code_brackets = "[`Array[T]`](mailto:dev@example.com)\nNotes";
    assert_eq!(
        split_note(mailto_code_brackets),
        ("Array[T]".to_owned(), mailto_code_brackets.to_owned())
    );

    let local_code_img = "Photo ![`Array[T]`](local.png)\nNotes";
    assert_eq!(
        split_note(local_code_img),
        ("Photo".to_owned(), local_code_img.to_owned())
    );

    let escaped_alt_img = "Photo ![Figure \\[1\\]](https://example.com/chart.png)\nNotes";
    assert_eq!(
        split_note(escaped_alt_img),
        ("Photo".to_owned(), escaped_alt_img.to_owned())
    );

    let linked_badge = "[![Figure \\[1\\]](https://img.shields.io/badge/ci-ok-green)](https://github.com/org/repo)\n\n# Project";
    assert_eq!(
        split_note(linked_badge),
        ("Project".to_owned(), linked_badge.to_owned())
    );

    let linked_icon_text =
        "[Read ![icon](https://example.com/i.png) docs](https://example.com)\nNotes";
    assert_eq!(
        split_note(linked_icon_text),
        ("Read docs".to_owned(), linked_icon_text.to_owned())
    );

    let local_linked_img = "[![](local.png)](local.md)\nNotes";
    assert_eq!(
        split_note(local_linked_img),
        ("Notes".to_owned(), local_linked_img.to_owned())
    );
}

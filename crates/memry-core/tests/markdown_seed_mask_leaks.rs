//! A mask's placeholder never reaches the seeded document.
//!
//! The seed hides constructs behind per-process placeholders while it reads,
//! as desktop's parse does (`apps/desktop/src/main/sync/mask-leaks.test.ts`
//! holds the same grid), and swaps them back once the blocks exist. Each
//! trigger sits in each place a block carries a string (a link address, an
//! image's alt and address, a code fence's language, a math block), and the
//! plan must hold the author's bytes, never a placeholder. No input holds
//! `MEMRY` or `\u{1}`, the hard-break join's mark, so any in the plan is a leak.

use memry_core::crdt::markdown_seed::{SeedInline, SeedKind, plan};

const TRIGGERS: [(&str, &str); 15] = [
    ("a hard break", "x  \ny"),
    ("a backslash break", "x\\\ny"),
    ("a mention token", "((mention:a_b_c))"),
    ("a date token", "((date:2020-01-01))"),
    ("a spaced address", "[a](u \"t\")"),
    ("an angled address", "[a](<u v>)"),
    ("an address across a hard break", "[a](u  \nv)"),
    ("a comment", "%% c %%"),
    ("an html comment", "<!-- c -->"),
    ("a comment across lines", "%% c\nd %%"),
    ("an empty-label link", "[](u)"),
    ("an empty-label link across lines", "[](u\nv)"),
    ("a details tag", "<details>"),
    ("a code span of spaces", "` `"),
    ("a code span of a space and a pipe", "` |`"),
];

const PLACES: [(&str, &str); 20] = [
    ("a link address", "[a](u{T})"),
    ("an angled link address", "[a](<u{T}>)"),
    ("a link title", "[a](u \"{T}\")"),
    ("an image alt", "![a{T}](u)"),
    ("an image address", "![a](u{T})"),
    ("an image title", "![a](u \"{T}\")"),
    ("a code fence language", "```js{T}\nx\n```"),
    ("a tilde fence language", "~~~{T}\nx\n~~~"),
    (
        "a fence language in a list item",
        "- a\n    ```{T}\n    x\n    ```",
    ),
    ("a table cell", "| a | b |\n| - | - |\n| {T} | c |"),
    ("a table cell link address", "| a |\n| - |\n| [a](u{T}) |"),
    ("a table cell image alt", "| a |\n| - |\n| ![x{T}](u) |"),
    ("a heading", "# {T}"),
    ("a quote", "> {T}"),
    ("a list item", "- {T}"),
    ("a callout title", "> [!note] {T}\n> x"),
    (
        "a toggle summary",
        "<details>\n<summary>{T}</summary>\n\nx\n\n</details>",
    ),
    ("a math block", "$$\n{T}\n$$"),
    ("link text", "[{T}](u)"),
    (
        "a code span across lines after a list item",
        "- a\nv `b\n{T}\nc`",
    ),
];

#[test]
fn no_trigger_in_any_place_leaves_a_placeholder_in_the_plan() {
    let mut leaks = Vec::new();
    for (place, template) in PLACES {
        for (trigger, text) in TRIGGERS {
            let markdown = template.replace("{T}", text);
            let seeded = plan(&markdown);
            let held = format!("{:?}", seeded.blocks);
            if held.contains("MEMRY") || held.contains("\\u{1}") {
                leaks.push(format!("{trigger} in {place}: {markdown:?}"));
            }
        }
    }
    assert!(
        leaks.is_empty(),
        "placeholders in the plan:\n{}",
        leaks.join("\n")
    );
}

fn language_of(markdown: &str) -> String {
    let seeded = plan(markdown);
    let mut found = None;
    let mut stack: Vec<_> = seeded.blocks.iter().collect();
    while let Some(block) = stack.pop() {
        if let SeedKind::CodeBlock { language } = &block.kind {
            found = Some(language.clone());
        }
        stack.extend(block.children.iter());
    }
    found.unwrap_or_else(|| panic!("no code block in {markdown:?}: {:?}", seeded.blocks))
}

#[test]
fn a_comment_in_a_fence_info_string_is_the_language_as_written() {
    assert_eq!(language_of("```%% c %%`\nx\n```"), "%% c %%`");
    assert_eq!(language_of("```js %% c %%``"), "js %% c %%``");
    assert_eq!(
        language_of("- a\n    ```%% c %%\n    x\n    ```"),
        "%% c %%"
    );
    assert_eq!(
        language_of("- a\n    ```js %% c %%\n    x\n    ```"),
        "js %% c %%"
    );
}

/// The last block's language and text, which must be a code block's.
fn last_code_block(markdown: &str) -> (String, String) {
    let seeded = plan(markdown);
    let block = seeded.blocks.last().expect("a block");
    let SeedKind::CodeBlock { language } = &block.kind else {
        panic!("no code block last in {markdown:?}: {:?}", seeded.blocks);
    };
    let text = block
        .content
        .iter()
        .map(|run| match run {
            SeedInline::Text { text, .. } => text.as_str(),
            _ => "\n",
        })
        .collect();
    (language.clone(), text)
}

#[test]
fn a_comment_on_a_ticked_fence_opener_ends_with_its_line() {
    for (markdown, language, code) in [
        ("``````<!--[``\n- y ` -->```x", "<!--[``", "- y ` -->```x"),
        ("\t``````<!--[``\n- y ` -->```x", "<!--[``", "- y ` -->```x"),
        ("- i\n```a`<!-- b\nc -->\n```", "a`<!-- b", "c -->"),
        ("```a`%% b\nc %%\nd\n```", "a`%% b", "c %%\nd"),
        ("\t```a`%% b\nc %%\n```", "a`%% b", "c %%"),
    ] {
        assert_eq!(
            last_code_block(markdown),
            (language.to_owned(), code.to_owned()),
            "{markdown:?}"
        );
    }
}

/// The parser starts a block after a heading, a rule or a fence's closing
/// line as after a blank line, so an indented ticked fence opens there, both
/// for the comment walk and for the search for a comment's close.
#[test]
fn a_ticked_fence_opens_where_a_block_ended_on_the_line_above() {
    for (markdown, language, code) in [
        ("# h\n ```a`<!-- b\nc -->\n```", "a`<!-- b", "c -->"),
        ("#\n  ```a`%% b\nc %%\nd\n```", "a`%% b", "c %%\nd"),
        ("***\n  ```a`%% b\nc %%\nd\n```", "a`%% b", "c %%\nd"),
        ("p\n---\n ```a`<!-- b\nc -->\n```", "a`<!-- b", "c -->"),
        ("# h <!-- x\n ```a` -->", "a` -->", ""),
        ("%% a\n# h\n ```b`%% c\nd\n```", "b`%% c", "d"),
        ("x <!--\n***\n ```a`\n-->", "a`", "-->"),
        ("%% a\n```\nx\n```\n ```b`%% c\nd\n```", "b`%% c", "d"),
    ] {
        assert_eq!(
            last_code_block(markdown),
            (language.to_owned(), code.to_owned()),
            "{markdown:?}"
        );
    }
}

/// The parser also starts a block under a setext `=` underline, a quote line
/// holding a heading, a list item's first line, an empty item, and a table
/// row, and reads a comment that crossed lines as one word on the line it
/// opened on, so a heading there ends its block too.
#[test]
fn a_ticked_fence_opens_under_a_line_the_parser_ends_a_block_with() {
    for (markdown, language, code) in [
        ("a\n===\n ```x`%% b\nc %%\n```", "x`%% b", "c %%"),
        ("> # h\n ```x`%% b\nc %%\n```", "x`%% b", "c %%"),
        ("- a\n ```x`<!-- b\nc -->\n```", "x`<!-- b", "c -->"),
        ("-\n ```x`%% b\nc %%\n```", "x`%% b", "c %%"),
        (
            "| a | b |\n|---|---|\n| 1 | 2 |\n  ```x`%% b\nc %%\n```",
            "x`%% b",
            "c %%",
        ),
        ("# h %% a\nb %%\n ```x`%% c\nd %%\n```", "x`%% c", "d %%"),
        ("%% a\n- i\n ```b`%% c\nd\n```", "b`%% c", "d"),
    ] {
        assert_eq!(
            last_code_block(markdown),
            (language.to_owned(), code.to_owned()),
            "{markdown:?}"
        );
    }
}

#[test]
fn an_address_across_a_hard_break_is_the_address_before_it() {
    let seeded = plan("[a](u  \nv)");
    let SeedInline::Text { marks, .. } = &seeded.blocks[0].content[0] else {
        panic!("a link run: {:?}", seeded.blocks);
    };
    assert_eq!(marks.link.as_deref(), Some("u"));
}

/// A line end inside a code span is the span's bytes, not a break, so a hard
/// break's spelling there stays code and no join mark reaches it (fz4102-74).
#[test]
fn a_hard_break_spelling_in_a_code_span_across_lines_is_the_code_blocknote_reads() {
    for (markdown, expected) in [
        ("- a\nv ```a\nword\\\nc\n  ```", "a word\\ c "),
        ("- a\nx `b\\\nc` d", "b\\ c"),
        ("`a\\\nb`", "a\\ b"),
        ("`a  \nb`", "a   b"),
    ] {
        let seeded = plan(markdown);
        let code: Vec<&str> = seeded
            .blocks
            .iter()
            .flat_map(|block| &block.content)
            .filter_map(|run| match run {
                SeedInline::Text { text, marks } if marks.code => Some(text.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(code, [expected], "{markdown:?}: {:?}", seeded.blocks);
    }
}

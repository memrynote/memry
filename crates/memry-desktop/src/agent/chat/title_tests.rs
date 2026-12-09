//! The title rules of `runtime/turn.ts:575-616`, case by case.

use super::*;

#[test]
fn a_reply_keeps_its_first_line_without_quotes_trailing_punctuation_or_space_runs() {
    assert_eq!(
        sanitize("\n  \"Weekly   Review Plan.\"\r\nsecond line"),
        Some("Weekly Review Plan".into())
    );
    assert_eq!(sanitize("`Book notes`"), Some("Book notes".into()));
    assert_eq!(sanitize("Book notes?!"), Some("Book notes".into()));
    assert_eq!(
        sanitize("'Hi'."),
        Some("Hi'".into()),
        "quotes go before punctuation"
    );
    assert_eq!(sanitize("Plan: 2026"), Some("Plan: 2026".into()));
}

#[test]
fn nothing_usable_or_the_default_title_is_no_title() {
    for reply in [
        "",
        " \n\t\n",
        "\"\"",
        "...",
        "New conversation",
        "\"New conversation.\"",
    ] {
        assert_eq!(sanitize(reply), None, "{reply:?}");
    }
}

#[test]
fn a_long_title_is_cut_at_80_utf16_units_and_trimmed() {
    let long = format!("{} tail", "a".repeat(79));
    assert_eq!(sanitize(&long), Some("a".repeat(79)));
    // A character outside the BMP is two units, and is never split.
    let emoji = format!("{}😀b", "a".repeat(79));
    assert_eq!(sanitize(&emoji), Some("a".repeat(79)));
    let exact = "é".repeat(80);
    assert_eq!(sanitize(&exact), Some(exact.clone()));
}

#[test]
fn the_fallback_is_the_first_six_words_of_the_message() {
    assert_eq!(
        fallback("plan my week from my notes please and thanks"),
        Some("plan my week from my notes".into())
    );
    assert_eq!(fallback("buy milk?"), Some("buy milk".into()));
    // `split(/\s+/)` reads leading space as an empty first word.
    assert_eq!(
        fallback("  one two three four five six"),
        Some("one two three four five".into())
    );
    assert_eq!(fallback(" \u{3000} "), None);
    assert_eq!(fallback("New   conversation"), None);
}

#[test]
fn the_prompt_is_electrons() {
    assert_eq!(
        title_prompt("plan my week", &[]),
        "Generate a short title for this memrynote Agent Chat conversation.\n\
         Rules:\n\
         - Use 2 to 6 words.\n\
         - Preserve the user language.\n\
         - Do not use quotes or trailing punctuation.\n\
         - Return only the title.\n\
         \n\
         User message: plan my week"
    );
}

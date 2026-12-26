//! Port of `packages/shared/src/code-fence-language.ts`: a code block whose
//! language holds a backtick, written back as a tilde fence.
//!
//! BlockNote fences a block with backticks and puts its language after them,
//! and CommonMark opens no backtick fence whose info string holds a backtick:
//! the language `` x `` came back as `````` `` x ``, which reads as the
//! language `x`, and the block lost two characters on every save. The language
//! is hidden behind a placeholder while BlockNote serializes and put back after
//! a tilde fence.

use std::sync::LazyLock;

use regex::Regex;
use serde_json::Value as Json;

use crate::markdown::shared::mask_word::mask_word;

static FENCE_LINE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(r"^([ >]*)(`{{3,}})MEMRYFLG{}(\d+);$", mask_word()))
        .expect("static pattern")
});

/// `hideBacktickLanguages`: each code block language that holds a backtick
/// (and no newline) replaced by a placeholder, in place. Returns the languages.
pub fn hide_backtick_languages(blocks: &mut [Json]) -> Vec<String> {
    fn walk(blocks: &mut [Json], languages: &mut Vec<String>) {
        for block in blocks {
            if let Some(Json::Array(children)) = block.get_mut("children") {
                walk(children, languages);
            }
            if block.get("type").and_then(Json::as_str) != Some("codeBlock") {
                continue;
            }
            let Some(language) = block.pointer_mut("/props/language") else {
                continue;
            };
            let Some(text) = language.as_str() else {
                continue;
            };
            if text.contains('`') && !text.contains('\n') {
                languages.push(text.to_owned());
                *language =
                    Json::String(format!("MEMRYFLG{}{};", mask_word(), languages.len() - 1));
            }
        }
    }
    let mut languages = Vec::new();
    walk(blocks, &mut languages);
    languages
}

/// `spellBacktickLanguages`: `markdown` with each placeholder fence a tilde
/// fence holding its language.
pub fn spell_backtick_languages(markdown: &str, languages: &[String]) -> String {
    if languages.is_empty() {
        return markdown.to_owned();
    }
    let mut lines: Vec<String> = markdown.split('\n').map(str::to_owned).collect();
    let mut open = 0;
    while open < lines.len() {
        let Some(found) = FENCE_LINE.captures(&lines[open]) else {
            open += 1;
            continue;
        };
        let prefix = found[1].to_owned();
        let closer = format!("{prefix}{}", &found[2]);
        let index: usize = found[3].parse().unwrap_or(usize::MAX);
        let Some(close) = lines[open + 1..]
            .iter()
            .position(|line| *line == closer)
            .map(|at| open + 1 + at)
        else {
            open += 1;
            continue;
        };
        let Some(language) = languages.get(index) else {
            open += 1;
            continue;
        };
        // A body line of tildes as long as the fence would close it.
        let longest = lines[open + 1..close]
            .iter()
            .flat_map(|line| line.split(|c| c != '~').map(str::len))
            .max()
            .unwrap_or(0);
        let tildes = "~".repeat(3.max(longest + 1));
        // A language that opens with tildes would run into the fence's own.
        let gap = if language.starts_with('~') { " " } else { "" };
        lines[open] = format!("{prefix}{tildes}{gap}{language}");
        lines[close] = format!("{prefix}{tildes}");
        open = close + 1;
    }
    lines.join("\n")
}

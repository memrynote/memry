//! `blockOpener` of `inline/markdown-escapes.ts`: where a line of a block's
//! spelling opens a block of its own at a line start.

use crate::markdown::frontmatter::js::is_js_whitespace;
use crate::markdown::schema::blocks::block_starts::{TABLE_DELIMITER, TABLE_ROW};

/// `line.search(/\S/)`.
fn first_non_space(line: &[char]) -> usize {
    line.iter()
        .position(|&c| !is_js_whitespace(c))
        .unwrap_or(usize::MAX)
}

/// `^ {0,3}([-*_])([ \t]*\1){2,}[ \t]*$`.
fn is_thematic_break(line: &[char]) -> bool {
    let spaces = line.iter().take_while(|&&c| c == ' ').count();
    let Some(&mark) = line.get(spaces).filter(|_| spaces <= 3) else {
        return false;
    };
    if !matches!(mark, '-' | '*' | '_') {
        return false;
    }
    let rest = &line[spaces + 1..];
    rest.iter().all(|&c| c == mark || c == ' ' || c == '\t')
        && rest.iter().filter(|&&c| c == mark).count() >= 2
}

/// `blockOpener`: the offset in `line` of a character that opens a block at a
/// line start, or `None`.
pub(super) fn block_opener(line: &[char], continuation: bool) -> Option<usize> {
    let at = |i: usize| line.get(i).copied();
    // `^(#{1,6}(\s|$)|-+[ \t]*$)`
    let hashes = line.iter().take_while(|&&c| c == '#').count();
    if (1..=6).contains(&hashes) && at(hashes).is_none_or(is_js_whitespace) {
        return Some(0);
    }
    let dashes = line.iter().take_while(|&&c| c == '-').count();
    if dashes > 0 && line[dashes..].iter().all(|&c| c == ' ' || c == '\t') {
        return Some(0);
    }
    if is_thematic_break(line) {
        return Some(first_non_space(line));
    }
    // `^\s{0,3}>|^\s*[-+*](\s|$)`
    let indent = line.iter().take_while(|&&c| is_js_whitespace(c)).count();
    let bullet =
        matches!(at(indent), Some('-' | '+' | '*')) && at(indent + 1).is_none_or(is_js_whitespace);
    if (indent <= 3 && at(indent) == Some('>')) || bullet {
        return Some(first_non_space(line));
    }
    // `^\[[^\]]*\]:`
    if at(0) == Some('[')
        && let Some(close) = line.iter().position(|&c| c == ']')
        && at(close + 1) == Some(':')
    {
        return Some(0);
    }
    let text: String = line.iter().collect();
    let pipe = || line.iter().position(|&c| c == '|');
    if text.contains('|') && TABLE_DELIMITER.is_match(&text) {
        return pipe();
    }
    if continuation && TABLE_ROW.is_match(&text) {
        return pipe();
    }
    // `^\s*\d+[.)](\s|$)`: the offset of the `.` or `)`.
    let digits = line[indent..]
        .iter()
        .take_while(|c| c.is_ascii_digit())
        .count();
    let mark = indent + digits;
    (digits > 0 && matches!(at(mark), Some('.' | ')')) && at(mark + 1).is_none_or(is_js_whitespace))
        .then_some(mark)
}

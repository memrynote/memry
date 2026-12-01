//! The line tests of `packages/shared/src/markdown-code.ts`'s walk:
//! `HTML_BLOCK_COMMENT` and `CONTAINER_START`.

/// `HTML_BLOCK_COMMENT`: `^(?: {0,3}(?:>[ \t]?|(?:[-*+]|\d{1,9}[.)]) {1,4}(?! )))* {0,3}<!--`.
pub(super) fn is_html_block_comment(line: &str) -> bool {
    fn from(bytes: &[u8], at: usize, failed: &mut Vec<bool>) -> bool {
        if failed[at] {
            return false;
        }
        let spaces = bytes[at..]
            .iter()
            .take_while(|b| **b == b' ')
            .count()
            .min(3);
        if bytes[at + spaces..].starts_with(b"<!--") {
            return true;
        }
        // One container marker after the indent, then the rest of the line.
        let mut p = at + spaces;
        let next = match bytes.get(p) {
            Some(b'>') => {
                p += 1;
                let mut ends = vec![p];
                if matches!(bytes.get(p), Some(b' ' | b'\t')) {
                    ends.push(p + 1);
                }
                ends
            }
            Some(b'-' | b'*' | b'+') => list_marker_end(bytes, p + 1).into_iter().collect(),
            Some(b'0'..=b'9') => {
                let digits = bytes[p..].iter().take_while(|b| b.is_ascii_digit()).count();
                if digits <= 9 && matches!(bytes.get(p + digits), Some(b'.' | b')')) {
                    list_marker_end(bytes, p + digits + 1).into_iter().collect()
                } else {
                    Vec::new()
                }
            }
            _ => Vec::new(),
        };
        for end in next {
            if from(bytes, end, failed) {
                return true;
            }
        }
        failed[at] = true;
        false
    }
    /// ` {1,4}(?! )` after a list marker ending at `at`.
    fn list_marker_end(bytes: &[u8], at: usize) -> Option<usize> {
        let run = bytes[at.min(bytes.len())..]
            .iter()
            .take_while(|b| **b == b' ')
            .count();
        (1..=4).contains(&run).then_some(at + run)
    }
    let bytes = line.as_bytes();
    from(bytes, 0, &mut vec![false; bytes.len() + 1])
}

/// `CONTAINER_START`: a list item or footnote definition opener.
pub(super) fn is_container_start(line: &str) -> bool {
    let bytes = line.as_bytes();
    let spaces = bytes.iter().take_while(|b| **b == b' ').count().min(3);
    let rest = &line[spaces..];
    let after = match rest.as_bytes().first() {
        Some(b'-' | b'*' | b'+') => &rest[1..],
        Some(b'0'..=b'9') => {
            let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
            if digits > 9 || !matches!(rest.as_bytes().get(digits), Some(b'.' | b')')) {
                return false;
            }
            &rest[digits + 1..]
        }
        Some(b'[') if rest[1..].starts_with('^') => {
            let label = &rest[2..];
            let len = label
                .find(|c: char| c == ']' || crate::markdown::frontmatter::js::is_js_whitespace(c))
                .unwrap_or(label.len());
            if len == 0 || !label[len..].starts_with("]:") {
                return false;
            }
            &label[len + 2..]
        }
        _ => return false,
    };
    after.is_empty()
        || after
            .chars()
            .next()
            .is_some_and(crate::markdown::frontmatter::js::is_js_whitespace)
}

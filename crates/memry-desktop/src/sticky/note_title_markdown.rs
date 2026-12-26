//! Inline markdown and link scanners used by [`super`] when deriving sticky note titles.

use memry_core::markdown::frontmatter::js_trim;

pub(super) fn collapse_whitespace(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut in_ws = false;
    for ch in text.chars() {
        if ch.is_whitespace() {
            if !out.is_empty() {
                in_ws = true;
            }
        } else {
            if in_ws {
                out.push(' ');
                in_ws = false;
            }
            out.push(ch);
        }
    }
    out
}

fn contains_http_scheme(text: &str) -> bool {
    let bytes = text.as_bytes();
    bytes.windows(7).any(|w| w.eq_ignore_ascii_case(b"http://"))
        || bytes
            .windows(8)
            .any(|w| w.eq_ignore_ascii_case(b"https://"))
}

pub(super) fn contains_url_or_link(line: &str) -> bool {
    if contains_http_scheme(line) {
        return true;
    }
    let bytes = line.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'!' && bytes.get(i + 1) == Some(&b'[') {
            if bytes.get(i + 2) == Some(&b'[') && scan_wikilink(line, i + 1).is_some() {
                return true;
            }
            if scan_markdown_image(line, i).is_some() {
                return true;
            }
            i += 1;
            continue;
        }
        if bytes[i] != b'[' {
            i += 1;
            continue;
        }
        if bytes.get(i + 1) == Some(&b'[') {
            if let Some((close, _)) = scan_wikilink(line, i) {
                if close > i + 4 {
                    return true;
                }
                i = close;
                continue;
            }
        } else if scan_markdown_link(line, i).is_some() {
            return true;
        }
        i += 1;
    }
    false
}

fn scan_wikilink(text: &str, start: usize) -> Option<(usize, String)> {
    let bytes = text.as_bytes();
    let mut j = start + 2;
    while j < bytes.len() {
        match bytes[j] {
            b'[' | b'\n' => return None,
            b']' if bytes.get(j + 1) == Some(&b']') => {
                let inner = &text[start + 2..j];
                if inner.is_empty() {
                    return None;
                }
                return Some((j + 2, wiki_link_label(inner)));
            }
            b']' => return None,
            _ => j += 1,
        }
    }
    None
}

fn wiki_link_label(inner: &str) -> String {
    let (target, alias) = match inner.split_once('|') {
        Some((t, a)) => (t, Some(a)),
        None => (inner, None),
    };
    if let Some(alias) = alias {
        let trimmed = js_trim(alias);
        if !trimmed.is_empty() {
            return trimmed.to_owned();
        }
    }
    let raw = js_trim(target);
    match raw.find('#') {
        None => raw.to_owned(),
        Some(hash) => {
            let note = js_trim(&raw[..hash]);
            if !note.is_empty() {
                note.to_owned()
            } else {
                js_trim(raw[hash + 1..].rsplit('#').next().unwrap_or("")).to_owned()
            }
        }
    }
}

fn strip_nested_images_and_unescape(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = String::with_capacity(raw.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'!'
            && bytes.get(i + 1) == Some(&b'[')
            && let Some(end) = scan_markdown_image(raw, i)
        {
            i = end;
            continue;
        }
        if bytes[i] == b'\\' && matches!(bytes.get(i + 1), Some(b'\\' | b'[' | b']')) {
            out.push(bytes[i + 1] as char);
            i += 2;
            continue;
        }
        let Some(ch) = raw[i..].chars().next() else {
            break;
        };
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn scan_bracket_end(text: &str, start: usize, allow_images: bool) -> Option<usize> {
    let bytes = text.as_bytes();
    let mut j = start;
    while j < bytes.len() {
        if allow_images
            && bytes[j] == b'!'
            && bytes.get(j + 1) == Some(&b'[')
            && let Some(end) = scan_markdown_image(text, j)
        {
            j = end;
            continue;
        }
        match bytes[j] {
            b'\\' if matches!(bytes.get(j + 1), Some(b'\\' | b'[' | b']')) => j += 2,
            b'`' => {
                let ticks = bytes[j..].iter().take_while(|&&b| b == b'`').count();
                let inner_start = j + ticks;
                if let Some(close) = find_matching_backticks(bytes, inner_start, ticks)
                    && !bytes[inner_start..close].contains(&b'\n')
                {
                    j = close + ticks;
                } else {
                    j = inner_start;
                }
            }
            b'[' | b'\n' => return None,
            b']' => return Some(j),
            _ => j += 1,
        }
    }
    None
}

fn scan_markdown_link(text: &str, start: usize) -> Option<(usize, String)> {
    let bytes = text.as_bytes();
    let j = scan_bracket_end(text, start + 1, true)?;
    if j == start + 1 || bytes.get(j + 1) != Some(&b'(') {
        return None;
    }
    let label = &text[start + 1..j];
    let mut k = j + 2;
    let mut paren_depth = 0usize;
    while k < bytes.len() {
        match bytes[k] {
            b'(' => {
                paren_depth += 1;
                k += 1;
            }
            b')' if paren_depth > 0 => {
                paren_depth -= 1;
                k += 1;
            }
            b')' => return (k > j + 2).then(|| (k + 1, strip_nested_images_and_unescape(label))),
            b'\n' => return None,
            b if b.is_ascii_whitespace() => return None,
            _ => k += 1,
        }
    }
    None
}

fn scan_markdown_image(text: &str, start: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    let j = scan_bracket_end(text, start + 2, false)?;
    if bytes.get(j + 1) != Some(&b'(') {
        return None;
    }
    let mut k = j + 2;
    let mut paren_depth = 0usize;
    while k < bytes.len() {
        match bytes[k] {
            b'(' => {
                paren_depth += 1;
                k += 1;
            }
            b')' if paren_depth > 0 => {
                paren_depth -= 1;
                k += 1;
            }
            b')' => return Some(k + 1),
            b'\n' => return None,
            _ => k += 1,
        }
    }
    None
}

fn strip_links_and_wikilinks(segment: &str) -> String {
    let bytes = segment.as_bytes();
    let mut out = String::with_capacity(segment.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'!' && bytes.get(i + 1) == Some(&b'[') {
            if bytes.get(i + 2) == Some(&b'[')
                && let Some((end, label)) = scan_wikilink(segment, i + 1)
            {
                out.push_str(&label);
                i = end;
                continue;
            }
            if let Some(end) = scan_markdown_image(segment, i) {
                i = end;
                continue;
            }
        } else if bytes[i] == b'[' {
            if bytes.get(i + 1) == Some(&b'[') {
                if let Some((end, label)) = scan_wikilink(segment, i) {
                    out.push_str(&label);
                    i = end;
                    continue;
                }
            } else if let Some((end, label)) = scan_markdown_link(segment, i) {
                out.push_str(&label);
                i = end;
                continue;
            }
        }
        let Some(ch) = segment[i..].chars().next() else {
            break;
        };
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn is_word_char(ch: char) -> bool {
    ch.is_alphanumeric() || ch == '_'
}

fn strip_delimited(text: &str, marker: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut pos = 0;
    while let Some(rel_open) = text[pos..].find(marker) {
        let open = pos + rel_open;
        out.push_str(&text[pos..open]);
        let inner_start = open + marker.len();
        let Some(rel_close) = text[inner_start..].find(marker) else {
            out.push_str(&text[open..]);
            return out;
        };
        let close = inner_start + rel_close;
        let inner = &text[inner_start..close];
        let valid = !inner.is_empty()
            && !inner.starts_with(char::is_whitespace)
            && !inner.ends_with(char::is_whitespace);
        if valid {
            out.push_str(inner);
            pos = close + marker.len();
        } else {
            out.push_str(marker);
            pos = inner_start;
        }
    }
    out.push_str(&text[pos..]);
    out
}

fn strip_word_bounded_delimited(text: &str, marker: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut pos = 0;
    while let Some(rel_open) = text[pos..].find(marker) {
        let open = pos + rel_open;
        out.push_str(&text[pos..open]);
        let inner_start = open + marker.len();
        let prev_is_word = text[..open].chars().next_back().is_some_and(is_word_char);
        if prev_is_word || text[inner_start..].starts_with(char::is_whitespace) {
            out.push_str(marker);
            pos = inner_start;
            continue;
        }
        let mut scan = inner_start;
        let mut matched_close: Option<usize> = None;
        while let Some(rel_close) = text[scan..].find(marker) {
            let close = scan + rel_close;
            let after_close = close + marker.len();
            let next_is_word = text[after_close..].chars().next().is_some_and(is_word_char);
            let inner = &text[inner_start..close];
            if !inner.is_empty() && !inner.ends_with(char::is_whitespace) && !next_is_word {
                matched_close = Some(close);
                break;
            }
            scan = after_close;
        }
        match matched_close {
            Some(close) => {
                out.push_str(&text[inner_start..close]);
                pos = close + marker.len();
            }
            None => {
                out.push_str(&text[open..]);
                return out;
            }
        }
    }
    out.push_str(&text[pos..]);
    out
}

fn strip_prose_formatting(segment: &str) -> String {
    let without_links = strip_links_and_wikilinks(segment);
    let s = strip_delimited(&without_links, "***");
    let s = strip_word_bounded_delimited(&s, "___");
    let s = strip_delimited(&s, "**");
    let s = strip_word_bounded_delimited(&s, "__");
    let s = strip_delimited(&s, "~~");
    let s = strip_delimited(&s, "==");
    let s = strip_delimited(&s, "*");
    strip_word_bounded_delimited(&s, "_")
}

fn find_matching_backticks(bytes: &[u8], start: usize, ticks: usize) -> Option<usize> {
    let mut i = start;
    while i < bytes.len() {
        if bytes[i] == b'`' {
            let run = bytes[i..].iter().take_while(|&&b| b == b'`').count();
            if run == ticks {
                return Some(i);
            }
            i += run;
        } else {
            i += 1;
        }
    }
    None
}

pub(super) fn strip_inline_markdown(line: &str) -> String {
    // Mask code spans (including multi-backtick fences) with two unused Private
    // Use Area sentinels before stripping links and emphasis so `[`code`](url)`
    // and **`sticky_send`** strip cleanly while identifiers like `__init__`
    // stay verbatim.
    let mut unused = ('\u{E000}'..='\u{F8FF}').filter(|&c| !line.contains(c));
    let (Some(open_mark), Some(close_mark)) = (unused.next(), unused.next()) else {
        return collapse_whitespace(&strip_prose_formatting(line));
    };

    let bytes = line.as_bytes();
    let mut masked = String::with_capacity(line.len());
    let mut spans: Vec<&str> = Vec::new();
    let mut pos = 0;
    while pos < bytes.len() {
        if bytes[pos] == b'`' {
            let ticks = bytes[pos..].iter().take_while(|&&b| b == b'`').count();
            let inner_start = pos + ticks;
            if let Some(close) = find_matching_backticks(bytes, inner_start, ticks) {
                let mut inner = &line[inner_start..close];
                if inner.len() >= 2
                    && inner.starts_with(' ')
                    && inner.ends_with(' ')
                    && inner.bytes().any(|b| b != b' ')
                {
                    inner = &inner[1..inner.len() - 1];
                }
                let idx = spans.len();
                spans.push(inner);
                masked.push(open_mark);
                masked.push_str(&idx.to_string());
                masked.push(close_mark);
                pos = close + ticks;
                continue;
            }
            masked.push_str(&line[pos..inner_start]);
            pos = inner_start;
            continue;
        }
        let Some(ch) = line[pos..].chars().next() else {
            break;
        };
        masked.push(ch);
        pos += ch.len_utf8();
    }

    let stripped = strip_prose_formatting(&masked);
    if spans.is_empty() {
        return collapse_whitespace(&stripped);
    }

    let mut restored = String::with_capacity(stripped.len());
    let mut rest = stripped.as_str();
    while let Some(start) = rest.find(open_mark) {
        restored.push_str(&rest[..start]);
        let after_open = &rest[start + open_mark.len_utf8()..];
        let Some(end) = after_open.find(close_mark) else {
            restored.push_str(&rest[start..]);
            rest = "";
            break;
        };
        if let Ok(idx) = after_open[..end].parse::<usize>()
            && let Some(code) = spans.get(idx)
        {
            restored.push_str(code);
        }
        rest = &after_open[end + close_mark.len_utf8()..];
    }
    restored.push_str(rest);
    collapse_whitespace(&restored)
}

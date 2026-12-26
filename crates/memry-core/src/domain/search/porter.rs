//! SQLite FTS5 `porter unicode61` token folding and Porter1 stemmer.
//!
//! Used by [`super::snippet`] to match query tokens against a bounded window of
//! raw document text in Rust, avoiding SQLite FTS5's `snippet()` full-column
//! re-tokenization.

use unicode_normalization::UnicodeNormalization as _;

/// Folds `token` into `out` following SQLite FTS5's default `unicode61` rules
/// (case-fold + `remove_diacritics 1`), appending to `out`.
pub(super) fn unicode61_fold_into(token: &str, out: &mut String) {
    out.clear();
    if token.is_ascii() {
        out.reserve(token.len());
        for &b in token.as_bytes() {
            out.push(b.to_ascii_lowercase() as char);
        }
        return;
    }
    for c in token.chars() {
        if ('\u{0300}'..='\u{036F}').contains(&c) {
            continue;
        }
        if c == '\u{03C2}' {
            out.push('\u{03C3}');
        } else if matches!(
            c,
            '\u{00C0}'..='\u{024F}' | '\u{1E00}'..='\u{1EFF}' | '\u{212A}'..='\u{212B}'
        ) {
            for d in c.nfd() {
                if !('\u{0300}'..='\u{036F}').contains(&d) {
                    out.extend(d.to_lowercase());
                }
            }
        } else {
            out.extend(c.to_lowercase());
        }
    }
}

/// Applies SQLite FTS5's `porter unicode61` normalization (fold + ASCII Porter1
/// stem) to `token` into `out`.
pub(super) fn fold_and_stem_into(token: &str, out: &mut String) {
    unicode61_fold_into(token, out);
    porter_stem_in_place(out);
}

/// Classic Martin Porter (1980) English stemmer matching SQLite's `fts5_porter.c`.
/// Non-ASCII words and words shorter than 3 bytes are left untouched.
pub(super) fn porter_stem_in_place(word: &mut String) {
    let bytes = word.as_bytes();
    if bytes.len() <= 2 || !bytes.iter().all(|b| b.is_ascii_lowercase()) {
        return;
    }
    let mut b = std::mem::take(word).into_bytes();

    // Step 1a
    if ends_with(&b, b"sses") || ends_with(&b, b"ies") {
        b.truncate(b.len() - 2);
    } else if !ends_with(&b, b"ss") && ends_with(&b, b"s") {
        b.pop();
    }

    // Step 1b
    let mut step1b_extra = false;
    if ends_with(&b, b"eed") {
        let stem_len = b.len() - 3;
        if measure(&b[..stem_len]) > 0 {
            b.pop();
        }
    } else if ends_with(&b, b"ed") && has_vowel(&b[..b.len() - 2]) {
        b.truncate(b.len() - 2);
        step1b_extra = true;
    } else if ends_with(&b, b"ing") && has_vowel(&b[..b.len() - 3]) {
        b.truncate(b.len() - 3);
        step1b_extra = true;
    }

    if step1b_extra {
        if ends_with(&b, b"at") || ends_with(&b, b"bl") || ends_with(&b, b"iz") {
            b.push(b'e');
        } else if ends_double_consonant(&b) {
            let last = *b.last().unwrap();
            if last != b'l' && last != b's' && last != b'z' {
                b.pop();
            }
        } else if measure(&b) == 1 && ends_cvc(&b) {
            b.push(b'e');
        }
    }

    // Step 1c
    if ends_with(&b, b"y") && has_vowel(&b[..b.len() - 1]) {
        *b.last_mut().unwrap() = b'i';
    }

    // Step 2
    const STEP2: &[(&[u8], &[u8])] = &[
        (b"ational", b"ate"),
        (b"tional", b"tion"),
        (b"enci", b"ence"),
        (b"anci", b"ance"),
        (b"izer", b"ize"),
        (b"bli", b"ble"),
        (b"alli", b"al"),
        (b"entli", b"ent"),
        (b"eli", b"e"),
        (b"ousli", b"ous"),
        (b"ization", b"ize"),
        (b"ation", b"ate"),
        (b"ator", b"ate"),
        (b"alism", b"al"),
        (b"iveness", b"ive"),
        (b"fulness", b"ful"),
        (b"ousness", b"ous"),
        (b"aliti", b"al"),
        (b"iviti", b"ive"),
        (b"biliti", b"ble"),
        (b"logi", b"log"),
    ];
    for &(suffix, replacement) in STEP2 {
        if ends_with(&b, suffix) {
            let stem_len = b.len() - suffix.len();
            if measure(&b[..stem_len]) > 0 {
                b.truncate(stem_len);
                b.extend_from_slice(replacement);
            }
            break;
        }
    }

    // Step 3
    const STEP3: &[(&[u8], &[u8])] = &[
        (b"icate", b"ic"),
        (b"ative", b""),
        (b"alize", b"al"),
        (b"iciti", b"ic"),
        (b"ical", b"ic"),
        (b"ful", b""),
        (b"ness", b""),
    ];
    for &(suffix, replacement) in STEP3 {
        if ends_with(&b, suffix) {
            let stem_len = b.len() - suffix.len();
            if measure(&b[..stem_len]) > 0 {
                b.truncate(stem_len);
                b.extend_from_slice(replacement);
            }
            break;
        }
    }

    // Step 4
    const STEP4: &[&[u8]] = &[
        b"al", b"ance", b"ence", b"er", b"ic", b"able", b"ible", b"ant", b"ement", b"ment", b"ent",
        b"ion", b"ou", b"ism", b"ate", b"iti", b"ous", b"ive", b"ize",
    ];
    for &suffix in STEP4 {
        if ends_with(&b, suffix) {
            let stem_len = b.len() - suffix.len();
            if suffix == b"ion" && stem_len > 0 && !matches!(b[stem_len - 1], b's' | b't') {
                continue;
            }
            if measure(&b[..stem_len]) > 1 {
                b.truncate(stem_len);
            }
            break;
        }
    }

    // Step 5a
    if ends_with(&b, b"e") {
        let stem = &b[..b.len() - 1];
        let m = measure(stem);
        if m > 1 || (m == 1 && !ends_cvc(stem)) {
            b.pop();
        }
    }

    // Step 5b
    if measure(&b) > 1 && ends_double_consonant(&b) && b.last() == Some(&b'l') {
        b.pop();
    }

    // Safety: `b` started as ASCII lowercase and only had ASCII lowercase bytes pushed/popped.
    *word = String::from_utf8(b).expect("ASCII stem");
}

fn ends_with(word: &[u8], suffix: &[u8]) -> bool {
    word.len() >= suffix.len() && &word[word.len() - suffix.len()..] == suffix
}

fn is_consonant(word: &[u8], i: usize) -> bool {
    match word[i] {
        b'a' | b'e' | b'i' | b'o' | b'u' => false,
        b'y' => i == 0 || !is_consonant(word, i - 1),
        _ => true,
    }
}

/// Number of VC (vowel-consonant) sequences in `word`.
fn measure(word: &[u8]) -> usize {
    let mut n = 0;
    let mut i = 0;
    let len = word.len();
    while i < len && is_consonant(word, i) {
        i += 1;
    }
    while i < len {
        while i < len && !is_consonant(word, i) {
            i += 1;
        }
        if i >= len {
            break;
        }
        n += 1;
        while i < len && is_consonant(word, i) {
            i += 1;
        }
    }
    n
}

fn has_vowel(word: &[u8]) -> bool {
    (0..word.len()).any(|i| !is_consonant(word, i))
}

fn ends_double_consonant(word: &[u8]) -> bool {
    let len = word.len();
    len >= 2 && word[len - 1] == word[len - 2] && is_consonant(word, len - 1)
}

fn ends_cvc(word: &[u8]) -> bool {
    let len = word.len();
    if len < 3 {
        return false;
    }
    let last = word[len - 1];
    !matches!(last, b'w' | b'x' | b'y')
        && is_consonant(word, len - 1)
        && !is_consonant(word, len - 2)
        && is_consonant(word, len - 3)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stem(s: &str) -> String {
        let mut out = String::new();
        fold_and_stem_into(s, &mut out);
        out
    }

    #[test]
    fn matches_sqlite_fts5_porter_unicode61_equivalences() {
        assert_eq!(stem("engineering"), stem("engines"));
        assert_eq!(stem("engineering"), stem("engineer"));
        assert_eq!(stem("running"), stem("run"));
        assert_eq!(stem("generously"), stem("generous"));
        assert_eq!(stem("communism"), stem("commune"));
        assert_eq!(stem("creating"), stem("create"));
        assert_eq!(stem("cities"), stem("city"));
        assert_eq!(stem("amortization"), stem("amortize"));
        assert_eq!(stem("relational"), stem("relate"));
        assert_eq!(stem("effectiveness"), stem("effective"));
        assert_eq!(stem("şifre"), stem("sifre"));
        assert_eq!(stem("naïve"), stem("naive"));
        assert_eq!(stem("İstanbul"), stem("istanbul"));
        assert_eq!(stem("οδυσσευς"), stem("ΟΔΥΣΣΕΥΣ"));
        assert!(stem("日本語の勉強").starts_with(&stem("日本語")));
    }
}

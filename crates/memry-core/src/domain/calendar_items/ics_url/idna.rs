//! WHATWG domain-to-ASCII (UTS 46 ToASCII, non-transitional, no STD3 rules,
//! no hyphen or DNS-length checks) and RFC 3492 Punycode.
//!
//! UTS 46 maps a code point by NFKC case folding, with exceptions held in its
//! data table, which this crate does not carry. This module maps by NFKC,
//! then lower case, then NFC, and returns `None` for every code point where
//! that is known to differ from the table or where the table adds a check
//! this module cannot run (see `unsure`). `None` refuses a link desktop
//! takes; a different string would be a second source row for it.

use unicode_normalization::UnicodeNormalization as _;
use unicode_normalization::char::is_combining_mark;

const BASE: u32 = 36;
const T_MIN: u32 = 1;
const T_MAX: u32 = 26;
const SKEW: u32 = 38;
const DAMP: u32 = 700;
const INITIAL_BIAS: u32 = 72;
const INITIAL_N: u32 = 128;

pub(super) fn to_ascii(domain: &str) -> Option<String> {
    if domain.is_ascii() && !domain.split('.').any(is_ace) {
        return Some(domain.to_ascii_lowercase());
    }
    let mut premapped = String::with_capacity(domain.len());
    for c in domain.chars() {
        match c {
            // Ideographic, full-width and half-width full stops separate labels.
            '\u{3002}' | '\u{FF0E}' | '\u{FF61}' => premapped.push('.'),
            c if unsure(c) => return None,
            c => premapped.push(c),
        }
    }
    let lowered: String = premapped.nfkc().flat_map(char::to_lowercase).collect();
    let mapped: String = lowered.nfc().collect();
    let labels = mapped
        .split('.')
        .map(label_to_ascii)
        .collect::<Option<Vec<_>>>()?;
    Some(labels.join("."))
}

fn is_ace(label: &str) -> bool {
    label
        .get(..4)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("xn--"))
}

fn label_to_ascii(label: &str) -> Option<String> {
    if label.is_ascii() {
        if is_ace(label) {
            valid_ace(&label[4..])?;
        }
        return Some(label.to_owned());
    }
    let first = label.chars().next()?;
    if is_combining_mark(first) || is_ace(label) || label.chars().any(unsure) {
        return None;
    }
    Some(format!("xn--{}", encode(label)?))
}

/// A label written as `xn--…` stays as written (lower case) when it decodes
/// to a non-ASCII label of code points UTS 46 keeps as they are.
fn valid_ace(punycode: &str) -> Option<()> {
    let decoded = decode(punycode)?;
    let first = decoded.chars().next()?;
    let keeps = |c: char| {
        !refused(c)
            && (c.to_lowercase().eq(std::iter::once(c)) || cherokee(c))
            && std::iter::once(c).nfkc().eq(std::iter::once(c))
    };
    (!decoded.is_ascii()
        && !is_combining_mark(first)
        && decoded.chars().all(keeps)
        && decoded.nfc().eq(decoded.chars()))
    .then_some(())
}

/// Code points UTS 46 refuses: controls, white space, private use, format
/// characters, the default ignorables it drops or checks under CONTEXTJ, and
/// anything NFKC turns into a full stop other than the three that separate
/// labels.
fn refused(c: char) -> bool {
    c.is_control()
        || c.is_whitespace()
        || matches!(c,
            '\u{AD}' | '\u{34F}' | '\u{61C}' | '\u{115F}'..='\u{1160}' | '\u{17B4}'..='\u{17B5}'
            | '\u{180B}'..='\u{180F}' | '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}'
            | '\u{2060}'..='\u{206F}' | '\u{2FF0}'..='\u{2FFF}' | '\u{3164}' | '\u{31EF}'
            | '\u{FE00}'..='\u{FE0F}' | '\u{FEFF}' | '\u{FFA0}' | '\u{FFF0}'..='\u{FFFD}'
            | '\u{110BD}' | '\u{110CD}' | '\u{13430}'..='\u{1343F}' | '\u{1BCA0}'..='\u{1BCA3}'
            | '\u{1D173}'..='\u{1D17A}' | '\u{E0000}'..='\u{E0FFF}'
            | '\u{E000}'..='\u{F8FF}' | '\u{F0000}'..='\u{10FFFF}')
        || (!c.is_ascii()
            && !matches!(c, '\u{3002}' | '\u{FF0E}' | '\u{FF61}')
            && std::iter::once(c)
                .nfkc()
                .any(|part| matches!(part, '.' | '\u{3002}')))
}

fn cherokee(c: char) -> bool {
    matches!(c, '\u{13A0}'..='\u{13FF}' | '\u{AB70}'..='\u{ABBF}')
}

/// Where NFKC + lower case is not UTS 46's answer: right-to-left scripts
/// (the Bidi rule), Cherokee and the old Cyrillic letter forms (case folding
/// differs from lower case), capital sharp s (`ß` or `ss` by Unicode
/// version), the iota subscript (folds to `ι`) and compatibility forms of
/// the final sigma (fold to `σ`).
fn unsure(c: char) -> bool {
    refused(c)
        || cherokee(c)
        || matches!(c,
            '\u{590}'..='\u{8FF}' | '\u{FB1D}'..='\u{FDFF}' | '\u{FE70}'..='\u{FEFF}'
            | '\u{10800}'..='\u{10FFF}' | '\u{1E800}'..='\u{1EFFF}'
            | '\u{1C80}'..='\u{1C8F}' | '\u{1E9E}')
        || std::iter::once(c).nfd().any(|part| part == '\u{345}')
        || (c != '\u{3C2}' && std::iter::once(c).nfkc().any(|part| part == '\u{3C2}'))
}

fn threshold(k: u32, bias: u32) -> u32 {
    if k <= bias {
        T_MIN
    } else if k >= bias + T_MAX {
        T_MAX
    } else {
        k - bias
    }
}

fn adapt(delta: u32, points: u32, first: bool) -> u32 {
    let mut delta = if first { delta / DAMP } else { delta / 2 };
    delta += delta / points;
    let mut k = 0;
    while delta > ((BASE - T_MIN) * T_MAX) / 2 {
        delta /= BASE - T_MIN;
        k += BASE;
    }
    k + (BASE - T_MIN + 1) * delta / (delta + SKEW)
}

fn encode(label: &str) -> Option<String> {
    let input: Vec<u32> = label.chars().map(u32::from).collect();
    let mut out: String = label.chars().filter(char::is_ascii).collect();
    let basic = u32::try_from(out.len()).ok()?;
    let total = u32::try_from(input.len()).ok()?;
    if basic > 0 {
        out.push('-');
    }
    let (mut n, mut delta, mut bias, mut handled) = (INITIAL_N, 0u32, INITIAL_BIAS, basic);
    while handled < total {
        let next = input.iter().copied().filter(|c| *c >= n).min()?;
        delta = delta.checked_add((next - n).checked_mul(handled + 1)?)?;
        n = next;
        for &c in &input {
            if c < n {
                delta = delta.checked_add(1)?;
            }
            if c == n {
                let mut q = delta;
                let mut k = BASE;
                loop {
                    let t = threshold(k, bias);
                    if q < t {
                        break;
                    }
                    out.push(digit(t + (q - t) % (BASE - t))?);
                    q = (q - t) / (BASE - t);
                    k += BASE;
                }
                out.push(digit(q)?);
                bias = adapt(delta, handled + 1, handled == basic);
                delta = 0;
                handled += 1;
            }
        }
        delta = delta.checked_add(1)?;
        n = n.checked_add(1)?;
    }
    Some(out)
}

/// 0 to 25 are `a` to `z`, 26 to 35 are `0` to `9`.
fn digit(value: u32) -> Option<char> {
    if value < 26 {
        char::from_digit(value + 10, BASE)
    } else {
        char::from_digit(value - 26, 10)
    }
}

fn decode(input: &str) -> Option<String> {
    let (basic, extended) = match input.rfind('-') {
        Some(at) => (&input[..at], &input[at + 1..]),
        None => ("", input),
    };
    let mut out: Vec<char> = basic.chars().collect();
    let (mut n, mut i, mut bias) = (INITIAL_N, 0u32, INITIAL_BIAS);
    let mut digits = extended.bytes().peekable();
    while digits.peek().is_some() {
        let start = i;
        let mut weight = 1u32;
        let mut k = BASE;
        loop {
            let value = match digits.next()? {
                byte @ b'a'..=b'z' => u32::from(byte - b'a'),
                byte @ b'A'..=b'Z' => u32::from(byte - b'A'),
                byte @ b'0'..=b'9' => u32::from(byte - b'0') + 26,
                _ => return None,
            };
            i = i.checked_add(value.checked_mul(weight)?)?;
            let t = threshold(k, bias);
            if value < t {
                break;
            }
            weight = weight.checked_mul(BASE - t)?;
            k += BASE;
        }
        let length = u32::try_from(out.len() + 1).ok()?;
        bias = adapt(i - start, length, start == 0);
        n = n.checked_add(i / length)?;
        i %= length;
        out.insert(usize::try_from(i).ok()?, char::from_u32(n)?);
        i += 1;
    }
    Some(out.into_iter().collect())
}

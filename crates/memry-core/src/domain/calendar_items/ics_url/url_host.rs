//! The WHATWG host parser for a special scheme: an `[IPv6]` literal, an IPv4
//! address in every form `new URL` reads (`127.1`, `0x7f.1`, `010.0.0.1`), or
//! a domain through domain-to-ASCII (`super::idna`).

use std::net::Ipv4Addr;

use super::idna;

/// `None` where `new URL` throws, and where `idna::to_ascii` cannot be sure
/// of UTS 46's answer.
pub(super) fn parse(input: &str) -> Option<String> {
    if let Some(inner) = input.strip_prefix('[') {
        return ipv6(inner.strip_suffix(']')?)
            .map(|address| format!("[{}]", serialize_ipv6(address)));
    }
    let domain = String::from_utf8(percent_decode(input)).ok()?;
    let ascii = idna::to_ascii(&domain)?;
    if ascii.is_empty() || ascii.bytes().any(forbidden_in_domain) {
        return None;
    }
    if ends_in_number(&ascii) {
        return ipv4(&ascii).map(|address| Ipv4Addr::from(address).to_string());
    }
    Some(ascii)
}

fn percent_decode(input: &str) -> Vec<u8> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        let escaped = (bytes[at] == b'%')
            .then(|| bytes.get(at + 1..at + 3))
            .flatten()
            .and_then(|pair| std::str::from_utf8(pair).ok())
            .filter(|pair| pair.bytes().all(|b| b.is_ascii_hexdigit()))
            .and_then(|pair| u8::from_str_radix(pair, 16).ok());
        match escaped {
            Some(byte) => {
                out.push(byte);
                at += 3;
            }
            None => {
                out.push(bytes[at]);
                at += 1;
            }
        }
    }
    out
}

/// Forbidden domain code points: C0 controls, space, `#%/:<>?@[\]^|` and DEL.
fn forbidden_in_domain(byte: u8) -> bool {
    byte <= b' ' || byte == 0x7F || b"#%/:<>?@[\\]^|".contains(&byte)
}

/// The ends-in-a-number checker: the last label (a trailing `.` aside) is
/// all digits or an IPv4 number, so the host must parse as IPv4.
fn ends_in_number(host: &str) -> bool {
    let mut parts: Vec<&str> = host.split('.').collect();
    if parts.len() > 1 && parts.last() == Some(&"") {
        parts.pop();
    }
    let last = parts.last().copied().unwrap_or("");
    (!last.is_empty() && last.bytes().all(|b| b.is_ascii_digit())) || ipv4_number(last).is_some()
}

/// `0x` is hexadecimal, a leading `0` octal; saturates, as anything past
/// `u32` is refused by the caller anyway.
fn ipv4_number(part: &str) -> Option<u64> {
    if part.is_empty() {
        return None;
    }
    let (digits, radix) = match part.strip_prefix("0x").or_else(|| part.strip_prefix("0X")) {
        Some(hex) => (hex, 16),
        None if part.len() > 1 && part.starts_with('0') => (&part[1..], 8),
        None => (part, 10),
    };
    digits.chars().try_fold(0u64, |value, c| {
        let digit = c.to_digit(radix)?;
        Some(
            value
                .saturating_mul(u64::from(radix))
                .saturating_add(u64::from(digit)),
        )
    })
}

/// Up to four parts; every part but the last is a byte, the last fills the
/// bytes that remain (`1.2.3` is `1.2.0.3`).
fn ipv4(host: &str) -> Option<u32> {
    let mut parts: Vec<&str> = host.split('.').collect();
    if parts.len() > 1 && parts.last() == Some(&"") {
        parts.pop();
    }
    if parts.len() > 4 {
        return None;
    }
    let numbers = parts
        .iter()
        .map(|part| ipv4_number(part))
        .collect::<Option<Vec<u64>>>()?;
    let (last, leading) = numbers.split_last()?;
    if leading.iter().any(|number| *number > 255) {
        return None;
    }
    let remaining_bits = 8 * (4 - leading.len());
    if *last >= 1u64 << remaining_bits {
        return None;
    }
    let high = leading
        .iter()
        .enumerate()
        .fold(0u64, |address, (index, number)| {
            address | (number << (8 * (3 - index)))
        });
    u32::try_from(high | last).ok()
}

/// The WHATWG IPv6 parser: eight pieces, one `::`, and a dotted IPv4 tail.
fn ipv6(input: &str) -> Option<[u16; 8]> {
    let text = input.as_bytes();
    let mut address = [0u16; 8];
    let (mut piece, mut compress, mut at) = (0usize, None, 0usize);
    if text.first() == Some(&b':') {
        if text.get(1) != Some(&b':') {
            return None;
        }
        (piece, compress, at) = (1, Some(1), 2);
    }
    while at < text.len() {
        if piece == 8 {
            return None;
        }
        if text[at] == b':' {
            if compress.is_some() {
                return None;
            }
            at += 1;
            piece += 1;
            compress = Some(piece);
            continue;
        }
        let (mut value, mut length) = (0u16, 0usize);
        while length < 4 {
            let Some(digit) = text.get(at).and_then(|b| char::from(*b).to_digit(16)) else {
                break;
            };
            value = value * 16 + u16::try_from(digit).ok()?;
            at += 1;
            length += 1;
        }
        match text.get(at) {
            Some(b'.') => {
                if length == 0 || piece > 6 {
                    return None;
                }
                ipv4_tail(&text[at - length..], &mut address, piece)?;
                piece += 2;
                return finish_ipv6(address, piece, compress);
            }
            Some(b':') => {
                at += 1;
                if at == text.len() {
                    return None;
                }
            }
            Some(_) => return None,
            None => {}
        }
        address[piece] = value;
        piece += 1;
    }
    finish_ipv6(address, piece, compress)
}

/// `a.b.c.d` into two pieces; no leading zeros, each part a byte.
fn ipv4_tail(text: &[u8], address: &mut [u16; 8], piece: usize) -> Option<()> {
    let parts: Vec<&[u8]> = text.split(|b| *b == b'.').collect();
    if parts.len() != 4 {
        return None;
    }
    for (index, part) in parts.iter().enumerate() {
        if part.is_empty()
            || !part.iter().all(u8::is_ascii_digit)
            || (part.len() > 1 && part[0] == b'0')
        {
            return None;
        }
        let byte = part.iter().try_fold(0u16, |value, digit| {
            Some(value * 10 + u16::from(digit - b'0')).filter(|v| *v <= 255)
        })?;
        let slot = &mut address[piece + index / 2];
        *slot = (*slot << 8) | byte;
    }
    Some(())
}

fn finish_ipv6(mut address: [u16; 8], piece: usize, compress: Option<usize>) -> Option<[u16; 8]> {
    let Some(compress) = compress else {
        return (piece == 8).then_some(address);
    };
    let mut swaps = piece - compress;
    let mut index = 7;
    while index != 0 && swaps > 0 {
        address.swap(index, compress + swaps - 1);
        index -= 1;
        swaps -= 1;
    }
    Some(address)
}

/// Lower-case hex without leading zeros; the first longest run of two or
/// more zero pieces becomes `::`.
fn serialize_ipv6(address: [u16; 8]) -> String {
    let mut run: Option<(usize, usize)> = None;
    let mut index = 0;
    while index < 8 {
        let start = index;
        while index < 8 && address[index] == 0 {
            index += 1;
        }
        let length = index - start;
        if length > 1 && run.is_none_or(|(_, longest)| length > longest) {
            run = Some((start, length));
        }
        index = index.max(start + 1);
    }
    let mut out = String::new();
    let mut index = 0;
    while index < 8 {
        if let Some((_, length)) = run.filter(|(start, _)| *start == index) {
            out.push_str(if index == 0 { "::" } else { ":" });
            index += length;
            continue;
        }
        out.push_str(&format!("{:x}", address[index]));
        if index < 7 {
            out.push(':');
        }
        index += 1;
    }
    out
}

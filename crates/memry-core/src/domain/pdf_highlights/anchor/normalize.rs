//! Cross-engine PDF text and geometry normalization (#1726, #8040).

use super::{PdfPointRect, step};
use crate::domain::pdf_highlights::types::NormalizedRect;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NormalizedAnchorText {
    pub text: String,
    pub start_map: Vec<usize>,
    pub end_map: Vec<usize>,
}

fn clamp01(value: f64) -> f64 {
    if !value.is_finite() || value <= 0.0 {
        0.0
    } else if value >= 1.0 {
        1.0
    } else {
        value
    }
}

fn round6(value: f64) -> f64 {
    (value * 1_000_000.0).round() / 1_000_000.0
}

/// Converts a PDF user-space rectangle (bottom-left origin, points) into a
/// visual top-left normalized `[0, 1]` rectangle accounting for `/CropBox`
/// origin and clockwise `/Rotate` (`0 | 90 | 180 | 270`).
pub fn normalize_pdf_rect(
    rect: PdfPointRect,
    crop_box: PdfPointRect,
    rotation_deg: i32,
) -> NormalizedRect {
    step(1);
    let crop_w = crop_box.x1 - crop_box.x0;
    let crop_h = crop_box.y1 - crop_box.y0;
    if !crop_w.is_finite() || !crop_h.is_finite() || crop_w <= 0.0 || crop_h <= 0.0 {
        return NormalizedRect {
            x: 0.0,
            y: 0.0,
            width: 0.0,
            height: 0.0,
        };
    }

    let u0 = clamp01((rect.x0.min(rect.x1) - crop_box.x0) / crop_w);
    let u1 = clamp01((rect.x0.max(rect.x1) - crop_box.x0) / crop_w);
    let v0 = clamp01((rect.y0.min(rect.y1) - crop_box.y0) / crop_h);
    let v1 = clamp01((rect.y0.max(rect.y1) - crop_box.y0) / crop_h);

    let rot = rotation_deg.rem_euclid(360);
    let corners = [(u0, v0), (u1, v0), (u0, v1), (u1, v1)];

    let mut min_x = 1.0_f64;
    let mut max_x = 0.0_f64;
    let mut min_y = 1.0_f64;
    let mut max_y = 0.0_f64;
    for (u, v) in corners {
        let (vx, vy) = match rot {
            90 => (v, u),
            180 => (1.0 - u, v),
            270 => (1.0 - v, 1.0 - u),
            _ => (u, 1.0 - v),
        };
        min_x = min_x.min(vx);
        max_x = max_x.max(vx);
        min_y = min_y.min(vy);
        max_y = max_y.max(vy);
    }

    NormalizedRect {
        x: round6(clamp01(min_x)),
        y: round6(clamp01(min_y)),
        width: round6(clamp01(max_x - min_x)),
        height: round6(clamp01(max_y - min_y)),
    }
}

fn is_soft_or_zero_width(ch: char) -> bool {
    matches!(
        ch,
        '\u{00AD}' | '\u{200B}' | '\u{200C}' | '\u{200D}' | '\u{FEFF}'
    )
}

fn is_hyphen_break_char(ch: char) -> bool {
    matches!(ch, '-' | '\u{2010}' | '\u{2011}')
}

fn is_line_break(ch: char) -> bool {
    matches!(ch, '\n' | '\r')
}

fn is_horizontal_space(ch: char) -> bool {
    matches!(ch, ' ' | '\t' | '\u{00A0}')
}

fn expand_ligature(ch: char) -> Option<&'static str> {
    match ch {
        '\u{FB00}' => Some("ff"),
        '\u{FB01}' => Some("fi"),
        '\u{FB02}' => Some("fl"),
        '\u{FB03}' => Some("ffi"),
        '\u{FB04}' => Some("ffl"),
        '\u{FB05}' | '\u{FB06}' => Some("st"),
        _ => None,
    }
}

fn normalize_punctuation(ch: char) -> char {
    match ch {
        '\u{2018}' | '\u{2019}' | '\u{02BC}' => '\'',
        '\u{201C}' | '\u{201D}' => '"',
        '\u{2013}' | '\u{2014}' | '\u{2010}' | '\u{2011}' | '\u{2212}' => '-',
        other => other,
    }
}

/// Normalizes PDF text across pdf.js and PDFKit in one linear pass.
pub fn normalize_anchor_text(input: &str) -> NormalizedAnchorText {
    let chars: Vec<char> = input.chars().collect();
    let mut out_chars = String::with_capacity(input.len());
    let mut start_map = Vec::with_capacity(chars.len());
    let mut end_map = Vec::with_capacity(chars.len());
    let mut pending_space: Option<(usize, usize)> = None;
    let mut prev_was_alnum = false;

    let mut i = 0;
    while i < chars.len() {
        step(1);
        let ch = chars[i];
        if is_soft_or_zero_width(ch) {
            i += 1;
            continue;
        }

        if prev_was_alnum && is_hyphen_break_char(ch) {
            let mut j = i + 1;
            while j < chars.len() && is_horizontal_space(chars[j]) {
                j += 1;
            }
            if j < chars.len() && is_line_break(chars[j]) {
                while j < chars.len() && (is_line_break(chars[j]) || is_horizontal_space(chars[j]))
                {
                    j += 1;
                }
                if j < chars.len() && chars[j].is_alphanumeric() {
                    step(j - i);
                    i = j;
                    continue;
                }
            }
        }

        if ch.is_whitespace() {
            if !out_chars.is_empty() {
                pending_space = match pending_space {
                    Some((start, _)) => Some((start, i + 1)),
                    None => Some((i, i + 1)),
                };
            }
            prev_was_alnum = false;
            i += 1;
            continue;
        }

        if let Some((start, end)) = pending_space.take() {
            out_chars.push(' ');
            start_map.push(start);
            end_map.push(end);
        }

        if let Some(lig) = expand_ligature(ch) {
            for out_ch in lig.chars() {
                out_chars.push(out_ch);
                start_map.push(i);
                end_map.push(i + 1);
            }
        } else {
            let mapped = normalize_punctuation(ch);
            for out_ch in mapped.to_lowercase() {
                out_chars.push(out_ch);
                start_map.push(i);
                end_map.push(i + 1);
            }
        }
        prev_was_alnum = ch.is_alphanumeric();
        i += 1;
    }

    NormalizedAnchorText {
        text: out_chars,
        start_map,
        end_map,
    }
}

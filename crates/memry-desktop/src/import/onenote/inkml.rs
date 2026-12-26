//! InkML (OneNote handwriting and drawings) to SVG: `packages/importers/src/onenote/inkml-to-svg.ts`.
//!
//! Electron read fast-xml-parser's object, whose keys group repeated tags, so traces come out
//! grouped by tag name at each level, not in document order; [`collect`] keeps that order.
//! Numbers print as JavaScript prints them.

use std::collections::HashMap;

use super::xml::{self, XElement, XNode};
use crate::web::extract::utils::js::{is_js_whitespace, parse_float, trim};
use crate::web::extract::utils::json::number_to_string;

const PADDING: f64 = 10.0;

/// The SVG may be this many times the InkML, plus [`OUTPUT_SLACK`] bytes. Real ink stays near
/// 1x; a long brush colour shared by many one-point traces would repeat it once per trace.
pub const MAX_OUTPUT_RATIO: usize = 8;
pub const OUTPUT_SLACK: usize = 256;

#[derive(Debug, Clone)]
struct Brush {
    color: String,
    width: f64,
    transparency: f64,
}

fn default_brush() -> Brush {
    Brush {
        color: "#000000".into(),
        width: 70.0,
        transparency: 0.0,
    }
}

/// `parseFloat(value)` when finite, else `fallback`.
fn finite_or(value: &str, fallback: f64) -> f64 {
    parse_float(value)
        .filter(|v| v.is_finite())
        .unwrap_or(fallback)
}

/// Highlighter brushes give transparency on the 0-255 byte scale, others as a fraction.
fn normalize_transparency(value: Option<f64>) -> f64 {
    match value {
        Some(v) if v.is_finite() && v > 0.0 => {
            if v <= 1.0 {
                v
            } else {
                (v / 255.0).min(1.0)
            }
        }
        _ => 0.0,
    }
}

/// Keeps only characters valid in an SVG colour, so a brush colour cannot leave its attribute.
fn sanitize_color(value: &str) -> String {
    let cleaned: String = trim(value)
        .chars()
        .filter(|&c| {
            c.is_ascii_alphanumeric()
                || matches!(c, '#' | '_' | '(' | ')' | ',' | '.' | '%' | '-')
                || is_js_whitespace(c)
        })
        .collect();
    if cleaned.is_empty() {
        default_brush().color
    } else {
        cleaned
    }
}

/// Cuts the input after the first `</ink>` (any prefix), dropping MIME boundary leftovers.
fn clean(inkml: &str) -> &str {
    let mut from = 0;
    while let Some(at) = inkml[from..].find("</").map(|at| from + at) {
        let rest = &inkml[at + 2..];
        let run = rest
            .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '-'))
            .unwrap_or(rest.len());
        let tail = if run > 0 && rest[run..].starts_with(':') {
            &rest[run + 1..]
        } else {
            rest
        };
        if tail.starts_with("ink>") {
            let end = inkml.len() - tail.len() + 4;
            return &inkml[..end];
        }
        from = at + 2;
    }
    inkml
}

/// JS key order of the object a node's children compress into: array-index names first,
/// ascending, then the others by first appearance.
fn groups(children: &[XNode]) -> Vec<(&str, Vec<&XElement>)> {
    let mut groups: Vec<(&str, Vec<&XElement>)> = Vec::new();
    let mut index: HashMap<&str, usize> = HashMap::new();
    for child in children {
        if let XNode::Element(el) = child {
            match index.get(el.name.as_str()) {
                Some(&at) => groups[at].1.push(el),
                None => {
                    index.insert(&el.name, groups.len());
                    groups.push((&el.name, vec![el]));
                }
            }
        }
    }
    let array_index = |name: &str| {
        (name == "0" || (!name.starts_with('0') && name.bytes().all(|b| b.is_ascii_digit())))
            .then(|| name.parse::<u64>().ok())
            .flatten()
            .filter(|&n| n < u64::from(u32::MAX))
    };
    groups.sort_by_key(|(name, _)| array_index(name).map_or((1, 0), |n| (0, n)));
    groups
}

/// `collectByTag`: every element named `tag`, in the order the compressed object yields them.
fn collect<'a>(children: &'a [XNode], tag: &str, out: &mut Vec<&'a XElement>) {
    for (name, items) in groups(children) {
        if name == tag {
            out.extend(items.iter().copied());
        }
        for item in items {
            collect(&item.children, tag, out);
        }
    }
}

/// The `#text` of an element's object: its own text pieces, joined.
fn own_text(el: &XElement) -> String {
    el.children
        .iter()
        .filter_map(|c| match c {
            XNode::Text(t) => Some(t.as_str()),
            XNode::Element(_) => None,
        })
        .collect()
}

fn brushes(root: &[XNode]) -> HashMap<String, Brush> {
    let mut found = Vec::new();
    collect(root, "brush", &mut found);
    let mut map = HashMap::new();
    for node in found {
        let Some(id) = node.attr("id").filter(|id| !id.is_empty()) else {
            continue;
        };
        let mut brush = default_brush();
        let mut props = Vec::new();
        collect(&node.children, "brushProperty", &mut props);
        for prop in props {
            let (Some(name), Some(value)) = (prop.attr("name"), prop.attr("value")) else {
                continue;
            };
            match name {
                "color" => brush.color = sanitize_color(value),
                "width" => brush.width = finite_or(value, 70.0),
                "transparency" => brush.transparency = normalize_transparency(parse_float(value)),
                _ => {}
            }
        }
        map.insert(id.to_owned(), brush);
    }
    map
}

/// `Math.round`: halves round up.
fn js_round(x: f64) -> f64 {
    let floor = x.floor();
    if x - floor >= 0.5 { floor + 1.0 } else { floor }
}

/// One coordinate per comma, axes split on single spaces; integers stay, fractions scale by
/// 10000. A point with fewer than two axes or a non-finite one is dropped.
fn coords(text: &str) -> Vec<Vec<f64>> {
    text.replace('\n', "")
        .split(',')
        .map(|coord| {
            trim(coord)
                .split(' ')
                .filter(|part| !part.is_empty())
                .map(|axis| match parse_float(axis) {
                    Some(n) if n.fract() == 0.0 => n,
                    Some(n) => js_round(n * 10000.0),
                    None => f64::NAN,
                })
                .collect::<Vec<f64>>()
        })
        .filter(|c| c.len() >= 2 && c.iter().all(|a| a.is_finite()))
        .collect()
}

/// `toFixed(2)` for an opacity: ties round up.
fn to_fixed_2(x: f64) -> String {
    let exact = format!("{:.60}", x.abs());
    let (int, frac) = exact.split_once('.').unwrap_or((&exact, ""));
    let tail = &frac[2..];
    let tie = tail.starts_with('5') && tail[1..].bytes().all(|b| b == b'0');
    let body = if tie {
        let scaled: u128 = format!("{int}{}", &frac[..2]).parse().unwrap_or(0) + 1;
        let digits = format!("{scaled:03}");
        let (i, f) = digits.split_at(digits.len() - 2);
        format!("{i}.{f}")
    } else {
        format!("{:.2}", x.abs())
    };
    if x < 0.0 { format!("-{body}") } else { body }
}

/// `inkmlToSvg`: the SVG of the ink, or `None` when there is nothing to draw, the XML does not
/// parse, or the SVG would pass [`MAX_OUTPUT_RATIO`] (Electron wrote it whatever its size).
pub fn inkml_to_svg(inkml: &str) -> Option<String> {
    if trim(inkml).is_empty() {
        return None;
    }
    let root = xml::parse(clean(inkml))?;
    let brushes = brushes(&root);
    let mut nodes = Vec::new();
    collect(&root, "trace", &mut nodes);
    let traces: Vec<(Vec<Vec<f64>>, Brush)> = nodes
        .into_iter()
        .filter_map(|node| {
            let points = coords(&own_text(node));
            if points.is_empty() {
                return None;
            }
            let reference = node.attr("brushRef").unwrap_or("");
            let reference = reference.strip_prefix('#').unwrap_or(reference);
            let brush = brushes
                .get(reference)
                .cloned()
                .unwrap_or_else(default_brush);
            Some((points, brush))
        })
        .collect();
    if traces.is_empty() {
        return None;
    }

    let (mut min_x, mut min_y) = (f64::INFINITY, f64::INFINITY);
    let (mut max_x, mut max_y) = (f64::NEG_INFINITY, f64::NEG_INFINITY);
    for (points, _) in &traces {
        for p in points {
            min_x = min_x.min(p[0]);
            min_y = min_y.min(p[1]);
            max_x = max_x.max(p[0]);
            max_y = max_y.max(p[1]);
        }
    }
    let n = number_to_string;
    let width = n(max_x - min_x + PADDING * 2.0);
    let height = n(max_y - min_y + PADDING * 2.0);

    let limit = inkml
        .len()
        .saturating_mul(MAX_OUTPUT_RATIO)
        .saturating_add(OUTPUT_SLACK);
    let mut size = 0usize;
    let mut paths: Vec<String> = Vec::with_capacity(traces.len());
    for (points, brush) in &traces {
        let opacity = 1.0 - brush.transparency;
        let opacity = if opacity < 1.0 {
            format!(" opacity=\"{}\"", to_fixed_2(opacity))
        } else {
            String::new()
        };
        let x = |p: &[f64]| n(p[0] - min_x + PADDING);
        let y = |p: &[f64]| n(p[1] - min_y + PADDING);
        let path = if points.len() == 1 {
            let p = &points[0];
            format!(
                "<circle cx=\"{}\" cy=\"{}\" r=\"{}\" fill=\"{}\"{opacity}/>",
                x(p),
                y(p),
                n(brush.width / 2.0),
                brush.color
            )
        } else {
            let mut d = String::new();
            for (i, p) in points.iter().enumerate() {
                if i > 0 {
                    d.push(' ');
                }
                d.push_str(&format!(
                    "{} {} {}",
                    if i == 0 { 'M' } else { 'L' },
                    x(p),
                    y(p)
                ));
                if d.len() > limit {
                    return None;
                }
            }
            format!(
                "<path d=\"{d}\" stroke=\"{}\" stroke-width=\"{}\" fill=\"none\" stroke-linecap=\"round\" stroke-linejoin=\"round\"{opacity}/>",
                brush.color,
                n(brush.width)
            )
        };
        size = size.saturating_add(path.len() + 1);
        if size > limit {
            return None;
        }
        paths.push(path);
    }
    Some(format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{width}\" height=\"{height}\" viewBox=\"0 0 {width} {height}\">{}</svg>",
        paths.join("\n")
    ))
}

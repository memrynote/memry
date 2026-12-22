use serde_json::{Map, Number, Value};

use crate::domain::journal_rules::js_trim;

use super::SeedKind;
use super::style::SeedStyle;

pub(super) enum TablePatch {
    Widths(Vec<Option<Number>>),
    Cells(Vec<(usize, usize, SeedStyle)>),
}

impl TablePatch {
    pub(super) fn from_line(line: &str) -> Option<Self> {
        let (name, payload) = line
            .strip_prefix("<!-- ")?
            .strip_suffix(" -->")?
            .split_once(':')?;
        if !matches!(name, "table-layout" | "table-colors" | "table-align")
            || !payload.starts_with('{')
            || !payload.ends_with('}')
            || payload.contains(['\u{2028}', '\u{2029}'])
        {
            return None;
        }
        let mut fields: Map<String, Value> = serde_json::from_str(payload).ok()?;
        match name {
            "table-layout" => {
                let Value::Array(widths) = fields.swap_remove("columnWidths")? else {
                    return None;
                };
                widths
                    .into_iter()
                    .map(|width| match width {
                        Value::Null => Some(None),
                        Value::Number(n)
                            if n.as_f64().is_some_and(|n| n.is_finite() && n > 0.0) =>
                        {
                            Some(Some(n))
                        }
                        _ => None,
                    })
                    .collect::<Option<_>>()
                    .map(Self::Widths)
            }
            "table-colors" => cell_patches(fields, |value| match value {
                // Spreading a non-object adds no declared cell props.
                Value::Object(colors) => SeedStyle::from_colors(colors),
                _ => Some(SeedStyle::default()),
            }),
            "table-align" => cell_patches(fields, |value| SeedStyle::alignment(value.as_str()?)),
            _ => None,
        }
    }

    pub(super) fn apply(self, kind: &mut SeedKind) {
        let SeedKind::Table {
            rows,
            column_widths,
        } = kind
        else {
            return;
        };
        match self {
            Self::Widths(mut widths) => {
                widths.truncate(rows.first().map_or(0, |row| row.cells.len()));
                column_widths.resize_with(column_widths.len().max(widths.len()), || None);
                for (current, stored) in column_widths.iter_mut().zip(widths) {
                    if stored.is_some() {
                        *current = stored;
                    }
                }
            }
            Self::Cells(patches) => {
                for (row, col, style) in patches {
                    if let Some(cell) = rows.get_mut(row).and_then(|row| row.cells.get_mut(col)) {
                        cell.style.merge(style);
                    }
                }
            }
        }
    }
}

fn cell_patches(
    fields: Map<String, Value>,
    parse_style: impl Fn(Value) -> Option<SeedStyle>,
) -> Option<TablePatch> {
    let mut patches = Vec::new();
    for (key, value) in fields {
        let style = parse_style(value)?;
        let mut parts = key.split(':');
        if let (Some(row), Some(col)) = (
            parts.next().and_then(cell_index),
            parts.next().and_then(cell_index),
        ) {
            patches.push((row, col, style));
        }
    }
    Some(TablePatch::Cells(patches))
}

/// Desktop uses the first two fields of `key.split(':').map(Number)`. Only
/// nonnegative integer indices can reach an existing cell.
fn cell_index(part: &str) -> Option<usize> {
    let part = js_trim(part);
    if part.is_empty() {
        return Some(0);
    }
    let radix = match part.get(..2) {
        Some("0x" | "0X") => 16,
        Some("0o" | "0O") => 8,
        Some("0b" | "0B") => 2,
        _ => {
            let value: f64 = part.parse().ok()?;
            return (value.is_finite() && value >= 0.0 && value.fract() == 0.0)
                .then_some(value as usize);
        }
    };
    let digits = &part[2..];
    if digits.starts_with('+') {
        return None;
    }
    usize::from_str_radix(digits, radix).ok()
}

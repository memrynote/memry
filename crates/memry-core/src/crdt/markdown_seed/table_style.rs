use serde_json::{Map, Number, Value};

use crate::domain::journal_rules::js_trim;

use super::style::SeedStyle;
use super::{SeedKind, Unsupported};

pub(super) enum TablePatch {
    Widths(Vec<Option<Number>>),
    Cells(Vec<(usize, usize, CellPatch)>),
}

pub(super) enum CellPatch {
    Colors(Value),
    Alignment(SeedStyle),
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
            "table-colors" => cell_patches(fields, |value| Some(CellPatch::Colors(value))),
            "table-align" => cell_patches(fields, |value| {
                SeedStyle::alignment(value.as_str()?).map(CellPatch::Alignment)
            }),
            _ => None,
        }
    }

    pub(super) fn apply(&self, kind: &mut SeedKind) -> Result<(), Unsupported> {
        let SeedKind::Table {
            rows,
            column_widths,
        } = kind
        else {
            return Ok(());
        };
        match self {
            Self::Widths(widths) => {
                let columns = widths
                    .len()
                    .min(rows.first().map_or(0, |row| row.cells.len()));
                column_widths.resize_with(column_widths.len().max(columns), || None);
                for (current, stored) in column_widths.iter_mut().zip(&widths[..columns]) {
                    if stored.is_some() {
                        current.clone_from(stored);
                    }
                }
            }
            Self::Cells(patches) => {
                for (row, col, patch) in patches {
                    let Some(cell) = rows.get_mut(*row).and_then(|row| row.cells.get_mut(*col))
                    else {
                        continue;
                    };
                    let style = match patch {
                        CellPatch::Colors(Value::Object(colors)) => SeedStyle::from_colors(colors)
                            .ok_or(Unsupported("table colour props"))?,
                        // Spreading a non-object adds no declared cell props.
                        CellPatch::Colors(_) => continue,
                        CellPatch::Alignment(style) => style.clone(),
                    };
                    cell.style.merge(style);
                }
            }
        }
        Ok(())
    }
}

fn cell_patches(
    fields: Map<String, Value>,
    parse_patch: impl Fn(Value) -> Option<CellPatch>,
) -> Option<TablePatch> {
    let mut patches = Vec::new();
    for (key, value) in fields {
        let patch = parse_patch(value)?;
        let mut parts = key.split(':');
        if let (Some(row), Some(col)) = (
            parts.next().and_then(cell_index),
            parts.next().and_then(cell_index),
        ) {
            patches.push((row, col, patch));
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

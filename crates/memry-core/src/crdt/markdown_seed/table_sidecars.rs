//! The three table marker lines (`shared/src/block-markers.ts`
//! `MARKERS_IN_DISK_ORDER`): `<!-- table-colors:{…} -->`
//! (`block-colors.ts` `parseTableCellColorsMarker`), `<!-- table-align:{…} -->`
//! (`parseTableCellAlignmentsMarker`) and `<!-- table-layout:{…} -->`
//! (`parseTableLayoutMarker`). Each patches the table after it; on a block that
//! is no table it changes nothing, and the line is still consumed.
//!
//! A key is a cell's `"<row>:<cell>"` position. Desktop skips one naming a
//! cell the table lacks. This port reads the plain form (`0`, `12`, one `:`)
//! and decides no other spelling: JavaScript's `Number` reads `"01"`, `"0x1"`
//! and `" 1"` as integers, so such a key stays a line of its table.

use serde_json::{Map, Number, Value};

use super::sidecars::colors_of;
use super::{SeedBlock, SeedCell, SeedKind, SeedRow, Unsupported};

/// What one table marker line does to the table after it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum TablePatch {
    /// `applyTableCellColors`: the colours of the cells the keys name. The
    /// values are read when a table has the cell, as desktop spreads them then.
    Colors(Map<String, Value>),
    /// `applyTableCellAlignments`: each cell's non-left alignment.
    Alignments(Vec<(String, String)>),
    /// `applyTableLayout`: a width per column, `None` where the marker has none.
    Layout(Vec<Option<Number>>),
}

impl TablePatch {
    /// The patch `trimmed` reads as, or `None` when desktop reads it as no
    /// marker (its JSON or one of its values is invalid).
    pub(super) fn of_line(trimmed: &str) -> Option<TablePatch> {
        if let Some(object) = json_object(trimmed, "<!-- table-colors:") {
            return Some(TablePatch::Colors(object));
        }
        if let Some(object) = json_object(trimmed, "<!-- table-align:") {
            // `isNonDefaultAlignment`: every value, or the line is no marker.
            return object
                .into_iter()
                .map(|(key, value)| match value {
                    Value::String(alignment)
                        if matches!(alignment.as_str(), "center" | "right" | "justify") =>
                    {
                        Some((key, alignment))
                    }
                    _ => None,
                })
                .collect::<Option<Vec<_>>>()
                .map(TablePatch::Alignments);
        }
        let object = json_object(trimmed, "<!-- table-layout:")?;
        let Some(Value::Array(widths)) = object.get("columnWidths") else {
            return None;
        };
        widths
            .iter()
            .map(|width| match width {
                Value::Null => Some(None),
                Value::Number(number) if stored_width(number) => Some(Some(number.clone())),
                _ => None,
            })
            .collect::<Option<Vec<_>>>()
            .map(TablePatch::Layout)
    }

    /// Sets the patch on `block`; nothing happens when it is no table. `Err`
    /// when a key or a value is one this port cannot decide.
    pub(super) fn apply(self, block: &mut SeedBlock) -> Result<(), Unsupported> {
        let SeedKind::Table { rows } = &mut block.kind else {
            return Ok(());
        };
        match self {
            TablePatch::Colors(colors) => {
                for (key, value) in colors {
                    if let Some(cell) = cell_at(rows, &key)? {
                        let Value::Object(object) = value else {
                            return Err(Unsupported("table cell colours that are no object"));
                        };
                        let colors = colors_of(object)
                            .ok_or(Unsupported("table cell colours this port does not build"))?;
                        cell.style.merge(colors);
                    }
                }
            }
            TablePatch::Alignments(alignments) => {
                for (key, alignment) in alignments {
                    if let Some(cell) = cell_at(rows, &key)? {
                        cell.style.text_alignment = Some(alignment);
                    }
                }
            }
            TablePatch::Layout(widths) => {
                // The column count is the table's own: a longer marker is cut
                // and a null slot keeps the width the column has.
                for row in rows {
                    for (cell, width) in row.cells.iter_mut().zip(&widths) {
                        if width.is_some() {
                            cell.width.clone_from(width);
                        }
                    }
                }
            }
        }
        Ok(())
    }
}

/// `isStoredWidth`: a finite number above zero.
fn stored_width(number: &Number) -> bool {
    number
        .as_f64()
        .is_some_and(|width| width.is_finite() && width > 0.0)
}

/// The JSON object of a `<prefix>{…} -->` line, or `None`. The regexes read
/// `(\{.*\})`, and `.` matches no line terminator.
fn json_object(trimmed: &str, prefix: &str) -> Option<Map<String, Value>> {
    let json = trimmed.strip_prefix(prefix)?.strip_suffix(" -->")?;
    if !json.starts_with('{')
        || !json.ends_with('}')
        || json.contains(['\n', '\r', '\u{2028}', '\u{2029}'])
    {
        return None;
    }
    match serde_json::from_str::<Value>(json) {
        Ok(Value::Object(object)) => Some(object),
        _ => None,
    }
}

/// The cell a `"<row>:<cell>"` key names, `None` when the table lacks it.
fn cell_at<'a>(
    rows: &'a mut [SeedRow],
    key: &str,
) -> Result<Option<&'a mut SeedCell>, Unsupported> {
    let plain = |part: &str| {
        !part.is_empty()
            && part.bytes().all(|b| b.is_ascii_digit())
            && (part == "0" || !part.starts_with('0'))
    };
    let (row, cell) = match key.split_once(':') {
        Some((row, cell)) if plain(row) && plain(cell) => (row, cell),
        _ => return Err(Unsupported("table marker key this port does not read")),
    };
    // A position beyond `usize` names no cell, as one beyond the rows does.
    let (Ok(row), Ok(cell)) = (row.parse::<usize>(), cell.parse::<usize>()) else {
        return Ok(None);
    };
    Ok(rows.get_mut(row).and_then(|row| row.cells.get_mut(cell)))
}

#[cfg(test)]
mod tests {
    use super::super::plan;

    /// A marker whose key or value this port cannot decide stays a literal
    /// line above its table, and none of its text is lost.
    #[test]
    fn a_marker_this_port_cannot_decide_stays_a_literal_line() {
        let table = "| a | b |\n| --- | --- |\n| c | d |";
        for marker in [
            "<!-- table-colors:{\"01:0\":{\"textColor\":\"red\"}} -->",
            "<!-- table-colors:{\"0:0:1\":{\"textColor\":\"red\"}} -->",
            "<!-- table-colors:{\"a:b\":{\"textColor\":\"red\"}} -->",
            "<!-- table-colors:{\"0:0\":{\"textColor\":\"red\",\"x\":\"y\"}} -->",
            "<!-- table-colors:{\"0:0\":{\"textColor\":1}} -->",
            "<!-- table-colors:{\"0:0\":\"red\"} -->",
            "<!-- table-align:{\" 0:0\":\"center\"} -->",
        ] {
            let planned = plan(&format!("{marker}\n{table}"));
            assert_eq!(planned.fallbacks.len(), 1, "{marker}");
            assert_eq!(planned.fallbacks[0].lines[0], marker);
        }
    }

    /// A marker desktop reads as no marker (a left alignment, a width of 0, a
    /// layout without widths) is a comment there and a fallback here.
    #[test]
    fn a_line_desktop_reads_as_no_marker_builds_nothing() {
        let table = "| a | b |\n| --- | --- |\n| c | d |";
        for marker in [
            "<!-- table-align:{\"0:0\":\"left\"} -->",
            "<!-- table-layout:{\"columnWidths\":[0]} -->",
            "<!-- table-layout:{\"columnWidths\":[null,-5]} -->",
            "<!-- table-layout:{} -->",
            "<!-- table-colors:[] -->",
        ] {
            let planned = plan(&format!("{marker}\n{table}"));
            assert!(!planned.fallbacks.is_empty(), "{marker}");
        }
    }
}

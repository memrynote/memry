//! Layout-table center-cell detection for `ContentScorer.scoreElement`.
//!
//! Matches `table.getElementsByTagName("td").indexOf(element)` checking `0 < i && i + 1 < len`
//! without allocating or scanning all cells on every `<td>`: a lowercase `"td"` descendant of
//! `table` is a center cell iff it is neither the first nor the last `"td"` descendant in
//! pre-order.

use std::cell::Cell;
use std::collections::HashMap;

use crate::web::extract::dom::{Document, NodeId};
use crate::web::extract::utils::js::{parse_int, to_lower};

thread_local! {
    static TABLE_LAYOUT_SCANS: Cell<usize> = const { Cell::new(0) };
}

/// Number of layout-table bound scans performed on this thread (for complexity guard tests).
#[doc(hidden)]
pub fn table_layout_scans() -> usize {
    TABLE_LAYOUT_SCANS.with(Cell::get)
}

/// Per-table layout lookup: `Some((first_td, last_td))` for a layout table, `None` otherwise.
pub(crate) type TableLayoutCache = HashMap<NodeId, Option<(NodeId, NodeId)>>;

fn layout_table_cell_bounds(doc: &Document, table: NodeId) -> Option<(NodeId, NodeId)> {
    TABLE_LAYOUT_SCANS.with(|c| c.set(c.get() + 1));
    let table_width = doc
        .get_attribute(table, "width")
        .and_then(|v| parse_int(&v))
        .unwrap_or(0);
    let table_align = doc.get_attribute(table, "align");
    let table_class = to_lower(&doc.class_name(table));
    let is_layout = table_width > 400
        || table_align.as_deref() == Some("center")
        || table_class.contains("content")
        || table_class.contains("article");
    if !is_layout {
        return None;
    }
    let first = doc.first_element_by_local_name(table, "td")?;
    let last = doc.last_element_by_local_name(table, "td")?;
    Some((first, last))
}

pub(crate) fn is_layout_table_center_cell(
    doc: &Document,
    element: NodeId,
    table_cache: Option<&mut TableLayoutCache>,
) -> bool {
    if doc.local_name(element) != Some("td") {
        return false;
    }
    let mut cur = doc.parent_element(element);
    let mut table = None;
    while let Some(node) = cur {
        if doc
            .element(node)
            .is_some_and(|e| e.name.eq_ignore_ascii_case("table"))
        {
            table = Some(node);
            break;
        }
        cur = doc.parent_element(node);
    }
    let Some(table) = table else {
        return false;
    };
    let bounds = match table_cache {
        Some(cache) => *cache
            .entry(table)
            .or_insert_with(|| layout_table_cell_bounds(doc, table)),
        None => layout_table_cell_bounds(doc, table),
    };
    matches!(bounds, Some((first, last)) if element != first && element != last)
}

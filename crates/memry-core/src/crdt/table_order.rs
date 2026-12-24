//! `tableOrderV1` is an opaque Y.Map alongside `prosemirror`. Each key is
//! `<table client>:<clock>/<axis>` and holds an array of identity groups. Rows
//! have one `<client>:<clock>` witness; a column has `<cell client>:<clock>:<offset>`
//! witnesses from its rows. The offset is within a colspan. Never infer identity
//! from cell content. Same-axis writes resolve in Y.Map; axes merge independently.
//! An undo can map `<resurrected id>/source` back to the original witness
//! without rewriting earlier order entries. An explicit header toggle on a
//! projected table stores `[header rows, header columns]` at `<table>/headers`.

use std::collections::{HashMap, HashSet};

use yrs::{
    Any, BranchID, Map, MapRef, Out, ReadTxn, SharedRef, Xml, XmlElementRef, XmlFragment, XmlOut,
};

pub(crate) const ROOT: &str = "tableOrderV1";

#[cfg(all(test, feature = "markdown"))]
#[path = "table_order_tests.rs"]
mod tests;

fn id(element: &XmlElementRef) -> String {
    match element.hook().id() {
        BranchID::Nested(id) => format!("{}:{}", id.client.get(), id.clock),
        BranchID::Root(name) => name.to_string(),
    }
}

fn witness_id<T: ReadTxn>(root: &MapRef, txn: &T, element: &XmlElementRef) -> String {
    let original = id(element);
    match root.get(txn, &format!("{original}/source")) {
        Some(Out::Any(Any::String(earlier)))
            if earlier.split_once(':').is_some_and(|(client, clock)| {
                client.parse::<u64>().ok().is_some_and(|id| id < 1 << 53)
                    && clock.parse::<u32>().is_ok()
            }) =>
        {
            earlier.to_string()
        }
        _ => original,
    }
}

pub(crate) fn rows<T: ReadTxn>(table: &XmlElementRef, txn: &T) -> Vec<XmlElementRef> {
    children(table, txn, |name| name == "tableRow")
}

pub(crate) fn cells<T: ReadTxn>(row: &XmlElementRef, txn: &T) -> Vec<XmlElementRef> {
    children(row, txn, |name| matches!(name, "tableCell" | "tableHeader"))
}

fn children<T: ReadTxn>(
    parent: &XmlElementRef,
    txn: &T,
    keep: impl Fn(&str) -> bool,
) -> Vec<XmlElementRef> {
    parent
        .children(txn)
        .filter_map(|child| match child {
            XmlOut::Element(element) if keep(element.tag()) => Some(element),
            _ => None,
        })
        .collect()
}

pub(crate) fn span<T: ReadTxn>(cell: &XmlElementRef, txn: &T, key: &str) -> usize {
    match cell.get_attribute(txn, key) {
        Some(Out::Any(Any::Number(n))) if n.is_finite() && n >= 1.0 => n as usize,
        Some(Out::Any(Any::String(n))) => n.parse::<usize>().unwrap_or(1).max(1),
        _ => 1,
    }
}

/// The row and each row's cells in their logical order. The original elements
/// are returned, so native editing can address the same cells as serialization.
pub(crate) struct TableOrder {
    pub rows: Vec<(XmlElementRef, Vec<XmlElementRef>)>,
    /// When rows move, header roles stay in their slots (GFM has one header).
    header_rows: Option<usize>,
    pub widths: Option<Vec<Any>>,
    header_columns: HashSet<String>,
    explicit_headers: Option<(usize, usize)>,
}

impl TableOrder {
    pub fn is_header(&self, row: usize, column: usize, cell: &XmlElementRef) -> bool {
        if let Some((rows, columns)) = self.explicit_headers {
            return row < rows || column < columns;
        }
        self.header_rows.map_or_else(
            || cell.tag().as_ref() == "tableHeader",
            |count| row < count || self.header_columns.contains(&id(cell)),
        )
    }
}

fn pull_order(
    value: Option<Out>,
    count: usize,
    witnesses: &HashMap<String, usize>,
) -> (Vec<usize>, bool) {
    let mut order = Vec::with_capacity(count);
    let mut seen = HashSet::with_capacity(count);
    if let Some(Out::Any(Any::Array(groups))) = value
        && groups.iter().all(|group| matches!(group, Any::Array(entries) if !entries.is_empty() && entries.iter().all(|entry| matches!(entry, Any::String(_)))))
    {
        for group in groups.iter() {
            let Any::Array(group) = group else { continue };
            let mut found = group.iter().filter_map(|witness| match witness {
                Any::String(key) => witnesses.get(key.as_ref()).copied(),
                _ => None,
            });
            if let Some(index) = found.next()
                && found.all(|other| other == index)
                && seen.insert(index)
            {
                order.push(index);
            }
        }
    }
    // Inserts by a legacy writer have no entry. Keep every live item; never
    // reinterpret an unresolved identity as an index or drop its contents.
    let matched = !order.is_empty();
    order.extend((0..count).filter(|index| !seen.contains(index)));
    (order, matched)
}

pub(crate) fn read<T: ReadTxn>(table: &XmlElementRef, txn: &T) -> Option<TableOrder> {
    let root = txn.get_map(ROOT)?;
    let key = witness_id(&root, txn, table);
    let row_order = root.get(txn, &format!("{key}/rows"));
    let column_order = root.get(txn, &format!("{key}/columns"));
    let explicit_headers = header_override(root.get(txn, &format!("{key}/headers")));
    if row_order.is_none() && column_order.is_none() && explicit_headers.is_none() {
        return None;
    }
    let rows = rows(table, txn);
    let mut physical: Vec<_> = rows.iter().map(|row| cells(row, txn)).collect();
    if rows.len() != table.len(txn) as usize
        || rows
            .iter()
            .zip(&physical)
            .any(|(row, cells)| row.len(txn) as usize != cells.len())
    {
        return None;
    }
    // A rowspan links two rows, so no v1 writer moves those rows or columns.
    // A span introduced by another client disables projection without removing data.
    if physical
        .iter()
        .flatten()
        .any(|cell| span(cell, txn, "rowspan") != 1 || span(cell, txn, "colspan") > 1000)
    {
        return None;
    }
    let (indices, active_rows) = pull_order(
        row_order,
        rows.len(),
        &rows
            .iter()
            .enumerate()
            .map(|(i, row)| (witness_id(&root, txn, row), i))
            .collect(),
    );
    let header_rows = indices.iter().copied().ne(0..rows.len()).then(|| {
        physical
            .iter()
            .take_while(|row| {
                !row.is_empty() && row.iter().all(|cell| cell.tag().as_ref() == "tableHeader")
            })
            .count()
    });
    let mut header_columns = HashSet::new();
    if let Some(headers) = header_rows {
        for column in 0..physical.get(headers).map_or(0, Vec::len) {
            if physical.iter().skip(headers).all(|row| {
                row.get(column)
                    .is_some_and(|cell| cell.tag().as_ref() == "tableHeader")
            }) {
                header_columns.extend(physical.iter().filter_map(|row| row.get(column).map(id)));
            }
        }
    }
    let active_cols =
        column_order.is_some() && reorder_columns(&root, txn, column_order, &mut physical);
    if !active_rows && !active_cols && explicit_headers.is_none() {
        return None;
    }
    let widths = if indices.first().is_some_and(|&index| index != 0) {
        physical
            .first()
            .and_then(|first| carried_widths(txn, first, &physical[indices[0]]))
    } else {
        None
    };
    Some(TableOrder {
        rows: indices
            .into_iter()
            .map(|i| (rows[i].clone(), std::mem::take(&mut physical[i])))
            .collect(),
        header_rows,
        widths,
        header_columns,
        explicit_headers,
    })
}

fn header_override(value: Option<Out>) -> Option<(usize, usize)> {
    let Out::Any(Any::Array(values)) = value? else {
        return None;
    };
    let [Any::Number(rows), Any::Number(cols)] = values.as_ref() else {
        return None;
    };
    let bounded = |count: f64| count >= 0.0 && count.fract() == 0.0 && count <= u32::MAX as f64;
    (bounded(*rows) && bounded(*cols)).then_some((*rows as usize, *cols as usize))
}

fn carried_widths<T: ReadTxn>(
    txn: &T,
    first: &[XmlElementRef],
    moved: &[XmlElementRef],
) -> Option<Vec<Any>> {
    let mut widths = Vec::new();
    for cell in first {
        let count = span(cell, txn, "colspan");
        if count > 1000 {
            return None;
        }
        let values = match cell.get_attribute(txn, "colwidth") {
            Some(Out::Any(Any::Array(values))) => values,
            _ => Vec::new().into(),
        };
        widths
            .extend((0..count).map(|offset| values.get(offset).cloned().unwrap_or(Any::Undefined)));
    }
    let moved_width = moved.iter().try_fold(0_usize, |total, cell| {
        total.checked_add(span(cell, txn, "colspan"))
    })?;
    (widths.len() == moved_width
        && widths
            .iter()
            .any(|value| !matches!(value, Any::Null | Any::Undefined)))
    .then_some(widths)
}

fn reorder_columns<T: ReadTxn>(
    root: &MapRef,
    txn: &T,
    order: Option<Out>,
    rows: &mut [Vec<XmlElementRef>],
) -> bool {
    let mut witnesses = HashMap::new();
    let mut slots = Vec::new();
    let mut width = None;
    for row in rows.iter() {
        let mut column = 0usize;
        let mut starts = Vec::new();
        for cell in row {
            let size = span(cell, txn, "colspan");
            // Bound expansion of a malformed remote colspan without affecting the table.
            if size > 1000 {
                return false;
            }
            starts.push((column, size));
            let key = witness_id(root, txn, cell);
            for offset in 0..size {
                witnesses.insert(format!("{key}:{offset}"), column + offset);
            }
            column += size;
        }
        if width
            .replace(column)
            .is_some_and(|previous| previous != column)
        {
            return false;
        }
        slots.push(starts);
    }
    let (order, matched) = pull_order(order, width.unwrap_or(0), &witnesses);
    if !matched {
        return false;
    }
    let mut rank = vec![0; order.len()];
    for (logical, physical) in order.into_iter().enumerate() {
        rank[physical] = logical;
    }
    if slots
        .iter()
        .flatten()
        .any(|&(start, size)| (1..size).any(|offset| rank[start + offset] != rank[start] + offset))
    {
        return false;
    }
    for (row, slots) in rows.iter_mut().zip(slots) {
        let mut indexed: Vec<_> = row.drain(..).zip(slots).collect();
        indexed.sort_by_key(|(_, (start, _))| rank[*start]);
        row.extend(indexed.into_iter().map(|(cell, _)| cell));
    }
    true
}

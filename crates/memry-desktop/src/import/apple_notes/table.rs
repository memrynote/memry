//! `decode-table.ts`: an Apple Notes table to a GFM pipe table.
//!
//! The note body carries only an attachment run of type `com.apple.notes.table`; the grid lives
//! on that attachment's row as a gzipped `MergableDataProto`, the CRDT Apple syncs tables with.
//! It is a flat list of objects plus key, type and uuid lists, every reference an index:
//!
//! ```text
//! root (customMap, type com.apple.notes.ICTable)
//!   crRows      -> orderedSet: row uuids in display order
//!   crColumns   -> orderedSet: column uuids in display order
//!   cellColumns -> dictionary: column uuid -> (dictionary: row uuid -> note)
//! ```
//!
//! A cell is an ordinary `Note`, converted by [`super::convert::cell_markdown`].

use std::collections::HashMap;

use super::convert::cell_markdown;
use super::proto::{DecodedNote, Message, Msg, ProtoError};

const ROWS: &str = "crRows";
const COLUMNS: &str = "crColumns";
const CELL_COLUMNS: &str = "cellColumns";
const UUID_INDEX: &str = "UUIDIndex";
const ICTABLE: &str = "com.apple.notes.ICTable";

/// The cells a table may have. Electron sized its grid from the payload's row and column lists
/// with no bound, so a crafted payload of a few hundred kilobytes could ask for billions of
/// cells; Apple Notes tables are far smaller.
pub(super) const MAX_TABLE_CELLS: usize = 1_000_000;

/// The lists every reference indexes into.
struct Payload<'m, 'a> {
    objects: Vec<&'m Message<'a>>,
    keys: Vec<String>,
    uuids: Vec<String>,
}

impl<'m, 'a> Payload<'m, 'a> {
    /// `objects[reference.objectIndex]` of an `ObjectID`.
    fn target(&self, reference: Option<&Message<'a>>) -> Option<&'m Message<'a>> {
        let index = reference?.int32(6)?;
        self.objects.get(usize::try_from(index).ok()?).copied()
    }

    fn key(&self, index: Option<i32>) -> Option<&str> {
        self.keys
            .get(usize::try_from(index?).ok()?)
            .map(String::as_str)
    }

    /// `targetUuid`: the uuid an NSUUID wrapper object holds the index of, `""` when unresolved.
    fn uuid(&self, reference: Option<&Message<'a>>) -> &str {
        let index = self.target(reference).and_then(|wrapper| {
            wrapper
                .message(13)?
                .messages(3)
                .find(|entry| self.key(entry.int32(1)) == Some(UUID_INDEX))?
                .message(2)?
                .uint(2)
        });
        index
            .and_then(|index| self.uuids.get(usize::try_from(index).ok()?))
            .map_or("", String::as_str)
    }

    /// `orderedPositions`: uuid -> display position, and how many there are.
    fn positions(&self, ordered_set: Option<&Message<'a>>) -> (HashMap<String, usize>, usize) {
        let ordering = ordered_set.and_then(|set| set.message(1));
        let order: Vec<String> = ordering
            .and_then(|ordering| ordering.message(1))
            .map(|array| {
                array
                    .messages(2)
                    .map(|attachment| hex::encode(attachment.bytes(2).unwrap_or_default()))
                    .collect()
            })
            .unwrap_or_default();
        // `ordering.indexOf(uuid)`: the first position of each uuid.
        let mut first: HashMap<&str, usize> = HashMap::with_capacity(order.len());
        for (position, uuid) in order.iter().enumerate() {
            first.entry(uuid.as_str()).or_insert(position);
        }
        let mut positions = HashMap::new();
        let elements = ordering.and_then(|ordering| ordering.message(2));
        for element in elements
            .into_iter()
            .flat_map(|contents| contents.messages(1))
        {
            let key = self.uuid(element.message(1));
            let Some(&position) = first.get(key) else {
                continue;
            };
            positions.insert(self.uuid(element.message(2)).to_owned(), position);
        }
        (positions, order.len())
    }
}

/// `decodeTable`: the cells of an already gunzipped payload, row-major, each row padded to the
/// column count. `Ok(None)` for a payload with no table to rebuild.
pub(super) fn decode_table(bytes: &[u8]) -> Result<Option<Vec<Vec<String>>>, ProtoError> {
    let proto = Message::decode(Msg::MergableProto, bytes)?;
    let Some(data) = proto.message(2).and_then(|object| object.message(3)) else {
        return Ok(None);
    };
    let text = |bytes: &[u8]| String::from_utf8_lossy(bytes).into_owned();
    let payload = Payload {
        objects: data.messages(3).collect(),
        keys: data.all_bytes(4).map(text).collect(),
        uuids: data.all_bytes(6).map(hex::encode).collect(),
    };
    let types: Vec<String> = data.all_bytes(5).map(text).collect();
    let root = payload.objects.iter().find_map(|object| {
        let map = object.message(13)?;
        let kind = types.get(usize::try_from(map.int32(1)?).ok()?)?;
        (kind == ICTABLE).then_some(map)
    });
    let Some(root) = root else {
        return Ok(None);
    };

    let (mut rows, mut row_count) = (HashMap::new(), 0);
    let (mut columns, mut column_count) = (HashMap::new(), 0);
    let mut cells = None;
    for entry in root.messages(3) {
        let Some(target) = payload.target(entry.message(2)) else {
            continue;
        };
        match payload.key(entry.int32(1)) {
            Some(ROWS) => (rows, row_count) = payload.positions(target.message(16)),
            Some(COLUMNS) => (columns, column_count) = payload.positions(target.message(16)),
            Some(CELL_COLUMNS) => cells = Some(target),
            _ => {}
        }
    }
    let Some(cells) = cells else {
        return Ok(None);
    };
    if row_count == 0 || column_count == 0 {
        return Ok(None);
    }
    if row_count.saturating_mul(column_count) > MAX_TABLE_CELLS {
        return Ok(None);
    }

    let mut grid = vec![vec![String::new(); column_count]; row_count];
    for column in cells
        .message(6)
        .into_iter()
        .flat_map(|dict| dict.messages(1))
    {
        let Some(&column_index) = columns.get(payload.uuid(column.message(1))) else {
            continue;
        };
        let column_cells = payload.target(column.message(2));
        for cell in column_cells
            .and_then(|cells| cells.message(6))
            .into_iter()
            .flat_map(|dict| dict.messages(1))
        {
            let Some(&row_index) = rows.get(payload.uuid(cell.message(1))) else {
                continue;
            };
            let note = payload
                .target(cell.message(2))
                .and_then(|content| content.message(10));
            if let Some(note) = note {
                grid[row_index][column_index] = cell_markdown(&DecodedNote::from_note(note));
            }
        }
    }
    Ok(Some(grid))
}

/// `tableToMarkdown`: the first row is the header; `""` for an empty table.
pub(super) fn table_to_markdown(rows: &[Vec<String>]) -> String {
    let Some((header, body)) = rows.split_first() else {
        return String::new();
    };
    if header.is_empty() {
        return String::new();
    }
    let line = |cells: &[String]| {
        let cells: Vec<&str> = (0..header.len())
            .map(|at| cells.get(at).map_or("", String::as_str))
            .collect();
        format!("| {} |", cells.join(" | "))
    };
    let mut out = vec![
        line(header),
        format!("| {} |", vec!["---"; header.len()].join(" | ")),
    ];
    out.extend(body.iter().map(|row| line(row)));
    out.join("\n")
}

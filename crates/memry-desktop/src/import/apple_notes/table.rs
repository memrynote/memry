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

use std::cell::Cell;
use std::collections::HashMap;
use std::collections::hash_map::Entry;

use super::convert::cell_markdown;
use super::proto::{DecodedNote, Message, Msg, ProtoError, TABLE_TOO_LARGE};

const ROWS: &str = "crRows";
const COLUMNS: &str = "crColumns";
const CELL_COLUMNS: &str = "cellColumns";
const UUID_INDEX: &str = "UUIDIndex";
const ICTABLE: &str = "com.apple.notes.ICTable";

/// The cells a table may have. Electron sized its grid from the payload's row and column lists
/// with no bound, so a crafted payload of a few hundred kilobytes could ask for billions of
/// cells; Apple Notes tables are far smaller. Each cell is visited once, so the cell entries a
/// table visits are capped at the same count.
pub(super) const MAX_TABLE_CELLS: usize = 1_000_000;

/// The bytes of cell text a table may hold. Many cells may point at one shared content object,
/// and Electron copied its text into each of them without a bound.
pub(super) const MAX_TABLE_TEXT_BYTES: usize = 64 * 1024 * 1024;

thread_local! {
    static STEPS: Cell<usize> = const { Cell::new(0) };
}

/// Wrapper entries scanned and cells converted on this thread so far, for the untrusted-input
/// complexity tests: the uuid index and the cell cache keep both linear in the payload.
#[doc(hidden)]
pub fn steps() -> usize {
    STEPS.with(Cell::get)
}

fn step() {
    STEPS.with(|steps| steps.set(steps.get() + 1));
}

/// The lists every reference indexes into.
struct Payload<'m, 'a> {
    objects: Vec<&'m Message<'a>>,
    keys: Vec<String>,
    uuids: Vec<String>,
    /// Per object, the uuid index an NSUUID wrapper holds, resolved once: Electron scanned a
    /// wrapper's entries again for every reference to it.
    wrapped: Vec<Option<usize>>,
}

impl<'m, 'a> Payload<'m, 'a> {
    /// `reference.objectIndex` of an `ObjectID`, when it names an object.
    fn index(&self, reference: Option<&Message<'a>>) -> Option<usize> {
        let index = usize::try_from(reference?.int32(6)?).ok()?;
        (index < self.objects.len()).then_some(index)
    }

    /// `objects[reference.objectIndex]`.
    fn target(&self, reference: Option<&Message<'a>>) -> Option<&'m Message<'a>> {
        self.index(reference).map(|index| self.objects[index])
    }

    fn key(&self, index: Option<i32>) -> Option<&str> {
        self.keys
            .get(usize::try_from(index?).ok()?)
            .map(String::as_str)
    }

    /// The uuid index `object` holds when it is an NSUUID wrapper.
    fn wrapped_uuid(&self, object: &Message<'a>) -> Option<usize> {
        let index = object
            .message(13)?
            .messages(3)
            .inspect(|_| step())
            .find(|entry| self.key(entry.int32(1)) == Some(UUID_INDEX))?
            .message(2)?
            .uint(2)?;
        usize::try_from(index).ok()
    }

    /// `targetUuid`: the uuid an NSUUID wrapper object holds the index of, `""` when unresolved.
    fn uuid(&self, reference: Option<&Message<'a>>) -> &str {
        self.index(reference)
            .and_then(|index| self.wrapped[index])
            .and_then(|uuid| self.uuids.get(uuid))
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
    let mut payload = Payload {
        objects: data.messages(3).collect(),
        keys: data.all_bytes(4).map(text).collect(),
        uuids: data.all_bytes(6).map(hex::encode).collect(),
        wrapped: Vec::new(),
    };
    payload.wrapped = payload
        .objects
        .iter()
        .map(|object| payload.wrapped_uuid(object))
        .collect();
    let types: Vec<String> = data.all_bytes(5).map(text).collect();
    let root = payload.objects.iter().find_map(|object| {
        let map = object.message(13)?;
        let kind = types.get(usize::try_from(map.int32(1)?).ok()?)?;
        (kind == ICTABLE).then_some(map)
    });
    let Some(root) = root else {
        return Ok(None);
    };

    // The last entry of each key wins, as Electron's assignments did; positions are read once.
    let (mut row_set, mut column_set, mut cells) = (None, None, None);
    for entry in root.messages(3) {
        let Some(target) = payload.target(entry.message(2)) else {
            continue;
        };
        match payload.key(entry.int32(1)) {
            Some(ROWS) => row_set = Some(target),
            Some(COLUMNS) => column_set = Some(target),
            Some(CELL_COLUMNS) => cells = Some(target),
            _ => {}
        }
    }
    let (rows, row_count) =
        row_set.map_or_else(Default::default, |set| payload.positions(set.message(16)));
    let (columns, column_count) =
        column_set.map_or_else(Default::default, |set| payload.positions(set.message(16)));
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
    // Each content object is converted once, however many cells point at it.
    let mut converted: HashMap<usize, String> = HashMap::new();
    let (mut visits, mut text_bytes) = (0usize, 0usize);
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
            visits += 1;
            if visits > MAX_TABLE_CELLS {
                return Err(TABLE_TOO_LARGE);
            }
            let Some(&row_index) = rows.get(payload.uuid(cell.message(1))) else {
                continue;
            };
            let Some(content) = payload.index(cell.message(2)) else {
                continue;
            };
            let markdown = match converted.entry(content) {
                Entry::Occupied(known) => known.into_mut(),
                Entry::Vacant(slot) => {
                    let Some(note) = payload.objects[content].message(10) else {
                        continue;
                    };
                    step();
                    slot.insert(cell_markdown(&DecodedNote::from_note(note)?))
                }
            };
            text_bytes = text_bytes.saturating_add(markdown.len());
            if text_bytes > MAX_TABLE_TEXT_BYTES {
                return Err(TABLE_TOO_LARGE);
            }
            grid[row_index][column_index] = markdown.clone();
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

//! The protobuf messages of a note body (`ciofecaforensics.Document`) and of a table payload
//! (`ciofecaforensics.MergableDataProto`), read as protobufjs reads the Apple Notes descriptor
//! (`packages/importers/src/apple-notes/descriptor.ts`): a known field is read as the type its
//! number declares, whatever wire type it carries; a singular field seen twice keeps its last
//! value; an unknown field is skipped by its wire type, and wire types 4, 6 and 7 fail the
//! decode. Every declared field is read, used or not, so input protobufjs refuses is refused.
//!
//! The schema has no recursive message, so nesting is bounded by it; groups are skipped with a
//! counter, not recursion. Each field read counts one step ([`steps`]), and one decode stops at
//! [`MAX_DECODE_STEPS`]: every kept field costs one step, so the steps bound the fields of every
//! message. A run of no length is dropped, and a note keeps at most one run per text unit and
//! one more ([`DecodedNote::from_note`]).

use std::cell::Cell;

/// A malformed message. protobufjs throws its own sentences; these are shorter.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{0}")]
pub struct ProtoError(&'static str);

const TRUNCATED: ProtoError = ProtoError("index out of range");
const BAD_VARINT: ProtoError = ProtoError("invalid varint encoding");
const BAD_WIRE_TYPE: ProtoError = ProtoError("invalid wire type");
/// A message past [`MAX_DECODE_STEPS`].
pub(super) const TOO_MANY_FIELDS: ProtoError = ProtoError("Note data has too many fields");
/// A note with more runs than its text has units, and one more.
pub(super) const TOO_MANY_RUNS: ProtoError = ProtoError("Note data has too many attribute runs");
/// A table whose cells visit or copy more than its caps (`table.rs`).
pub(super) const TABLE_TOO_LARGE: ProtoError = ProtoError("Table is too large");

/// The fields one decode reads. Electron decoded without a bound: each empty run (`2a 00`, two
/// bytes) became an object, so a 64 MiB body held tens of millions of them, gigabytes of
/// memory. A kept field costs about 40 bytes, so this bounds a decode to tens of megabytes;
/// a note with 100,000 formatted runs reads under it.
pub(super) const MAX_DECODE_STEPS: usize = 1_000_000;

thread_local! {
    static STEPS: Cell<usize> = const { Cell::new(0) };
}

/// Fields read on this thread so far, for the untrusted-input complexity tests.
#[doc(hidden)]
pub fn steps() -> usize {
    STEPS.with(Cell::get)
}

/// The message types of the descriptor that the importer reads.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Msg {
    Color,
    AttachmentInfo,
    Font,
    ParagraphStyle,
    Checklist,
    AttributeRun,
    Document,
    Note,
    ObjectId,
    DictionaryElement,
    Dictionary,
    RegisterLatest,
    MapEntry,
    ObjectMap,
    OrderedSetArrayAttachment,
    OrderedSetArray,
    OrderedSetOrdering,
    OrderedSet,
    Entry,
    ObjectData,
    MergableObject,
    MergableProto,
}

#[derive(Debug, Clone, Copy)]
enum Kind {
    /// `int32`, `uint64`: a varint.
    Varint,
    /// `float`: four bytes, never kept.
    Float,
    /// `string`, `bytes`: a length and the bytes.
    Bytes,
    Message(Msg),
}

/// The declared type of field `number` of `msg`, `None` for a field the descriptor lacks.
fn kind(msg: Msg, number: u32) -> Option<Kind> {
    use Kind::{Bytes, Float, Message, Varint};
    use Msg::*;
    Some(match (msg, number) {
        (Color, 1..=4) | (Font, 2) => Float,
        (AttachmentInfo, 1 | 2) | (Font, 1) | (Checklist, 1) | (AttributeRun, 9) => Bytes,
        (Note, 2) | (ObjectId, 4) | (OrderedSetArrayAttachment, 2) | (ObjectData, 4..=6) => Bytes,
        (Font, 3) | (ParagraphStyle, 1 | 2 | 4 | 8) | (Checklist, 2) => Varint,
        (AttributeRun, 1 | 5..=8) | (Document, 2) | (ObjectId, 2 | 6) | (MapEntry, 1) => Varint,
        (ObjectMap, 1) | (OrderedSetArrayAttachment, 1) | (MergableObject, 2) => Varint,
        (ParagraphStyle, 5) => Message(Checklist),
        (AttributeRun, 2) => Message(ParagraphStyle),
        (AttributeRun, 3) => Message(Font),
        (AttributeRun, 10) => Message(Color),
        (AttributeRun, 12) => Message(AttachmentInfo),
        (Document, 3) | (OrderedSetArray, 1) | (Entry, 10) => Message(Note),
        (Note, 5) => Message(AttributeRun),
        (DictionaryElement, 1 | 2) | (RegisterLatest, 2) | (MapEntry, 2) => Message(ObjectId),
        (Dictionary, 1) => Message(DictionaryElement),
        (ObjectMap, 3) => Message(MapEntry),
        (OrderedSetArray, 2) => Message(OrderedSetArrayAttachment),
        (OrderedSetOrdering, 1) => Message(OrderedSetArray),
        (OrderedSetOrdering, 2) | (OrderedSet, 2) | (Entry, 6) => Message(Dictionary),
        (OrderedSet, 1) => Message(OrderedSetOrdering),
        (Entry, 1) => Message(RegisterLatest),
        (Entry, 13) => Message(ObjectMap),
        (Entry, 16) => Message(OrderedSet),
        (ObjectData, 3) => Message(Entry),
        (MergableObject, 3) => Message(ObjectData),
        (MergableProto, 2) => Message(MergableObject),
        _ => return None,
    })
}

#[derive(Debug)]
enum Value<'a> {
    Varint(u64),
    Float,
    Bytes(&'a [u8]),
    Message(Message<'a>),
}

/// One decoded message: its declared fields in wire order.
#[derive(Debug, Default)]
pub(super) struct Message<'a> {
    fields: Vec<(u32, Value<'a>)>,
}

/// One step of a decode that may take `left` more.
fn step(left: &mut usize) -> Result<(), ProtoError> {
    STEPS.with(|steps| steps.set(steps.get() + 1));
    *left = left.checked_sub(1).ok_or(TOO_MANY_FIELDS)?;
    Ok(())
}

impl<'a> Message<'a> {
    /// Decodes `bytes` as a `msg`, in at most [`MAX_DECODE_STEPS`] steps.
    pub(super) fn decode(msg: Msg, bytes: &'a [u8]) -> Result<Self, ProtoError> {
        let mut left = MAX_DECODE_STEPS;
        Self::decode_in(msg, bytes, &mut left)
    }

    fn decode_in(msg: Msg, bytes: &'a [u8], left: &mut usize) -> Result<Self, ProtoError> {
        let mut reader = Reader { buf: bytes, pos: 0 };
        let mut fields = Vec::new();
        while reader.pos < bytes.len() {
            step(left)?;
            let tag = reader.varint()? as u32;
            let (number, wire) = (tag >> 3, tag & 7);
            let value = match kind(msg, number) {
                Some(Kind::Varint) => Value::Varint(reader.varint()?),
                Some(Kind::Float) => {
                    reader.take(4)?;
                    Value::Float
                }
                Some(Kind::Bytes) => Value::Bytes(reader.delimited()?),
                Some(Kind::Message(inner)) => {
                    Value::Message(Self::decode_in(inner, reader.delimited()?, left)?)
                }
                None => {
                    reader.skip(wire, left)?;
                    continue;
                }
            };
            fields.push((number, value));
        }
        Ok(Self { fields })
    }

    fn last(&self, number: u32) -> Option<&Value<'a>> {
        self.fields
            .iter()
            .rev()
            .find(|(at, _)| *at == number)
            .map(|(_, value)| value)
    }

    fn all(&self, number: u32) -> impl Iterator<Item = &Value<'a>> {
        self.fields
            .iter()
            .filter(move |(at, _)| *at == number)
            .map(|(_, value)| value)
    }

    /// A `uint64` field, as protobufjs's `longs: Number` reads one.
    pub(super) fn uint(&self, number: u32) -> Option<u64> {
        match self.last(number)? {
            Value::Varint(value) => Some(*value),
            _ => None,
        }
    }

    /// An `int32` field: the varint's low 32 bits, signed.
    pub(super) fn int32(&self, number: u32) -> Option<i32> {
        self.uint(number).map(|value| value as u32 as i32)
    }

    pub(super) fn bytes(&self, number: u32) -> Option<&'a [u8]> {
        match self.last(number)? {
            Value::Bytes(bytes) => Some(bytes),
            _ => None,
        }
    }

    /// A `string` field; malformed UTF-8 becomes U+FFFD.
    pub(super) fn string(&self, number: u32) -> Option<String> {
        self.bytes(number)
            .map(|bytes| String::from_utf8_lossy(bytes).into_owned())
    }

    pub(super) fn message(&self, number: u32) -> Option<&Message<'a>> {
        match self.last(number)? {
            Value::Message(message) => Some(message),
            _ => None,
        }
    }

    /// A `repeated` message field.
    pub(super) fn messages(&self, number: u32) -> impl Iterator<Item = &Message<'a>> {
        self.all(number).filter_map(|value| match value {
            Value::Message(message) => Some(message),
            _ => None,
        })
    }

    /// A `repeated string` or `repeated bytes` field.
    pub(super) fn all_bytes(&self, number: u32) -> impl Iterator<Item = &'a [u8]> + '_ {
        self.all(number).filter_map(|value| match value {
            Value::Bytes(bytes) => Some(*bytes),
            _ => None,
        })
    }
}

struct Reader<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    fn varint(&mut self) -> Result<u64, ProtoError> {
        let mut value = 0u64;
        for index in 0..10 {
            let byte = *self.buf.get(self.pos).ok_or(TRUNCATED)?;
            self.pos += 1;
            value |= u64::from(byte & 0x7f) << (7 * index);
            if byte < 0x80 {
                return Ok(value);
            }
        }
        Err(BAD_VARINT)
    }

    fn take(&mut self, len: usize) -> Result<&'a [u8], ProtoError> {
        let end = self.pos.checked_add(len).ok_or(TRUNCATED)?;
        let bytes = self.buf.get(self.pos..end).ok_or(TRUNCATED)?;
        self.pos = end;
        Ok(bytes)
    }

    /// A length (protobufjs's `uint32`) and that many bytes.
    fn delimited(&mut self) -> Result<&'a [u8], ProtoError> {
        let len = self.varint()? as u32;
        self.take(len as usize)
    }

    /// `skipType`: a group is skipped to its end tag, counted rather than recursed.
    fn skip(&mut self, wire: u32, left: &mut usize) -> Result<(), ProtoError> {
        let mut groups = 0usize;
        let mut wire = wire;
        loop {
            match wire {
                0 => {
                    self.varint()?;
                }
                1 => {
                    self.take(8)?;
                }
                2 => {
                    self.delimited()?;
                }
                3 => groups += 1,
                4 if groups > 0 => groups -= 1,
                5 => {
                    self.take(4)?;
                }
                _ => return Err(BAD_WIRE_TYPE),
            }
            if groups == 0 {
                return Ok(());
            }
            step(left)?;
            wire = self.varint()? as u32 & 7;
        }
    }
}

/// `ParagraphStyle`, as the converter reads it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) struct ParagraphStyle {
    /// `ANStyleType`; -1 (`Default`) when unset.
    pub style_type: i32,
    pub indent: i32,
    pub checked: bool,
    pub blockquote: bool,
}

/// `AttachmentInfo`; an unset string is empty.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) struct AttachmentInfo {
    pub identifier: String,
    pub type_uti: String,
}

/// `AttributeRun`: the formatting of `length` UTF-16 units of the note text.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) struct AttributeRun {
    pub length: i32,
    pub style: Option<ParagraphStyle>,
    pub font_weight: i32,
    pub strikethrough: bool,
    /// Empty when unset.
    pub link: String,
    pub attachment: Option<AttachmentInfo>,
}

/// `DecodedNote`: the note text as UTF-16 units and its runs.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) struct DecodedNote {
    pub text: Vec<u16>,
    pub runs: Vec<AttributeRun>,
}

impl DecodedNote {
    /// A `Note` message: a note body's, or a table cell's. A run of no length covers no text and
    /// is dropped; in Electron a negative one moved the next run back over text already written
    /// (`convert-doc.ts:46-55`). Each run left covers a unit, so a note with more runs than
    /// units, and one more, is refused.
    pub(super) fn from_note(note: &Message<'_>) -> Result<Self, ProtoError> {
        let text: Vec<u16> = note.string(2).unwrap_or_default().encode_utf16().collect();
        let mut runs = Vec::new();
        for run in note.messages(5) {
            if run.int32(1).unwrap_or(0) <= 0 {
                continue;
            }
            if runs.len() > text.len() {
                return Err(TOO_MANY_RUNS);
            }
            runs.push(attribute_run(run));
        }
        Ok(Self { text, runs })
    }
}

fn attribute_run(run: &Message<'_>) -> AttributeRun {
    AttributeRun {
        length: run.int32(1).unwrap_or(0),
        style: run.message(2).map(|style| ParagraphStyle {
            style_type: style.int32(1).unwrap_or(-1),
            indent: style.int32(4).unwrap_or(0),
            checked: style
                .message(5)
                .is_some_and(|checklist| checklist.int32(2).unwrap_or(0) != 0),
            blockquote: style.int32(8).unwrap_or(0) != 0,
        }),
        font_weight: run.int32(5).unwrap_or(0),
        strikethrough: run.int32(7).unwrap_or(0) != 0,
        link: run.string(9).unwrap_or_default(),
        attachment: run.message(12).map(|info| AttachmentInfo {
            identifier: info.string(1).unwrap_or_default(),
            type_uti: info.string(2).unwrap_or_default(),
        }),
    }
}

/// `decodeNote`: an already gunzipped `Document`.
pub(super) fn decode_note(bytes: &[u8]) -> Result<DecodedNote, ProtoError> {
    let document = Message::decode(Msg::Document, bytes)?;
    Ok(document
        .message(3)
        .map(DecodedNote::from_note)
        .transpose()?
        .unwrap_or_default())
}

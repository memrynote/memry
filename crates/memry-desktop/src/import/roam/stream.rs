//! Streaming typed JSON reader for Roam Research exports.
//!
//! Uses `serde_json::Deserializer::from_reader` over a 64 KiB `BufReader` with a custom
//! `SeqAccess` visitor so only one [`RoamPage`] lives in RAM at a time — avoiding `memry_web`'s
//! `Vec<char>` (4x file size) and untyped `JsValue` DOM.

use std::cell::Cell;
use std::fmt;
use std::io::{self, BufReader, Read};
use std::path::Path;
use std::rc::Rc;

use serde::de::{self, Deserialize, DeserializeSeed, Deserializer, MapAccess, SeqAccess, Visitor};
use tokio_util::sync::CancellationToken;

use super::seeds::{
    BlockStringSeed, BoundedIgnored, HeadingSeed, OptionalStringSeed, PageUidSeed, TimeSeed,
};
use crate::import::open_regular;
use crate::import::text_stream::{JsonSurrogateSanitizingReader, LossyUtf8Reader};

const BUF_CAPACITY: usize = 64 * 1024;
/// Matches `memry_web::json::MAX_DEPTH`: `chain(490)` (982 levels) imports cleanly while
/// hostile 100,000-level nesting fails closed with `"Invalid JSON"` on a 2 MiB stack.
pub(super) const MAX_JSON_DEPTH: usize = 1000;

pub(super) enum PageUid {
    None,
    String(String),
    TruthyNonString,
}

pub(super) enum ChildrenValue {
    Empty,
    StringLen(usize),
    Blocks(Vec<BlockItem>),
    NotIterable,
}

pub(super) enum BlockItem {
    Block(Box<RoamBlock>),
    Empty,
    Null,
}

pub(super) enum BlockString {
    Text(String),
    NotString,
}

pub(super) struct RoamBlock {
    pub(super) uid: Option<String>,
    pub(super) string: BlockString,
    /// Heading level 0..=6, coerced with JavaScript semantics during deserialization.
    pub(super) heading: u8,
    pub(super) children: ChildrenValue,
}

pub(super) struct RoamPage {
    pub(super) title: String,
    pub(super) uid: PageUid,
    pub(super) create_time: Option<f64>,
    pub(super) edit_time: Option<f64>,
    pub(super) children: ChildrenValue,
}

pub(super) enum FileStreamOutcome {
    Ok { pages: usize, bytes_read: usize },
    NotRoam { bytes_read: usize },
    InvalidJson { bytes_read: usize },
    FileError(io::Error),
    TotalCapExceeded,
    Cancelled,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum CapHit {
    None,
    FileCap,
    TotalCap,
}

struct CappedReader<R> {
    inner: R,
    file_cap: u64,
    total_left: u64,
    read: u64,
    cap_hit: Rc<Cell<CapHit>>,
}

impl<R: Read> Read for CappedReader<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.inner.read(buf)?;
        self.read = self.read.saturating_add(n as u64);
        if self.read > self.file_cap {
            self.cap_hit.set(CapHit::FileCap);
            return Err(io::Error::other(format!(
                "File is larger than {} MB",
                self.file_cap / (1024 * 1024)
            )));
        }
        if self.read > self.total_left {
            self.cap_hit.set(CapHit::TotalCap);
            return Err(io::Error::other("total cap exceeded"));
        }
        Ok(n)
    }
}

enum PageField {
    Title,
    Uid,
    CreateTime,
    EditTime,
    Children,
    Other,
}

impl<'de> Deserialize<'de> for PageField {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl Visitor<'_> for V {
            type Value = PageField;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("page field key")
            }
            fn visit_str<E>(self, v: &str) -> Result<PageField, E> {
                Ok(match v {
                    "title" => PageField::Title,
                    "uid" => PageField::Uid,
                    "create-time" => PageField::CreateTime,
                    "edit-time" => PageField::EditTime,
                    "children" => PageField::Children,
                    _ => PageField::Other,
                })
            }
        }
        d.deserialize_identifier(V)
    }
}

enum BlockField {
    Uid,
    String,
    Heading,
    Children,
    Other,
}

impl<'de> Deserialize<'de> for BlockField {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl Visitor<'_> for V {
            type Value = BlockField;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("block field key")
            }
            fn visit_str<E>(self, v: &str) -> Result<BlockField, E> {
                Ok(match v {
                    "uid" => BlockField::Uid,
                    "string" => BlockField::String,
                    "heading" => BlockField::Heading,
                    "children" => BlockField::Children,
                    _ => BlockField::Other,
                })
            }
        }
        d.deserialize_identifier(V)
    }
}

#[derive(Clone, Copy)]
struct ChildrenSeed(usize);

impl<'de> DeserializeSeed<'de> for ChildrenSeed {
    type Value = ChildrenValue;
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<ChildrenValue, D::Error> {
        if self.0 > MAX_JSON_DEPTH {
            return Err(de::Error::custom("nesting too deep"));
        }
        d.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for ChildrenSeed {
    type Value = ChildrenValue;
    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("children value")
    }
    fn visit_unit<E>(self) -> Result<ChildrenValue, E> {
        Ok(ChildrenValue::Empty)
    }
    fn visit_str<E>(self, v: &str) -> Result<ChildrenValue, E> {
        Ok(ChildrenValue::StringLen(v.chars().count()))
    }
    fn visit_bool<E>(self, _: bool) -> Result<ChildrenValue, E> {
        Ok(ChildrenValue::NotIterable)
    }
    fn visit_i64<E>(self, _: i64) -> Result<ChildrenValue, E> {
        Ok(ChildrenValue::NotIterable)
    }
    fn visit_u64<E>(self, _: u64) -> Result<ChildrenValue, E> {
        Ok(ChildrenValue::NotIterable)
    }
    fn visit_f64<E>(self, _: f64) -> Result<ChildrenValue, E> {
        Ok(ChildrenValue::NotIterable)
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<ChildrenValue, A::Error> {
        while map
            .next_entry_seed(BoundedIgnored(self.0 + 1), BoundedIgnored(self.0 + 1))?
            .is_some()
        {}
        Ok(ChildrenValue::NotIterable)
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<ChildrenValue, A::Error> {
        let mut items = Vec::new();
        while let Some(item) = seq.next_element_seed(BlockItemSeed(self.0 + 1))? {
            items.push(item);
        }
        Ok(ChildrenValue::Blocks(items))
    }
}

#[derive(Clone, Copy)]
struct BlockItemSeed(usize);

impl<'de> DeserializeSeed<'de> for BlockItemSeed {
    type Value = BlockItem;
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<BlockItem, D::Error> {
        if self.0 > MAX_JSON_DEPTH {
            return Err(de::Error::custom("nesting too deep"));
        }
        d.deserialize_any(self)
    }
}

#[inline(never)]
fn read_block_scalar_field<'de, A: MapAccess<'de>>(
    field: BlockField,
    map: &mut A,
    block: &mut RoamBlock,
    depth: usize,
) -> Result<(), A::Error> {
    match field {
        BlockField::Uid => block.uid = map.next_value_seed(OptionalStringSeed(depth))?,
        BlockField::String => block.string = map.next_value_seed(BlockStringSeed(depth))?,
        BlockField::Heading => block.heading = map.next_value_seed(HeadingSeed(depth))?,
        BlockField::Other => map.next_value_seed(BoundedIgnored(depth))?,
        BlockField::Children => unreachable!("handled by caller"),
    }
    Ok(())
}

impl<'de> Visitor<'de> for BlockItemSeed {
    type Value = BlockItem;
    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("block item")
    }
    fn visit_unit<E>(self) -> Result<BlockItem, E> {
        Ok(BlockItem::Null)
    }
    fn visit_bool<E>(self, _: bool) -> Result<BlockItem, E> {
        Ok(BlockItem::Empty)
    }
    fn visit_i64<E>(self, _: i64) -> Result<BlockItem, E> {
        Ok(BlockItem::Empty)
    }
    fn visit_u64<E>(self, _: u64) -> Result<BlockItem, E> {
        Ok(BlockItem::Empty)
    }
    fn visit_f64<E>(self, _: f64) -> Result<BlockItem, E> {
        Ok(BlockItem::Empty)
    }
    fn visit_str<E>(self, _: &str) -> Result<BlockItem, E> {
        Ok(BlockItem::Empty)
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<BlockItem, A::Error> {
        while seq.next_element_seed(BoundedIgnored(self.0 + 1))?.is_some() {}
        Ok(BlockItem::Empty)
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<BlockItem, A::Error> {
        let mut block = Box::new(RoamBlock {
            uid: None,
            string: BlockString::Text(String::new()),
            heading: 0,
            children: ChildrenValue::Empty,
        });
        while let Some(field) = map.next_key::<BlockField>()? {
            if matches!(field, BlockField::Children) {
                block.children = map.next_value_seed(ChildrenSeed(self.0 + 1))?;
            } else {
                read_block_scalar_field(field, &mut map, &mut block, self.0 + 1)?;
            }
        }
        Ok(BlockItem::Block(block))
    }
}

enum PageEntry {
    Page(RoamPage),
    NotPage,
}

#[derive(Clone, Copy)]
struct PageSeed;

impl<'de> DeserializeSeed<'de> for PageSeed {
    type Value = PageEntry;
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<PageEntry, D::Error> {
        d.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for PageSeed {
    type Value = PageEntry;
    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("page object")
    }
    fn visit_unit<E>(self) -> Result<PageEntry, E> {
        Ok(PageEntry::NotPage)
    }
    fn visit_bool<E>(self, _: bool) -> Result<PageEntry, E> {
        Ok(PageEntry::NotPage)
    }
    fn visit_i64<E>(self, _: i64) -> Result<PageEntry, E> {
        Ok(PageEntry::NotPage)
    }
    fn visit_u64<E>(self, _: u64) -> Result<PageEntry, E> {
        Ok(PageEntry::NotPage)
    }
    fn visit_f64<E>(self, _: f64) -> Result<PageEntry, E> {
        Ok(PageEntry::NotPage)
    }
    fn visit_str<E>(self, _: &str) -> Result<PageEntry, E> {
        Ok(PageEntry::NotPage)
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<PageEntry, A::Error> {
        while seq.next_element_seed(BoundedIgnored(2))?.is_some() {}
        Ok(PageEntry::NotPage)
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<PageEntry, A::Error> {
        let mut title: Option<String> = None;
        let mut uid = PageUid::None;
        let mut create_time = None;
        let mut edit_time = None;
        let mut children = ChildrenValue::Empty;
        while let Some(field) = map.next_key::<PageField>()? {
            match field {
                PageField::Title => title = map.next_value_seed(OptionalStringSeed(2))?,
                PageField::Uid => uid = map.next_value_seed(PageUidSeed(2))?,
                PageField::CreateTime => create_time = map.next_value_seed(TimeSeed(2))?,
                PageField::EditTime => edit_time = map.next_value_seed(TimeSeed(2))?,
                PageField::Children => children = map.next_value_seed(ChildrenSeed(2))?,
                PageField::Other => map.next_value_seed(BoundedIgnored(2))?,
            }
        }
        match title {
            Some(title) => Ok(PageEntry::Page(RoamPage {
                title,
                uid,
                create_time,
                edit_time,
                children,
            })),
            None => Ok(PageEntry::NotPage),
        }
    }
}

enum RootOutcome {
    Pages(usize),
    NotRoam,
    Cancelled,
}

struct RootVisitor<'a, F> {
    cancel: &'a CancellationToken,
    on_page: F,
}

impl<'de, F: FnMut(RoamPage)> Visitor<'de> for RootVisitor<'_, F> {
    type Value = RootOutcome;
    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("array of Roam pages")
    }
    fn visit_unit<E>(self) -> Result<RootOutcome, E> {
        Ok(RootOutcome::NotRoam)
    }
    fn visit_bool<E>(self, _: bool) -> Result<RootOutcome, E> {
        Ok(RootOutcome::NotRoam)
    }
    fn visit_i64<E>(self, _: i64) -> Result<RootOutcome, E> {
        Ok(RootOutcome::NotRoam)
    }
    fn visit_u64<E>(self, _: u64) -> Result<RootOutcome, E> {
        Ok(RootOutcome::NotRoam)
    }
    fn visit_f64<E>(self, _: f64) -> Result<RootOutcome, E> {
        Ok(RootOutcome::NotRoam)
    }
    fn visit_str<E>(self, _: &str) -> Result<RootOutcome, E> {
        Ok(RootOutcome::NotRoam)
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<RootOutcome, A::Error> {
        while map
            .next_entry_seed(BoundedIgnored(1), BoundedIgnored(1))?
            .is_some()
        {}
        Ok(RootOutcome::NotRoam)
    }
    fn visit_seq<A: SeqAccess<'de>>(mut self, mut seq: A) -> Result<RootOutcome, A::Error> {
        let mut count = 0usize;
        let mut valid = true;
        while let Some(entry) = seq.next_element_seed(PageSeed)? {
            if self.cancel.is_cancelled() {
                return Ok(RootOutcome::Cancelled);
            }
            match entry {
                PageEntry::Page(page) if valid => {
                    (self.on_page)(page);
                    count += 1;
                }
                PageEntry::Page(_) => {}
                PageEntry::NotPage => valid = false,
            }
        }
        Ok(if valid {
            RootOutcome::Pages(count)
        } else {
            RootOutcome::NotRoam
        })
    }
}

/// Streams a Roam JSON export file one [`RoamPage`] at a time while enforcing `file_cap` and
/// `total_left`.
pub(super) fn stream_roam_file(
    path: &Path,
    file_cap: u64,
    total_left: u64,
    cancel: &CancellationToken,
    on_page: impl FnMut(RoamPage),
) -> FileStreamOutcome {
    let (file, size) = match open_regular(path) {
        Ok(opened) => opened,
        Err(error) => return FileStreamOutcome::FileError(error),
    };
    if size > file_cap {
        return FileStreamOutcome::FileError(io::Error::other(format!(
            "File is larger than {} MB",
            file_cap / (1024 * 1024)
        )));
    }
    if size > total_left {
        return FileStreamOutcome::TotalCapExceeded;
    }
    let cap_hit = Rc::new(Cell::new(CapHit::None));
    let reader = BufReader::with_capacity(
        BUF_CAPACITY,
        JsonSurrogateSanitizingReader::new(LossyUtf8Reader::new(CappedReader {
            inner: file,
            file_cap,
            total_left,
            read: 0,
            cap_hit: Rc::clone(&cap_hit),
        })),
    );
    let mut de = serde_json::Deserializer::from_reader(reader);
    de.disable_recursion_limit();
    let parsed = de.deserialize_any(RootVisitor { cancel, on_page });
    let ended = match parsed {
        Ok(RootOutcome::Cancelled) => return FileStreamOutcome::Cancelled,
        Ok(outcome) => match de.end() {
            Ok(()) => Ok(outcome),
            Err(err) => Err(err),
        },
        Err(err) => Err(err),
    };
    let bytes_read = size as usize;
    match ended {
        Ok(RootOutcome::Pages(pages)) => FileStreamOutcome::Ok { pages, bytes_read },
        Ok(RootOutcome::NotRoam) => FileStreamOutcome::NotRoam { bytes_read },
        Ok(RootOutcome::Cancelled) => FileStreamOutcome::Cancelled,
        Err(err) => match cap_hit.get() {
            CapHit::TotalCap => FileStreamOutcome::TotalCapExceeded,
            CapHit::FileCap => FileStreamOutcome::FileError(io::Error::other(format!(
                "File is larger than {} MB",
                file_cap / (1024 * 1024)
            ))),
            CapHit::None if err.is_io() => FileStreamOutcome::FileError(io::Error::from(err)),
            CapHit::None => FileStreamOutcome::InvalidJson { bytes_read },
        },
    }
}

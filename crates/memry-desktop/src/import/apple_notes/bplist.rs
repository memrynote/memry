//! `bplist.ts`: a minimal reader of Apple binary property lists (`bplist00`) and of the
//! NSKeyedArchiver graphs built on them, for the crypto envelope of a locked note. Null, bool,
//! int, real, date, data, ASCII and UTF-16 strings, arrays, sets, dicts and UIDs.
//!
//! Electron's reader stopped at a nesting depth of 64 but could revisit a shared container
//! without end (an array holding itself twice per level doubles the work 64 times). This one
//! also stops after visiting more objects than the input has bytes ([`visits`]).

use std::cell::Cell;
use std::collections::HashMap;

const MAGIC: &[u8] = b"bplist00";
const TRAILER_BYTES: usize = 32;
const DEPTH_LIMIT: usize = 64;
/// `Number.MAX_SAFE_INTEGER`.
const MAX_SAFE: u64 = (1 << 53) - 1;

thread_local! {
    static VISITS: Cell<usize> = const { Cell::new(0) };
}

/// Objects read on this thread so far, for the untrusted-input complexity tests.
#[doc(hidden)]
pub fn visits() -> usize {
    VISITS.with(Cell::get)
}

/// `PlistValue`. A dict keeps its string keys in order, a later duplicate replacing the value.
#[derive(Debug, Clone, PartialEq)]
pub(super) enum Plist {
    Null,
    Bool(bool),
    Number(f64),
    /// An integer outside `Number`'s safe range.
    BigInt(i64),
    Str(String),
    Data(Vec<u8>),
    Uid(u64),
    Array(Vec<Plist>),
    Dict(Vec<(String, Plist)>),
}

impl Plist {
    pub(super) fn get(&self, key: &str) -> Option<&Plist> {
        match self {
            Self::Dict(entries) => entries
                .iter()
                .find(|(held, _)| held == key)
                .map(|(_, value)| value),
            _ => None,
        }
    }

    pub(super) fn data(&self) -> Option<&[u8]> {
        match self {
            Self::Data(bytes) => Some(bytes),
            _ => None,
        }
    }

    pub(super) fn number(&self) -> Option<f64> {
        match self {
            Self::Number(number) => Some(*number),
            _ => None,
        }
    }
}

/// Malformed input (`RangeError` in Electron).
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub(super) enum PlistError {
    #[error("not a binary plist")]
    NotPlist,
    #[error("bad trailer")]
    Trailer,
    #[error("bad object ref")]
    Reference,
    #[error("unsupported plist object")]
    Unsupported,
    #[error("integer too large")]
    TooLarge,
    #[error("index out of range")]
    Bounds,
}

/// `isBinaryPlist`.
pub(super) fn is_binary_plist(data: &[u8]) -> bool {
    data.len() > TRAILER_BYTES && data.starts_with(MAGIC)
}

/// `readUInt`: a big-endian unsigned integer of `size` bytes; past six bytes, the last eight.
fn read_uint(data: &[u8], offset: usize, size: usize) -> Result<u64, PlistError> {
    if size > 6 {
        let start = (offset + size).checked_sub(8).ok_or(PlistError::Bounds)?;
        let bytes = data.get(start..start + 8).ok_or(PlistError::Bounds)?;
        let value = u64::from_be_bytes(bytes.try_into().map_err(|_| PlistError::Bounds)?);
        return if value > MAX_SAFE {
            Err(PlistError::TooLarge)
        } else {
            Ok(value)
        };
    }
    if size == 0 {
        return Err(PlistError::Bounds);
    }
    let bytes = data
        .get(offset..offset.checked_add(size).ok_or(PlistError::Bounds)?)
        .ok_or(PlistError::Bounds)?;
    Ok(bytes
        .iter()
        .fold(0u64, |value, byte| value << 8 | u64::from(*byte)))
}

fn index(value: u64) -> Result<usize, PlistError> {
    usize::try_from(value).map_err(|_| PlistError::Bounds)
}

/// Where reference `item` of a container starts.
fn slot(body: usize, item: usize, ref_size: usize) -> Result<usize, PlistError> {
    item.checked_mul(ref_size)
        .and_then(|offset| offset.checked_add(body))
        .ok_or(PlistError::Bounds)
}

/// `subarray(start, start + len)`: clamped to the buffer, as Node's is.
fn clamped(data: &[u8], start: usize, len: usize) -> &[u8] {
    let start = start.min(data.len());
    &data[start..start.saturating_add(len).min(data.len())]
}

struct Parser<'a> {
    data: &'a [u8],
    offset_size: usize,
    ref_size: usize,
    object_count: u64,
    table_offset: usize,
    budget: usize,
}

impl Parser<'_> {
    fn read(&mut self, index_value: u64, depth: usize) -> Result<Plist, PlistError> {
        VISITS.with(|visits| visits.set(visits.get() + 1));
        if depth > DEPTH_LIMIT || index_value >= self.object_count {
            return Err(PlistError::Reference);
        }
        self.budget = self.budget.checked_sub(1).ok_or(PlistError::Reference)?;
        let data = self.data;
        let at = self.table_offset + index(index_value)? * self.offset_size;
        let start = index(read_uint(data, at, self.offset_size)?)?;
        let marker = *data.get(start).ok_or(PlistError::Bounds)?;
        let (kind, low) = (marker >> 4, usize::from(marker & 0x0f));
        let mut body = start + 1;
        let length = |body: &mut usize| -> Result<usize, PlistError> {
            if low != 0x0f {
                return Ok(low);
            }
            let size_byte = *data.get(*body).ok_or(PlistError::Bounds)?;
            let bytes = 1usize << (size_byte & 0x0f);
            let value = read_uint(data, *body + 1, bytes)?;
            *body += 1 + bytes;
            index(value)
        };
        let fixed = |len: usize| data.get(body..body + len).ok_or(PlistError::Bounds);
        Ok(match kind {
            0x0 => match low {
                0x8 => Plist::Bool(false),
                0x9 => Plist::Bool(true),
                _ => Plist::Null,
            },
            0x1 => {
                let bytes = 1usize << low;
                if bytes < 8 {
                    Plist::Number(read_uint(data, body, bytes)? as f64)
                } else {
                    let wide =
                        i64::from_be_bytes(fixed(8)?.try_into().map_err(|_| PlistError::Bounds)?);
                    if wide.unsigned_abs() <= MAX_SAFE {
                        Plist::Number(wide as f64)
                    } else {
                        Plist::BigInt(wide)
                    }
                }
            }
            0x2 if low == 2 => {
                let bytes: [u8; 4] = fixed(4)?.try_into().map_err(|_| PlistError::Bounds)?;
                Plist::Number(f64::from(f32::from_be_bytes(bytes)))
            }
            0x2 | 0x3 => {
                let bytes: [u8; 8] = fixed(8)?.try_into().map_err(|_| PlistError::Bounds)?;
                Plist::Number(f64::from_be_bytes(bytes))
            }
            0x4 => {
                let len = length(&mut body)?;
                Plist::Data(clamped(data, body, len).to_vec())
            }
            0x5 => {
                let len = length(&mut body)?;
                Plist::Str(
                    clamped(data, body, len)
                        .iter()
                        .map(|&b| char::from(b))
                        .collect(),
                )
            }
            0x6 => {
                let len = length(&mut body)?;
                let bytes = clamped(data, body, len.saturating_mul(2));
                if !bytes.len().is_multiple_of(2) {
                    return Err(PlistError::Bounds);
                }
                let units: Vec<u16> = bytes
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .map(|pair| u16::from_be_bytes(*pair))
                    .collect();
                Plist::Str(String::from_utf16_lossy(&units))
            }
            0x8 => Plist::Uid(read_uint(data, body, low + 1)?),
            0xa | 0xc => {
                let len = length(&mut body)?;
                let mut items = Vec::new();
                for item in 0..len {
                    let reference =
                        read_uint(data, slot(body, item, self.ref_size)?, self.ref_size)?;
                    items.push(self.read(reference, depth + 1)?);
                }
                Plist::Array(items)
            }
            0xd => {
                let len = length(&mut body)?;
                let mut entries: Vec<(String, Plist)> = Vec::new();
                let mut at: HashMap<String, usize> = HashMap::new();
                for item in 0..len {
                    let key_ref = read_uint(data, slot(body, item, self.ref_size)?, self.ref_size)?;
                    let key = self.read(key_ref, depth + 1)?;
                    let value_at = slot(body, len.saturating_add(item), self.ref_size)?;
                    let value = self.read(read_uint(data, value_at, self.ref_size)?, depth + 1)?;
                    if let Plist::Str(key) = key {
                        match at.get(&key) {
                            Some(&held) => entries[held].1 = value,
                            None => {
                                at.insert(key.clone(), entries.len());
                                entries.push((key, value));
                            }
                        }
                    }
                }
                Plist::Dict(entries)
            }
            _ => return Err(PlistError::Unsupported),
        })
    }
}

/// `parseBinaryPlist`.
pub(super) fn parse_binary_plist(data: &[u8]) -> Result<Plist, PlistError> {
    if !is_binary_plist(data) {
        return Err(PlistError::NotPlist);
    }
    let trailer = data.len() - TRAILER_BYTES;
    let offset_size = usize::from(data[trailer + 6]);
    let ref_size = usize::from(data[trailer + 7]);
    let object_count = read_uint(data, trailer + 8, 8)?;
    let top_object = read_uint(data, trailer + 16, 8)?;
    let table_offset = index(read_uint(data, trailer + 24, 8)?)?;
    let table_end = object_count
        .checked_mul(offset_size as u64)
        .and_then(|len| len.checked_add(table_offset as u64));
    if offset_size == 0 || ref_size == 0 || table_end.is_none_or(|end| end > trailer as u64) {
        return Err(PlistError::Trailer);
    }
    Parser {
        data,
        offset_size,
        ref_size,
        object_count,
        table_offset,
        budget: data.len(),
    }
    .read(top_object, 0)
}

/// `parseKeyedArchiveRoot`: the root object of an NSKeyedArchive with its UID references
/// resolved one level, `$class` left out. `None` when `data` is not a keyed archive.
pub(super) fn parse_keyed_archive_root(data: &[u8]) -> Option<Vec<(String, Plist)>> {
    let archive = parse_binary_plist(data).ok()?;
    let Plist::Array(objects) = archive.get("$objects")? else {
        return None;
    };
    let top = archive.get("$top")?;
    let root_ref = match top.get("root") {
        Some(Plist::Null) | None => top.get("data")?,
        Some(reference) => reference,
    };
    let Plist::Uid(root) = root_ref else {
        return None;
    };
    let Some(Plist::Dict(root)) = objects.get(index(*root).ok()?) else {
        return None;
    };
    Some(
        root.iter()
            .filter(|(key, _)| key != "$class")
            .map(|(key, value)| {
                let value = match value {
                    Plist::Uid(at) => index(*at)
                        .ok()
                        .and_then(|at| objects.get(at))
                        .cloned()
                        .unwrap_or(Plist::Null),
                    value => value.clone(),
                };
                (key.clone(), value)
            })
            .collect(),
    )
}

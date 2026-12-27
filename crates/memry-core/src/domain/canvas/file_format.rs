//! The text of a `.excalidraw` canvas file and of the shapes library, as
//! Electron writes them (`apps/desktop/src/main/canvas/scene-file.ts`
//! `withCanvasMeta`, `stripCanvasMeta`, `readCanvasMeta`, and
//! `library-file.ts` `writeCanvasLibrary`). Both apps share one vault, so the
//! bytes are a shipped format: the fixtures in `file_format/` are Electron's own
//! output and these functions reproduce them byte for byte.
//!
//! `JSON.parse` and `JSON.stringify` are reproduced, not approximated: object
//! keys keep JavaScript's order (array-index keys first, ascending), `-0`
//! prints `0`, and numbers print the way `Number#toString` does.

use std::borrow::Cow;
use std::io::Write as _;

use serde::de::{Deserialize, Deserializer, IgnoredAny, MapAccess, Visitor};
use serde_json::{Map, Value};

use crate::api::errors::StorageError;
use crate::markdown::shared::block_colors::js_value::{js_parse, order_keys};

/// The top-level key of Electron's sidecar inside a canvas file.
const FILE_META_KEY: &str = "memry";
/// Largest integer magnitude exact in IEEE 754 `f64` (2^53), printed directly
/// as decimal digits without exponential notation in JavaScript.
const MAX_SAFE_INT: i64 = 1_i64 << 53;
const MAX_SAFE_UINT: u64 = 1_u64 << 53;
/// Precomputed `\n` + 32 spaces (covers up to depth 16 in one `push_str`).
const INDENT: &str = "\n                                ";

/// Electron's `CanvasFileMeta`: the sidecar that makes one copied file
/// self-describing. Instants are epoch milliseconds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileMeta {
    pub id: String,
    pub created_at: i64,
    pub updated_at: i64,
}

/// `withCanvasMeta`: the file text of `scene` with `meta` embedded, pretty
/// printed with two spaces. A blank or unparseable scene is written as an
/// empty board, as Electron does; callers that must not lose ink refuse such a
/// scene first (`canonical_scene`).
pub fn with_file_meta(scene: &str, meta: &FileMeta) -> String {
    let parsed = if scene.trim().is_empty() {
        None
    } else {
        js_parse(scene)
    };
    let mut out = String::with_capacity(scene.len().saturating_mul(2).saturating_add(256));
    write_pretty(&canonicalize(parsed, Some(meta)), 0, &mut out);
    out
}

/// Parses `scene` once into a canonicalized JS-ordered top-level object map
/// with `memry` stripped. Blank text yields the canonical empty board map;
/// non-object JSON is refused.
pub fn parse_canonical_scene(scene: &str) -> Result<Map<String, Value>, StorageError> {
    if scene.trim().is_empty() {
        return Ok(canonicalize_map(Map::new(), None));
    }
    let Some(Value::Object(parsed)) = js_parse(scene) else {
        return Err(StorageError::Invalid {
            what: "a canvas scene is a JSON object".to_owned(),
        });
    };
    Ok(canonicalize_map(parsed, None))
}

/// Re-canonicalizes a top-level map (preserving head key order, UTF-16 sort of
/// extra keys, and JS array-index key order).
pub fn recanonicalize_map(map: Map<String, Value>) -> Map<String, Value> {
    canonicalize_map(map, None)
}

/// Whether `key` (not a head key, not an array index) belongs at the very end
/// of a canonicalized top-level scene map.
pub fn extra_key_goes_last(map: &Map<String, Value>, key: &str) -> bool {
    const HEAD: [&str; 6] = ["type", "version", "source", "elements", "appState", "files"];
    map.keys().all(|existing| {
        HEAD.contains(&existing.as_str()) || existing.encode_utf16().lt(key.encode_utf16())
    })
}

/// Formats a JS-ordered object map compactly with JS number formatting.
pub fn format_compact_object(map: &Map<String, Value>, capacity_hint: usize) -> String {
    let mut out = String::with_capacity(capacity_hint);
    write_compact_map(map, &mut out);
    out
}

/// Formats an already-canonicalized top-level scene `map` as a pretty-printed
/// `.excalidraw` file with `meta` embedded immediately after `"source"`.
pub fn format_file_with_meta(
    map: &Map<String, Value>,
    meta: &FileMeta,
    compact_len_hint: usize,
) -> String {
    let mut out = String::with_capacity(compact_len_hint.saturating_mul(2).saturating_add(256));
    out.push('{');
    let mut first = true;
    for (key, item) in map {
        if !first {
            out.push(',');
        }
        first = false;
        newline(1, &mut out);
        write_string(key, &mut out);
        out.push_str(": ");
        write_pretty(item, 1, &mut out);
        if key == "source" {
            out.push(',');
            newline(1, &mut out);
            write_string(FILE_META_KEY, &mut out);
            out.push_str(": {");
            newline(2, &mut out);
            out.push_str("\"id\": ");
            write_string(&meta.id, &mut out);
            out.push(',');
            newline(2, &mut out);
            out.push_str("\"createdAt\": ");
            write_i64(meta.created_at, &mut out);
            out.push(',');
            newline(2, &mut out);
            out.push_str("\"updatedAt\": ");
            write_i64(meta.updated_at, &mut out);
            newline(1, &mut out);
            out.push('}');
        }
    }
    newline(0, &mut out);
    out.push('}');
    out
}

/// `stripCanvasMeta`: the scene as sync and comparison see it, the sidecar
/// removed and printed compact. Blank text is `""`; text that is not JSON comes
/// back unchanged.
pub fn strip_file_meta(content: &str) -> String {
    if content.trim().is_empty() {
        return String::new();
    }
    match js_parse(content) {
        Some(parsed) => {
            let mut out = String::with_capacity(content.len());
            write_compact(&canonicalize(Some(parsed), None), &mut out);
            out
        }
        None => content.to_owned(),
    }
}

/// Deserializes only the top-level `"memry"` field from a canvas file,
/// skipping every other top-level key (`elements`, `files`, ...) without
/// allocating a `Value` tree. Duplicate `"memry"` keys keep the last value.
struct FileMetaEnvelope {
    memry: Option<Value>,
}

impl<'de> Deserialize<'de> for FileMetaEnvelope {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct EnvelopeVisitor;
        impl<'de> Visitor<'de> for EnvelopeVisitor {
            type Value = FileMetaEnvelope;
            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("a canvas JSON object")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                let mut memry = None;
                while let Some(key) = map.next_key::<Cow<'de, str>>()? {
                    if key == FILE_META_KEY {
                        memry = Some(map.next_value::<Value>()?);
                    } else {
                        let _ = map.next_value::<IgnoredAny>()?;
                    }
                }
                Ok(FileMetaEnvelope { memry })
            }
        }
        deserializer.deserialize_map(EnvelopeVisitor)
    }
}

/// `readCanvasMeta`: the sidecar, or `None` when the text is not JSON or has
/// no non-empty string id. A missing or non-numeric instant reads as `now_ms`.
pub fn read_file_meta(content: &str, now_ms: i64) -> Option<FileMeta> {
    let envelope: FileMetaEnvelope = serde_json::from_str(content).ok()?;
    let meta = envelope.memry?;
    let id = meta.get("id")?.as_str().filter(|id| !id.is_empty())?;
    let instant = |key: &str| {
        meta.get(key)
            .and_then(Value::as_f64)
            .map_or(now_ms, |ms| ms as i64)
    };
    Some(FileMeta {
        id: id.to_owned(),
        created_at: instant("createdAt"),
        updated_at: instant("updatedAt"),
    })
}

/// `writeCanvasLibrary`'s file text: the standard `excalidrawlib` document
/// around `items`, pretty printed. Keys keep JavaScript's order.
pub fn library_text(items: &[Value]) -> String {
    let mut items = Value::Array(items.to_vec());
    js_key_order(&mut items);
    let mut document = Map::new();
    document.insert("type".into(), Value::from("excalidrawlib"));
    document.insert("version".into(), Value::from(2));
    document.insert("source".into(), Value::from("memry"));
    document.insert("libraryItems".into(), items);
    let mut out = String::new();
    write_pretty(&Value::Object(document), 0, &mut out);
    out
}

/// The `libraryItems` of a library file's text: `None` when the text is not
/// JSON, an empty list when it holds no item array (`readCanvasLibrary`).
pub fn library_items(content: &str) -> Option<Vec<Value>> {
    match js_parse(content)? {
        Value::Object(mut document) => match document.remove("libraryItems") {
            Some(Value::Array(items)) => Some(items),
            _ => Some(Vec::new()),
        },
        _ => Some(Vec::new()),
    }
}

/// The key order a JavaScript object of these keys has, at every depth.
fn js_key_order(value: &mut Value) {
    match value {
        Value::Object(map) => {
            map.values_mut().for_each(js_key_order);
            order_keys(map);
        }
        Value::Array(items) => items.iter_mut().for_each(js_key_order),
        _ => {}
    }
}

/// `canonicalize(parsed, meta)`: the head keys in order, each defaulted when
/// `null` or absent (`??`), the sidecar after `source` when given, then every
/// other key sorted by UTF-16 code unit. A parsed value that is not an object
/// destructures to nothing, as in JavaScript; `null` (which JavaScript cannot
/// destructure) is the empty board.
fn canonicalize(parsed: Option<Value>, meta: Option<&FileMeta>) -> Value {
    let parsed = match parsed {
        Some(Value::Object(map)) => map,
        Some(Value::Array(items)) => items
            .into_iter()
            .enumerate()
            .map(|(index, item)| (index.to_string(), item))
            .collect(),
        _ => Map::new(),
    };
    Value::Object(canonicalize_map(parsed, meta))
}

fn canonicalize_map(mut parsed: Map<String, Value>, meta: Option<&FileMeta>) -> Map<String, Value> {
    let mut take = |key: &str, default: Value| {
        parsed
            .remove(key)
            .filter(|value| !value.is_null())
            .unwrap_or(default)
    };
    let mut out = Map::new();
    out.insert("type".into(), take("type", Value::from("excalidraw")));
    out.insert("version".into(), take("version", Value::from(2)));
    out.insert("source".into(), take("source", Value::from("memry")));
    if let Some(meta) = meta {
        let mut sidecar = Map::new();
        sidecar.insert("id".into(), Value::from(meta.id.as_str()));
        sidecar.insert("createdAt".into(), Value::from(meta.created_at));
        sidecar.insert("updatedAt".into(), Value::from(meta.updated_at));
        out.insert(FILE_META_KEY.into(), Value::Object(sidecar));
    }
    out.insert(
        "elements".into(),
        take("elements", Value::Array(Vec::new())),
    );
    out.insert(
        "appState".into(),
        take("appState", Value::Object(Map::new())),
    );
    out.insert("files".into(), take("files", Value::Object(Map::new())));
    parsed.remove(FILE_META_KEY);
    let mut rest: Vec<(String, Value)> = parsed.into_iter().collect();
    rest.sort_by(|(a, _), (b, _)| a.encode_utf16().cmp(b.encode_utf16()));
    out.extend(rest);
    // An array-index key such as "0" goes first in JavaScript whatever the
    // insertion order.
    order_keys(&mut out);
    out
}

fn write_compact(value: &Value, out: &mut String) {
    match value {
        Value::Array(items) => {
            out.push('[');
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                write_compact(item, out);
            }
            out.push(']');
        }
        Value::Object(map) => write_compact_map(map, out),
        scalar => write_scalar(scalar, out),
    }
}

fn write_compact_map(map: &Map<String, Value>, out: &mut String) {
    out.push('{');
    for (index, (key, item)) in map.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        write_string(key, out);
        out.push(':');
        write_compact(item, out);
    }
    out.push('}');
}

fn write_pretty(value: &Value, depth: usize, out: &mut String) {
    match value {
        Value::Array(items) if !items.is_empty() => {
            out.push('[');
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                newline(depth + 1, out);
                write_pretty(item, depth + 1, out);
            }
            newline(depth, out);
            out.push(']');
        }
        Value::Object(map) if !map.is_empty() => {
            out.push('{');
            for (index, (key, item)) in map.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                newline(depth + 1, out);
                write_string(key, out);
                out.push_str(": ");
                write_pretty(item, depth + 1, out);
            }
            newline(depth, out);
            out.push('}');
        }
        other => write_compact(other, out),
    }
}

fn newline(depth: usize, out: &mut String) {
    let len = depth * 2 + 1;
    if len <= INDENT.len() {
        out.push_str(&INDENT[..len]);
    } else {
        out.push('\n');
        for _ in 0..depth {
            out.push_str("  ");
        }
    }
}

fn push_u64(mut n: u64, out: &mut String) {
    let mut buf = [0u8; 20];
    let mut i = buf.len();
    loop {
        i -= 1;
        buf[i] = b'0' + (n % 10) as u8;
        n /= 10;
        if n == 0 {
            break;
        }
    }
    // SAFETY: `buf[i..]` holds only ASCII digits `b'0'..=b'9'`.
    out.push_str(std::str::from_utf8(&buf[i..]).expect("ascii digits"));
}

fn push_i64(n: i64, out: &mut String) {
    if n < 0 {
        out.push('-');
        push_u64(n.unsigned_abs(), out);
    } else {
        push_u64(n as u64, out);
    }
}

/// Zero-allocation ECMAScript `Number.prototype.toString(10)` for finite `f64`,
/// byte-for-byte identical to `crate::markdown::frontmatter::js::number_to_string`.
fn write_js_f64(x: f64, out: &mut String) {
    if x == 0.0 {
        out.push('0');
        return;
    }
    // Exact safe integers (e.g. `100.0`, `60.0` in Excalidraw elements) print directly.
    if x.fract() == 0.0 && (-MAX_SAFE_INT as f64..=MAX_SAFE_INT as f64).contains(&x) {
        push_i64(x as i64, out);
        return;
    }
    if x < 0.0 {
        out.push('-');
    }
    let mut sci_buf = [0u8; 32];
    let sci_len = {
        let mut cursor = std::io::Cursor::new(&mut sci_buf[..]);
        let _ = write!(cursor, "{:e}", x.abs());
        cursor.position() as usize
    };
    let scientific = std::str::from_utf8(&sci_buf[..sci_len]).expect("ascii float");
    let (mantissa, exponent) = scientific
        .split_once('e')
        .expect("LowerExp always has an exponent");
    let mut digit_buf = [0u8; 24];
    let mut k_usize = 0usize;
    for &b in mantissa.as_bytes() {
        if b != b'.' {
            digit_buf[k_usize] = b;
            k_usize += 1;
        }
    }
    let digits = std::str::from_utf8(&digit_buf[..k_usize]).expect("ascii digits");
    let n = exponent.parse::<i32>().expect("a decimal exponent") + 1;
    let k = k_usize as i32;
    if k <= n && n <= 21 {
        out.push_str(digits);
        for _ in 0..(n - k) {
            out.push('0');
        }
    } else if 0 < n && n <= 21 {
        out.push_str(&digits[..n as usize]);
        out.push('.');
        out.push_str(&digits[n as usize..]);
    } else if -6 < n && n <= 0 {
        out.push_str("0.");
        for _ in 0..(-n) {
            out.push('0');
        }
        out.push_str(digits);
    } else {
        let e = n - 1;
        out.push_str(&digits[..1]);
        if k > 1 {
            out.push('.');
            out.push_str(&digits[1..]);
        }
        out.push('e');
        out.push(if e < 0 { '-' } else { '+' });
        push_u64(e.unsigned_abs() as u64, out);
    }
}

fn write_i64(n: i64, out: &mut String) {
    if (-MAX_SAFE_INT..=MAX_SAFE_INT).contains(&n) {
        push_i64(n, out);
    } else {
        write_js_f64(n as f64, out);
    }
}

fn write_scalar(value: &Value, out: &mut String) {
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(flag) => out.push_str(if *flag { "true" } else { "false" }),
        Value::Number(number) => {
            if let Some(n) = number.as_u64().filter(|&n| n <= MAX_SAFE_UINT) {
                push_u64(n, out);
            } else if let Some(n) = number
                .as_i64()
                .filter(|&n| (-MAX_SAFE_INT..=MAX_SAFE_INT).contains(&n))
            {
                push_i64(n, out);
            } else {
                match number.as_f64() {
                    Some(x) if x.is_finite() => write_js_f64(x, out),
                    _ => out.push_str("null"),
                }
            }
        }
        Value::String(text) => write_string(text, out),
        Value::Array(_) | Value::Object(_) => unreachable!("containers are written by the caller"),
    }
}

/// `JSON.stringify` of a string: `"` and `\` escaped, the five short control
/// escapes, every other control character as `\u00xx` in lower-case hex.
fn write_string(text: &str, out: &mut String) {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    out.push('"');
    let bytes = text.as_bytes();
    let mut start = 0;
    for (i, &b) in bytes.iter().enumerate() {
        let escape = match b {
            b'"' => Some("\\\""),
            b'\\' => Some("\\\\"),
            0x08 => Some("\\b"),
            0x0c => Some("\\f"),
            b'\n' => Some("\\n"),
            b'\r' => Some("\\r"),
            b'\t' => Some("\\t"),
            0x00..=0x1f => None,
            _ => continue,
        };
        if i > start {
            out.push_str(&text[start..i]);
        }
        if let Some(esc) = escape {
            out.push_str(esc);
        } else {
            out.push_str("\\u00");
            out.push(HEX[(b >> 4) as usize] as char);
            out.push(HEX[(b & 0x0f) as usize] as char);
        }
        start = i + 1;
    }
    if start < bytes.len() {
        out.push_str(&text[start..]);
    }
    out.push('"');
}

#[cfg(test)]
mod tests;

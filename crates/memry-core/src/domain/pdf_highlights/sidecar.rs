//! Vault-portable atomic JSON sidecar under `.memry/pdf-annotations/<source-key>.json`
//! (#1726, #8040).
//!
//! Mirroring highlights into `.memry/pdf-annotations/` lets a user copy a vault
//! directory to another machine with no SQLite database and keep every highlight
//! and comment offline while leaving the PDF bytes untouched.
//!
//! Parsing is untrusted-input hardened and guarded with `memry-test-kit`:
//! - hard file size cap ([`MAX_SIDECAR_BYTES`])
//! - iterative JSON nesting depth cap ([`MAX_SIDECAR_DEPTH`]) checked before
//!   `serde_json` so deeply nested input fails closed on a 2 MiB stack
//! - highlight count cap ([`MAX_SIDECAR_HIGHLIGHTS`])
//! - thread-local step counter ([`sidecar_steps`]) for linear complexity tests

use std::cell::Cell;
use std::fs;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::api::errors::StorageError;
use crate::domain::notes::failed;
use crate::storage::repositories::instants::to_iso8601;
use crate::storage::repositories::sync_items::InboundRecord;

use super::merge;
use super::types::{
    AnchorState, HighlightColor, HighlightKind, ITEM_TYPE, NormalizedRect, SourceKind,
};

pub const SIDECAR_VERSION: u32 = 1;
pub const MAX_SIDECAR_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_SIDECAR_DEPTH: usize = 32;
pub const MAX_SIDECAR_HIGHLIGHTS: usize = 5_000;

static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

thread_local! {
    static SIDECAR_STEPS: Cell<usize> = const { Cell::new(0) };
}

/// Monotonic step counter for `memry-test-kit` linear complexity guards.
#[doc(hidden)]
pub fn sidecar_steps() -> usize {
    SIDECAR_STEPS.with(Cell::get)
}

fn step(n: usize) {
    SIDECAR_STEPS.with(|steps| steps.set(steps.get().saturating_add(n)));
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarFile {
    pub version: u32,
    pub source_kind: SourceKind,
    pub source_id: String,
    #[serde(default)]
    pub owner_note_id: Option<String>,
    #[serde(default)]
    pub source_hash: Option<String>,
    #[serde(default)]
    pub source_filename: String,
    pub highlights: Vec<SidecarHighlight>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarHighlight {
    pub id: String,
    pub kind: HighlightKind,
    pub color: HighlightColor,
    pub page: u32,
    #[serde(default)]
    pub quote: Option<String>,
    #[serde(default)]
    pub prefix: Option<String>,
    #[serde(default)]
    pub suffix: Option<String>,
    #[serde(default)]
    pub rects: Vec<NormalizedRect>,
    pub anchor_state: AnchorState,
    #[serde(default)]
    pub comment: Option<String>,
    #[serde(default)]
    pub comment_updated_at: Option<i64>,
    #[serde(default)]
    pub deleted_at: Option<i64>,
    pub created_at: i64,
    pub modified_at: i64,
    #[serde(default)]
    pub clock: Option<Value>,
    #[serde(default)]
    pub field_clocks: Option<Value>,
}

/// Summary returned by [`reconcile_sidecars`].
#[derive(Debug, Clone, Default, PartialEq, Eq, uniffi::Record)]
pub struct PdfSidecarReconcileReport {
    pub files_scanned: u32,
    pub highlights_applied: u32,
    pub highlights_skipped: u32,
    pub files_rejected: u32,
}

/// Resolves the `.memry/pdf-annotations` directory from either a vault root,
/// `<vault>/.memry`, or `<vault>/.memry/core` (desktop's core DB directory).
pub fn resolve_sidecar_dir(directory: &Path) -> PathBuf {
    if directory.file_name().and_then(|n| n.to_str()) == Some("core")
        && let Some(parent) = directory.parent()
        && parent.file_name().and_then(|n| n.to_str()) == Some(".memry")
    {
        return parent.join("pdf-annotations");
    }
    if directory.file_name().and_then(|n| n.to_str()) == Some(".memry") {
        return directory.join("pdf-annotations");
    }
    directory.join(".memry").join("pdf-annotations")
}

/// Safe, deterministic filename stem for `(source_kind, source_id)` with zero
/// path traversal risk.
pub fn source_key(source_kind: SourceKind, source_id: &str) -> String {
    let prefix = match source_kind {
        SourceKind::FileNote => "file-note",
        SourceKind::Attachment => "attachment",
    };
    let mut sanitized = String::with_capacity(source_id.len().min(64));
    let mut changed = false;
    for ch in source_id.chars() {
        if sanitized.len() < 64 && (ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_')) {
            sanitized.push(ch);
        } else {
            changed = true;
            if sanitized.len() < 64 {
                sanitized.push('_');
            }
        }
    }
    if sanitized.is_empty() {
        changed = true;
        sanitized.push_str("source");
    }
    if changed {
        let mut hash: u64 = 0xcbf29ce484222325;
        for byte in source_id.as_bytes() {
            hash ^= u64::from(*byte);
            hash = hash.wrapping_mul(0x100000001b3);
        }
        format!("{prefix}--{sanitized}-{hash:016x}")
    } else {
        format!("{prefix}--{sanitized}")
    }
}

/// Iterative JSON nesting-depth and size check run before `serde_json` so
/// deeply nested adversarial payloads fail closed on a 2 MiB stack.
pub fn check_json_bounds(raw: &[u8]) -> Result<(), StorageError> {
    if raw.len() > MAX_SIDECAR_BYTES {
        return Err(StorageError::Invalid {
            what: format!(
                "pdf annotation sidecar exceeds {} byte cap ({} bytes)",
                MAX_SIDECAR_BYTES,
                raw.len()
            ),
        });
    }
    let mut depth = 0usize;
    let mut in_string = false;
    let mut escaped = false;
    for &byte in raw {
        step(1);
        if in_string {
            if escaped {
                escaped = false;
            } else if byte == b'\\' {
                escaped = true;
            } else if byte == b'"' {
                in_string = false;
            }
            continue;
        }
        match byte {
            b'"' => in_string = true,
            b'{' | b'[' => {
                depth += 1;
                if depth > MAX_SIDECAR_DEPTH {
                    return Err(StorageError::Invalid {
                        what: format!(
                            "pdf annotation sidecar nesting exceeds max depth {MAX_SIDECAR_DEPTH}"
                        ),
                    });
                }
            }
            b'}' | b']' => {
                depth = depth.saturating_sub(1);
            }
            _ => {}
        }
    }
    Ok(())
}

/// Parses and validates an untrusted sidecar JSON document with depth, size,
/// highlight-count, and rect-range guards.
pub fn parse_sidecar_json(raw: &[u8]) -> Result<SidecarFile, StorageError> {
    check_json_bounds(raw)?;
    let parsed: SidecarFile =
        serde_json::from_slice(raw).map_err(|error| StorageError::Invalid {
            what: format!("invalid pdf annotation sidecar JSON: {error}"),
        })?;
    if parsed.version != SIDECAR_VERSION {
        return Err(StorageError::Invalid {
            what: format!(
                "unsupported pdf annotation sidecar version {}",
                parsed.version
            ),
        });
    }
    if parsed.source_id.trim().is_empty() {
        return Err(StorageError::Invalid {
            what: "pdf annotation sidecar sourceId is empty".to_owned(),
        });
    }
    if parsed.highlights.len() > MAX_SIDECAR_HIGHLIGHTS {
        return Err(StorageError::Invalid {
            what: format!(
                "pdf annotation sidecar exceeds {MAX_SIDECAR_HIGHLIGHTS} highlights ({})",
                parsed.highlights.len()
            ),
        });
    }
    for hl in &parsed.highlights {
        step(1);
        if hl.id.trim().is_empty() || hl.page == 0 {
            return Err(StorageError::Invalid {
                what: format!("invalid highlight entry `{}` in sidecar", hl.id),
            });
        }
        for rect in &hl.rects {
            step(1);
            rect.validate()?;
        }
    }
    Ok(parsed)
}

/// Atomically mirrors all highlights (including soft-deleted ones so undo
/// survives a vault copy) for one source into
/// `<sidecar_dir>/<source-key>.json`. Never touches the PDF file itself.
pub fn write_source_sidecar(
    conn: &Connection,
    sidecar_dir: &Path,
    source_kind: SourceKind,
    source_id: &str,
) -> Result<PathBuf, StorageError> {
    let mut statement = conn
        .prepare(
            "SELECT id, kind, color, owner_note_id, source_hash, source_filename,
                    page, quote, prefix, suffix, rects, anchor_state,
                    comment, comment_updated_at, soft_deleted_at,
                    created_at, modified_at, clock, field_clocks
             FROM pdf_highlights
             WHERE source_kind = ?1 AND source_id = ?2 AND deleted_at IS NULL
             ORDER BY page ASC, created_at ASC, id ASC",
        )
        .map_err(failed)?;

    let mut owner_note_id: Option<String> = None;
    let mut source_hash: Option<String> = None;
    let mut source_filename = String::new();
    let mut highlights = Vec::new();

    let rows = statement
        .query_map(rusqlite::params![source_kind.as_str(), source_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, i64>(6)?,
                row.get::<_, Option<String>>(7)?,
                row.get::<_, Option<String>>(8)?,
                row.get::<_, Option<String>>(9)?,
                row.get::<_, String>(10)?,
                row.get::<_, String>(11)?,
                row.get::<_, Option<String>>(12)?,
                row.get::<_, Option<i64>>(13)?,
                row.get::<_, Option<i64>>(14)?,
                row.get::<_, Option<i64>>(15)?,
                row.get::<_, Option<i64>>(16)?,
                row.get::<_, Option<String>>(17)?,
                row.get::<_, Option<String>>(18)?,
            ))
        })
        .map_err(failed)?;

    for row in rows {
        let (
            id,
            kind,
            color,
            row_owner,
            row_hash,
            row_filename,
            page,
            quote,
            prefix,
            suffix,
            rects_json,
            anchor_state,
            comment,
            comment_updated_at,
            soft_deleted_at,
            created_at,
            modified_at,
            clock_json,
            field_clocks_json,
        ) = row.map_err(failed)?;
        if owner_note_id.is_none() {
            owner_note_id = row_owner;
        }
        if source_hash.is_none() {
            source_hash = row_hash;
        }
        if source_filename.is_empty() && !row_filename.is_empty() {
            source_filename = row_filename;
        }
        let rects: Vec<NormalizedRect> = serde_json::from_str(&rects_json).unwrap_or_default();
        let clock = clock_json.and_then(|s| serde_json::from_str(&s).ok());
        let field_clocks = field_clocks_json.and_then(|s| serde_json::from_str(&s).ok());
        highlights.push(SidecarHighlight {
            id,
            kind: HighlightKind::parse(&kind)?,
            color: HighlightColor::parse(&color)?,
            page: page.max(1) as u32,
            quote,
            prefix,
            suffix,
            rects,
            anchor_state: AnchorState::parse(&anchor_state)?,
            comment,
            comment_updated_at,
            deleted_at: soft_deleted_at,
            created_at: created_at.unwrap_or(0),
            modified_at: modified_at.unwrap_or(0),
            clock,
            field_clocks,
        });
    }

    fs::create_dir_all(sidecar_dir).map_err(io_failed)?;
    let target = sidecar_dir.join(format!("{}.json", source_key(source_kind, source_id)));
    let sidecar = SidecarFile {
        version: SIDECAR_VERSION,
        source_kind,
        source_id: source_id.to_owned(),
        owner_note_id,
        source_hash,
        source_filename,
        highlights,
    };
    let bytes = serde_json::to_vec_pretty(&sidecar).map_err(|error| StorageError::Failed {
        what: format!("failed to serialize pdf annotation sidecar: {error}"),
    })?;
    atomic_write(&target, &bytes)?;
    Ok(target)
}

/// Reconciles every valid `.json` sidecar in `sidecar_dir` into `data.db`.
/// Idempotent: opening a copied vault with no existing SQLite DB restores all
/// highlights; re-running on an already populated DB skips older/identical rows.
pub fn reconcile_sidecars(
    conn: &Connection,
    sidecar_dir: &Path,
    clock_device: Option<&str>,
    now_ms: i64,
) -> Result<PdfSidecarReconcileReport, StorageError> {
    let mut report = PdfSidecarReconcileReport::default();
    if !sidecar_dir.is_dir() {
        return Ok(report);
    }
    let mut entries: Vec<PathBuf> = fs::read_dir(sidecar_dir)
        .map_err(io_failed)?
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| {
            path.is_file()
                && path.extension().and_then(|e| e.to_str()) == Some("json")
                && !path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.contains(".tmp."))
        })
        .collect();
    entries.sort();

    for path in entries {
        report.files_scanned += 1;
        let meta = match fs::symlink_metadata(&path) {
            Ok(meta) => meta,
            Err(error) => {
                tracing::warn!(path = %path.display(), %error, "rejecting unreadable pdf highlight sidecar");
                report.files_rejected += 1;
                continue;
            }
        };
        if meta.file_type().is_symlink() || meta.len() as usize > MAX_SIDECAR_BYTES {
            tracing::warn!(path = %path.display(), size = meta.len(), "rejecting symlink or oversized pdf highlight sidecar");
            report.files_rejected += 1;
            continue;
        }
        let bytes = match fs::read(&path) {
            Ok(bytes) => bytes,
            Err(error) => {
                tracing::warn!(path = %path.display(), %error, "failed to read pdf highlight sidecar");
                report.files_rejected += 1;
                continue;
            }
        };
        let sidecar = match parse_sidecar_json(&bytes) {
            Ok(sidecar) => sidecar,
            Err(error) => {
                tracing::warn!(path = %path.display(), %error, "rejecting invalid pdf highlight sidecar");
                report.files_rejected += 1;
                continue;
            }
        };
        for hl in &sidecar.highlights {
            let payload = sidecar_highlight_to_payload(&sidecar, hl);
            let record = InboundRecord {
                item_type: ITEM_TYPE.to_owned(),
                item_id: hl.id.clone(),
                payload_json: payload.to_string(),
                server_cursor: None,
                signer_device_id: clock_device.map(str::to_owned),
                updated_at: hl.modified_at.max(now_ms),
                deleted_at: None,
            };
            match merge::apply_remote(conn, &record, now_ms, clock_device)? {
                crate::domain::tasks::Inbound::Applied
                | crate::domain::tasks::Inbound::Merged { .. } => {
                    report.highlights_applied += 1;
                }
                _ => {
                    report.highlights_skipped += 1;
                }
            }
        }
    }
    Ok(report)
}

fn sidecar_highlight_to_payload(sidecar: &SidecarFile, hl: &SidecarHighlight) -> Value {
    let mut map = Map::new();
    map.insert("kind".into(), Value::String(hl.kind.as_str().to_owned()));
    map.insert("color".into(), Value::String(hl.color.as_str().to_owned()));
    map.insert(
        "sourceKind".into(),
        Value::String(sidecar.source_kind.as_str().to_owned()),
    );
    map.insert("sourceId".into(), Value::String(sidecar.source_id.clone()));
    map.insert(
        "ownerNoteId".into(),
        sidecar
            .owner_note_id
            .clone()
            .map_or(Value::Null, Value::String),
    );
    map.insert(
        "sourceHash".into(),
        sidecar
            .source_hash
            .clone()
            .map_or(Value::Null, Value::String),
    );
    map.insert(
        "sourceFilename".into(),
        Value::String(sidecar.source_filename.clone()),
    );
    map.insert("page".into(), Value::from(hl.page));
    map.insert(
        "quote".into(),
        hl.quote.clone().map_or(Value::Null, Value::String),
    );
    map.insert(
        "prefix".into(),
        hl.prefix.clone().map_or(Value::Null, Value::String),
    );
    map.insert(
        "suffix".into(),
        hl.suffix.clone().map_or(Value::Null, Value::String),
    );
    map.insert(
        "rects".into(),
        serde_json::to_value(&hl.rects).unwrap_or_else(|_| Value::Array(Vec::new())),
    );
    map.insert(
        "anchorState".into(),
        Value::String(hl.anchor_state.as_str().to_owned()),
    );
    map.insert(
        "comment".into(),
        hl.comment.clone().map_or(Value::Null, Value::String),
    );
    map.insert(
        "commentUpdatedAt".into(),
        hl.comment_updated_at
            .map_or(Value::Null, |ts| Value::String(iso_string(ts))),
    );
    map.insert(
        "deletedAt".into(),
        hl.deleted_at
            .map_or(Value::Null, |ts| Value::String(iso_string(ts))),
    );
    map.insert("createdAt".into(), Value::String(iso_string(hl.created_at)));
    map.insert(
        "modifiedAt".into(),
        Value::String(iso_string(hl.modified_at)),
    );
    let clock = hl
        .clock
        .clone()
        .unwrap_or_else(|| serde_json::json!({ "sidecar": 1 }));
    map.insert("clock".into(), clock);
    if let Some(field_clocks) = hl.field_clocks.clone() {
        map.insert("fieldClocks".into(), field_clocks);
    }
    Value::Object(map)
}

fn iso_string(millis: i64) -> String {
    to_iso8601(millis).unwrap_or_else(|| "1970-01-01T00:00:00.000Z".to_owned())
}

fn atomic_write(target: &Path, bytes: &[u8]) -> Result<(), StorageError> {
    let parent = target.parent().ok_or_else(|| StorageError::Failed {
        what: format!("sidecar path has no parent: {}", target.display()),
    })?;
    let name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("sidecar.json");
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = parent.join(format!("{name}.tmp.{}.{seq}", std::process::id()));
    let mut file = fs::File::create(&tmp).map_err(io_failed)?;
    file.write_all(bytes).map_err(io_failed)?;
    file.sync_all().map_err(io_failed)?;
    drop(file);
    fs::rename(&tmp, target).map_err(|error| {
        let _ = fs::remove_file(&tmp);
        io_failed(error)
    })
}

fn io_failed(error: std::io::Error) -> StorageError {
    StorageError::Failed {
        what: format!("pdf annotation sidecar I/O failed: {error}"),
    }
}

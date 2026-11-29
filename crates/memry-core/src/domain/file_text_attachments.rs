//! Discovers locally-cached image and PDF attachments eligible for on-device
//! text extraction across live notes, journal days, and inbox captures, while
//! pruning orphaned `extracted_text` and `file_text_jobs` rows.

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use rusqlite::Connection;
use rusqlite::types::Value as SqlValue;
use serde_json::Value;

use crate::api::errors::StorageError;
use crate::domain::attachment_refs;
use crate::domain::file_text::{self, FileTextOwner, OWN_FILE};
use crate::domain::inbox::attachments::capture_file_name;

/// One locally-cached image or PDF attachment on disk ready for extraction.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IndexableAttachment {
    pub owner: FileTextOwner,
    pub source: String,
    pub local_path: String,
    pub mime_type: String,
    pub size_bytes: u64,
    pub modified_ms: i64,
}

/// Candidate attachment collected under the DB locks, before touching the
/// filesystem.
pub struct AttachmentCandidate {
    owner: FileTextOwner,
    source: String,
    path: PathBuf,
    mime_type: String,
}

struct CachedRow {
    local_path: String,
    filename: Option<String>,
    mime_type: Option<String>,
    note_refs: Vec<String>,
}

fn failed(error: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
    }
}

/// Prunes `extracted_text` and `file_text_jobs` rows for deleted owners in
/// `index`, and returns every candidate indexable attachment for live notes,
/// journal days, and inbox captures. Runs purely on SQLite (no disk I/O).
pub fn collect_and_prune(
    data: &Connection,
    index: &Connection,
    vault_dir: &Path,
) -> Result<Vec<AttachmentCandidate>, StorageError> {
    let mut live_note_ids = live_ids(data, &["note", "journal"])?;
    live_note_ids.retain(|id| file_text::validate_owner(&FileTextOwner::note(id)).is_ok());
    let mut live_inbox_ids = live_ids(data, &["inbox"])?;
    live_inbox_ids.retain(|id| file_text::validate_owner(&FileTextOwner::inbox(id)).is_ok());

    file_text::prune_orphans(index, &live_note_ids, &live_inbox_ids)?;

    let cached = load_cached_attachments(data)?;
    let images_dir = vault_dir.join("images");
    let mut candidates = Vec::new();
    let mut own_files: HashSet<(String, String)> = HashSet::new();

    collect_note_candidates(
        data,
        &live_note_ids,
        &cached,
        &images_dir,
        &mut own_files,
        &mut candidates,
    )?;
    collect_queued_upload_candidates(
        data,
        &live_note_ids,
        &cached,
        &images_dir,
        &own_files,
        &mut candidates,
    )?;
    collect_note_ref_candidates(
        &live_note_ids,
        &cached,
        &images_dir,
        &own_files,
        &mut candidates,
    );
    collect_inbox_candidates(
        data,
        &live_inbox_ids,
        &cached,
        vault_dir,
        &images_dir,
        &mut candidates,
    )?;

    Ok(candidates)
}

/// Stats each candidate on disk (outside DB locks), rejects missing entries
/// and symlinks, deduplicates by `(owner, source)`, and returns a
/// deterministically ordered list.
pub fn resolve_existing_files(candidates: Vec<AttachmentCandidate>) -> Vec<IndexableAttachment> {
    let mut seen: HashSet<(FileTextOwner, String)> = HashSet::new();
    let mut out = Vec::new();
    for candidate in candidates {
        let key = (candidate.owner.clone(), candidate.source.clone());
        if seen.contains(&key) {
            continue;
        }
        let Ok(meta) = std::fs::symlink_metadata(&candidate.path) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let modified_ms = meta
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .and_then(|dur| i64::try_from(dur.as_millis()).ok())
            .unwrap_or(0);
        seen.insert(key);
        out.push(IndexableAttachment {
            owner: candidate.owner,
            source: candidate.source,
            local_path: candidate.path.to_string_lossy().into_owned(),
            mime_type: candidate.mime_type,
            size_bytes: meta.len(),
            modified_ms,
        });
    }
    out.sort_by(|a, b| a.owner.cmp(&b.owner).then_with(|| a.source.cmp(&b.source)));
    out
}

fn live_ids(data: &Connection, types: &[&str]) -> Result<HashSet<String>, StorageError> {
    let encoded = serde_json::to_string(types).map_err(|err| StorageError::Failed {
        what: err.to_string(),
    })?;
    let mut stmt = data
        .prepare(
            "SELECT item_id FROM sync_items
              WHERE deleted_at IS NULL
                AND item_type IN (SELECT value FROM json_each(?1))",
        )
        .map_err(failed)?;
    let rows = stmt
        .query_map([encoded], |row| row.get::<_, String>(0))
        .map_err(failed)?;
    rows.map(|row| row.map_err(failed)).collect()
}

fn load_cached_attachments(data: &Connection) -> Result<BTreeMap<String, CachedRow>, StorageError> {
    let mut stmt = data
        .prepare(
            "SELECT attachment_id, local_path, filename, mime_type, note_refs
               FROM attachments
              WHERE local_path IS NOT NULL
              ORDER BY attachment_id",
        )
        .map_err(failed)?;
    let rows = stmt
        .query_map([], |row| {
            let id: String = row.get(0)?;
            let local_path: String = row.get(1)?;
            let filename: Option<String> = row.get(2)?;
            let mime_type: Option<String> = row.get(3)?;
            let refs: Option<String> = row.get(4)?;
            Ok((
                id,
                CachedRow {
                    local_path,
                    filename,
                    mime_type,
                    note_refs: attachment_refs::parse(refs.as_deref()),
                },
            ))
        })
        .map_err(failed)?;

    let mut out = BTreeMap::new();
    for row in rows {
        let (id, entry) = row.map_err(failed)?;
        if is_plain_segment(&entry.local_path) {
            out.insert(id, entry);
        }
    }
    Ok(out)
}

fn collect_note_candidates(
    data: &Connection,
    live_note_ids: &HashSet<String>,
    cached: &BTreeMap<String, CachedRow>,
    images_dir: &Path,
    own_files: &mut HashSet<(String, String)>,
    out: &mut Vec<AttachmentCandidate>,
) -> Result<(), StorageError> {
    let mut stmt = data
        .prepare(
            "SELECT id, file_type, mime_type, attachment_id, attachment_references
               FROM notes
              WHERE deleted_at IS NULL
              ORDER BY id",
        )
        .map_err(failed)?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, Option<String>>(4)?,
            ))
        })
        .map_err(failed)?;

    for row in rows {
        let (note_id, file_type, note_mime, attachment_id, refs_json) = row.map_err(failed)?;
        if !live_note_ids.contains(&note_id) {
            continue;
        }
        if let Some(aid) = attachment_id.filter(|id| !id.is_empty()) {
            own_files.insert((note_id.clone(), aid.clone()));
            if let Some(entry) = cached.get(&aid)
                && let Some(mime) = resolve_indexable_mime(
                    note_mime.as_deref(),
                    entry.mime_type.as_deref(),
                    entry.filename.as_deref(),
                    file_type.as_deref(),
                )
            {
                out.push(AttachmentCandidate {
                    owner: FileTextOwner::note(&note_id),
                    source: OWN_FILE.to_owned(),
                    path: images_dir.join(&entry.local_path),
                    mime_type: mime,
                });
            }
        }
        for aid in attachment_refs::parse(refs_json.as_deref()) {
            if own_files.contains(&(note_id.clone(), aid.clone())) {
                continue;
            }
            if let Some(entry) = cached.get(&aid)
                && let Some(mime) = resolve_indexable_mime(
                    None,
                    entry.mime_type.as_deref(),
                    entry.filename.as_deref(),
                    None,
                )
            {
                out.push(AttachmentCandidate {
                    owner: FileTextOwner::note(&note_id),
                    source: attachment_source(&aid, entry.filename.as_deref()),
                    path: images_dir.join(&entry.local_path),
                    mime_type: mime,
                });
            }
        }
    }
    Ok(())
}

fn collect_queued_upload_candidates(
    data: &Connection,
    live_note_ids: &HashSet<String>,
    cached: &BTreeMap<String, CachedRow>,
    images_dir: &Path,
    own_files: &HashSet<(String, String)>,
    out: &mut Vec<AttachmentCandidate>,
) -> Result<(), StorageError> {
    let mut stmt = data
        .prepare(
            "SELECT attachment_id, note_id
               FROM note_attachment_uploads
              ORDER BY attachment_id, note_id",
        )
        .map_err(failed)?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(failed)?;

    for row in rows {
        let (aid, note_id) = row.map_err(failed)?;
        if !live_note_ids.contains(&note_id) || own_files.contains(&(note_id.clone(), aid.clone()))
        {
            continue;
        }
        if let Some(entry) = cached.get(&aid)
            && let Some(mime) = resolve_indexable_mime(
                None,
                entry.mime_type.as_deref(),
                entry.filename.as_deref(),
                None,
            )
        {
            out.push(AttachmentCandidate {
                owner: FileTextOwner::note(&note_id),
                source: attachment_source(&aid, entry.filename.as_deref()),
                path: images_dir.join(&entry.local_path),
                mime_type: mime,
            });
        }
    }
    Ok(())
}

fn collect_note_ref_candidates(
    live_note_ids: &HashSet<String>,
    cached: &BTreeMap<String, CachedRow>,
    images_dir: &Path,
    own_files: &HashSet<(String, String)>,
    out: &mut Vec<AttachmentCandidate>,
) {
    for (aid, entry) in cached {
        let Some(mime) = resolve_indexable_mime(
            None,
            entry.mime_type.as_deref(),
            entry.filename.as_deref(),
            None,
        ) else {
            continue;
        };
        let source = attachment_source(aid, entry.filename.as_deref());
        for note_id in &entry.note_refs {
            if !live_note_ids.contains(note_id)
                || own_files.contains(&(note_id.clone(), aid.clone()))
            {
                continue;
            }
            out.push(AttachmentCandidate {
                owner: FileTextOwner::note(note_id),
                source: source.clone(),
                path: images_dir.join(&entry.local_path),
                mime_type: mime.clone(),
            });
        }
    }
}

fn loose_text(value: SqlValue) -> Option<String> {
    match value {
        SqlValue::Text(text) => Some(text),
        _ => None,
    }
}

fn collect_inbox_candidates(
    data: &Connection,
    live_inbox_ids: &HashSet<String>,
    cached: &BTreeMap<String, CachedRow>,
    vault_dir: &Path,
    images_dir: &Path,
    out: &mut Vec<AttachmentCandidate>,
) -> Result<(), StorageError> {
    let mut stmt = data
        .prepare(
            "SELECT id, type, metadata, attachment_path, attachment_id
               FROM inbox_view
              WHERE deleted_at IS NULL
              ORDER BY id",
        )
        .map_err(failed)?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                loose_text(row.get::<_, SqlValue>(1)?),
                loose_text(row.get::<_, SqlValue>(2)?),
                loose_text(row.get::<_, SqlValue>(3)?),
                loose_text(row.get::<_, SqlValue>(4)?),
            ))
        })
        .map_err(failed)?;

    for row in rows {
        let (item_id, item_type, metadata_json, attachment_path, attachment_id) =
            row.map_err(failed)?;
        if !live_inbox_ids.contains(&item_id) {
            continue;
        }
        let meta_mime = metadata_json
            .as_deref()
            .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
            .and_then(|value| value.get("mimeType")?.as_str().map(str::to_owned));

        let validated_name = attachment_path
            .as_deref()
            .and_then(|path| capture_file_name(&item_id, path).map(|name| (path, name)));

        if let Some((path, filename)) = validated_name
            && let Some(mime) = resolve_indexable_mime(
                meta_mime.as_deref(),
                None,
                Some(filename),
                item_type.as_deref(),
            )
        {
            out.push(AttachmentCandidate {
                owner: FileTextOwner::inbox(&item_id),
                source: filename.to_owned(),
                path: vault_dir.join(path),
                mime_type: mime,
            });
        }

        if let Some(aid) = attachment_id.filter(|id| !id.is_empty())
            && let Some(entry) = cached.get(&aid)
        {
            let source = validated_name
                .map(|(_, name)| name.to_owned())
                .unwrap_or_else(|| attachment_source(&aid, entry.filename.as_deref()));
            if let Some(mime) = resolve_indexable_mime(
                meta_mime.as_deref(),
                entry.mime_type.as_deref(),
                Some(&source),
                item_type.as_deref(),
            ) {
                out.push(AttachmentCandidate {
                    owner: FileTextOwner::inbox(&item_id),
                    source,
                    path: images_dir.join(&entry.local_path),
                    mime_type: mime,
                });
            }
        }
    }
    Ok(())
}

fn is_plain_segment(segment: &str) -> bool {
    !segment.is_empty() && segment != "." && segment != ".." && !segment.contains(['/', '\\', '\0'])
}

fn attachment_source(attachment_id: &str, filename: Option<&str>) -> String {
    filename
        .and_then(|name| {
            let normalized = name.replace('\\', "/");
            let base = normalized.rsplit('/').next()?;
            is_plain_segment(base).then(|| base.to_owned())
        })
        .unwrap_or_else(|| attachment_id.to_owned())
}

fn normalize_mime(raw: &str) -> String {
    raw.split(';').next().unwrap_or("").trim().to_lowercase()
}

fn is_indexable_mime(mime: &str) -> bool {
    mime == "application/pdf" || (mime.starts_with("image/") && mime != "image/svg+xml")
}

fn mime_from_extension(filename: &str) -> Option<&'static str> {
    let ext = Path::new(filename).extension()?.to_str()?.to_lowercase();
    match ext.as_str() {
        "pdf" => Some("application/pdf"),
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "heic" => Some("image/heic"),
        "heif" => Some("image/heif"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        "tif" | "tiff" => Some("image/tiff"),
        "bmp" => Some("image/bmp"),
        "avif" => Some("image/avif"),
        _ => None,
    }
}

fn resolve_indexable_mime(
    primary: Option<&str>,
    secondary: Option<&str>,
    filename: Option<&str>,
    kind: Option<&str>,
) -> Option<String> {
    for candidate in [primary, secondary].into_iter().flatten() {
        let mime = normalize_mime(candidate);
        if is_indexable_mime(&mime) {
            return Some(mime);
        }
        if !mime.is_empty() && mime != "application/octet-stream" {
            return None;
        }
    }
    if let Some(ext_mime) = filename.and_then(mime_from_extension) {
        return Some(ext_mime.to_owned());
    }
    match kind {
        Some("pdf") => Some("application/pdf".to_owned()),
        Some("image") => Some("image/jpeg".to_owned()),
        _ => None,
    }
}

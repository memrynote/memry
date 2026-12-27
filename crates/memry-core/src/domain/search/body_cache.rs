//! A note or journal body as the indexer reads it: the durable log replayed
//! into a document, and its `extract_text` output cached in `note_bodies`
//! (§A.3).
//!
//! The cache is keyed by [`body_version`], which moves whenever the log can
//! read differently. #4315: it used to be the sum of the two namespaces'
//! high-water sequences, and a server snapshot does not raise those. Desktop
//! pushes a new day's first update with no text and the text as a snapshot
//! covering the same sequence, so a reindex between the two cached an empty
//! body that no later pass replaced, and the day never matched a search.

use std::collections::HashMap;
use std::io::{Cursor, Write as _};
use std::sync::Arc;

use rusqlite::{Connection, OptionalExtension as _, params};
use sha2::{Digest as _, Sha256};

use crate::api::errors::StorageError;
use crate::crdt::errors::CrdtError;
use crate::crdt::registry::{Document, DocumentRegistry, UpdateSink};
use crate::crdt::text_extract::extract_text;
use crate::crdt::update_log::{self, LOCAL_NAMESPACE_PREFIX};

use super::failed;

/// The device id the read-only body materialisation opens documents under.
///
/// It never writes an update, so its Yjs client id never reaches the log.
const READER_DEVICE_ID: &str = "memry-core-indexer";

/// The body's `extract_text` output, from `note_bodies` when its
/// `source_seq` still matches [`body_version`], otherwise replayed and stored.
pub(super) fn body_text(
    data: &Connection,
    doc_id: &str,
    now_ms: i64,
) -> Result<String, StorageError> {
    body_text_and_doc(data, doc_id, now_ms).map(|(text, _)| text)
}

/// Cached CRDT decode result returned alongside [`body_text_and_doc`]:
/// `None` when `note_bodies` satisfied the text from cache (doc not loaded yet),
/// `Some(doc)` when the CRDT log was replayed.
pub(super) type ReplayedDoc = Option<Option<Arc<Document>>>;

/// As [`body_text`], also returning `Some(doc)` when this call had to replay the
/// CRDT log so the caller can extract blocks/links without replaying a second time.
pub(super) fn body_text_and_doc(
    data: &Connection,
    doc_id: &str,
    now_ms: i64,
) -> Result<(String, ReplayedDoc), StorageError> {
    let version = body_version(data, doc_id)?;
    let stored = data
        .query_row(
            "SELECT text, source_seq FROM note_bodies WHERE note_id = ?1",
            params![doc_id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<i64>>(1)?)),
        )
        .optional()
        .map_err(failed)?;
    if let Some((text, Some(source_seq))) = stored
        && source_seq == version
    {
        return Ok((text, None));
    }

    let document = body_document(data, doc_id)?;
    let text = match &document {
        Some(document) => extract_text(document).map_err(|error| crdt_failed(doc_id, error))?,
        None => String::new(),
    };
    data.execute(
        "INSERT INTO note_bodies (
             note_id, text, seed_markdown, text_sha256, source_seq, materialised_at
         ) VALUES (?1, ?2, NULL, ?3, ?4, ?5)
         ON CONFLICT(note_id) DO UPDATE SET
             text = excluded.text,
             text_sha256 = excluded.text_sha256,
             source_seq = excluded.source_seq,
             materialised_at = excluded.materialised_at",
        params![
            doc_id,
            &text,
            hex::encode(Sha256::digest(text.as_bytes())),
            version,
            now_ms,
        ],
    )
    .map_err(failed)?;
    Ok((text, Some(document)))
}

/// One note's body as a document, rebuilt from the durable log.
///
/// `None` when the log holds nothing for it, which is a note whose body has
/// not arrived rather than an empty one — the two are different and only the
/// first can still change.
pub(crate) fn body_document(
    data: &Connection,
    doc_id: &str,
) -> Result<Option<Arc<Document>>, StorageError> {
    let plan = update_log::load_plan(data, doc_id).map_err(|error| crdt_failed(doc_id, error))?;
    let blobs = plan.blobs();
    if blobs.is_empty() {
        return Ok(None);
    }
    let sink: UpdateSink = Arc::new(|_, _| {});
    let document = DocumentRegistry::new(READER_DEVICE_ID, sink)
        .get_or_open(doc_id)
        .map_err(|error| crdt_failed(doc_id, error))?;
    document
        .apply_durable_updates(blobs)
        .map_err(|error| crdt_failed(doc_id, error))?;
    Ok(Some(document))
}

#[derive(Clone, Copy, Default)]
pub(crate) struct NamespaceState {
    pub(crate) max_seq: i64,
    pub(crate) count: i64,
    pub(crate) snapshot: Option<(i64, i64, i64)>,
}

pub(crate) fn hash_body_version(server: NamespaceState, local: NamespaceState) -> i64 {
    // Max formatted length: two namespaces of 5 i64s + 4 colons + '|' <= 209 bytes.
    let mut cursor = Cursor::new([0u8; 256]);
    write_namespace(&mut cursor, server);
    let _ = cursor.write_all(b"|");
    write_namespace(&mut cursor, local);
    let len = cursor.position() as usize;
    let buf = cursor.into_inner();
    let digest = Sha256::digest(&buf[..len]);
    let mut first = [0u8; 8];
    first.copy_from_slice(&digest[..8]);
    i64::from_be_bytes(first) & i64::MAX
}

fn write_namespace(out: &mut Cursor<[u8; 256]>, state: NamespaceState) {
    match state.snapshot {
        Some((last_seq, compacted_at, length)) => {
            let _ = write!(
                out,
                "{}:{}:{}:{}:{}",
                state.max_seq, state.count, last_seq, compacted_at, length
            );
        }
        None => {
            let _ = write!(out, "{}:{}:-", state.max_seq, state.count);
        }
    }
}

/// Bulk [`body_version`] lookup loaded in two sequential SQLite scans
/// (`yjs_updates` covering index + `yjs_snapshots`), avoiding 2N point queries.
pub(crate) struct BodyVersions {
    states: HashMap<String, NamespaceState>,
    empty_version: i64,
}

impl BodyVersions {
    /// Loads every document's update/snapshot summary on the current snapshot.
    pub(crate) fn load(data: &Connection) -> Result<Self, StorageError> {
        let mut states: HashMap<String, NamespaceState> = HashMap::new();
        {
            let mut stmt = data
                .prepare_cached(
                    "SELECT doc_id, MAX(seq), COUNT(*) FROM yjs_updates GROUP BY doc_id",
                )
                .map_err(failed)?;
            let rows = stmt
                .query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, i64>(2)?,
                    ))
                })
                .map_err(failed)?;
            for row in rows {
                let (doc_id, max_seq, count) = row.map_err(failed)?;
                states.insert(
                    doc_id,
                    NamespaceState {
                        max_seq,
                        count,
                        snapshot: None,
                    },
                );
            }
        }
        {
            let mut stmt = data
                .prepare_cached(
                    "SELECT doc_id, last_seq, compacted_at, length(snapshot) FROM yjs_snapshots",
                )
                .map_err(failed)?;
            let rows = stmt
                .query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, i64>(3)?,
                    ))
                })
                .map_err(failed)?;
            for row in rows {
                let (doc_id, last_seq, compacted_at, length) = row.map_err(failed)?;
                states.entry(doc_id).or_default().snapshot = Some((last_seq, compacted_at, length));
            }
        }
        Ok(Self {
            states,
            empty_version: hash_body_version(NamespaceState::default(), NamespaceState::default()),
        })
    }

    /// Computes [`body_version`] for `doc_id`, reusing `local_buf` to avoid
    /// per-note allocations.
    pub(crate) fn version_for(&self, doc_id: &str, local_buf: &mut String) -> i64 {
        let server = self.states.get(doc_id).copied();
        local_buf.clear();
        local_buf.push_str(LOCAL_NAMESPACE_PREFIX);
        local_buf.push_str(doc_id);
        let local = self.states.get(local_buf.as_str()).copied();
        if server.is_none() && local.is_none() {
            return self.empty_version;
        }
        hash_body_version(server.unwrap_or_default(), local.unwrap_or_default())
    }
}

/// What the log looks like for `doc_id`, as a non-negative integer: per
/// namespace, the update log's high-water sequence and row count, and the
/// snapshot's sequence, stamp and size. An appended update (a gap filled
/// below the high water included), a replaced snapshot and a compaction each
/// change it. The one freshness token for a `note_bodies` row: the journal
/// reads compare against it too.
pub(crate) fn body_version(data: &Connection, doc_id: &str) -> Result<i64, StorageError> {
    let local = format!("{LOCAL_NAMESPACE_PREFIX}{doc_id}");
    let mut stmt = data
        .prepare_cached(
            "SELECT
                 (SELECT COALESCE(MAX(seq), 0) FROM yjs_updates WHERE doc_id = ?1),
                 (SELECT COUNT(*) FROM yjs_updates WHERE doc_id = ?1),
                 (SELECT last_seq FROM yjs_snapshots WHERE doc_id = ?1),
                 (SELECT compacted_at FROM yjs_snapshots WHERE doc_id = ?1),
                 (SELECT length(snapshot) FROM yjs_snapshots WHERE doc_id = ?1)",
        )
        .map_err(failed)?;
    let mut read = |row_id: &str| -> Result<NamespaceState, StorageError> {
        stmt.query_row(params![row_id], |row| {
            let max_seq: i64 = row.get(0)?;
            let count: i64 = row.get(1)?;
            let last_seq: Option<i64> = row.get(2)?;
            let snapshot = match last_seq {
                Some(seq) => Some((seq, row.get(3)?, row.get(4)?)),
                None => None,
            };
            Ok(NamespaceState {
                max_seq,
                count,
                snapshot,
            })
        })
        .map_err(failed)
    };
    let server = read(doc_id)?;
    let local_state = read(&local)?;
    Ok(hash_body_version(server, local_state))
}

pub(crate) fn crdt_failed(doc_id: &str, error: CrdtError) -> StorageError {
    StorageError::Failed {
        what: format!("body of {doc_id} could not be read for indexing: {error}"),
    }
}

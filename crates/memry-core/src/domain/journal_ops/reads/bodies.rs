//! Journal body reads: single-day lookup and batched date-range loading backed
//! by `note_bodies` with Yjs log replay fallback when cached text is missing or
//! stale.

use std::sync::Arc;

use rusqlite::{Connection, Row, params};

use crate::crdt::errors::CrdtError;
use crate::crdt::registry::{Document, DocumentRegistry, UpdateSink};
use crate::crdt::text_extract::extract_text;
use crate::crdt::update_log::{self, LOCAL_NAMESPACE_PREFIX};
use crate::domain::journal_rules::utf16_len;
use crate::domain::search::{NamespaceState, hash_body_version};

use super::{JournalBodyState, failed};

/// The device id bodies are rebuilt under. A read never authors an update.
const READER_DEVICE_ID: &str = "memry-core-journal-reader";

/// A day's extracted text and what the log held for it.
pub(super) struct DayBody {
    pub(super) text: String,
    pub(super) state: JournalBodyState,
}

impl DayBody {
    pub(super) fn character_count(&self) -> u64 {
        u64::try_from(utf16_len(&self.text)).unwrap_or(u64::MAX)
    }
}

struct BodyRow {
    id: String,
    date: String,
    cached_text: Option<String>,
    cached_seq: Option<i64>,
    server: NamespaceState,
    local: NamespaceState,
}

fn read_body_row(row: &Row<'_>) -> rusqlite::Result<BodyRow> {
    let server_snap = match row.get::<_, Option<i64>>(6)? {
        Some(last_seq) => Some((last_seq, row.get::<_, i64>(7)?, row.get::<_, i64>(8)?)),
        None => None,
    };
    let local_snap = match row.get::<_, Option<i64>>(11)? {
        Some(last_seq) => Some((last_seq, row.get::<_, i64>(12)?, row.get::<_, i64>(13)?)),
        None => None,
    };
    Ok(BodyRow {
        id: row.get(0)?,
        date: row.get(1)?,
        cached_text: row.get(2)?,
        cached_seq: row.get(3)?,
        server: NamespaceState {
            max_seq: row.get(4)?,
            count: row.get(5)?,
            snapshot: server_snap,
        },
        local: NamespaceState {
            max_seq: row.get(9)?,
            count: row.get(10)?,
            snapshot: local_snap,
        },
    })
}

fn resolve_body(conn: &Connection, row: BodyRow) -> Result<DayBody, CrdtError> {
    let present = row.server.count > 0
        || row.server.snapshot.is_some()
        || row.local.count > 0
        || row.local.snapshot.is_some();
    if !present {
        return Ok(DayBody {
            text: String::new(),
            state: JournalBodyState::NotPulled,
        });
    }
    let text = match (row.cached_text, row.cached_seq) {
        (Some(text), Some(source_seq))
            if source_seq == hash_body_version(row.server, row.local) =>
        {
            text
        }
        _ => extract_text(&*rebuilt_document(conn, &row.id)?)?,
    };
    let state = if text.is_empty() {
        JournalBodyState::Empty
    } else {
        JournalBodyState::Present
    };
    Ok(DayBody { text, state })
}

/// `(date, DayBody)` for every live entry in `from..=to`, oldest first.
/// Reads `journal_entries`, `note_bodies`, `yjs_snapshots` and covering-index
/// `yjs_updates` aggregates in one SQL statement, replaying Yjs logs only for
/// days whose cached `note_bodies.source_seq` is missing or stale.
pub(super) fn day_bodies_in_range(
    conn: &Connection,
    from: &str,
    to: &str,
) -> Result<Vec<(String, DayBody)>, CrdtError> {
    let raw: Vec<BodyRow> = {
        let mut statement = conn
            .prepare_cached(
                "SELECT
                     j.id,
                     j.date,
                     b.text,
                     b.source_seq,
                     (SELECT COALESCE(MAX(seq), 0) FROM yjs_updates WHERE doc_id = j.id),
                     (SELECT COUNT(*) FROM yjs_updates WHERE doc_id = j.id),
                     s.last_seq,
                     s.compacted_at,
                     length(s.snapshot),
                     (SELECT COALESCE(MAX(seq), 0) FROM yjs_updates WHERE doc_id = ?3 || j.id),
                     (SELECT COUNT(*) FROM yjs_updates WHERE doc_id = ?3 || j.id),
                     ls.last_seq,
                     ls.compacted_at,
                     length(ls.snapshot)
                 FROM journal_entries j
                 LEFT JOIN note_bodies b ON b.note_id = j.id
                 LEFT JOIN yjs_snapshots s ON s.doc_id = j.id
                 LEFT JOIN yjs_snapshots ls ON ls.doc_id = ?3 || j.id
                 WHERE j.deleted_at IS NULL AND j.date >= ?1 AND j.date <= ?2
                 ORDER BY j.date",
            )
            .map_err(failed)?;
        let rows = statement
            .query_map(params![from, to, LOCAL_NAMESPACE_PREFIX], read_body_row)
            .map_err(failed)?;
        rows.collect::<Result<_, _>>().map_err(failed)?
    };
    let mut out = Vec::with_capacity(raw.len());
    for row in raw {
        let date = row.date.clone();
        let body = resolve_body(conn, row)?;
        out.push((date, body));
    }
    Ok(out)
}

/// The day's extracted text: `note_bodies.text` when its `source_seq` matches
/// the log's version, otherwise rebuilt from the log (module doc).
pub(super) fn day_body(conn: &Connection, id: &str) -> Result<DayBody, CrdtError> {
    let row = {
        let mut statement = conn
            .prepare_cached(
                "SELECT
                     ?1,
                     '',
                     b.text,
                     b.source_seq,
                     (SELECT COALESCE(MAX(seq), 0) FROM yjs_updates WHERE doc_id = ?1),
                     (SELECT COUNT(*) FROM yjs_updates WHERE doc_id = ?1),
                     s.last_seq,
                     s.compacted_at,
                     length(s.snapshot),
                     (SELECT COALESCE(MAX(seq), 0) FROM yjs_updates WHERE doc_id = ?2 || ?1),
                     (SELECT COUNT(*) FROM yjs_updates WHERE doc_id = ?2 || ?1),
                     ls.last_seq,
                     ls.compacted_at,
                     length(ls.snapshot)
                 FROM (SELECT ?1 AS id) k
                 LEFT JOIN note_bodies b ON b.note_id = k.id
                 LEFT JOIN yjs_snapshots s ON s.doc_id = k.id
                 LEFT JOIN yjs_snapshots ls ON ls.doc_id = ?2 || k.id",
            )
            .map_err(failed)?;
        statement
            .query_row(params![id, LOCAL_NAMESPACE_PREFIX], read_body_row)
            .map_err(failed)?
    };
    resolve_body(conn, row)
}

/// The body rebuilt from the durable log, without writing the cache row back.
pub(super) fn rebuilt_document(conn: &Connection, id: &str) -> Result<Arc<Document>, CrdtError> {
    let plan = update_log::load_plan(conn, id)?;
    let sink: UpdateSink = Arc::new(|_, _| {});
    let document = DocumentRegistry::new(READER_DEVICE_ID, sink).get_or_open(id)?;
    document.apply_durable_updates(plan.blobs())?;
    Ok(document)
}

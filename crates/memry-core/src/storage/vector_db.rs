//! `vectors.db`: per vault, device-local, never synced. A cache rebuilt from
//! `data.db`, so losing it costs re-embedding and never a user's data.
//!
//! It lives apart from `index.db` because `index.db` is deleted on every
//! version mismatch, and re-embedding takes about an hour per thousand notes on
//! a phone. This file migrates forward instead, through additive
//! [`VECTOR_MIGRATIONS`], and is deleted only when it is corrupt or the device
//! opts out.

use std::path::Path;

use rusqlite::{Connection, ErrorCode, params};

use crate::api::errors::StorageError;
use crate::storage::connection::{Db, Profile};
use crate::storage::index_db;
use crate::storage::migrations::{self, VECTOR_MIGRATIONS};
use crate::storage::nested_tx;

/// One stored vector: 256 little-endian `f32`, unit length.
pub const VECTOR_BYTES: usize = 1024;
pub type VectorBytes = [u8; VECTOR_BYTES];

/// Opens this vault's `vectors.db`.
///
/// Opted out, it deletes the file and its sidecars and returns `None`. Opted
/// in, it migrates any `user_version` forward and keeps the rows; a file from a
/// newer build stays at its version, which is safe because every migration is
/// additive. A corrupt file, one SQLite reports as `SQLITE_CORRUPT` or
/// `SQLITE_NOTADB` or that fails `quick_check`, is deleted and built fresh, and
/// the embedder refills it. Every other failure (busy, permissions, I/O, a full
/// disk, a failed migration) is returned and the file kept.
///
/// Every `Db` on this file must be dropped before calling: opting out or
/// rebuilding unlinks the file, and a live connection would keep writing to
/// the orphaned inode.
pub fn open(path: &Path, opted_in: bool) -> Result<Option<Db>, StorageError> {
    if !opted_in {
        index_db::delete(path)?;
        return Ok(None);
    }
    if corrupt(path)? {
        index_db::delete(path)?;
    }
    let db = Db::open_with(path, Profile::Vectors)?;
    db.call_blocking(|conn| migrations::run(conn, VECTOR_MIGRATIONS))?;
    Ok(Some(db))
}

/// Classifies on a plain connection because `Db::open` flattens the SQLite
/// error code into a message.
fn corrupt(path: &Path) -> Result<bool, StorageError> {
    let check = Connection::open(path)
        .and_then(|conn| conn.query_row("PRAGMA quick_check", [], |row| row.get::<_, String>(0)));
    match check {
        Ok(check) if check == "ok" => Ok(false),
        Ok(check) => {
            eprintln!("memry-core: vectors.db rebuilt: integrity check reported {check}");
            Ok(true)
        }
        Err(err)
            if matches!(
                err.sqlite_error_code(),
                Some(ErrorCode::DatabaseCorrupt | ErrorCode::NotADatabase)
            ) =>
        {
            eprintln!("memry-core: vectors.db rebuilt: {err}");
            Ok(true)
        }
        Err(err) => Err(failed(err)),
    }
}

/// What a note's vectors were built from. One row per embedded note, including
/// a note too short to embed, which has `window_count` 0.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NoteState {
    pub note_id: String,
    pub vector_key: String,
    pub input_version: u32,
    pub source_key: [u8; 32],
    pub window_count: u32,
}

/// A note whose windows began at `source_key` and `unfinished` of them never
/// returned.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Attempt {
    pub note_id: String,
    pub source_key: [u8; 32],
    pub unfinished: u32,
}

/// The only code that knows `vectors.db`'s SQL.
pub struct VectorStore<'c> {
    conn: &'c Connection,
}

impl<'c> VectorStore<'c> {
    pub fn new(conn: &'c Connection) -> Self {
        Self { conn }
    }

    pub fn states(&self) -> Result<Vec<NoteState>, StorageError> {
        let mut statement = self
            .conn
            .prepare(
                "SELECT note_id, vector_key, input_version, source_key, window_count
                 FROM note_vector_state ORDER BY note_id",
            )
            .map_err(failed)?;
        statement
            .query_map([], |row| {
                Ok(NoteState {
                    note_id: row.get(0)?,
                    vector_key: row.get(1)?,
                    input_version: row.get(2)?,
                    source_key: row.get(3)?,
                    window_count: row.get(4)?,
                })
            })
            .and_then(Iterator::collect)
            .map_err(failed)
    }

    /// One transaction: delete the note's windows, insert the new ones, upsert
    /// the state row, clear its attempt row. A failure leaves the note's
    /// previous vectors serving.
    pub fn replace_note(
        &self,
        state: &NoteState,
        vectors: &[VectorBytes],
        now_ms: i64,
    ) -> Result<(), StorageError> {
        if usize::try_from(state.window_count).ok() != Some(vectors.len()) {
            return Err(StorageError::Failed {
                what: format!(
                    "note state says {} windows, {} vectors given",
                    state.window_count,
                    vectors.len()
                ),
            });
        }
        let tx = nested_tx::begin(self.conn).map_err(failed)?;
        tx.execute(
            "DELETE FROM note_vectors WHERE note_id = ?1",
            [&state.note_id],
        )
        .map_err(failed)?;
        let mut insert = tx
            .prepare("INSERT INTO note_vectors (note_id, window, embedding) VALUES (?1, ?2, ?3)")
            .map_err(failed)?;
        for (window, vector) in (0u32..).zip(vectors) {
            insert
                .execute(params![state.note_id, window, vector])
                .map_err(failed)?;
        }
        drop(insert);
        tx.execute(
            "INSERT INTO note_vector_state
               (note_id, vector_key, input_version, source_key, window_count, embedded_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT (note_id) DO UPDATE SET
               vector_key = excluded.vector_key,
               input_version = excluded.input_version,
               source_key = excluded.source_key,
               window_count = excluded.window_count,
               embedded_at = excluded.embedded_at",
            params![
                state.note_id,
                state.vector_key,
                state.input_version,
                state.source_key,
                state.window_count,
                now_ms
            ],
        )
        .map_err(failed)?;
        tx.execute(
            "DELETE FROM note_embed_attempts WHERE note_id = ?1",
            [&state.note_id],
        )
        .map_err(failed)?;
        tx.commit().map_err(failed)
    }

    /// Removes the notes' state, vectors and attempt rows. Absent notes are not
    /// an error.
    pub fn prune(&self, note_ids: &[String]) -> Result<(), StorageError> {
        let tx = nested_tx::begin(self.conn).map_err(failed)?;
        for note_id in note_ids {
            tx.execute("DELETE FROM note_vectors WHERE note_id = ?1", [note_id])
                .map_err(failed)?;
            tx.execute(
                "DELETE FROM note_vector_state WHERE note_id = ?1",
                [note_id],
            )
            .map_err(failed)?;
            tx.execute(
                "DELETE FROM note_embed_attempts WHERE note_id = ?1",
                [note_id],
            )
            .map_err(failed)?;
        }
        tx.commit().map_err(failed)
    }

    /// Counts a window of `note_id` from `source_key` as unfinished. A different
    /// key starts the count over.
    pub fn begin_attempt(&self, note_id: &str, source_key: &[u8; 32]) -> Result<(), StorageError> {
        self.conn
            .execute(
                "INSERT INTO note_embed_attempts (note_id, source_key, unfinished)
                 VALUES (?1, ?2, 1)
                 ON CONFLICT (note_id) DO UPDATE SET
                   unfinished = CASE WHEN source_key = excluded.source_key
                                     THEN unfinished + 1 ELSE 1 END,
                   source_key = excluded.source_key",
                params![note_id, source_key],
            )
            .map(drop)
            .map_err(failed)
    }

    pub fn end_attempt(&self, note_id: &str) -> Result<(), StorageError> {
        self.conn
            .execute(
                "UPDATE note_embed_attempts SET unfinished = max(unfinished - 1, 0)
                 WHERE note_id = ?1",
                [note_id],
            )
            .map(drop)
            .map_err(failed)
    }

    pub fn attempts(&self) -> Result<Vec<Attempt>, StorageError> {
        let mut statement = self
            .conn
            .prepare(
                "SELECT note_id, source_key, unfinished FROM note_embed_attempts ORDER BY note_id",
            )
            .map_err(failed)?;
        statement
            .query_map([], |row| {
                Ok(Attempt {
                    note_id: row.get(0)?,
                    source_key: row.get(1)?,
                    unfinished: row.get(2)?,
                })
            })
            .and_then(Iterator::collect)
            .map_err(failed)
    }

    /// Streams every window built with `vector_key`, at any input version: a
    /// stale version keeps serving until it is re-embedded, as on desktop.
    /// Another model's vectors never serve. Each row borrows SQLite's column
    /// buffers directly so large vaults never materialize every vector in RAM.
    /// Rows are visited in storage order (not sorted by `note_id, window`).
    pub fn scan_each(
        &self,
        vector_key: &str,
        mut visit: impl FnMut(&str, u32, &[u8]) -> Result<(), StorageError>,
    ) -> Result<(), StorageError> {
        // Every write to `note_vectors` goes through `replace_note`/`prune`
        // atomically with `note_vector_state`, so when every state row matches
        // `vector_key` we can stream `note_vectors` directly in rowid order
        // with zero per-row PK lookups. Dropping the unused `ORDER BY` keeps
        // both paths on sequential rowid B-tree pages instead of random
        // secondary-index seeks.
        let (has_matching, has_other): (bool, bool) = self
            .conn
            .prepare_cached(
                "SELECT EXISTS(SELECT 1 FROM note_vector_state WHERE vector_key = ?1),
                        EXISTS(SELECT 1 FROM note_vector_state WHERE vector_key <> ?1)",
            )
            .and_then(|mut s| s.query_row([vector_key], |row| Ok((row.get(0)?, row.get(1)?))))
            .map_err(failed)?;
        if !has_matching {
            return Ok(());
        }
        if !has_other {
            let mut statement = self
                .conn
                .prepare_cached("SELECT note_id, window, embedding FROM note_vectors")
                .map_err(failed)?;
            let mut rows = statement.query([]).map_err(failed)?;
            return drive_scan_rows(&mut rows, &mut visit);
        }
        let mut statement = self
            .conn
            .prepare_cached(
                "SELECT v.note_id, v.window, v.embedding
                 FROM note_vectors v CROSS JOIN note_vector_state s ON s.note_id = v.note_id
                 WHERE s.vector_key = ?1",
            )
            .map_err(failed)?;
        let mut rows = statement.query([vector_key]).map_err(failed)?;
        drive_scan_rows(&mut rows, &mut visit)
    }

    /// How many notes have vectors built with `vector_key`, at any input version.
    pub fn counts(&self, vector_key: &str) -> Result<u32, StorageError> {
        self.conn
            .query_row(
                "SELECT count(*) FROM note_vector_state WHERE vector_key = ?1",
                [vector_key],
                |row| row.get(0),
            )
            .map_err(failed)
    }
}

fn drive_scan_rows(
    rows: &mut rusqlite::Rows<'_>,
    visit: &mut impl FnMut(&str, u32, &[u8]) -> Result<(), StorageError>,
) -> Result<(), StorageError> {
    while let Some(row) = rows.next().map_err(failed)? {
        let note_id = row
            .get_ref(0)
            .and_then(|v| Ok(v.as_str()?))
            .map_err(failed)?;
        let window: u32 = row.get(1).map_err(failed)?;
        let embedding = row
            .get_ref(2)
            .and_then(|v| Ok(v.as_blob()?))
            .map_err(failed)?;
        visit(note_id, window, embedding)?;
    }
    Ok(())
}

fn failed(error: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
    }
}

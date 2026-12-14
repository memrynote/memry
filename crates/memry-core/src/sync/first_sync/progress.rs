//! The first sync's progress, counted in documents (#5233).
//!
//! A shell shows `Downloading notes · 3,200 of 9,677` while records arrive,
//! then `Downloading note content · 5,100 of 9,677` while bodies arrive. Both
//! numbers are live notes and journals, read from this device's own tables,
//! so the two phases share one unit and the strip never jumps between packs,
//! pages and documents.

use rusqlite::Connection;

use crate::api::errors::StorageError;
use crate::domain::journal;
use crate::storage::Db;
use crate::sync::body_debt;

use super::{FirstSync, FirstSyncPhase, FirstSyncProgress, sqlite_failed};

/// Live note and journal records: how many this device knows of, and how many
/// of those it holds in full. A corrupt row counts in neither.
fn record_counts(conn: &Connection) -> Result<(u64, u64), StorageError> {
    conn.query_row(
        "SELECT COUNT(*), COALESCE(SUM(payload_state = 'full'), 0) FROM sync_items
         WHERE item_type IN ('note', 'journal') AND deleted_at IS NULL
           AND corrupt_reason IS NULL",
        [],
        |row| Ok((row.get::<_, i64>(0)? as u64, row.get::<_, i64>(1)? as u64)),
    )
    .map_err(sqlite_failed)
}

/// Live documents, and how many of them still owe a body pull.
fn body_counts(conn: &Connection) -> Result<(u64, u64), StorageError> {
    // A journal day's picture record holds a `notes` row under the day's id
    // (#5730); the day is one document, counted with the journal.
    let live: i64 = conn
        .query_row(
            &format!(
                "SELECT (SELECT COUNT(*) FROM notes WHERE deleted_at IS NULL AND {})
                      + (SELECT COUNT(*) FROM journal_entries WHERE deleted_at IS NULL)",
                journal::not_a_journal_day("id")
            ),
            [],
            |row| row.get(0),
        )
        .map_err(sqlite_failed)?;
    let owed = body_debt::owed(conn)?.len() as u64;
    Ok((live as u64, owed))
}

pub(crate) async fn read_body_counts(db: &Db) -> Result<(u64, u64), StorageError> {
    db.call(|conn| body_counts(conn)).await
}

/// The items this device could not open: one per corrupt row (#6169). Read
/// from the rows, not summed per pull, because the manifest reconcile and the
/// metadata pass can pull the same corrupt item and each would count it.
pub(super) async fn read_corrupt_count(db: &Db) -> Result<usize, StorageError> {
    db.call(|conn| {
        conn.query_row(
            "SELECT COUNT(*) FROM sync_items WHERE corrupt_reason IS NOT NULL",
            [],
            |row| row.get::<_, i64>(0),
        )
        .map(|count| count as usize)
        .map_err(sqlite_failed)
    })
    .await
}

impl FirstSync {
    pub(super) async fn report_unopened(&self, report: &super::FirstSyncReport) {
        use crate::seams::diagnostics::CoreDiagnostic;
        if report.metadata_corrupt > 0 {
            match self
                .db
                .call(|conn| crate::sync::unopened::inventory(conn))
                .await
            {
                Ok(events) => {
                    for event in events {
                        self.diagnostics.emit(event);
                    }
                }
                Err(_) => self
                    .diagnostics
                    .emit(CoreDiagnostic::UnopenedInventoryFailed),
            }
        }
        for (&(item_type, cause), &count) in &report.bodies.causes {
            self.diagnostics.emit(CoreDiagnostic::UnopenedItems {
                item_type,
                cause,
                count,
            });
        }
    }

    /// One records tick from the tables. `inventory_complete` is whether the
    /// feed has been read to its end: before that the vault's total is not
    /// known, and the tick says so rather than inventing one.
    pub(super) async fn records_progress(
        &self,
        inventory_complete: bool,
    ) -> Result<(), StorageError> {
        let (known, full) = self.db.call(|conn| record_counts(conn)).await?;
        self.progress.progress(FirstSyncProgress {
            phase: FirstSyncPhase::Records,
            completed: full,
            total: inventory_complete.then_some(known.max(full)),
        });
        Ok(())
    }
}

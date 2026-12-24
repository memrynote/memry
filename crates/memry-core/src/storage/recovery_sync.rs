//! What a salvage rebuilds after the rows are copied, so that what the damage
//! took from a table whose source survived comes back (#3517). Runs inside the
//! salvage transaction ([`super::recovery`]): it commits with the rows and the
//! `recovery_log` row or not at all, and a resumed salvage runs it again. The
//! outbox, `sync_items` and every clock stay as salvaged.
//!
//! - **Projections**: a `tasks` (or any other projection) row lost while its
//!   `sync_items` row came over is rebuilt from that row, its owner (§A.4,
//!   [`sync_items::restore_projections`]). Sync cannot do it: the feed re-reads
//!   a held row as an identical skip (chapter 06 §6.5.2 P4) and the manifest
//!   check counts it as held.
//! - **Bodies** ([`refetch_bodies`]): server updates and snapshots lost behind a
//!   held `crdt:<docId>` cursor are pulled again from the start.
//!
//! Electron gets both by dropping the item tables and re-pulling
//! (`apps/desktop/src/main/database/data-db-recovery.ts:14-22`).

use rusqlite::{Connection, params};

use crate::api::errors::StorageError;
use crate::domain::note_files;
use crate::storage::repositories::sync_items;
use crate::storage::salvage::{TableSalvage, transient};
use crate::sync::body_debt;
use crate::sync::body_pull::crdt_cursor_scope;

/// The tables that hold note and journal bodies.
const BODY_TABLES: [&str; 2] = ["yjs_updates", "yjs_snapshots"];

/// Runs both steps above over the salvaged rows in `conn`. `tables` is the
/// salvage's report: a table that lost rows says so (a read stopped by damage,
/// or rows the fresh schema refused).
pub(super) fn after_salvage(
    conn: &Connection,
    tables: &[TableSalvage],
) -> Result<(), StorageError> {
    if tables.iter().any(lost_rows) {
        sync_items::restore_projections(conn)
            .map_err(|err| transient("rebuild the projections", &err))?;
    }
    let bodies_lost = tables
        .iter()
        .any(|table| BODY_TABLES.contains(&table.table.as_str()) && lost_rows(table));
    if bodies_lost {
        refetch_bodies(conn).map_err(|err| transient("pull the bodies again", &err))?;
    }
    Ok(())
}

fn lost_rows(table: &TableSalvage) -> bool {
    table.read_error.is_some() || table.rejected > 0
}

/// Which update rows of a document the damage took cannot be told, and a body
/// pull resumes after its `crdt:<docId>` cursor, so it would never fetch them.
/// Every live note and journal loses its cursor and is owed a body pull
/// ([`body_debt`]): the pass's body step pulls it from the start (snapshot
/// first, chapter 07 §7.8), and a row still held is a replay the log ignores.
/// A local-only note stays off the server, so it is not asked for.
fn refetch_bodies(conn: &Connection) -> Result<(), StorageError> {
    let documents: Vec<String> = {
        let mut statement = conn
            .prepare(
                "SELECT item_id FROM sync_items
                 WHERE item_type IN ('note', 'journal') AND deleted_at IS NULL
                 ORDER BY item_id",
            )
            .map_err(failed)?;
        let rows = statement.query_map([], |row| row.get(0)).map_err(failed)?;
        rows.collect::<Result<_, _>>().map_err(failed)?
    };
    for doc_id in documents {
        if note_files::is_local_only(conn, &doc_id)? {
            continue;
        }
        conn.execute(
            "DELETE FROM sync_cursors WHERE scope = ?1",
            params![crdt_cursor_scope(&doc_id)],
        )
        .map_err(failed)?;
        body_debt::owe(conn, &doc_id)?;
    }
    Ok(())
}

fn failed(error: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
    }
}

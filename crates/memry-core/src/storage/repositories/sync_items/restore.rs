//! Rebuilding the projections a recovery salvage lost (#3517), from the rows
//! that came over.

use rusqlite::{Connection, OptionalExtension as _, params};

use crate::api::errors::StorageError;
use crate::domain::journal;
use crate::domain::journal_rules::canonical_journal_id;
use crate::storage::nested_tx;
use crate::storage::repositories::payload::StoredPayload;
use crate::storage::repositories::projectors::{self, ItemContext, failed, text};
use crate::storage::repositories::schema::Object;

use super::{load, shown_deleted_at};

/// Projects every stored payload again after a recovery salvage lost rows of a
/// projection table while their `sync_items` row came over: the feed re-reads
/// such a row as an identical skip (§6.5.2 P4) and the manifest counts it as
/// held, so nothing else would bring the projection back. Runs inside the
/// salvage transaction ([`crate::storage::recovery`]); returns how many rows
/// projected.
///
/// Each row takes its `sync_items.updated_at` as its apply instant, as in
/// [`super::heal_projections`]: a table listed by recency keeps its order, and a
/// row that survived changes at most its `synced_at`. A row held corrupt stays
/// out.
///
/// **Never fails the salvage over one record.** A failed salvage stays pending
/// and runs again before every open, so one record that cannot project would
/// keep the vault closed for good. Each record projects in its own savepoint:
/// one that fails is rolled back, logged and passed over; its payload stays in
/// `sync_items`, and the quarantine keeps the old projection. A payload this
/// build's reader refuses (one a newer build wrote) is logged and passed over:
/// its `sync_items` row stays unflagged, and its projection stays absent until
/// a later sync rewrites the record. If SQLite rolled the whole salvage back
/// on its own (a full disk, an I/O error), the loop stops with that error: a
/// later write would commit outside the salvage.
pub(crate) fn restore_projections(conn: &Connection) -> Result<usize, StorageError> {
    // Canonical journal days (`j<YYYY-MM-DD>`) first, so a lost `j<D>` takes
    // its day back before any foreign id that names the same date is looked at.
    let keys: Vec<(String, String)> = {
        let mut statement = conn
            .prepare(
                "SELECT item_type, item_id FROM sync_items
                 WHERE payload IS NOT NULL AND corrupt_reason IS NULL
                 ORDER BY item_type,
                          item_id GLOB 'j[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' DESC,
                          item_id",
            )
            .map_err(failed)?;
        let mapped = statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(failed)?;
        mapped.collect::<Result<_, _>>().map_err(failed)?
    };

    let mut projected = 0;
    for (item_type, item_id) in keys {
        let savepoint = nested_tx::begin(conn).map_err(failed)?;
        match restore_one(&savepoint, &item_type, &item_id) {
            Ok(done) => {
                savepoint.commit().map_err(failed)?;
                projected += usize::from(done);
            }
            Err(error) => {
                drop(savepoint);
                if conn.is_autocommit() {
                    return Err(error);
                }
                eprintln!(
                    "memry recovery: passed over the projection of {item_type} {item_id}, \
                     which could not be rebuilt: {error}"
                );
            }
        }
    }
    Ok(projected)
}

/// Projects one row, or answers `false` for a row it leaves alone.
fn restore_one(conn: &Connection, item_type: &str, item_id: &str) -> Result<bool, StorageError> {
    let Some(row) = load(conn, item_type, item_id)? else {
        return Ok(false);
    };
    let Some(stored) = row.payload else {
        return Ok(false);
    };
    let view = match StoredPayload::parse(&stored)
        .and_then(|payload| projectors::read_for_projection(item_type, payload.object()))
    {
        Ok(view) => view,
        Err(error) => {
            eprintln!(
                "memry recovery: passed over the projection of {item_type} {item_id}, \
                 whose payload this build cannot read: {error}"
            );
            return Ok(false);
        }
    };
    if item_type == journal::ITEM_TYPE && !journal_day_free(conn, item_id, &view, row.deleted_at)? {
        return Ok(false);
    }
    projectors::project(
        conn,
        item_type,
        ItemContext {
            item_id,
            synced_at: row.updated_at,
            deleted_at: shown_deleted_at(conn, item_type, item_id, row.deleted_at)?,
        },
        &view,
    )?;
    Ok(true)
}

/// Whether the journal row `item_id` may project its day, by the pull's rule of
/// one row per day (protocol §1.9.1, #2939): only onto a date no other id holds
/// in `journal_entries`. A foreign id (not `j<date>`) that has lost its entry
/// comes back only while it is live: it was then the day's local holder. A
/// deleted one is a merged day's leftover, which the pull never projects.
fn journal_day_free(
    conn: &Connection,
    item_id: &str,
    view: &Object,
    row_deleted_at: Option<i64>,
) -> Result<bool, StorageError> {
    // A tombstone payload carries no date and only updates an existing entry.
    let Some(date) = text(view, "date") else {
        return Ok(true);
    };
    let holder: Option<String> = conn
        .query_row(
            "SELECT id FROM journal_entries WHERE date = ?1",
            params![date],
            |row| row.get(0),
        )
        .optional()
        .map_err(failed)?;
    if let Some(holder) = holder {
        return Ok(holder == item_id);
    }
    let has_entry = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM journal_entries WHERE id = ?1)",
            params![item_id],
            |row| row.get::<_, bool>(0),
        )
        .map_err(failed)?;
    Ok(has_entry || canonical_journal_id(&date) == item_id || row_deleted_at.is_none())
}

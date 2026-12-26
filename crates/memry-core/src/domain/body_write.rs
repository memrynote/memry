//! A body edit, made durable and queued for the other devices.
//!
//! [`crate::crdt::body_edit`] changes the document; this is the half that makes
//! the change survive and travel.
//!
//! **The update row and the outbox row commit together or not at all**
//! (FR-030, data-model §A.2). An update row on its own is an edit that is
//! durable on this device and that no peer is ever sent — the note then reads
//! correctly here and is missing a paragraph everywhere else, with nothing to
//! detect it.
//!
//! **The document is the log's, opened under this device's id** so the update
//! is authored by it rather than by the reader identity. The last write's
//! document stays decoded while the log holds nothing it lacks
//! ([`crate::crdt::resident`], #5692), so an edit costs the change and not a
//! replay of the note's history.
//!
//! **The update is what the transaction authored** (chapter 12 §12.5.1), taken
//! from the registry's sink rather than recovered by diffing two copies of the
//! document.

use std::sync::{Arc, Mutex, PoisonError};

use rusqlite::Connection;

use crate::api::errors::StorageError;
use crate::crdt::body_edit::{self, BlockEdit};
use crate::crdt::errors::CrdtError;
use crate::crdt::registry::UpdateSink;
use crate::crdt::{epoch, inline_tokens, markdown_seed, resident, update_log};
use crate::domain::notes::ITEM_TYPE;
#[cfg(feature = "markdown")]
use crate::domain::notes::journal_day::body_owner;
use crate::domain::reads;
#[cfg(feature = "markdown")]
use crate::portal;
use crate::storage::nested_tx;
use crate::sync::outbox;

/// Applies one block edit to a note's body. A locked note refuses it
/// ([`CrdtError::Locked`]), as do [`append_snapshot`] and [`append_markdown`].
///
/// - Returns: `Ok(false)` when this vault holds no live note by that id, which
///   is an answer and not a failure — the same `nil`-versus-error distinction
///   the read surface draws. A block the body does not hold **is** an error:
///   the note is here, and the edit did not land.
pub fn edit_block(
    conn: &Connection,
    note_id: &str,
    edit: &BlockEdit,
    device_id: &str,
    now_ms: i64,
) -> Result<bool, CrdtError> {
    let (applied, _) = edit_block_with_before(conn, note_id, edit, device_id, now_ms, |_| ())?;
    Ok(applied)
}

/// [`edit_block`], running `inspect` against the checked-out document before
/// `edit` mutates it so callers (e.g. checkbox flip detection) reuse the
/// resident document without a second SQLite log replay.
pub(crate) fn edit_block_with_before<T>(
    conn: &Connection,
    note_id: &str,
    edit: &BlockEdit,
    device_id: &str,
    now_ms: i64,
    inspect: impl FnOnce(&crate::crdt::Document) -> T,
) -> Result<(bool, Option<T>), CrdtError> {
    if !reads::note_exists(conn, note_id) {
        return Ok((false, None));
    }
    refuse_locked(conn, note_id)?;

    let tx = nested_tx::begin(conn).map_err(storage_failed)?;
    let mut inspected = None;
    let Some(update) = author_with(&tx, note_id, device_id, |document| {
        inspected = Some(inspect(document));
        body_edit::apply(document, edit)
    })?
    else {
        // A write that authored nothing: setting an attribute to the value it
        // already holds. Nothing is stored and nothing is pushed — an edit
        // that changed nothing must not ship a clock and win a conflict it had
        // no business winning.
        return Ok((true, inspected));
    };
    append_in(&tx, ITEM_TYPE, note_id, &update, now_ms)?;
    tx.commit().map_err(storage_failed)?;
    Ok((true, inspected))
}

/// Replays `doc_id`'s durable log into a document opened under `device_id`
/// and applies `edit` to it, **without writing anything**. Called inside the
/// transaction that stores the update ([`epoch::require_write_lock`]).
///
/// - Returns: the update the edit authored, or `None` when it authored nothing.
///   A refused edit (a block the body does not hold) is an error, and nothing
///   has been written either way.
pub(crate) fn author(
    conn: &Connection,
    doc_id: &str,
    edit: &BlockEdit,
    device_id: &str,
) -> Result<Option<Vec<u8>>, CrdtError> {
    author_with(conn, doc_id, device_id, |document| {
        body_edit::apply(document, edit)
    })
}

/// Reads one block's subtree snapshot from `doc_id`'s durable log, authoring
/// nothing. Liveness is the caller's to check.
pub fn snapshot_block(
    conn: &Connection,
    doc_id: &str,
    block_id: &str,
    device_id: &str,
) -> Result<String, CrdtError> {
    let sink: UpdateSink = Arc::new(|_, _| {});
    let document = crate::crdt::DocumentRegistry::new(device_id, sink).get_or_open(doc_id)?;
    let plan = update_log::load_plan(conn, doc_id)?;
    document.apply_durable_updates(plan.blobs())?;
    body_edit::snapshot_block(&document, block_id)
}

/// Appends a block snapshot ([`body_edit::snapshot_block`]) to the end of a
/// note's body: the target half of moving a block to another note (desktop's
/// block menu "Move to").
///
/// - Returns: `Ok(false)` when this vault holds no live note by that id, as
///   [`edit_block`] answers. The source block is the caller's to remove, and
///   only after this answered `true`: a failed append leaves it where it was.
pub fn append_snapshot(
    conn: &Connection,
    note_id: &str,
    snapshot: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<bool, CrdtError> {
    if !reads::note_exists(conn, note_id) {
        return Ok(false);
    }
    refuse_locked(conn, note_id)?;
    let tx = nested_tx::begin(conn).map_err(storage_failed)?;
    let Some(update) = author_with(&tx, note_id, device_id, |document| {
        body_edit::append_snapshot(document, snapshot)
    })?
    else {
        return Ok(true);
    };
    append_in(&tx, ITEM_TYPE, note_id, &update, now_ms)?;
    tx.commit().map_err(storage_failed)?;
    Ok(true)
}

/// Appends the blocks `markdown` makes to the end of a note's body
/// ([`crate::crdt::markdown_seed::append_markdown_in`]): a filed inbox
/// article. Answers as [`append_snapshot`] does.
pub fn append_markdown(
    conn: &Connection,
    note_id: &str,
    markdown: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<bool, CrdtError> {
    if !reads::note_exists(conn, note_id) {
        return Ok(false);
    }
    refuse_locked(conn, note_id)?;
    let tx = nested_tx::begin(conn).map_err(storage_failed)?;
    let Some(update) = author_with(&tx, note_id, device_id, |document| {
        document.write(|txn| markdown_seed::append_markdown_in(txn, markdown).map(|_| ()))?
    })?
    else {
        return Ok(true);
    };
    append_in(&tx, ITEM_TYPE, note_id, &update, now_ms)?;
    tx.commit().map_err(storage_failed)?;
    Ok(true)
}

/// Gives the block `block_id` of a note or journal day its ` ^anchor` ([`portal::stamp_anchor`])
/// and stores the edit with its outbox row, queued under the owner's item type: the source half
/// of a block portal (desktop `stampAnchor`, which reads both from `note_cache`). A block that
/// already has one is answered with it and nothing is written.
///
/// - Returns: `None` when this vault holds no live markdown note or journal day by that id, as
///   [`edit_block`] answers `false`: a PDF or image note has no blocks. A locked one refuses
///   ([`CrdtError::Locked`]).
#[cfg(feature = "markdown")]
pub fn stamp_anchor(
    conn: &Connection,
    note_id: &str,
    block_id: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<Option<portal::StampOutcome>, CrdtError> {
    let Some(owner) = body_owner(conn, note_id)? else {
        return Ok(None);
    };
    if owner.item_type == ITEM_TYPE {
        let markdown: bool = conn
            .query_row(
                "SELECT COALESCE(f.file_type, n.file_type, 'markdown') = 'markdown'
                 FROM notes n LEFT JOIN note_files f ON f.note_id = n.id WHERE n.id = ?1",
                [note_id],
                |row| row.get(0),
            )
            .map_err(storage_failed)?;
        if !markdown {
            return Ok(None);
        }
    }
    refuse_locked(conn, note_id)?;
    let mut outcome = portal::StampOutcome::MissingBlock;
    // Authored and stored in one write-locked transaction (#5734).
    let tx = nested_tx::begin(conn).map_err(storage_failed)?;
    let update = author_with(&tx, note_id, device_id, |document| {
        outcome = portal::stamp_anchor(document, block_id)?;
        Ok(())
    })?;
    if let Some(update) = update {
        append_in(&tx, owner.item_type, note_id, &update, now_ms)?;
    }
    tx.commit().map_err(storage_failed)?;
    Ok(Some(outcome))
}

/// Makes the `((date:…))` and `((mention:…))` tokens `doc_id`'s body holds as
/// text their nodes ([`inline_tokens::promote_in`]), as desktop's editor does
/// when it opens a body an older build seeded, in one update stored and
/// queued as `item_type`. Liveness is the caller's to check.
///
/// - Returns: whether anything changed. A body with no token to promote
///   authors no update and stores nothing, so opening a note never rewrites
///   it.
pub fn promote_mention_tokens(
    conn: &Connection,
    item_type: &str,
    doc_id: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<bool, CrdtError> {
    let written = write_body(conn, item_type, doc_id, device_id, now_ms, |document| {
        document.write(|txn| {
            inline_tokens::promote_in(txn);
        })
    })?;
    Ok(written.is_some())
}

/// Authors the update that appends `snapshots`, in order, to `doc_id`'s
/// body, **without writing anything**: the body half of note "Duplicate",
/// which stores it in the same transaction as the new note's record.
pub(crate) fn author_appends(
    conn: &Connection,
    doc_id: &str,
    snapshots: &[String],
    device_id: &str,
) -> Result<Option<Vec<u8>>, CrdtError> {
    author_with(conn, doc_id, device_id, |document| {
        document.write(|txn| {
            for snapshot in snapshots {
                body_edit::append_snapshot_in(txn, snapshot)?;
            }
            Ok(())
        })?
    })
}

/// Applies `write` to `doc_id`'s body and stores the update it authored, with
/// its outbox row as `item_type`, in one write-locked transaction (#5734): the
/// body write for a caller outside the core, `memry notes edit`. The replay
/// authors under the document's epoch client id, as every core write does.
///
/// - Returns: the local sequence the update took and its size, or `None` when
///   the write authored nothing, which stores nothing.
pub fn write_body(
    conn: &Connection,
    item_type: &str,
    doc_id: &str,
    device_id: &str,
    now_ms: i64,
    write: impl FnOnce(&crate::crdt::Document) -> Result<(), CrdtError>,
) -> Result<Option<(i64, usize)>, CrdtError> {
    let tx = nested_tx::begin(conn).map_err(storage_failed)?;
    let Some(update) = author_with(&tx, doc_id, device_id, write)? else {
        return Ok(None);
    };
    let seq = append_in(&tx, item_type, doc_id, &update, now_ms)?;
    tx.commit().map_err(storage_failed)?;
    Ok(Some((seq, update.len())))
}

/// [`author`] for any write against the replayed document.
pub(crate) fn author_with(
    conn: &Connection,
    doc_id: &str,
    device_id: &str,
    write: impl FnOnce(&crate::crdt::Document) -> Result<(), CrdtError>,
) -> Result<Option<Vec<u8>>, CrdtError> {
    let body = resident::checkout(conn, device_id, doc_id)?;
    write(body.document())?;
    let mut updates = body.take_authored();
    // The caller stores one update. A write that authored more holds changes
    // the log will not, so its document is not kept.
    if updates.len() > 1 {
        return Ok(Some(updates.swap_remove(0)));
    }
    let update = updates.pop();
    body.keep(update.clone());
    Ok(update)
}

/// Stores an authored update and queues it as `(item_type, doc_id)`, inside
/// the caller's transaction: the update row and its outbox row commit together
/// or not at all (FR-030, data-model §A.2). Returns the local sequence.
pub(crate) fn append_in(
    tx: &Connection,
    item_type: &str,
    doc_id: &str,
    update: &[u8],
    now_ms: i64,
) -> Result<i64, CrdtError> {
    let seq = update_log::append_local_update_in(tx, doc_id, update, now_ms)?;
    let change = outbox::Change::crdt_update(item_type, doc_id, update.to_vec());
    outbox::enqueue(tx, &change, now_ms)?;
    Ok(seq)
}

/// Refuses a write made on this device to a locked note or journal day
/// (Electron `assertNoteWritable`), on the connection the write runs on, so a
/// lock committed first refuses it. Sync applies, the seed of an empty body and
/// the block-id repair never ask: a lock stops this device's edits only.
pub(crate) fn refuse_locked(conn: &Connection, doc_id: &str) -> Result<(), CrdtError> {
    match is_locked(conn, doc_id)? {
        #[cfg(feature = "markdown")]
        true => Err(CrdtError::Locked {
            note_id: doc_id.to_owned(),
        }),
        _ => Ok(()),
    }
}

/// Whether the note or journal day `doc_id` is locked, by its own lock or a
/// folder's ([`crate::domain::vault_locks::is_note_locked`]). The locks are
/// desktop's: without `markdown` (the iOS build) nothing is.
pub(crate) fn is_locked(conn: &Connection, doc_id: &str) -> Result<bool, StorageError> {
    #[cfg(feature = "markdown")]
    return crate::domain::vault_locks::is_note_locked(conn, doc_id, None);
    #[cfg(not(feature = "markdown"))]
    {
        let _ = (conn, doc_id);
        Ok(false)
    }
}

fn storage_failed(error: rusqlite::Error) -> CrdtError {
    CrdtError::from(StorageError::Failed {
        what: error.to_string(),
    })
}

/// Seeds a document from `markdown` when its body is empty, and queues the
/// update with its log row, inside `tx` (chapter 12 §12.1.0): a journal day
/// opened from a template, and a note created from one. A body that holds
/// anything is left alone.
pub(crate) fn seed_empty_body_in(
    tx: &Connection,
    item_type: &str,
    id: &str,
    markdown: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<(), StorageError> {
    if crate::domain::journal_rules::js_trim(markdown).is_empty() {
        return Ok(());
    }
    let authored: Arc<Mutex<Vec<Vec<u8>>>> = Arc::new(Mutex::new(Vec::new()));
    let sink: UpdateSink = {
        let authored = Arc::clone(&authored);
        Arc::new(move |_, bytes: &[u8]| {
            authored
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .push(bytes.to_vec());
        })
    };
    let document = epoch::open_for_write(tx, device_id, id, sink).map_err(seed_failed)?;
    if !markdown_seed::body_is_empty(&document).map_err(seed_failed)? {
        return Ok(());
    }
    markdown_seed::seed_document(&document, markdown).map_err(seed_failed)?;

    let updates = std::mem::take(&mut *authored.lock().unwrap_or_else(PoisonError::into_inner));
    for update in updates {
        update_log::append_local_update_in(tx, id, &update, now_ms).map_err(seed_failed)?;
        outbox::enqueue(
            tx,
            &outbox::Change::crdt_update(item_type, id, update),
            now_ms,
        )?;
    }
    Ok(())
}

fn seed_failed(error: CrdtError) -> StorageError {
    match error {
        CrdtError::Storage { source } => source,
        other => StorageError::Failed {
            what: other.to_string(),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crdt::{DocumentRegistry, body_edit};
    use crate::storage::{open_data, test_support::temp_dir};

    const DAY: &str = "j2026-04-16";

    fn appended(conn: &Connection, markdown: &str) -> Vec<u8> {
        let tx = nested_tx::begin(conn).expect("begin");
        author_with(&tx, DAY, "device-a", |document| {
            document.write(|txn| markdown_seed::append_markdown_in(txn, markdown).map(|_| ()))?
        })
        .expect("author")
        .expect("authored an update")
    }

    /// #2986: a day deleted and written again on this device is a new
    /// document under the same id. A peer that missed the delete still holds
    /// the old one, and the re-created day's writes must still reach it.
    #[test]
    fn a_write_over_a_purged_document_reaches_a_peer_holding_the_old_one() {
        let dir = temp_dir("body-write-recreate");
        let db = open_data(&dir.path().join("data.db")).expect("open data.db");
        let (old, new) = db
            .call_blocking(|conn| {
                let old = appended(conn, "old day");
                update_log::append_local_update(conn, DAY, &old, 1).unwrap();
                update_log::purge(conn, DAY).unwrap();
                Ok((old, appended(conn, "new day")))
            })
            .expect("write");

        let peer = DocumentRegistry::new("device-b", Arc::new(|_, _| {}))
            .get_or_open(DAY)
            .unwrap();
        peer.apply_durable_update(&old).unwrap();
        peer.apply_durable_update(&new).unwrap();

        assert_eq!(body_edit::top_level_block_ids(&peer).unwrap().len(), 2);
    }
}

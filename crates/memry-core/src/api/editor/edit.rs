//! A window's edit landing on its resident document: applied, then stored with its outbox row in
//! one transaction. The edit of a forked body lands behind its merge (`fork.rs`), and both rows
//! commit together: the merge row first, so every device applies it ahead of the edit.

use rusqlite::Connection;

use super::{Applied, EditorError, fork, storage};
use crate::crdt::registry::Document;
use crate::crdt::update_log;
use crate::storage::nested_tx;
use crate::sync::outbox;

/// What an edit left: the merge stored ahead of it, with its row, and the edit itself.
pub(super) struct Landed {
    pub(super) merge: Option<(Vec<u8>, Applied)>,
    pub(super) edit: Edit,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Edit {
    Stored(Applied),
    /// It changed nothing (behind a merge: nothing the merge left), and nothing of it was stored.
    Unchanged,
    /// It deleted the first root of a fork, which its merge keeps (`fork::Merge::keeps_edit`).
    Dropped,
}

/// Applies `update` to `document` as a durable update, behind the merge a fork needs, and stores
/// what changed the document. On an error the document may hold what was not stored: the caller
/// drops it, and the next access replays the log.
pub(super) fn land(
    conn: &Connection,
    document: &Document,
    item_type: &str,
    note_id: &str,
    update: &[u8],
    now: i64,
) -> Result<Landed, EditorError> {
    // Durable origin: the rows below hold these bytes, so the document's own sink must not
    // report them a second time.
    let merge = fork::merge(document, update)?;
    if let Some(merge) = &merge {
        document.apply_durable_update(&merge.update)?;
    }
    let keeps_edit = merge.as_ref().is_none_or(|merge| merge.keeps_edit);
    let changed = keeps_edit && document.apply_durable_update_changed(update)?;
    if merge.is_none() && !changed {
        return Ok(Landed {
            merge: None,
            edit: Edit::Unchanged,
        });
    }
    let tx = nested_tx::begin(conn).map_err(storage)?;
    let merge = match merge {
        Some(merge) => {
            let applied = store(&tx, item_type, note_id, &merge.update, now)?;
            Some((merge.update, applied))
        }
        None => None,
    };
    if merge.is_some() {
        eprintln!("memry editor: {note_id} merged its forked roots ahead of a window's edit");
    }
    let edit = match (keeps_edit, changed) {
        (false, _) => {
            eprintln!(
                "memry editor: {note_id} dropped a window's edit that deleted the first root of its fork; the window opens the note again"
            );
            Edit::Dropped
        }
        (true, false) => Edit::Unchanged,
        (true, true) => Edit::Stored(store(&tx, item_type, note_id, update, now)?),
    };
    tx.commit().map_err(storage)?;
    Ok(Landed { merge, edit })
}

/// The update row and its outbox row; a local-only note gets no outbox row
/// ([`outbox::enqueue`] decides that).
fn store(
    tx: &Connection,
    item_type: &str,
    note_id: &str,
    update: &[u8],
    now: i64,
) -> Result<Applied, EditorError> {
    let seq = update_log::append_local_update_in(tx, note_id, update, now)?;
    let change = outbox::Change::crdt_update(item_type, note_id, update.to_vec());
    let outbox_id = outbox::enqueue(tx, &change, now)?;
    Ok(Applied { seq, outbox_id })
}

//! The hashed row of a new note or day whose file waits for a batch's sync (#7401).
//!
//! A create records its row's `content_hash` and `file_hash` once the body holds the file's
//! text. Those hashes say the file holds the whole note: once the file is gone, the removal
//! deletes the note on every device (`memry_core::domain::notes::removal`), and once it is
//! emptied, the outside edit empties the body on every device. Inside
//! [`SyncBatch::defer`](crate::vault::fs_atomic::SyncBatch::defer) the file is not on disk for
//! sure until the batch's flush, and a WAL checkpoint can make the row durable before that. A
//! power cut in between would then sync the loss of the file.
//!
//! So a create inside a batch writes its row with no hash, and this module holds the hashed row.
//! [`NotesService::settle_held_rows`] writes the held rows, in one transaction, after the flush.
//! Until then, a lost file is a removal the identity does not decide (`Removed::Undecided`)
//! and the note is kept. An empty file only fills an empty body (`Write::Seed`).

use std::sync::PoisonError;

use memry_core::domain::note_files::{LogMark, StampMark};

use super::error::{NotesError, SCOPE};
use super::service::NotesService;
use crate::session::OpenVault;
use crate::vault::consumer::rows::{Lane, RowSession, RowStat, now_ms};
use crate::vault::fs_atomic;

/// The row a create would have written, and the stamp it would have had.
#[derive(Debug)]
pub(crate) struct HeldRow {
    session: RowSession,
    note_id: String,
    path: String,
    stat: RowStat,
    at: i64,
    mark: LogMark,
}

impl NotesService {
    /// Records the row of the file just written and seeded at `path`, whose text the body took.
    /// Inside a batch the row names no hash and the hashed row is held (module doc). A held row
    /// whose mark cannot be read stays without hashes, and the next open's walk reads its file.
    pub(crate) fn put_seeded_row(
        &self,
        lane: &mut Lane<'_>,
        (open, session): (&OpenVault, RowSession),
        (note_id, path): (&str, &str),
        stat: RowStat,
    ) -> Result<(), NotesError> {
        if !fs_atomic::syncs_deferred() || (stat.content_hash.is_none() && stat.file_hash.is_none())
        {
            return Ok(lane.put(note_id, path, stat)?);
        }
        let unhashed = RowStat {
            content_hash: None,
            file_hash: None,
            ..stat.clone()
        };
        let at = now_ms();
        let mark = open.vault.write_back().body_mark(note_id);
        lane.put(note_id, path, unhashed)?;
        match mark {
            Ok(mark) => self
                .held_rows
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .push(HeldRow {
                    session,
                    note_id: note_id.to_owned(),
                    path: path.to_owned(),
                    stat,
                    at,
                    mark,
                }),
            Err(error) => tracing::warn!(
                scope = SCOPE,
                note_id,
                %error,
                "a new note's row waits for the next open to name its file"
            ),
        }
        Ok(())
    }

    /// Whether a row of `note_id` is held, its row without hashes until the batch settles.
    pub(crate) fn holds_row(&self, note_id: &str) -> bool {
        (self
            .held_rows
            .lock()
            .unwrap_or_else(PoisonError::into_inner))
        .iter()
        .any(|row| row.note_id == note_id)
    }

    /// Writes the rows held for `open`'s vault once their batch's flush `synced` every file
    /// ([`SyncBatch::flush`](crate::vault::fs_atomic::SyncBatch::flush)). After a sync that
    /// failed, no held row is written: their files are not known to be on disk, and the next
    /// open's walk records the hashes of the files it finds. A row that changed since, or whose
    /// file is not the size written, is left to the watcher. Rows held for a vault no longer
    /// open are dropped.
    pub fn settle_held_rows(&self, open: &OpenVault, synced: bool) {
        let rows = self.tier.rows();
        let session = rows.session_for(&open.vault).ok();
        let held: Vec<HeldRow> = {
            let mut all = self
                .held_rows
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            let (mine, stale): (Vec<HeldRow>, Vec<HeldRow>) = std::mem::take(&mut *all)
                .into_iter()
                .partition(|row| Some(row.session) == session);
            if !stale.is_empty() {
                tracing::info!(
                    scope = SCOPE,
                    rows = stale.len(),
                    "rows held for a closed vault are dropped; its next open reads their files"
                );
            }
            mine
        };
        let Some(session) = session.filter(|_| !held.is_empty()) else {
            return;
        };
        if !synced {
            tracing::warn!(
                scope = SCOPE,
                rows = held.len(),
                "new notes' files did not all sync; their rows wait for the next open"
            );
            return;
        }
        let mut lane = match rows.lane_of(session) {
            Ok(lane) => lane,
            Err(error) => {
                tracing::warn!(scope = SCOPE, %error, rows = held.len(), "new notes' rows wait for the next open");
                return;
            }
        };
        let (settled, left): (Vec<HeldRow>, Vec<HeldRow>) = held
            .into_iter()
            .partition(|row| unchanged(&lane, open, row));
        for row in &left {
            tracing::info!(
                scope = SCOPE,
                note_id = row.note_id,
                "a new note's row changed before its batch synced; the watcher records it"
            );
        }
        let settled: Vec<_> = settled
            .into_iter()
            .map(|row| {
                let mark = (row.at, StampMark::At(row.mark));
                (row.note_id, row.path, row.stat, mark)
            })
            .collect();
        if let Err(error) = lane.put_all_as_of(settled) {
            tracing::warn!(scope = SCOPE, %error, "new notes' rows wait for the next open");
        }
    }
}

/// The row is still the unhashed one the create wrote, at its path, and its file is the size
/// the create wrote.
fn unchanged(lane: &Lane<'_>, open: &OpenVault, held: &HeldRow) -> bool {
    let row = match lane.files().by_id(&held.note_id) {
        Ok(Some(row)) => row,
        _ => return false,
    };
    let size = std::fs::metadata(open.path.join(&held.path)).map(|meta| meta.len());
    row.path == held.path
        && row.content_hash.is_none()
        && row.file_hash.is_none()
        && size.is_ok_and(|size| size == held.stat.size)
}

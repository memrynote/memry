//! The Inbox pass (#4188): Electron's `reconcileInboxAttachments` (`inbox/attachment-sync.ts`)
//! over core's `VaultSync::sync_inbox_attachments`, which reads and lands capture files under the
//! vault folder. It runs at sync start, on a reconnect, after a pass that pushed (a capture
//! requests one) and after a pulled capture; a failed upload keeps its mark for the next run, with
//! no backoff, as in Electron. A capture that names its upload now, or whose file landed, is told
//! to the renderer (`attachment-sync.ts:153-154,215`).

use std::path::Path;
use std::sync::atomic::Ordering;

use memry_core::api::errors::{StorageError, SyncError};
use memry_core::domain::inbox::{self, attachments as files};
use rusqlite::Connection;

use super::runners::may_upload;
use super::{Inner, Live, lock};
use crate::sync::events::SyncEvent;

pub(super) async fn round(inner: &Inner, live: &Live) {
    let Some(sync) = &live.inbox else { return };
    // A vault folder that is not there reads every capture file as deleted: the pass would drop
    // their marks.
    if inner.paused.load(Ordering::SeqCst)
        || !inner.vault.is_reachable()
        || !may_upload(inner, live).await
    {
        return;
    }
    let root = inner.vault.root().to_owned();
    let before = {
        let root = root.clone();
        inner.db.call(move |conn| owed(conn, &root)).await
    };
    let reachable = *lock(&inner.reachable);
    // Asked again before each upload: sync may pause while the pass waits for the vault's pass
    // gate or runs, and a capture made after the pause then waits for the resume.
    let not_paused = || !inner.paused.load(Ordering::SeqCst);
    match sync
        .sync_inbox_attachments_while(reachable, &not_paused)
        .await
    {
        Ok(summary) if summary.failed > 0 => {
            tracing::warn!(
                ?summary,
                "inbox attachments: some failed; the next run retries them"
            );
        }
        Ok(_) => {}
        Err(SyncError::Locked) => return,
        Err(error) => tracing::warn!(%error, "inbox attachment pass failed; the next run retries"),
    }
    let owed = match before {
        Ok(owed) => owed,
        Err(error) => {
            tracing::warn!(%error, "inbox attachments: could not read what was owed");
            return;
        }
    };
    match inner.db.call(move |conn| owed.settled(conn, &root)).await {
        Ok((uploaded, downloaded)) if !uploaded.is_empty() || !downloaded.is_empty() => {
            (inner.on_event)(&SyncEvent::InboxAttachments {
                uploaded,
                downloaded,
            });
        }
        Ok(_) => {}
        Err(error) => tracing::warn!(%error, "inbox attachments: could not read what settled"),
    }
}

/// The captures owed a transfer before a pass.
struct Owed {
    /// Marked for upload, naming no upload yet.
    pending: Vec<String>,
    /// Unfiled, naming an upload whose file is not under the vault folder: id and path.
    missing: Vec<(String, String)>,
}

fn owed(conn: &Connection, root: &Path) -> Result<Owed, StorageError> {
    let mut pending = Vec::new();
    for id in files::pending_ids(conn)? {
        if inbox::get(conn, &id)?.is_some_and(|item| item.attachment_id.is_none()) {
            pending.push(id);
        }
    }
    let missing = files::unfiled_with_upload(conn)?
        .iter()
        .filter_map(|item| {
            let (_, path) = files::download_target(item)?;
            (!root.join(path).exists()).then(|| (item.id.clone(), path.to_owned()))
        })
        .collect();
    Ok(Owed { pending, missing })
}

impl Owed {
    /// The captures that now name their upload, and those whose file landed. A mark dropped
    /// without an upload (a missing file, a refusal) changed nothing the renderer shows.
    fn settled(
        self,
        conn: &Connection,
        root: &Path,
    ) -> Result<(Vec<String>, Vec<String>), StorageError> {
        let mut uploaded = Vec::new();
        for id in self.pending {
            if inbox::get(conn, &id)?.is_some_and(|item| item.attachment_id.is_some()) {
                uploaded.push(id);
            }
        }
        let downloaded = self
            .missing
            .into_iter()
            .filter(|(_, path)| root.join(path).exists())
            .map(|(id, _)| id)
            .collect();
        Ok((uploaded, downloaded))
    }
}

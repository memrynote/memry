//! A note the push gave up on as too large to sync, told as Electron's one-shot `note_too_large`
//! status that names it (`runtime.ts:230-250` `emitNoteTooLarge`, `push-coordinator.ts:812-838`
//! `reportItemTooLarge`). Core names the item ([`TooLargeToPush`]); this resolves its title and the
//! loop sends the status.

use memry_core::domain::attachment_uploads::note_title;
use memry_core::storage::Db;
use memry_core::sync::driver::{ApplyObserver, TooLargeToPush};
use tokio::sync::mpsc;

use super::Loop;
use crate::sync::status;
use crate::sync::supervisor::Command;

/// Tells the loop each note or journal core's push parked or retired as too large.
pub(super) struct TooLargeNotes {
    pub(super) db: Db,
    pub(super) commands: mpsc::WeakUnboundedSender<Command>,
}

impl ApplyObserver for TooLargeNotes {
    fn name(&self) -> &str {
        "too-large-notes"
    }

    fn too_large_to_push(&self, item: &TooLargeToPush) {
        let (item_type, item_id) = (&item.item_type, &item.item_id);
        // `reportItemTooLarge` tells notes and journals and only logs the rest. A journal has no
        // title, as its payload has none in Electron.
        let title = match item_type.as_str() {
            "note" => self.title(item_id),
            "journal" => None,
            _ => {
                tracing::warn!(%item_type, %item_id, "an item over the sync size cap");
                return;
            }
        };
        tracing::error!(%item_type, %item_id, "a note over the sync size cap will not sync");
        if let Some(commands) = self.commands.upgrade() {
            // A closed loop has no status left to tell.
            let _ = commands.send(Command::NoteTooLarge(title));
        }
    }
}

impl TooLargeNotes {
    /// The note's title as `notes` holds it (Electron reads `note_cache.title`); `None` when it
    /// has none or the read fails, which leaves the status unnamed, as Electron does.
    fn title(&self, note_id: &str) -> Option<String> {
        match self.db.read_blocking(|conn| note_title(conn, note_id)) {
            Ok(title) => Some(title),
            Err(error) => {
                tracing::debug!(%error, note_id, "no title for a too-large note");
                None
            }
        }
    }
}

impl Loop {
    /// Sends the status at once, outside the throttle, and keeps it out of the loop's own status:
    /// `sync_get_status` never reports it, and the next change emits the loop's status again.
    pub(super) fn note_too_large(&self, title: Option<String>) {
        let status = status::note_too_large(&self.status_tx.borrow(), title);
        (self.on_status)(&status);
    }
}

//! The tier of a process that is not the app: the command line's writer (#3552, Q3 design PR
//! 2, `session::open_headless_writer`). It has no watcher, no consumer and no write-back. Its
//! rows are the app's, under the same cross-process lane (`rows::cross`), and its notes'
//! text goes to their files alone ([`BodySink::File`]).

use std::sync::Arc;
use std::time::Duration;

use memry_core::api::auth::LocalDevice;
use memry_core::api::notes_write::NotesWriter;

use super::VaultTier;
use crate::notes::error::NotesError;
use crate::session::OpenVault;
use crate::vault::app_move::finish_interrupted;
use crate::vault::consumer::identity::{IdentityCtx, NoteIdentity};
use crate::vault::consumer::rows::{Lane, RowSession, Settle};
use crate::vault::device::{Device, PublicKeyOnly};

/// Where a note's new text goes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum BodySink {
    /// The app: the text is fed into the note's document, and the row records the hash of a
    /// file the document holds.
    App,
    /// A process beside the app (the command line): the text goes to the file only, as an
    /// outside edit. No document is fed and no row takes the file's hash, so the app's consumer,
    /// or the next open's walk, feeds the file and keeps the body it replaces as a version. A
    /// hash recorded here would tell the app's write-back the file holds nothing its document
    /// lacks, and the write-back would write the open editor's document over the file. No Yjs
    /// update is written, so no client id of the app's document is ever reused.
    File,
}

impl VaultTier {
    /// A tier whose notes' text goes to their files alone ([`BodySink::File`]), written under
    /// `device`, the public half of the app's device key. Its store holds no key.
    pub(crate) fn headless(device: LocalDevice) -> Arc<Self> {
        Self::built(
            Arc::new(PublicKeyOnly),
            Device::Public(device),
            BodySink::File,
        )
    }

    /// The device the tier's writes tick clocks under.
    pub fn device(&self) -> &Device {
        &self.device
    }

    pub(crate) fn body_sink(&self) -> BodySink {
        self.sink
    }

    /// Opens the rows of `vault` for a headless writer, settled as the app's open settles them:
    /// every lane holds `rows.lock`, waiting up to `wait` for it (else `Busy`), or is
    /// `Unlockable`; another process's writes are caught up with as the app catches up with
    /// this one's; and the app moves a crash left cut short are finished under the lane.
    pub(crate) fn open_headless(
        &self,
        vault: &OpenVault,
        wait: Duration,
    ) -> Result<RowSession, NotesError> {
        self.rows.set_wait(wait);
        self.rows.require_lock();
        let session = self.rows.open(&vault.path, vault.vault.clone())?;
        let opened = (|| {
            let writer = self.device.notes_writer(&vault.vault)?;
            let identity = self.identity();
            let settle = foreign_settle(vault, writer.clone(), identity.clone());
            self.rows.on_foreign_write(session, settle);
            let mut lane = self.rows.lane_of(session)?;
            let ctx = IdentityCtx {
                root: &vault.path,
                vault: &vault.vault,
                search: &vault.search,
            };
            finish_interrupted(&ctx, &writer, &mut lane, &*identity);
            Ok(session)
        })();
        if opened.is_err() {
            self.rows.close_session(session);
        }
        opened
    }

    /// Closes the row session opened by [`Self::open_headless`], releasing the `Arc<Vault>` and
    /// `Arc<Search>` held by `RowOwner`'s foreign-write settle closure so `Db` handles close
    /// cleanly even if a short-lived `vault-late-writes` thread still holds `Arc<RowOwner>`.
    pub(crate) fn close_headless(&self, session: RowSession) {
        self.rows.close_session(session);
    }
}

/// What a lane of `vault`'s rows runs when another process wrote them since this one's last
/// turn: the finish of an app move that process left cut short, as an open finishes it.
pub(super) fn foreign_settle(
    vault: &OpenVault,
    writer: Arc<NotesWriter>,
    identity: Arc<dyn NoteIdentity>,
) -> Settle {
    let (root, view, search) = (
        vault.path.clone(),
        vault.vault.clone(),
        vault.search.clone(),
    );
    Arc::new(move |lane: &mut Lane<'_>| {
        let ctx = IdentityCtx {
            root: &root,
            vault: &view,
            search: &search,
        };
        finish_interrupted(&ctx, &writer, lane, &*identity);
    })
}

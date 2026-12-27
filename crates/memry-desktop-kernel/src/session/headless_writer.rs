//! The command line's writer (#3552, Q3 design PR 2): the note and folder operations of
//! `memrynote-cli` with the app closed, or running beside it.
//!
//! It is the app's own [`NotesService`] over a tier with no watcher, no consumer and no
//! write-back ([`VaultTier::headless`]), opened behind [`open_headless`]'s guards:
//! - **One row writer at a time.** Every lane holds the vault's `rows.lock`, as the app's
//!   does (`vault::consumer::rows::cross`), waiting up to [`ROWS_WAIT`] for the app's step. A
//!   volume without file locks refuses every row write (`NotesError::Unlockable`): the app
//!   beside this process could not see an unlocked one, and two rows could name one file.
//! - **Text goes to files only** (`BodySink::File`): no note document is fed and no row takes a
//!   file's hash, so the running app's consumer, or the next open's walk, takes each file for
//!   an outside edit, feeds it and keeps the body it replaces. A row with no hash (a note this
//!   process created) is filled from its file only while its document is empty, so an edit
//!   under it goes to the file while the document is empty and is refused once it has a body
//!   or is owed one (`Kept::AppWriting`).
//! - **No key.** The writes tick clocks under the device `device-id.pub` names
//!   ([`Device::Public`]); the store holds nothing, so no path can sign, and no document editor
//!   can be built.
//! - **The open settles what a crash left**: the app moves a cut-short step left are finished
//!   under the lane, as the app's open finishes them.
//!
//! The vault is [`open_headless_domain`]'s, whose search index keeps its file: the app may hold
//! it open.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use memry_core::api::auth::LocalDevice;

#[cfg(doc)]
use super::open_headless;
use super::{HeadlessDomainOpen, HeadlessOpen, OpenVault, SessionError, open_headless_domain};
use crate::notes::error::NotesError;
use crate::notes::identity::NotesIdentity;
use crate::notes::service::{NotesService, Trash};
use crate::vault::consumer::VaultTier;
use crate::vault::consumer::rows::RowSession;
#[cfg(doc)]
use crate::vault::device::Device;
use crate::vault::trash::move_to_trash;

/// How long a row write waits for the app's step before it is `NotesError::Busy`.
pub const ROWS_WAIT: Duration = Duration::from_secs(30);

/// An open vault and its note operations, for the command line. `local_device` is the device
/// the writes tick clocks under, for the domain owners a write beside the notes calls (a task
/// store's `task_store_for`).
pub struct HeadlessWriter {
    pub open: OpenVault,
    pub notes: Arc<NotesService>,
    pub local_device: LocalDevice,
    tier: Arc<VaultTier>,
    row_session: RowSession,
}

impl Drop for HeadlessWriter {
    fn drop(&mut self) {
        self.tier.close_headless(self.row_session);
    }
}

/// What [`open_headless_writer`] found.
pub enum HeadlessWriterOpen {
    Opened(HeadlessWriter),
    /// [`open_headless`]'s answer when it opened nothing; nothing was created or changed.
    Refused(HeadlessOpen),
}

#[derive(Debug, thiserror::Error)]
pub enum HeadlessWriterError {
    #[error(transparent)]
    Session(#[from] SessionError),
    #[error(transparent)]
    Notes(#[from] NotesError),
}

/// Opens the vault at `path` for the command line's writes, under `device`: the public half of
/// the app's device key (`device-id.pub`), so every clock ticks under the app's device entry.
/// The process holds no key ([`Device::Public`]).
pub fn open_headless_writer(
    path: &Path,
    device: LocalDevice,
) -> Result<HeadlessWriterOpen, HeadlessWriterError> {
    open_headless_writer_with_trash(path, device, move_to_trash)
}

/// [`open_headless_writer`] with another trash, for a test that cannot use the OS trash.
#[doc(hidden)]
pub fn open_headless_writer_with_trash(
    path: &Path,
    device: LocalDevice,
    trash: Trash,
) -> Result<HeadlessWriterOpen, HeadlessWriterError> {
    let open = match open_headless_domain(path, device.clone())? {
        HeadlessDomainOpen::Opened(domain) => domain.open,
        HeadlessDomainOpen::Refused(refused) => return Ok(HeadlessWriterOpen::Refused(refused)),
    };
    let tier = VaultTier::headless(device.clone());
    tier.set_identity(NotesIdentity::public(device.clone()));
    let row_session = tier.open_headless(&open, ROWS_WAIT)?;
    let notes = NotesService::with_trash(tier.clone(), tier.store(), trash);
    Ok(HeadlessWriterOpen::Opened(HeadlessWriter {
        open,
        notes,
        local_device: device,
        tier,
        row_session,
    }))
}

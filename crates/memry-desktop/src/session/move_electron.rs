//! "Move this vault now" (Kaan, 20 Nov, #5140): the folder an open refused as
//! [`SessionError::NotMoved`] is imported from the previous app, then opened, in one turn of the
//! lifecycle queue.

use std::path::Path;

use super::{OpenSource, Session, SessionError, VaultOpened, lock};

impl Session {
    /// Runs `mover` on `path`, then opens it, in the lifecycle queue, so no open of the folder
    /// races its import. Offered only for the folder the last open refused as
    /// [`SessionError::NotMoved`] and while no vault is open: otherwise refused with nothing run.
    /// A failed move leaves the folder closed and its error in the status, as
    /// [`SessionError::NotMigrated`].
    pub fn move_electron(
        &self,
        path: &Path,
        mover: impl FnOnce(&Path) -> Result<(), String>,
    ) -> Result<VaultOpened, SessionError> {
        let _queue = lock(&self.inner.lifecycle);
        {
            let state = lock(&self.inner.state);
            if state.open.is_some() {
                return Err(SessionError::AlreadyOpen);
            }
            if state.not_moved.as_deref() != Some(&*path.to_string_lossy()) {
                return Err(SessionError::Invalid(
                    "Only a vault whose data was not moved can be moved".into(),
                ));
            }
        }
        let outcome = mover(path)
            .map_err(SessionError::NotMigrated)
            .and_then(|()| self.open_locked(path, OpenSource::Select));
        self.report_failure(&outcome);
        outcome
    }
}

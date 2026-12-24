//! The open vault's re-import from its folder (#6138): closed, re-imported and opened again in
//! one turn of the lifecycle queue.

use std::path::Path;

use super::{OpenSource, Session, SessionError, VaultOpened, lock};

impl Session {
    /// Closes the open vault at `path`, runs `reimport` on its folder, then opens it again, all
    /// in the lifecycle queue, so nothing opens the folder while its core is replaced. The vault
    /// opens again whether or not `reimport` succeeded; its error comes first, then the open's.
    /// Refused, with nothing closed, when `path` is not the open vault.
    pub fn reimport(
        &self,
        path: &Path,
        reimport: impl FnOnce(&Path) -> Result<(), String>,
    ) -> Result<VaultOpened, SessionError> {
        let _queue = lock(&self.inner.lifecycle);
        if self.current().is_none_or(|open| open.path != path) {
            return Err(SessionError::Invalid(
                "Only the open vault can be re-imported".into(),
            ));
        }
        self.close_locked(false);
        // A thread that outlived the close may still write the core about to move aside.
        if let Err(held) = self.ensure_not_held(path) {
            self.report_failure::<()>(&Err(SessionError::Held(path.display().to_string())));
            return Err(held);
        }
        let ran = reimport(path);
        let opened = self.open_locked(path, OpenSource::Select);
        self.report_failure(&opened);
        ran.map_err(SessionError::NotMigrated)?;
        opened
    }
}

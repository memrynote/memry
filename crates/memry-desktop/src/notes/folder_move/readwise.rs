//! The Readwise root folder a folder move carries along (`notes::folder_move`). The synced
//! `readwise.rootFolder` names the folder the runs write into, so a move of that folder, or of a
//! folder above it, rewrites the setting to the new path, as Electron's
//! `followFolderRenameInReadwise` does (`readwise/settings.ts:188-198`, called by
//! `renameFolderCommand`, `notes/domain.ts:143`). The notes moved with the folder; without this
//! the next run would make the old folder again and write a second note per book.

use std::error::Error;

use serde_json::Value;

use crate::notes::error::SCOPE;
use crate::notes::service::NotesService;
use crate::readwise::options::{ReadwiseOptions, followed_root};
use crate::session::OpenVault;

impl NotesService {
    /// Writes the `readwise.rootFolder` leaf under `to` when the root is `from` or below it,
    /// one leaf so another device's change to another option merges (§13.4). The folder has
    /// moved by then, so a write that fails is logged and the move stands.
    pub(super) fn follow_readwise(&self, open: &OpenVault, from: &str, to: &str) {
        let follow = || -> Result<(), Box<dyn Error>> {
            let group = open.vault.readwise().settings_group()?;
            let root = ReadwiseOptions::from_group(&group).root_folder;
            let Some(next) = followed_root(&root, from, to) else {
                return Ok(());
            };
            let settings = self.tier.device().settings(&open.vault)?;
            settings.set(
                "readwise.rootFolder".into(),
                Value::String(next).to_string(),
            )?;
            Ok(())
        };
        if let Err(error) = follow() {
            tracing::error!(
                scope = SCOPE,
                "the Readwise root folder did not follow a folder move: {error}"
            );
        }
    }
}

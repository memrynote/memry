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
use crate::session::OpenVault;

/// `READWISE_OPTIONS_DEFAULTS.rootFolder`.
pub const DEFAULT_ROOT: &str = "Readwise";

/// The root folder the stored `readwise` group names, [`DEFAULT_ROOT`] when it names none or a
/// blank one. `ReadwiseOptions::from_group` reads it here too.
pub fn root_folder(group: &Value) -> String {
    group
        .get("rootFolder")
        .and_then(Value::as_str)
        .filter(|root| !root.trim().is_empty())
        .unwrap_or(DEFAULT_ROOT)
        .to_owned()
}

/// `followFolderRenameInReadwise`: the root once the folder `from` moved to `to`, when `root` is
/// `from` or below it. `Readwise2` is not below `Readwise`.
pub fn followed_root(root: &str, from: &str, to: &str) -> Option<String> {
    let rest = root.strip_prefix(from)?;
    (rest.is_empty() || rest.starts_with('/')).then(|| format!("{to}{rest}"))
}

impl NotesService {
    /// Writes the `readwise.rootFolder` leaf under `to` when the root is `from` or below it,
    /// one leaf so another device's change to another option merges (§13.4). The folder has
    /// moved by then, so a write that fails is logged and the move stands.
    pub(super) fn follow_readwise(&self, open: &OpenVault, from: &str, to: &str) {
        let follow = || -> Result<(), Box<dyn Error>> {
            let group = open.vault.readwise().settings_group()?;
            let root = root_folder(&group);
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

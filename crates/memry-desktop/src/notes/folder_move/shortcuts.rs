//! The folder shortcuts a folder move carries along (`notes::folder_move`). A shortcut names its
//! folder by path, so a move of that folder, or of a folder above it, rewrites the shortcut to
//! the new path, as Electron's `followFolderRenameInShortcuts` does
//! (`ipc/settings-handlers.ts:1444-1456`, called by `renameFolderCommand`, `notes/domain.ts:142`).

use std::error::Error;

use memry_core::domain::app_settings::SettingsChange;
use serde_json::{Map, Value};

use crate::notes::error::SCOPE;
use crate::notes::service::NotesService;
use crate::session::OpenVault;

const GROUP: &str = "keyboard";
const FIELD: &str = "folderNoteShortcuts";

impl NotesService {
    /// Writes the shortcuts of `from` and of each folder below it under `to`, through the core
    /// keyboard settings write, and returns that write for the shell to announce. `None` when no
    /// shortcut named them. The folder has moved by then, so a write that fails is logged and
    /// the move stands.
    pub(super) fn follow_shortcuts(
        &self,
        open: &OpenVault,
        from: &str,
        to: &str,
    ) -> Option<SettingsChange> {
        let followed = || -> Result<Option<SettingsChange>, Box<dyn Error>> {
            let settings = self.tier.device().app_settings(&open.vault)?;
            let read = settings.get_group(GROUP)?;
            let Some(Value::Array(entries)) = read.value.get(FIELD) else {
                return Ok(None);
            };
            let next: Vec<Value> = entries
                .iter()
                .map(|entry| followed(entry, from, to).unwrap_or_else(|| entry.clone()))
                .collect();
            if &next == entries {
                return Ok(None);
            }
            let patch = Map::from_iter([(FIELD.to_owned(), Value::Array(next))]);
            Ok(Some(settings.set_group(GROUP, patch)?))
        };
        followed().unwrap_or_else(|error| {
            tracing::error!(
                scope = SCOPE,
                "the folder shortcuts did not follow a folder move: {error}"
            );
            None
        })
    }
}

/// `entry` naming `to` for `from`, when it names `from` or a folder below it.
fn followed(entry: &Value, from: &str, to: &str) -> Option<Value> {
    let rest = entry.get("folder")?.as_str()?.strip_prefix(from)?;
    if !(rest.is_empty() || rest.starts_with('/')) {
        return None;
    }
    let mut entry = entry.clone();
    entry
        .as_object_mut()?
        .insert("folder".to_owned(), Value::String(format!("{to}{rest}")));
    Some(entry)
}

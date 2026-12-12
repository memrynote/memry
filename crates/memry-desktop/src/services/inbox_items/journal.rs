//! The filing journal: `.memry/inbox-filing/<capture id>.json`, which holds what a filing
//! made for a capture before it was marked filed, so a retry takes it rather than making it twice.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::crud::is_minted;
use super::embed::Embedded;
use crate::notes::error::NotesError;
use crate::vault::fs_atomic::atomic_write;

/// Compat contract: `.memry/inbox-filing/<capture id>.json` is a vault file other builds meet.
/// It holds `{"noteId", "folder", "tags"}`, and since the link filing `"capture"` and, for a
/// link filing, `"entry"`, `"linked"` and later `"pending"` ([`Journaled`]); an embed filing
/// writes `"noteId"` (the note that owns the image), `"embedded"`, `"linked"` and `"pending"`,
/// with no `folder`, so no filing takes it for a note it made; a file capture's link filing adds
/// `"file"` to a link filing's fields, with `"noteId"` the first target and no `tags`; a file
/// capture's folder filing writes `"folder"` and `"file"` with an empty `"noteId"` before it
/// moves the file there, and rewrites the journal without both once a failed filing's file is
/// back or not proven its own (`link_file::recover_filing`); a filing
/// into notes staged by title adds `"staged"` ([`Staged`]) to any of them, or writes it alone
/// with an empty `"noteId"`. Fields are only ever added. A reader tolerates unknown fields, a
/// journal without `folder`, `tags` or `capture` matches no target, so a retry makes a fresh
/// note, and a link journal without `pending` takes a target holding `entry` as linked. It is
/// device-local: never synced or exported, and skipped by Electron's watcher and the Tauri vault
/// walk, which leave dot folders alone. The filing that wrote it deletes it once the capture is
/// marked filed; archiving or deleting the capture, or a filing that finds it filed, deletes a
/// journal a crash left behind.
const JOURNAL_DIR: [&str; 2] = [".memry", "inbox-filing"];

/// `.memry/inbox-filing/<id>.json`, only through real folders inside the vault: a link there
/// may lead out of it, which the vault config and activity refuse too. `Ok(None)` for an id
/// outside the minted alphabet, or a missing folder when `create` is false.
fn journal_path(vault: &Path, id: &str, create: bool) -> std::io::Result<Option<PathBuf>> {
    if !is_minted(id) {
        return Ok(None);
    }
    Ok(journal_dir(vault, create)?.map(|dir| dir.join(format!("{id}.json"))))
}

/// `.memry/inbox-filing`, as [`journal_path`] reaches it.
pub(super) fn journal_dir(vault: &Path, create: bool) -> std::io::Result<Option<PathBuf>> {
    let mut dir = vault.to_path_buf();
    for part in JOURNAL_DIR {
        dir.push(part);
        match std::fs::symlink_metadata(&dir) {
            Ok(meta) if meta.is_dir() => {}
            Ok(_) => {
                return Err(std::io::Error::other(format!(
                    "the vault's {part} is not a folder"
                )));
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound && create => {
                std::fs::create_dir(&dir)?;
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error),
        }
    }
    Ok(Some(dir))
}

/// What a filing made for a capture before it was marked filed, and the target it was for.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Journaled {
    pub(super) note_id: String,
    #[serde(default)]
    pub(super) folder: Option<String>,
    #[serde(default)]
    pub(super) tags: Option<Vec<String>>,
    /// The capture the note was made from (`capture_print`): a capture edited since makes a
    /// fresh note.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) capture: Option<String>,
    /// A link filing's line in each target note (`generateInboxCaptureEntry`), kept so a retry
    /// adds the same line and finds it where it landed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) entry: Option<String>,
    /// The target notes that hold `entry`, in the order they took it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) linked: Vec<String>,
    /// The last target an edit adding `entry` began on, with the copies of `entry` it held
    /// then. Written with `entry` before the first edit and replaced before each next one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) pending: Option<Pending>,
    /// An embed filing's saved image ([`Embedded`]); `note_id` is the note that owns it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) embedded: Option<Embedded>,
    /// A file capture's copy, vault-relative: of a link filing, whose `note_id` is the first
    /// target, or of a folder filing, with an empty `note_id`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) file: Option<String>,
    /// The notes staged by title that a filing of this capture made, which a retry takes again.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) staged: Vec<Staged>,
}

/// A note staged by title in the picker (`{ kind: 'new' }`) that a filing made in `folder`
/// (`""`: the default folder).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Staged {
    pub(super) title: String,
    pub(super) folder: String,
    pub(super) note_id: String,
}

/// A target note a link filing's edit began on: a retry finds the line added only when the
/// note holds more than `copies` copies of it, since an equal capture's line may be there.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Pending {
    pub(super) note_id: String,
    pub(super) copies: usize,
}

/// A new journal for a filing of capture `id`, with the notes its earlier filings staged.
pub(super) fn fresh_journal(vault: &Path, id: &str) -> Journaled {
    Journaled {
        staged: read_journal(vault, id)
            .map(|journaled| journaled.staged)
            .unwrap_or_default(),
        ..Journaled::default()
    }
}

pub(super) fn read_journal(vault: &Path, id: &str) -> Option<Journaled> {
    let path = match journal_path(vault, id, false) {
        Ok(path) => path?,
        Err(error) => {
            tracing::warn!(scope = "Inbox", %error, "a filing journal is unreachable");
            return None;
        }
    };
    let bytes = match std::fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return None,
        Err(error) => {
            tracing::warn!(scope = "Inbox", %error, "a filing journal is unreadable");
            return None;
        }
    };
    match serde_json::from_slice::<Journaled>(&bytes) {
        Ok(journaled) => Some(journaled),
        Err(error) => {
            tracing::warn!(scope = "Inbox", %error, "a filing journal does not parse");
            None
        }
    }
}

pub(super) fn write_journal(
    vault: &Path,
    id: &str,
    journaled: &Journaled,
) -> Result<(), NotesError> {
    let Some(path) = journal_path(vault, id, true)? else {
        return Ok(());
    };
    let bytes = serde_json::to_vec(journaled).map_err(std::io::Error::other)?;
    atomic_write(&path, &bytes).map_err(|error| NotesError::Io(std::io::Error::other(error)))
}

/// Deletes the capture's journal, once it is filed, archived or deleted.
pub(super) fn drop_journal(vault: &Path, id: &str) {
    let path = match journal_path(vault, id, false) {
        Ok(Some(path)) => path,
        Ok(None) => return,
        Err(error) => {
            tracing::warn!(scope = "Inbox", %error, "a filing journal is unreachable");
            return;
        }
    };
    match std::fs::remove_file(path) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => {
            tracing::warn!(scope = "Inbox", %error, "a filed capture's journal stays on disk");
        }
    }
}

/// Whether a filing journal for capture `id` is on disk: a filing is under way, or a crash left
/// it for the next open's sweep. A journal folder that cannot be reached answers `true`, since
/// the journal may be there.
pub(super) fn has_journal(vault: &Path, id: &str) -> bool {
    match journal_path(vault, id, false) {
        Ok(Some(path)) => path.try_exists().unwrap_or(true),
        Ok(None) => false,
        Err(_) => true,
    }
}

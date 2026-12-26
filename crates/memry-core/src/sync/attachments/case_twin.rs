//! Case-twin and owed-download holds for a file note's own attachment (#7756).
//!
//! When two live notes share one file on a case- or normalization-insensitive
//! volume, or when a file note still owes a download of its own named
//! attachment (including an Electron split survivor whose twin was dropped
//! before import), the bytes at that path must not be uploaded onto the note
//! until the collision or download debt clears.

use std::io;

use rusqlite::{Connection, params};
use unicode_normalization::UnicodeNormalization;

use super::queue::VaultFiles;
use crate::api::errors::StorageError;

/// Comparison key of a vault-relative path, matching `path_key::folded_key`
/// and Electron's `foldNotePath`: NFC, then uppercase, then lowercase.
pub fn folded_key(path: &str) -> String {
    path.nfc().collect::<String>().to_uppercase().to_lowercase()
}

/// Whether `owner_id` is a live file note naming an attachment that still has
/// an active retryable download debt row in `attachment_download_failures`.
pub fn has_active_own_download_debt(
    conn: &Connection,
    owner_id: &str,
) -> Result<bool, StorageError> {
    conn.query_row(
        "SELECT EXISTS(
           SELECT 1
           FROM notes n
           JOIN attachment_download_failures f
             ON f.id = (n.id || '::' || n.attachment_id)
           WHERE n.id = ?1
             AND n.deleted_at IS NULL
             AND n.file_type != 'markdown'
             AND COALESCE(n.attachment_id, '') != ''
             AND f.next_attempt_at IS NOT NULL
         )",
        params![owner_id],
        |row| row.get(0),
    )
    .map_err(failed)
}

/// Whether `path` (the own file of `owner_id`) shares an on-disk file with
/// another live note whose `note_files.path` has the same [`folded_key`].
///
/// Fails closed (`Ok(true)`) on non-`NotFound` I/O errors when probing candidate
/// twin paths so a transient or permission error never uploads foreign bytes.
pub fn shares_disk_file_with_twin(
    conn: &Connection,
    vault: &dyn VaultFiles,
    owner_id: &str,
    path: &str,
) -> Result<bool, StorageError> {
    let key = folded_key(path);
    let mut stmt = conn
        .prepare_cached(
            "SELECT f.path
             FROM note_files f
             JOIN notes n ON n.id = f.note_id
             WHERE f.note_id != ?1 AND n.deleted_at IS NULL",
        )
        .map_err(failed)?;
    let siblings: Vec<String> = stmt
        .query_map(params![owner_id], |row| row.get::<_, String>(0))
        .map_err(failed)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(failed)?
        .into_iter()
        .filter(|other| folded_key(other) == key)
        .collect();
    if siblings.is_empty() {
        return Ok(false);
    }

    let own_file = match vault.open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(_) => return Ok(true),
    };

    #[cfg(unix)]
    let own_id = {
        use std::os::unix::fs::MetadataExt;
        match own_file.metadata() {
            Ok(meta) => (meta.dev(), meta.ino()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
            Err(_) => return Ok(true),
        }
    };
    #[cfg(not(unix))]
    let _ = own_file;

    for sibling in &siblings {
        let other = match vault.open(sibling) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(_) => return Ok(true),
        };
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            match other.metadata() {
                Ok(meta) if (meta.dev(), meta.ino()) == own_id => return Ok(true),
                Ok(_) => {}
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(_) => return Ok(true),
            }
        }
        #[cfg(not(unix))]
        {
            let _ = other;
            return Ok(true);
        }
    }
    Ok(false)
}

/// Whether `owner_id`'s own file at `path` must be held off upload and metadata
/// recording because it owes its own download or shares a disk file with a live
/// case twin.
pub fn own_file_held(
    conn: &Connection,
    vault: &dyn VaultFiles,
    owner_id: &str,
    path: &str,
) -> Result<bool, StorageError> {
    Ok(has_active_own_download_debt(conn, owner_id)?
        || shares_disk_file_with_twin(conn, vault, owner_id, path)?)
}

fn failed(error: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
    }
}

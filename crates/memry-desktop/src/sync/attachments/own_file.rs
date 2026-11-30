//! A file note's own file: whether a peer's attachment may land on it, decided when the download
//! is asked for ([`own_file_lands`]) and checked again right before its bytes land
//! ([`landing_check`]), so a change made here while it downloads is never overwritten (#5592,
//! REVIEW-6137). Electron decides at the landing too: `beforeFileLands`
//! (`ipc/sync-attachment-handlers.ts:266-276`) -> `landCaseTwinDownload`
//! (`vault/case-twin-landing.ts:62-88`) -> `assertOwnAttachmentLands`
//! (`sync/note-attachment-metadata.ts:231-240`), called right before the rename
//! (`sync/attachments.ts:1020-1030`).

use std::fs::{self, File, Metadata};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::SystemTime;

use memry_core::api::errors::StorageError;
use memry_core::storage::Db;
use memry_core::sync::attachments::download::LandingCheck;
use memry_core::sync::attachments::store::{files, upload_queue};
use rusqlite::{Connection, OptionalExtension, params};
use sha2::{Digest, Sha256};

use super::runners::failed;

/// What the decision saw at the file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Seen {
    Absent,
    File {
        len: u64,
        modified: Option<SystemTime>,
    },
}

impl Seen {
    fn of(metadata: &Metadata) -> Self {
        Self::File {
            len: metadata.len(),
            modified: metadata.modified().ok(),
        }
    }
}

/// The file's bytes: `None` when there is no file, else its length and sha256.
type Content = Option<(u64, [u8; 32])>;

/// Whether `attachment_id` may land on `file`, the own file of note `owner_id` at the
/// vault-relative `rel` (Electron's `planPeerBinaryReplace`, `peer-binary-replace.ts:34-63`), and
/// what the decision saw there when it may. A missing file lands. A file this device recorded
/// under `attachment_id` holds it already: an unchanged record and the echo of this device's own
/// upload ask for nothing. Any other file is a peer's replacement, landed only over bytes a server
/// has: recorded under another id, waiting on no upload, and not changed on disk since that
/// record. Otherwise it holds a change on no server and is kept; Electron keeps it as a conflict
/// copy and lands the new bytes beside it, which needs the last-synced hash (#3535 SYNC-COORD
/// item 2).
pub(super) fn own_file_lands(
    conn: &Connection,
    owner_id: &str,
    attachment_id: &str,
    rel: &str,
    file: &Path,
) -> Result<Option<Seen>, StorageError> {
    let metadata = match fs::metadata(file) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Some(Seen::Absent)),
        Err(error) => {
            tracing::warn!(owner_id, %error, "a file note's file could not be read; not downloading over it");
            return Ok(None);
        }
    };
    if files::path_of(conn, owner_id, attachment_id)?.as_deref() == Some(rel) {
        return Ok(None);
    }
    let recorded_at: Option<i64> = conn
        .query_row(
            "SELECT recorded_at FROM attachment_files
             WHERE note_id = ?1 AND path = ?2 AND attachment_id IS NOT NULL",
            params![owner_id, rel],
            |row| row.get(0),
        )
        .optional()
        .map_err(failed)?;
    let modified = metadata
        .modified()
        .ok()
        .and_then(|at| at.duration_since(std::time::UNIX_EPOCH).ok())
        .and_then(|since| i64::try_from(since.as_millis()).ok());
    let unchanged = recorded_at.is_some_and(|at| modified.is_some_and(|modified| modified <= at));
    if !unchanged || pending(conn, owner_id, rel, file)? {
        tracing::warn!(
            owner_id,
            attachment_id,
            "a file note's file is not recorded as synced bytes; kept, the attachment its record names is not downloaded over it"
        );
        return Ok(None);
    }
    Ok(Some(Seen::of(&metadata)))
}

/// The check `attachment_id`'s download runs right before it lands on `file`: the file holds the
/// bytes the decision saw (`seen`, hashed here, off the database), no upload of it is pending,
/// and note `owner_id` still names `attachment_id`, so an older replacement never lands over a
/// newer one (Electron's `SupersededDownloadError`). `None`, and nothing is downloaded, when the
/// file changed while it was hashed.
pub(super) async fn landing_check(
    db: Db,
    owner_id: String,
    attachment_id: String,
    rel: String,
    file: PathBuf,
    seen: Seen,
) -> Option<LandingCheck> {
    let read = file.clone();
    let read = tokio::task::spawn_blocking(move || content_if(&read, seen))
        .await
        .unwrap_or_else(|error| Err(io::Error::other(error)));
    let expected = match read {
        Ok(Some(content)) => content,
        Ok(None) => {
            tracing::warn!(%owner_id, %attachment_id, "a file note's file changed while it was read; kept, not downloading over it");
            return None;
        }
        Err(error) => {
            tracing::warn!(%owner_id, %error, "a file note's file could not be read; not downloading over it");
            return None;
        }
    };
    let shared = Arc::new((db, owner_id, attachment_id, rel, file, expected));
    Some(LandingCheck(Arc::new(move || {
        let shared = Arc::clone(&shared);
        Box::pin(async move {
            let (db, owner_id, attachment_id, rel, file, expected) = &*shared;
            let read = file.clone();
            let now = tokio::task::spawn_blocking(move || content(&read)).await;
            if !matches!(&now, Ok(Ok(now)) if now == expected) {
                tracing::warn!(%owner_id, %attachment_id, "a file note's file changed while its replacement downloaded; kept, the replacement did not land");
                return false;
            }
            let (owner, id, rel, file) = (
                owner_id.clone(),
                attachment_id.clone(),
                rel.clone(),
                file.clone(),
            );
            let wanted = db
                .call(move |conn| {
                    let names: Option<Option<String>> = conn
                        .query_row(
                            "SELECT attachment_id FROM notes WHERE id = ?1 AND deleted_at IS NULL",
                            params![owner],
                            |row| row.get(0),
                        )
                        .optional()
                        .map_err(failed)?;
                    Ok(names.flatten().as_deref() == Some(id.as_str())
                        && !pending(conn, &owner, &rel, &file)?)
                })
                .await;
            match wanted {
                Ok(true) => true,
                Ok(false) => {
                    tracing::warn!(%owner_id, %attachment_id, "a file note names a newer attachment or has an upload pending; the replacement did not land");
                    false
                }
                Err(error) => {
                    tracing::warn!(%owner_id, %attachment_id, %error, "a replacement's landing could not be checked; it did not land");
                    false
                }
            }
        })
    })))
}

/// An upload of the file waits; rows store the path vault-relative or, from older builds,
/// absolute.
fn pending(
    conn: &Connection,
    owner_id: &str,
    rel: &str,
    file: &Path,
) -> Result<bool, StorageError> {
    Ok(upload_queue::has_pending(conn, owner_id, rel)?
        || upload_queue::has_pending(conn, owner_id, &file.to_string_lossy())?)
}

/// The file's content when it is still what the decision saw, read between two looks that both
/// match `seen`; `None` when it changed.
fn content_if(file: &Path, seen: Seen) -> io::Result<Option<Content>> {
    let look = || match fs::metadata(file) {
        Ok(metadata) => Ok(Seen::of(&metadata)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Seen::Absent),
        Err(error) => Err(error),
    };
    if look()? != seen {
        return Ok(None);
    }
    let read = content(file)?;
    Ok((look()? == seen).then_some(read))
}

fn content(file: &Path) -> io::Result<Content> {
    let mut reader = match File::open(file) {
        Ok(reader) => reader,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let (mut hasher, mut len) = (Sha256::new(), 0u64);
    let mut buffer = vec![0; 1 << 20];
    loop {
        match reader.read(&mut buffer)? {
            0 => return Ok(Some((len, hasher.finalize().into()))),
            read => {
                hasher.update(&buffer[..read]);
                len += read as u64;
            }
        }
    }
}

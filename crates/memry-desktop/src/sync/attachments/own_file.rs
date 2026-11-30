//! A file note's own file: whether a peer's attachment may land on it, decided when the download
//! is asked for ([`decide`]) and decided again right before its bytes land ([`landing`]), so a
//! change made here while it downloads is never overwritten (#5592, REVIEW-6137). Electron decides
//! at the landing too: `beforeFileLands` (`ipc/sync-attachment-handlers.ts:266-276`) ->
//! `landCaseTwinDownload` (`vault/case-twin-landing.ts:62-88`) -> `assertOwnAttachmentLands`
//! (`sync/note-attachment-metadata.ts:231-240`), called right before the rename
//! (`sync/attachments.ts:1020-1030`).

use std::fs::{self, File, Metadata};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::Weak;
use std::time::SystemTime;

use memry_core::api::errors::StorageError;
use memry_core::sync::attachments::download::{DownloadTarget, LandingDecision};
use memry_core::sync::attachments::queue::{self, DownloadRequest, SeenFile};
use memry_core::sync::attachments::records;
use memry_core::sync::attachments::store::{files, upload_queue};
use rusqlite::{Connection, OptionalExtension, params};
use sha2::{Digest, Sha256};

use super::Inner;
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

/// Whether `attachment_id` may land on `file`, the own file of note `owner_id` at the
/// vault-relative `rel` (Electron's `planPeerBinaryReplace`, `peer-binary-replace.ts:34-63`), and
/// what the decision saw there when it may. A missing file lands. A file this device recorded
/// under `attachment_id` holds it already: an unchanged record and the echo of this device's own
/// upload ask for nothing. Any other file is a peer's replacement, landed only over bytes a server
/// has: recorded under another id, waiting on no upload, and not changed on disk since that
/// record. Otherwise it holds a change on no server and is kept; Electron keeps it as a conflict
/// copy and lands the new bytes beside it, which needs the last-synced hash (#3535 SYNC-COORD
/// item 2).
pub(super) fn decide(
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

/// The bytes the decision saw at `file` (`seen`), hashed here, off the database; `None`, and
/// nothing is downloaded, when the file changed while it was read.
pub(super) async fn seen_bytes(
    owner_id: &str,
    attachment_id: &str,
    file: PathBuf,
    seen: Seen,
) -> Option<SeenFile> {
    let read = tokio::task::spawn_blocking(move || bytes_if(&file, seen))
        .await
        .unwrap_or_else(|error| Err(io::Error::other(error)));
    match read {
        Ok(Some(bytes)) => Some(bytes),
        Ok(None) => {
            tracing::warn!(
                owner_id,
                attachment_id,
                "a file note's file changed while it was read; kept, not downloading over it"
            );
            None
        }
        Err(error) => {
            tracing::warn!(owner_id, %error, "a file note's file could not be read; not downloading over it");
            None
        }
    }
}

/// The landing of `request`, right before its bytes appear (`beforeFileLands`). A reference's
/// lands. A file note's own file is [`LandingDecision::Superseded`] when the note names another
/// attachment now or is gone ([`records::own_file_lands`]), so an older replacement never lands
/// over a newer one; it is [`LandingDecision::KeepLocal`] when an upload of the file is pending or
/// the file no longer holds the bytes the decision saw (`request.seen`), so a change made here
/// while it downloaded stays.
pub(super) async fn landing(
    inner: Weak<Inner>,
    request: DownloadRequest,
) -> Result<LandingDecision, StorageError> {
    let DownloadTarget::Path(file) = request.target else {
        return Ok(LandingDecision::Land);
    };
    let Some(inner) = inner.upgrade() else {
        return Err(StorageError::Failed {
            what: "attachment sync stopped before the download landed".into(),
        });
    };
    let rel = queue::relative(inner.vault.as_ref(), &file.to_string_lossy());
    let (owner, id, at) = (
        request.owner_id.clone(),
        request.attachment_id.clone(),
        file.clone(),
    );
    let (superseded, pending) = inner
        .db
        .call(move |conn| {
            let superseded = !records::own_file_lands(conn, &owner, &id)?;
            let pending = match rel {
                Some(rel) => pending(conn, &owner, &rel, &at)?,
                None => true,
            };
            Ok((superseded, pending))
        })
        .await?;
    if superseded {
        return Ok(LandingDecision::Superseded);
    }
    let now = tokio::task::spawn_blocking(move || bytes(&file)).await;
    let unchanged = matches!((&now, request.seen), (Ok(Ok(now)), Some(seen)) if *now == seen);
    if pending || !unchanged {
        let (owner_id, attachment_id) = (&request.owner_id, &request.attachment_id);
        tracing::warn!(%owner_id, %attachment_id, pending, "a file note's file changed while its replacement downloaded; kept, the replacement did not land");
        return Ok(LandingDecision::KeepLocal);
    }
    Ok(LandingDecision::Land)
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

/// The file's bytes when they are still what the decision saw, read between two looks that both
/// match `seen`; `None` when it changed.
fn bytes_if(file: &Path, seen: Seen) -> io::Result<Option<SeenFile>> {
    let look = || match fs::metadata(file) {
        Ok(metadata) => Ok(Seen::of(&metadata)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Seen::Absent),
        Err(error) => Err(error),
    };
    if look()? != seen {
        return Ok(None);
    }
    let read = bytes(file)?;
    Ok((look()? == seen).then_some(read))
}

fn bytes(file: &Path) -> io::Result<SeenFile> {
    let mut reader = match File::open(file) {
        Ok(reader) => reader,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(SeenFile::Absent),
        Err(error) => return Err(error),
    };
    let (mut hasher, mut len) = (Sha256::new(), 0u64);
    let mut buffer = vec![0; 1 << 20];
    loop {
        match reader.read(&mut buffer)? {
            0 => {
                let sha256 = hasher.finalize().into();
                return Ok(SeenFile::Bytes { len, sha256 });
            }
            read => {
                hasher.update(&buffer[..read]);
                len += read as u64;
            }
        }
    }
}

//! The upload outbox drain (#3535 S5): `attachment-outbox.ts`
//! `drainAttachmentOutbox`, three at a time as `upload-queue.ts`.
//!
//! A network error never drops an upload: the row keeps its place in
//! `attachment_upload_queue`. The queue rows are the only state an upload
//! needs, so a drain cut off by a crash resumes from them.

use std::fs::File;
use std::io::{self, Read};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use sha2::{Digest as _, Sha256};
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

use super::case_twin;
use super::download::blocking;
use super::queue::{VaultFiles, relative};
use super::records::{self, Recorded, record_uploaded};
use super::revival::live_notes;
use super::store::files;
use super::store::upload_queue::{self, PendingUpload, STUCK_UPLOAD_ATTEMPTS};
use super::transfer::{AttachmentTransfer, TransferError, now_ms};
use super::upload::{OnProgress, TransferProgress};
use crate::api::errors::{ApiError, StorageError};
use crate::domain::notes::read_attachment_references;
use crate::protocol::attachments::AttachmentError;
use crate::storage::Db;

pub const MAX_CONCURRENT_UPLOADS: usize = 3;

/// What one drain of the upload outbox did.
#[derive(Debug, Default)]
pub struct UploadDrain {
    pub uploaded: usize,
    /// Uploads kept off their file note, which a peer replaced meanwhile.
    pub kept_off: usize,
    /// Rows kept for a later pass (network, disk, or any other failure).
    pub failed: usize,
    /// Rows that reached [`STUCK_UPLOAD_ATTEMPTS`] on this pass, except those [`Self::over_plan`]
    /// already named.
    pub stuck: Vec<PendingUpload>,
    /// Rows the server refused on their first try as larger than the plan allows (413
    /// `STORAGE_FILE_TOO_LARGE`). They stay queued, as Electron's do.
    pub over_plan: Vec<PendingUpload>,
    /// Rows dropped because they can never upload: the file is gone, outside
    /// the vault, empty, too large, or a media file that holds text.
    pub dropped: Vec<DroppedUpload>,
    /// Rows kept untouched because the vault or the note's folder is away.
    pub unreachable: usize,
    /// The server refused this device; the drain stopped and counted nothing.
    pub revoked: bool,
}

/// A row the drain dropped, and why.
#[derive(Debug)]
pub struct DroppedUpload {
    pub row: PendingUpload,
    pub reason: String,
    /// Why the uploader refused the file for good, which the user is told. `None` for a file
    /// Electron drops silently: deleted, outside the vault or empty
    /// (`attachment-outbox.ts:218-238`, `reportRefusedUpload`).
    pub refusal: Option<Refusal>,
}

/// A refusal the user is told of.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    /// The file is over the size cap.
    TooLarge,
    /// A media file that holds text ([`TransferError::TextInMediaFile`]), told with its reason
    /// (`reportRefusedUpload`, `sync-activity.ts:56-66`).
    TextInMediaFile,
}

enum Settled {
    Uploaded,
    KeptOff,
    Unreachable,
    Revoked,
    Failed {
        stuck: Option<PendingUpload>,
        over_plan: Option<PendingUpload>,
    },
    Dropped(DroppedUpload),
}

/// Uploads every due row once, three at a time (`drainAttachmentOutbox`).
/// Each row is settled in the database before the next pass can see it, so a
/// drain cut off anywhere converges on the next one. `on_progress` hears every
/// upload's steps (`registerOutboxUploader`'s broadcaster).
pub async fn drain_uploads(
    db: Db,
    transfer: Arc<AttachmentTransfer>,
    vault: Arc<dyn VaultFiles>,
    device_id: Arc<str>,
    on_progress: Option<OnProgress>,
) -> Result<UploadDrain, StorageError> {
    let due = db
        .call(|conn| upload_queue::list_due(conn, now_ms()))
        .await?;
    let slots = Arc::new(Semaphore::new(MAX_CONCURRENT_UPLOADS));
    // A revoked device is refused for every row alike; trying the rest would
    // count an attempt against rows that did nothing wrong (#3414).
    let revoked = Arc::new(AtomicBool::new(false));
    let mut tasks = JoinSet::new();
    for row in due {
        let (db, transfer, vault) = (db.clone(), transfer.clone(), vault.clone());
        let (device_id, slots, revoked) = (device_id.clone(), slots.clone(), revoked.clone());
        let on_progress = on_progress.clone();
        tasks.spawn(async move {
            let _slot = slots.acquire_owned().await;
            if revoked.load(Ordering::SeqCst) {
                return Ok(Settled::Revoked);
            }
            let settled = upload_row(&db, &transfer, &vault, &device_id, row, on_progress).await;
            if matches!(settled, Ok(Settled::Revoked)) {
                revoked.store(true, Ordering::SeqCst);
            }
            settled
        });
    }
    let mut drained = UploadDrain::default();
    while let Some(joined) = tasks.join_next().await {
        let settled = joined.map_err(|error| StorageError::Failed {
            what: format!("an upload task failed: {error}"),
        })??;
        match settled {
            Settled::Uploaded => drained.uploaded += 1,
            Settled::KeptOff => drained.kept_off += 1,
            Settled::Unreachable => drained.unreachable += 1,
            Settled::Revoked => drained.revoked = true,
            Settled::Failed { stuck, over_plan } => {
                drained.failed += 1;
                drained.stuck.extend(stuck);
                drained.over_plan.extend(over_plan);
            }
            Settled::Dropped(dropped) => drained.dropped.push(dropped),
        }
    }
    if drained.revoked {
        eprintln!("memry-core: attachment upload drain stopped: this device was revoked");
    }
    Ok(drained)
}

async fn upload_row(
    db: &Db,
    transfer: &AttachmentTransfer,
    vault: &Arc<dyn VaultFiles>,
    device_id: &str,
    row: PendingUpload,
    on_progress: Option<OnProgress>,
) -> Result<Settled, StorageError> {
    let Some(rel) = relative(vault.as_ref(), &row.disk_path) else {
        return drop_row(db, row, "the file is outside the vault".to_owned()).await;
    };
    let (owner, path, queued, check_vault) = (
        row.owner_id.clone(),
        rel.clone(),
        row.disk_path.clone(),
        vault.clone(),
    );
    let (reusable, own_file, held) = db
        .call(move |conn| {
            let own_file = records::own_file(conn, &owner, &path)?;
            if own_file.is_some()
                && case_twin::own_file_held(conn, check_vault.as_ref(), &owner, &path)?
            {
                upload_queue::clear(conn, &owner, &queued)?;
                return Ok((Vec::new(), own_file, true));
            }
            let mut reusable = read_attachment_references(conn, &owner)?;
            // An own file's recorded attachment comes first: bytes equal to it
            // reuse it, so `record_uploaded` sees them unchanged.
            if own_file.is_some()
                && let Some(recorded) = files::recorded_id(conn, &owner, &path)?
            {
                reusable.retain(|id| *id != recorded);
                reusable.insert(0, recorded);
            }
            Ok((reusable, own_file, false))
        })
        .await?;
    if held {
        eprintln!(
            "memry-core: attachment upload of {} held off: own file shares disk file with a case twin or owes a download",
            row.owner_id
        );
        return Ok(Settled::KeptOff);
    }
    let name = rel.rsplit('/').next().unwrap_or(&rel).to_owned();
    let own = own_file.is_some();
    let full = vault.root().join(&rel);
    let on_progress = on_progress.map(|tell| -> OnProgress {
        Arc::new(move |step: &TransferProgress| {
            tell(&TransferProgress {
                path: Some(full.clone()),
                ..step.clone()
            });
        })
    });
    let on_progress = on_progress.as_ref();
    let mut result = upload_once(
        transfer,
        vault.as_ref(),
        &rel,
        &name,
        &reusable,
        own,
        on_progress,
    )
    .await;
    if matches!(result, Err(TransferError::FileChanged)) {
        // Nothing of the changed bytes left; the new bytes go up from the start.
        result = upload_once(
            transfer,
            vault.as_ref(),
            &rel,
            &name,
            &reusable,
            own,
            on_progress,
        )
        .await;
    }
    match result {
        Ok((attachment_id, recorded_at, file_stamp)) => {
            let (owner, path, device) = (row.owner_id.clone(), rel.clone(), device_id.to_owned());
            let queued = row.disk_path.clone();
            let check_vault = vault.clone();
            let recorded = db
                .call(move |conn| {
                    if own_file.is_some()
                        && case_twin::own_file_held(conn, check_vault.as_ref(), &owner, &path)?
                    {
                        upload_queue::clear(conn, &owner, &queued)?;
                        return Ok(None);
                    }
                    record_uploaded(
                        conn,
                        &owner,
                        &path,
                        &queued,
                        &attachment_id,
                        own_file.as_ref(),
                        file_stamp.as_deref(),
                        &device,
                        recorded_at,
                    )
                    .map(Some)
                })
                .await?;
            match recorded {
                None => {
                    eprintln!(
                        "memry-core: an upload of {}'s file is kept off: own file shares disk file with a case twin or owes a download",
                        row.owner_id
                    );
                    Ok(Settled::KeptOff)
                }
                Some(Recorded::Referenced) => Ok(Settled::Uploaded),
                Some(Recorded::NoNote) => {
                    eprintln!(
                        "memry-core: uploaded attachment of {} has no live note to reference it",
                        row.owner_id
                    );
                    Ok(Settled::Uploaded)
                }
                Some(Recorded::Unchanged) => Ok(Settled::KeptOff),
                Some(Recorded::Replaced) => {
                    eprintln!(
                        "memry-core: an upload of {}'s file is kept off the note a peer replaced meanwhile",
                        row.owner_id
                    );
                    Ok(Settled::KeptOff)
                }
            }
        }
        Err(TransferError::Io(error)) if error.kind() == io::ErrorKind::NotFound => {
            if file_is_deleted(db, vault.as_ref(), &row.owner_id).await? {
                drop_row(db, row, "the file was deleted".to_owned()).await
            } else {
                Ok(Settled::Unreachable)
            }
        }
        Err(TransferError::Attachment(AttachmentError::Api(ApiError::DeviceRevoked {
            ..
        }))) => Ok(Settled::Revoked),
        Err(error @ TransferError::EmptyFile) => {
            refuse_row(db, vault.clone(), row, error.to_string(), None).await
        }
        Err(error @ TransferError::TooLarge { .. }) => {
            let refusal = Some(Refusal::TooLarge);
            refuse_row(db, vault.clone(), row, error.to_string(), refusal).await
        }
        Err(error @ TransferError::TextInMediaFile) => {
            let refusal = Some(Refusal::TextInMediaFile);
            refuse_row(db, vault.clone(), row, error.to_string(), refusal).await
        }
        Err(error) => {
            let over_plan = is_over_plan(&error);
            let text = error.to_string();
            eprintln!(
                "memry-core: attachment upload of {} failed, kept for retry: {text}",
                row.owner_id
            );
            let (owner, path) = (row.owner_id.clone(), row.disk_path.clone());
            let attempts = db
                .call(move |conn| upload_queue::mark_failed(conn, &owner, &path, &text, now_ms()))
                .await?;
            let row = PendingUpload { attempts, ..row };
            Ok(Settled::Failed {
                stuck: (attempts == STUCK_UPLOAD_ATTEMPTS && !over_plan).then(|| row.clone()),
                over_plan: (attempts == 1 && over_plan).then_some(row),
            })
        }
    }
}

/// `uploadFileState` (`attachment-outbox.ts:178-193`): a missing file was
/// deleted only while the vault and its note's folder are there. A vault that
/// is away hides every file at once, and reading that as deletion would drop
/// every queued upload.
async fn file_is_deleted(
    db: &Db,
    vault: &dyn VaultFiles,
    owner_id: &str,
) -> Result<bool, StorageError> {
    if !vault.is_reachable() {
        return Ok(false);
    }
    let owner = owner_id.to_owned();
    let note_path = db
        .call(move |conn| Ok(live_notes(conn, Some(&owner))?.pop().and_then(|n| n.path)))
        .await?;
    Ok(
        match note_path.as_deref().and_then(|path| path.rsplit_once('/')) {
            Some((folder, _)) => vault.list_files(folder).is_ok(),
            None => true,
        },
    )
}

async fn upload_once(
    transfer: &AttachmentTransfer,
    vault: &dyn VaultFiles,
    rel: &str,
    name: &str,
    reusable: &[String],
    own_file: bool,
    on_progress: Option<&OnProgress>,
) -> Result<(String, i64, Option<String>), TransferError> {
    let started_at = now_ms();
    let file = vault.open(rel)?;
    let before_stamp = file.metadata().ok().and_then(|meta| files::stamp(&meta));
    let uploaded = transfer
        .upload_file(file, name, reusable, on_progress.cloned())
        .await?;
    // `fileHoldsUpload` (`note-attachment-metadata.ts:72-97`): a file note's
    // file that no longer holds the uploaded bytes changed after they were
    // read, and the change goes up in their place. A file gone since holds no
    // other bytes. The record dates from this read (`record_uploaded`), and
    // takes the file's stamp from before it, so a change during the read or
    // after it differs from the record.
    if own_file {
        let read_at = now_ms();
        let file = match vault.open(rel) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return Ok((uploaded.attachment_id, read_at, None));
            }
            Err(error) => return Err(error.into()),
        };
        let metadata = file.metadata()?;
        let (modified, stamp) = (
            files::modified_ms(metadata.modified().ok()),
            files::stamp(&metadata),
        );
        // Skip the redundant 3rd full-file SHA-256 re-read only when the file's
        // identity matches what `upload_file` opened AND the file's mtime was
        // already at least 2.5 s old before upload started (covering Linux ext4
        // 4 ms ticks, HFS+/ext3/NFS 1 s ticks, and FAT32/exFAT 2 s ticks).
        let stamp_unchanged = before_stamp.is_some()
            && stamp == before_stamp
            && modified.is_some_and(|at| started_at.saturating_sub(at) >= 2_500);
        if !stamp_unchanged
            && blocking(move || hex_sha256_of(file)).await? != uploaded.manifest.checksum
        {
            return Err(TransferError::FileChanged);
        }
        return Ok((
            uploaded.attachment_id,
            modified.map_or(read_at, |at| at.max(read_at)),
            stamp,
        ));
    }
    Ok((uploaded.attachment_id, now_ms(), None))
}

fn hex_sha256_of(mut file: File) -> Result<String, TransferError> {
    let (mut hasher, mut buffer) = (Sha256::new(), vec![0; 1 << 20]);
    loop {
        match file.read(&mut buffer)? {
            0 => return Ok(hex::encode(hasher.finalize())),
            read => hasher.update(&buffer[..read]),
        }
    }
}

/// The server's plan-limit refusal (`classifyError`'s `file_too_large`, `sync-errors.ts:176`).
fn is_over_plan(error: &TransferError) -> bool {
    matches!(
        error,
        TransferError::Attachment(AttachmentError::Api(ApiError::Status {
            status: 413,
            code,
            message,
        })) if code.as_deref() == Some("STORAGE_FILE_TOO_LARGE")
            || message.contains("STORAGE_FILE_TOO_LARGE")
    )
}

async fn drop_row(db: &Db, row: PendingUpload, reason: String) -> Result<Settled, StorageError> {
    eprintln!(
        "memry-core: attachment upload of {} dropped: {reason}",
        row.owner_id
    );
    let (owner, path) = (row.owner_id.clone(), row.disk_path.clone());
    db.call(move |conn| upload_queue::clear(conn, &owner, &path))
        .await?;
    Ok(Settled::Dropped(DroppedUpload {
        row,
        reason,
        refusal: None,
    }))
}

/// Drops a row the uploader refuses for good and remembers the refusal, so the
/// next re-drive does not queue the unchanged file again (#5711,
/// `attachment-outbox.ts:355-357`).
async fn refuse_row(
    db: &Db,
    vault: Arc<dyn VaultFiles>,
    row: PendingUpload,
    reason: String,
    refusal: Option<Refusal>,
) -> Result<Settled, StorageError> {
    eprintln!(
        "memry-core: attachment upload of {} refused: {reason}",
        row.owner_id
    );
    let (owner, path) = (row.owner_id.clone(), row.disk_path.clone());
    db.call(move |conn| upload_queue::refuse(conn, vault.as_ref(), &owner, &path))
        .await?;
    Ok(Settled::Dropped(DroppedUpload {
        row,
        reason,
        refusal,
    }))
}

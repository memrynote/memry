//! The drivers: the upload re-drive every 5 minutes, the download re-drive every 15, the
//! deleted-asset release hourly, each also at start; a reconnect runs both re-drives and the
//! Inbox pass. One task runs them one at a time, so no two rounds of one runner overlap
//! (Electron's `running` flags).

use std::path::{Component, Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Weak};
use std::time::Duration;

use memry_core::api::auth::AuthState;
use memry_core::api::errors::{ApiError, StorageError};
use memry_core::domain::notes;
use memry_core::protocol::attachments::AttachmentError;
use memry_core::sync::attachments::backfill::backfill;
use memry_core::sync::attachments::download::DownloadTarget;
use memry_core::sync::attachments::outbox::{Refusal, drain_uploads};
use memry_core::sync::attachments::queue::{self, DownloadRequest, DownloadSource};
use memry_core::sync::attachments::records::record_downloaded;
use memry_core::sync::attachments::release::release_due;
use memry_core::sync::attachments::revival::settle_revived;
use memry_core::sync::attachments::store::download_failures::{self, FailureReason};
use memry_core::sync::attachments::store::files;
use memry_core::sync::attachments::transfer::TransferError;
use memry_core::sync::driver::AttachmentDownload;
use rusqlite::{Connection, OptionalExtension, params};
use tokio::time::{MissedTickBehavior, interval};

use super::own_file::{Seen, decide, seen_bytes};
use super::{Inner, Live, inbox, lock, placement};
use crate::sync::error_category::SyncErrorCategory;
use crate::sync::events::SyncEvent;

pub(super) const UPLOAD_EVERY: Duration = Duration::from_secs(5 * 60);
pub(super) const DOWNLOAD_EVERY: Duration = Duration::from_secs(15 * 60);
pub(super) const RELEASE_EVERY: Duration = Duration::from_secs(60 * 60);
/// `REDRIVE_BATCH_LIMIT` and `REDRIVE_MAX_ROUNDS` (`attachment-download-redriver.ts:19-27`).
const REDRIVE_BATCH: usize = 25;
const REDRIVE_ROUNDS: usize = 5;

pub(super) async fn drive(inner: Weak<Inner>, live: Live) {
    let mut uploads = interval(UPLOAD_EVERY);
    let mut downloads = interval(DOWNLOAD_EVERY);
    let mut release = interval(RELEASE_EVERY);
    for timer in [&mut uploads, &mut downloads, &mut release] {
        timer.set_missed_tick_behavior(MissedTickBehavior::Delay);
    }
    loop {
        // Biased: at start the uploads run first, then the downloads, then the release.
        let round = tokio::select! {
            biased;
            _ = uploads.tick() => Round::Uploads,
            () = live.uploads.notified() => Round::Uploads,
            () = live.reconnect.notified() => Round::Reconnect,
            () = live.inbox_due.notified() => Round::Inbox,
            _ = downloads.tick() => Round::Downloads,
            _ = release.tick() => Round::Release,
            () = live.release.notified() => Round::Release,
        };
        let Some(inner) = inner.upgrade() else { return };
        match round {
            Round::Uploads => redrive_uploads(&inner, &live).await,
            Round::Reconnect => {
                redrive_uploads(&inner, &live).await;
                redrive_downloads(&inner, &live).await;
                inbox::round(&inner, &live).await;
            }
            Round::Inbox => inbox::round(&inner, &live).await,
            Round::Downloads => redrive_downloads(&inner, &live).await,
            Round::Release => release_round(&inner, &live).await,
        }
    }
}

enum Round {
    Uploads,
    Reconnect,
    Inbox,
    Downloads,
    Release,
}

/// `attachmentUploadRedriver.redrive`: the revived notes, then the backfill, then the drain. A
/// step that fails never skips the next; an unreachable vault skips the round, since every file
/// would read as deleted.
async fn redrive_uploads(inner: &Inner, live: &Live) {
    if !inner.vault.is_reachable() {
        tracing::info!("attachment upload re-drive skipped: the vault is not reachable");
        return;
    }
    if !may_upload(inner, live).await {
        return;
    }
    let db = &inner.db;
    match settle_revived(
        db,
        live.transfer.server(),
        Arc::clone(&inner.vault),
        &live.device_id,
    )
    .await
    {
        Ok(report) if !report.pending.is_empty() => {
            tracing::warn!(pending = ?report.pending, "revived-note attachment checks deferred");
        }
        Ok(_) => {}
        Err(error) => tracing::warn!(%error, "revived-note attachment check skipped"),
    }
    if let Err(error) = backfill(db, Arc::clone(&inner.vault)).await {
        tracing::warn!(%error, "attachment backfill skipped");
    }
    match drain_uploads(
        db.clone(),
        Arc::clone(&live.transfer),
        Arc::clone(&inner.vault),
        Arc::clone(&live.device_id),
        Some(Arc::clone(&live.upload_progress)),
    )
    .await
    {
        Ok(drain) => {
            for dropped in &drain.dropped {
                let row = &dropped.row;
                tracing::warn!(owner_id = %row.owner_id, path = %row.disk_path, reason = %dropped.reason, "attachment upload dropped");
                // `reportRefusedUpload` (`sync-activity.ts:56-66`): a media file that holds
                // text is told with its reason.
                let reason = match dropped.refusal {
                    Some(Refusal::TooLarge) => None,
                    Some(Refusal::TextInMediaFile) => Some(dropped.reason.clone()),
                    None => continue,
                };
                (inner.on_event)(&SyncEvent::AttachmentFailed {
                    note_id: row.owner_id.clone(),
                    disk_path: row.disk_path.clone(),
                    error: dropped.reason.clone(),
                    category: None,
                    reason,
                });
            }
            for row in &drain.over_plan {
                tracing::warn!(owner_id = %row.owner_id, path = %row.disk_path, "attachment upload over the plan's file size");
                let error = "the file is larger than the plan allows".to_owned();
                tell_failed(
                    inner,
                    &row.owner_id,
                    &row.disk_path,
                    error,
                    Some(SyncErrorCategory::FileTooLarge),
                );
            }
            for row in &drain.stuck {
                tracing::error!(owner_id = %row.owner_id, path = %row.disk_path, attempts = row.attempts, "attachment upload stuck");
                let error = format!("the upload failed {} times", row.attempts);
                tell_failed(inner, &row.owner_id, &row.disk_path, error, None);
            }
            if drain.revoked {
                tracing::warn!("attachment uploads stopped: this device is revoked");
            }
            if drain.uploaded + drain.kept_off + drain.failed + drain.unreachable > 0 {
                tracing::info!(
                    uploaded = drain.uploaded,
                    kept_off = drain.kept_off,
                    failed = drain.failed,
                    unreachable = drain.unreachable,
                    "attachment upload re-drive"
                );
            }
        }
        Err(error) => tracing::warn!(%error, "attachment upload re-drive failed"),
    }
}

/// The re-drive's gate (`attachment-upload-redriver.ts:48`, `runtime.ts:892`): offline, revoked
/// or with no token every upload fails, and each failure counts an attempt against its row.
pub(super) async fn may_upload(inner: &Inner, live: &Live) -> bool {
    if !inner.online.load(Ordering::SeqCst) {
        tracing::debug!("attachment upload re-drive skipped: offline");
        return false;
    }
    if live.session.state() == AuthState::Revoked {
        tracing::info!("attachment upload re-drive skipped: this device is revoked");
        return false;
    }
    match live.session.valid_access_token().await {
        Ok(Some(_)) => true,
        Ok(None) => {
            tracing::info!("attachment upload re-drive skipped: signed out");
            false
        }
        Err(error) => {
            tracing::warn!(%error, "attachment upload re-drive skipped: no valid access token");
            false
        }
    }
}

/// `redriveAttachmentDownloads`: the oldest due failures, 25 at a time. A row whose owner is no
/// live note, or no longer references the id, can never be driven again and is deleted as the
/// walk meets it; another round runs only when a round requested nothing and purged something.
async fn redrive_downloads(inner: &Arc<Inner>, live: &Live) {
    if !(inner.auto_download)() {
        return;
    }
    let root = inner.vault.root().to_owned();
    for _ in 0..REDRIVE_ROUNDS {
        let root = root.clone();
        let walked = inner
            .db
            .call(move |conn| {
                let now = now_ms();
                let mut requests = Vec::new();
                let mut purged = 0;
                for row in download_failures::list_redrivable(conn, now, REDRIVE_BATCH)? {
                    match target_of(conn, &root, &row.owner_id, &row.attachment_id)? {
                        Some(target) => requests.push((row.owner_id, row.attachment_id, target)),
                        None => {
                            download_failures::clear(conn, &row.owner_id, &row.attachment_id)?;
                            purged += 1;
                        }
                    }
                }
                Ok((requests, purged))
            })
            .await;
        let (requests, purged) = match walked {
            Ok(walked) => walked,
            Err(error) => {
                tracing::warn!(%error, "attachment download re-drive failed");
                return;
            }
        };
        let requested = requests.len();
        for (owner, id, target) in requests {
            let (inner, live) = (Arc::clone(inner), live.clone());
            inner.runtime.clone().spawn(async move {
                let source = DownloadSource::Redrive;
                if let Ok(Some(request)) = request(&inner, owner, id, target, source).await {
                    download(&inner, &live, request).await;
                }
            });
        }
        if requested > 0 || purged > 0 {
            tracing::info!(requested, purged, "re-drove failed attachment downloads");
        }
        if requested > 0 || purged == 0 {
            return;
        }
    }
}

/// Where a download lands, as the decision saw it.
pub(super) enum Target {
    /// A reference's folder.
    Dir(PathBuf),
    /// A file note's own file.
    OwnFile { file: PathBuf, seen: Seen },
}

/// Where a download of `owner_id` lands: its folder for a reference, its own file for a file
/// note, `None` when the owner no longer names it or its own file may not be landed on
/// ([`decide`]). A file note's references land nowhere ([`references_take_folder`]).
pub(super) fn target_of(
    conn: &Connection,
    root: &Path,
    owner_id: &str,
    attachment_id: &str,
) -> Result<Option<Target>, StorageError> {
    let note = conn
        .query_row(
            "SELECT n.attachment_id, f.path
             FROM notes n LEFT JOIN note_files f ON f.note_id = n.id
             WHERE n.id = ?1 AND n.deleted_at IS NULL",
            params![owner_id],
            |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get::<_, Option<String>>(1)?,
                ))
            },
        )
        .optional()
        .map_err(failed)?;
    let Some((own, path)) = note else {
        return Ok(None);
    };
    let own = own.as_deref() == Some(attachment_id);
    let reference = notes::read_attachment_references(conn, owner_id)?
        .iter()
        .any(|id| id == attachment_id)
        && references_take_folder(conn, owner_id)?;
    Ok(if reference {
        owner_dir(root, owner_id).map(Target::Dir)
    } else if own {
        let Some((rel, file)) = path.and_then(|rel| under(root, &rel).map(|file| (rel, file)))
        else {
            return Ok(None);
        };
        decide(conn, owner_id, attachment_id, &rel, &file)?
            .map(|seen| Target::OwnFile { file, seen })
    } else {
        None
    })
}

/// Whether the attachments `owner_id` references download into its folder
/// ([`owner_dir`]). A file note's do not: its own uploads are among its references
/// (`record_own_file`), and its file is its only file. Electron's binary pull asks only for that
/// file and never for a folder download (`note-handler.ts:309-425,734-797`), and
/// `owedNoteDownloads` lists only it. The synced references stay as they are: older builds read
/// them.
pub(super) fn references_take_folder(
    conn: &Connection,
    owner_id: &str,
) -> Result<bool, StorageError> {
    let file_note = conn
        .query_row(
            "SELECT file_type != 'markdown' FROM notes WHERE id = ?1",
            params![owner_id],
            |row| row.get::<_, Option<bool>>(0),
        )
        .optional()
        .map_err(failed)?
        .flatten()
        .unwrap_or(false);
    Ok(!file_note)
}

/// The download of `target`. An own file's carries the bytes the decision saw ([`seen_bytes`]),
/// which its landing compares; none is asked for when they changed since. An own file that cannot
/// be read is a failed download, told and recorded for the re-drive; `Err` holds why.
pub(super) async fn request(
    inner: &Inner,
    owner_id: String,
    attachment_id: String,
    target: Target,
    source: DownloadSource,
) -> Result<Option<DownloadRequest>, String> {
    let (target, seen) = match target {
        Target::Dir(dir) => (DownloadTarget::Dir(dir), None),
        Target::OwnFile { file, seen } => {
            match seen_bytes(&owner_id, &attachment_id, file.clone(), seen).await {
                Ok(Some(bytes)) => (DownloadTarget::Path(file), Some(bytes)),
                Ok(None) => return Ok(None),
                Err(error) => {
                    let text = TransferError::Io(error).to_string();
                    tracing::warn!(%owner_id, %attachment_id, error = %text, "a file note's file could not be read; its download fails and is retried");
                    let going = file.to_string_lossy();
                    let recorded = record_failed(
                        inner,
                        &owner_id,
                        &attachment_id,
                        &going,
                        FailureReason::Transient,
                        &text,
                    )
                    .await;
                    if let Err(error) = recorded {
                        tracing::error!(%owner_id, %attachment_id, %error, "could not record an attachment download");
                    }
                    return Err(text);
                }
            }
        }
    };
    Ok(Some(DownloadRequest {
        owner_id,
        attachment_id,
        target,
        source,
        size_hint: None,
        recency_hint: None,
        seen,
    }))
}

/// The pull asked for a file (`requestEmbeddedAttachmentDownloads`, `onDownloadNeeded`).
pub(super) async fn eager_download(inner: &Arc<Inner>, live: &Live, wanted: AttachmentDownload) {
    let root = inner.vault.root().to_owned();
    let (owner, id) = (wanted.owner_id.clone(), wanted.attachment_id.clone());
    let own_file = wanted.own_file;
    // A file note pulled here first has no row naming its file: the vault names it first, as
    // Electron's pull does before it asks (`note-handler.ts:734-777`, #6139).
    if let Some(rows) = own_file.then(|| inner.file_note_rows.get()).flatten() {
        let (rows, note) = (Arc::clone(rows), owner.clone());
        if let Err(error) = tokio::task::spawn_blocking(move || rows(&note)).await {
            tracing::warn!(owner_id = %owner, %error, "a file note's row was not recorded");
        }
    }
    let decided = inner
        .db
        .call(move |conn| {
            // An unreadable failure table never stops a download (Electron fails open).
            let may = download_failures::may_attempt(conn, &owner, &id, now_ms()).unwrap_or(true);
            if !may {
                return Ok(None);
            }
            if own_file {
                return target_of(conn, &root, &owner, &id);
            }
            // This device uploaded the file from where it lives: a download would duplicate it.
            let held =
                files::path_of(conn, &owner, &id)?.is_some_and(|path| root.join(path).is_file());
            let folder = !held && references_take_folder(conn, &owner)?;
            Ok(folder
                .then(|| owner_dir(&root, &owner))
                .flatten()
                .map(Target::Dir))
        })
        .await;
    let target = match decided {
        Ok(Some(target)) => target,
        Ok(None) => return,
        Err(error) => {
            tracing::warn!(owner_id = %wanted.owner_id, %error, "attachment download not requested");
            return;
        }
    };
    let (owner, id) = (wanted.owner_id, wanted.attachment_id);
    let Ok(Some(request)) = request(inner, owner, id, target, DownloadSource::Eager).await else {
        return;
    };
    download(inner, live, request).await;
}

/// One download through the queue, and its outcome recorded: the file's record on success, a
/// failure row (404 `missing`, else `transient`) otherwise. A cleared queue records nothing, and a
/// file note's download its note no longer names only clears its own failure row. A
/// reference's file is first moved or renamed to what the note's body asks for
/// ([`placement::settle`]), so the record names where it is. Returns why the file did not land
/// for a user waiting on it; `None` when it landed or nothing is owed any more.
pub(super) async fn download(
    inner: &Inner,
    live: &Live,
    request: DownloadRequest,
) -> Option<String> {
    let (owner, id) = (request.owner_id.clone(), request.attachment_id.clone());
    let into_dir = matches!(request.target, DownloadTarget::Dir(_));
    let (DownloadTarget::Dir(going) | DownloadTarget::Path(going)) = &request.target;
    let going = going.to_string_lossy().into_owned();
    let Ok(outcome) = live.queue.enqueue(request).await else {
        return None;
    };
    let now = now_ms();
    let written = match &outcome {
        Ok(landed) => {
            let Some(rel) = queue::relative(inner.vault.as_ref(), &landed.path.to_string_lossy())
            else {
                tracing::error!(owner_id = %owner, attachment_id = %id, "a download landed outside the vault");
                return Some("the download landed outside the vault".to_owned());
            };
            lock(&live.landed).insert(download_failures::key(&owner, &id));
            let (owner, id, vault) = (owner.clone(), id.clone(), Arc::clone(&inner.vault));
            inner
                .db
                .call(move |conn| {
                    let rel = if into_dir {
                        placement::settle(conn, vault.as_ref(), &owner, rel, now)?
                    } else {
                        rel
                    };
                    let stamp = vault
                        .open(&rel)
                        .and_then(|file| file.metadata())
                        .ok()
                        .and_then(|metadata| files::stamp(&metadata));
                    record_downloaded(conn, &owner, &rel, &id, stamp.as_deref(), now)
                })
                .await
        }
        Err(error) if matches!(**error, TransferError::Superseded) => {
            // `SupersededDownloadError` (`sync-attachment-handlers.ts:954-962`): nothing is owed
            // for these bytes any more; the id the row names now keeps its own marks.
            tracing::info!(owner_id = %owner, attachment_id = %id, "dropped a download its note no longer names");
            let (owner, id) = (owner.clone(), id.clone());
            inner
                .db
                .call(move |conn| download_failures::clear(conn, &owner, &id))
                .await
        }
        // A change made here since the decision stays; the landing logged it.
        Err(error) if matches!(**error, TransferError::LocalChangeKept) => return None,
        Err(error) => {
            let reason = if is_missing(error) {
                FailureReason::Missing
            } else {
                FailureReason::Transient
            };
            tracing::error!(owner_id = %owner, attachment_id = %id, reason = reason.as_str(), %error, "attachment download failed");
            record_failed(inner, &owner, &id, &going, reason, &error.to_string()).await
        }
    };
    match written {
        Ok(()) if outcome.is_ok() => {
            (inner.on_event)(&SyncEvent::AttachmentMaterialized { note_id: owner });
            None
        }
        Ok(()) => match outcome {
            Err(error) if !matches!(*error, TransferError::Superseded) => Some(error.to_string()),
            _ => None,
        },
        Err(error) => {
            tracing::error!(owner_id = %owner, attachment_id = %id, %error, "could not record an attachment download");
            if outcome.is_ok() {
                tell_failed(inner, &owner, &going, error.to_string(), None);
            }
            Some(error.to_string())
        }
    }
}

/// A download of `attachment_id` for `owner` that did not land on `going`: told, and recorded for
/// the re-drive (`markDownloadFailed`, `sync-attachment-handlers.ts:985-1004`).
async fn record_failed(
    inner: &Inner,
    owner: &str,
    attachment_id: &str,
    going: &str,
    reason: FailureReason,
    text: &str,
) -> Result<(), StorageError> {
    tell_failed(inner, owner, going, text.to_owned(), None);
    let (owner, id, text, now) = (
        owner.to_owned(),
        attachment_id.to_owned(),
        text.to_owned(),
        now_ms(),
    );
    inner
        .db
        .call(move |conn| {
            download_failures::record_failure(conn, &owner, &id, reason, &text, now).map(drop)
        })
        .await
}

/// Tells the renderer an attachment of `owner` did not move (`ATTACHMENT_UPLOAD_FAILED`).
fn tell_failed(
    inner: &Inner,
    owner: &str,
    disk_path: &str,
    error: String,
    category: Option<SyncErrorCategory>,
) {
    (inner.on_event)(&SyncEvent::AttachmentFailed {
        note_id: owner.to_owned(),
        disk_path: disk_path.to_owned(),
        error,
        category,
        reason: None,
    });
}

/// The server does not have the attachment and never will (`markDownloadFailed`).
fn is_missing(error: &TransferError) -> bool {
    matches!(
        error,
        TransferError::Attachment(AttachmentError::Api(ApiError::Status { status: 404, .. }))
    )
}

/// `deletedAssetReleaseRunner.run`: only while caught up with the server (the last pass pulled to
/// the feed head, and sync is online and not paused) and the vault is reachable. Canvas records stay deferred until Step 30 (#3547) supplies `CanvasAssets`.
async fn release_round(inner: &Inner, live: &Live) {
    if !inner.caught_up_with_server() || !inner.vault.is_reachable() {
        return;
    }
    match release_due(&inner.db, live.transfer.server(), None, now_ms()).await {
        Ok(report) => {
            if report.settled > 0 {
                tracing::info!(
                    settled = report.settled,
                    "freed the attachments of deleted items"
                );
            }
            if !report.deferred.is_empty() {
                tracing::info!(deferred = ?report.deferred, "deleted-item releases deferred");
            }
        }
        Err(error) => tracing::warn!(%error, "deleted-asset release pass failed"),
    }
}

/// `attachments/<ownerId>/`, when the id is one plain name: ids come from peers.
fn owner_dir(root: &Path, owner_id: &str) -> Option<PathBuf> {
    let dir = under(root, &format!("attachments/{owner_id}"));
    if dir.is_none() || owner_id.contains(['/', '\\']) {
        tracing::warn!(
            owner_id,
            "attachment download refused: the owner id is not a plain name"
        );
        return None;
    }
    dir
}

/// `rel` under `root` when every part is a plain name, so a synced path never leaves the vault.
fn under(root: &Path, rel: &str) -> Option<PathBuf> {
    let rel = Path::new(rel);
    rel.components()
        .all(|part| matches!(part, Component::Normal(_)))
        .then(|| root.join(rel))
}

pub(super) fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |elapsed| {
            i64::try_from(elapsed.as_millis()).unwrap_or(i64::MAX)
        })
}

pub(super) fn failed(error: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
    }
}

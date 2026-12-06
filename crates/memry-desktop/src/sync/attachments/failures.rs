//! How an attachment that did not move is surfaced: told to the renderer and, for a download,
//! recorded for the re-drive.

use memry_core::api::errors::StorageError;
use memry_core::sync::attachments::store::download_failures::{self, FailureReason};

use super::Inner;
use super::runners::now_ms;
use crate::sync::error_category::SyncErrorCategory;
use crate::sync::events::{AttachmentDirection, SyncEvent};

/// A download of `attachment_id` for `owner` that did not land on `going`: told, and recorded for
/// the re-drive (`markDownloadFailed`, `sync-attachment-handlers.ts:985-1004`).
pub(super) async fn record_failed(
    inner: &Inner,
    owner: &str,
    attachment_id: &str,
    going: &str,
    reason: FailureReason,
    text: &str,
) -> Result<(), StorageError> {
    tell_failed(
        inner,
        owner,
        going,
        AttachmentDirection::Download,
        text.to_owned(),
        None,
    );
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
pub(super) fn tell_failed(
    inner: &Inner,
    owner: &str,
    disk_path: &str,
    direction: AttachmentDirection,
    error: String,
    category: Option<SyncErrorCategory>,
) {
    (inner.on_event)(&SyncEvent::AttachmentFailed {
        note_id: owner.to_owned(),
        disk_path: disk_path.to_owned(),
        error,
        direction,
        category,
        reason: None,
    });
}

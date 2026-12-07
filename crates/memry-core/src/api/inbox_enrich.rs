//! `Inbox` enrichment writes (spec 006 D3, D4): what the shell learned about a
//! capture on this device (a link's preview and article, a voice memo's
//! transcript), written back onto it. Split from `inbox_write.rs`.

use std::collections::HashSet;

use crate::api::errors::StorageError;
use crate::api::inbox::Inbox;
use crate::api::inbox_records::InboxItemRecord;
use crate::api::inbox_write::metadata_object;
use crate::domain::inbox::enrich::VoiceMemoName;
use crate::domain::inbox::{self, write};

#[uniffi::export]
impl Inbox {
    /// The on-device link preview's result (D3): never overwrites a richer
    /// value a peer wrote.
    pub fn complete_link(
        &self,
        id: String,
        title: Option<String>,
        description: Option<String>,
        metadata_json: String,
    ) -> Result<InboxItemRecord, StorageError> {
        let patch = metadata_object(Some(&metadata_json))?;
        self.item(move |conn, device, now| {
            write::complete_link(
                conn,
                &id,
                title.as_deref(),
                description.as_deref(),
                &patch,
                device,
                now,
            )
        })
    }

    /// The on-device article extraction's result: `content_markdown` becomes
    /// the capture's content and `metadata_json` (`excerpt`,
    /// `extractionStatus`, `properties`, …) overwrites those keys, as desktop's
    /// article job does.
    pub fn complete_article(
        &self,
        id: String,
        content_markdown: String,
        metadata_json: String,
    ) -> Result<InboxItemRecord, StorageError> {
        let patch = metadata_object(Some(&metadata_json))?;
        self.item(move |conn, device, now| {
            write::complete_article(conn, &id, &content_markdown, &patch, device, now)
        })
    }

    pub fn set_transcription(
        &self,
        id: String,
        transcription: Option<String>,
        status: String,
    ) -> Result<InboxItemRecord, StorageError> {
        self.item(move |conn, device, now| {
            write::set_transcription(conn, &id, transcription.as_deref(), &status, device, now)
        })
    }
}

impl Inbox {
    /// [`Inbox::complete_link`] with the hero image the desktop metadata job
    /// stored under `attachments/inbox/<id>/` as the thumbnail, in one write.
    /// Rust only: iOS stores its hero before the capture exists.
    pub fn complete_link_with_thumbnail(
        &self,
        id: String,
        title: Option<String>,
        description: Option<String>,
        metadata_json: String,
        thumbnail_path: Option<String>,
    ) -> Result<InboxItemRecord, StorageError> {
        let patch = metadata_object(Some(&metadata_json))?;
        self.item(move |conn, device, now| {
            let preview = write::LinkPreview {
                title: title.as_deref(),
                description: description.as_deref(),
                patch: &patch,
                thumbnail_path: thumbnail_path.as_deref(),
            };
            write::complete_link_preview(conn, &id, &preview, device, now)
        })
    }

    /// The desktop metadata job's last failure for `url` (`write::fail_link`).
    pub fn fail_link(
        &self,
        id: String,
        url: String,
        error: String,
    ) -> Result<InboxItemRecord, StorageError> {
        self.item(move |conn, device, now| write::fail_link(conn, &id, &url, &error, device, now))
    }
}

/// Desktop's transcription writes (`apps/desktop/src/main/inbox/transcription.ts`), which keep
/// the failure reason in `processingError` and name the memo as `memoNameMode` says. Not exported:
/// iOS writes through [`Inbox::set_transcription`].
impl Inbox {
    /// `processing` when a run starts, `pending` when a retry resets the item.
    pub fn start_transcription(
        &self,
        id: String,
        status: String,
    ) -> Result<InboxItemRecord, StorageError> {
        self.item(move |conn, device, now| {
            write::start_transcription(conn, &id, &status, device, now)
        })
    }

    pub fn fail_transcription(
        &self,
        id: String,
        error: String,
    ) -> Result<InboxItemRecord, StorageError> {
        self.item(move |conn, device, now| {
            write::fail_transcription(conn, &id, &error, device, now)
        })
    }

    /// [`Self::fail_transcription`] for a memo still `pending` or `processing`, decided inside
    /// the write, so a run or a pulled edit that moved it on first is kept; `None`, with nothing
    /// written, when it moved on or is gone.
    pub fn fail_unfinished_transcription(
        &self,
        id: String,
        error: String,
    ) -> Result<Option<InboxItemRecord>, StorageError> {
        self.write(move |conn, device, now| {
            let unfinished = inbox::get(conn, &id)?.is_some_and(|item| {
                matches!(
                    item.transcription_status.as_deref(),
                    Some("pending" | "processing")
                )
            });
            if !unfinished {
                return Ok(None);
            }
            let failed = write::fail_transcription(conn, &id, &error, device, now)?;
            Ok(Some(failed.acknowledge().into()))
        })
    }

    /// Of `item_ids`, the captures this device wrote at least once (captured or edited here).
    pub fn written_here(&self, item_ids: Vec<String>) -> Result<HashSet<String>, StorageError> {
        let device = self.device_id.clone();
        self.db.read_blocking(move |conn| {
            Ok(inbox::written_by(conn, &item_ids, &device)?
                .into_iter()
                .collect())
        })
    }

    pub fn complete_transcription(
        &self,
        id: String,
        transcription: String,
        name: VoiceMemoName,
    ) -> Result<InboxItemRecord, StorageError> {
        self.item(move |conn, device, now| {
            write::complete_transcription(conn, &id, &transcription, &name, device, now)
        })
    }
}

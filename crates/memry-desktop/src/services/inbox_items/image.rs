//! `inbox:capture-image` (`ipc/inbox-handlers.ts:123-127`): `CaptureImageSchema`, then
//! `captureImageItem` (`inbox/domain.ts:294-387`). Despite its name it takes every inbox file
//! type: image, audio, video and PDF.
//!
//! The file is written under `attachments/inbox/<id>/` before the row, so a row never names a
//! file that is not there (`storeInboxAttachment`, which refuses a type or size outside desktop's
//! limits with Electron's text). An image is read for its size and format and gets a
//! `thumbnail.jpg` beside it (`processInboxImageAttachment`, `storeThumbnail`); an image that
//! cannot be read is logged and kept with the plain file metadata. The core marks the file to
//! upload with the row (`Inbox::capture_file`).

use std::path::PathBuf;

use memry_core::api::errors::StorageError;
use memry_core::domain::inbox::write::type_for_mime;
use serde::Deserialize;
use serde_json::json;

use super::{CAPTURE_SOURCES, CaptureResponse, InboxItems, invalid, units};
use crate::services::capture::ingest::store_attachment;
use crate::services::image_processing::InboxImage;

/// `CaptureImageSchema` without `data`, which arrives as the raw body.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureImageMeta {
    pub filename: String,
    pub mime_type: String,
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    #[serde(default)]
    pub source: Option<String>,
}

/// `ALLOWED_IMAGE_TYPES` (`inbox/attachments.ts:30-36`): the types read for metadata.
const IMAGE_TYPES: [&str; 5] = [
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp",
    "image/svg+xml",
];

/// `CaptureImageSchema.parse`: a refusal rejects the call, as zod's throw does. Its `mimeType`
/// enum is desktop's inbox file types (`ALLOWED_MIME_TYPES`).
pub fn check_capture_image(meta: &CaptureImageMeta) -> Result<(), StorageError> {
    if !(1..=255).contains(&units(&meta.filename)) {
        return Err(invalid("filename must be 1 to 255 characters"));
    }
    if type_for_mime(&meta.mime_type).is_none() {
        return Err(invalid(format!(
            "Unsupported file type: {}",
            meta.mime_type
        )));
    }
    if let Some(tags) = &meta.tags {
        if tags.len() > 20 {
            return Err(invalid("at most 20 tags"));
        }
        if tags.iter().any(|tag| units(tag) > 50) {
            return Err(invalid("a tag is at most 50 characters"));
        }
    }
    if let Some(source) = &meta.source
        && !CAPTURE_SOURCES.contains(&source.as_str())
    {
        return Err(invalid(format!("`{source}` is not a capture source")));
    }
    Ok(())
}

impl InboxItems {
    /// `captureImageItem` after [`check_capture_image`]. `inspect` is
    /// `processInboxImageAttachment` over the stored file's absolute path, asked only for an
    /// image: `None` (logged by the caller) keeps the plain file metadata and no thumbnail.
    pub fn capture_image(
        &self,
        meta: CaptureImageMeta,
        data: &[u8],
        inspect: impl FnOnce(PathBuf) -> Option<InboxImage>,
    ) -> CaptureResponse {
        if data.is_empty() {
            return CaptureResponse::refused("Empty file data".to_owned());
        }
        let id = self.inbox.new_id();
        let path = match store_attachment(
            &self.vault,
            &self.inbox,
            &id,
            data,
            &meta.filename,
            &meta.mime_type,
        ) {
            Ok(path) => path,
            Err(error) => return CaptureResponse::refused(error),
        };
        let mut metadata = None;
        let mut thumbnail_path = None;
        if IMAGE_TYPES.contains(&meta.mime_type.as_str())
            && let Some(image) = inspect(self.vault.join(&path))
        {
            metadata = Some(
                json!({
                    "format": image.format,
                    "width": image.width,
                    "height": image.height,
                    "hasExif": image.has_exif,
                })
                .to_string(),
            );
            thumbnail_path = image
                .thumbnail_jpeg
                .and_then(|jpeg| self.store_thumbnail(&id, &jpeg));
        }
        let captured = self.inbox.capture_file(
            id.clone(),
            meta.mime_type,
            meta.filename,
            data.len() as u64,
            path,
            thumbnail_path,
            metadata,
            meta.source,
        );
        if let Err(error) = captured {
            return CaptureResponse::refused(error.to_string());
        }
        // The file is stored: a tag that is not written is logged, never a refusal.
        for tag in meta.tags.unwrap_or_default() {
            if let Err(error) = self.inbox.add_tag(id.clone(), tag) {
                tracing::warn!(scope = "Inbox", %error, "a file capture's tag was not stored");
            }
        }
        let response = match self.inbox.get(id) {
            Ok(Some(record)) => CaptureResponse {
                success: true,
                item: Some(self.shape().item(record)),
                error: None,
                duplicate: None,
                existing_item: None,
            },
            Ok(None) => CaptureResponse::refused("Failed to create item".to_owned()),
            Err(error) => CaptureResponse::refused(error.to_string()),
        };
        self.indexed(response)
    }

    /// `storeThumbnail`: `thumbnail.jpg` in the item's folder. A thumbnail that is not written is
    /// logged and left out, as Electron keeps the capture without one.
    fn store_thumbnail(&self, id: &str, jpeg: &[u8]) -> Option<String> {
        let rel = format!("attachments/inbox/{id}/thumbnail.jpg");
        std::fs::write(self.vault.join(&rel), jpeg)
            .inspect_err(|error| {
                tracing::warn!(scope = "Inbox", %error, "a capture's thumbnail was not stored");
            })
            .ok()
            .map(|()| rel)
    }
}

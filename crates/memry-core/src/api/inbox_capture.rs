//! Desktop's text and link captures with their tags, and a link's metadata
//! retry. Not exported over UniFFI: only the desktop shell sends tags with a
//! capture (`CaptureTextSchema.tags`, `CaptureLinkSchema.tags`) and retries a
//! link's metadata (`inbox:retry-metadata`), and only its imports bring links in.

use crate::api::errors::StorageError;
use crate::api::inbox::Inbox;
use crate::api::inbox_records::InboxItemRecord;
use crate::api::inbox_write::InboxCaptureOutcome;
use crate::domain::inbox::write;

impl Inbox {
    /// [`write::import_link`]: an imported link and its tags, written as the import gave them.
    pub fn import_link(&self, link: write::ImportedLink) -> Result<InboxItemRecord, StorageError> {
        self.item(move |conn, device, now| write::import_link(conn, &link, device, now))
    }

    /// [`Inbox::capture_text`] with `tags` written in the same transaction,
    /// as desktop's `insertItemWithTags` does.
    pub fn capture_text_tagged(
        &self,
        content: String,
        title: Option<String>,
        capture_source: Option<String>,
        tags: Vec<String>,
        force: bool,
    ) -> Result<InboxCaptureOutcome, StorageError> {
        self.write(move |conn, device, now| {
            Ok(write::capture_text_tagged(
                conn,
                &content,
                title.as_deref(),
                capture_source.as_deref(),
                &tags,
                force,
                device,
                now,
            )?
            .into())
        })
    }

    /// [`Inbox::capture_link`] with `tags` written in the same transaction.
    pub fn capture_link_tagged(
        &self,
        url: String,
        capture_source: Option<String>,
        tags: Vec<String>,
        force: bool,
    ) -> Result<InboxCaptureOutcome, StorageError> {
        self.write(move |conn, device, now| {
            Ok(write::capture_link_tagged(
                conn,
                &url,
                capture_source.as_deref(),
                &tags,
                force,
                device,
                now,
            )?
            .into())
        })
    }

    /// The link is `pending` again and its metadata job queued, attempts reset,
    /// in one transaction (`write::requeue_link`).
    pub fn requeue_link(&self, id: String) -> Result<InboxItemRecord, StorageError> {
        self.item(move |conn, device, now| write::requeue_link(conn, &id, device, now))
    }
}

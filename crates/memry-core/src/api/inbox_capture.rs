//! Desktop's text capture with its tags. Not exported over UniFFI: only the
//! desktop shell sends tags with a text capture (`CaptureTextSchema.tags`).

use crate::api::errors::StorageError;
use crate::api::inbox::Inbox;
use crate::api::inbox_write::InboxCaptureOutcome;
use crate::domain::inbox::write;

impl Inbox {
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
}

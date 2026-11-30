//! Desktop's capture edit: title and body in one write. Not exported over
//! UniFFI: iOS edits one field at a time ([`Inbox::rename`],
//! [`Inbox::set_content`]).

use crate::api::errors::StorageError;
use crate::api::inbox::Inbox;
use crate::api::inbox_records::InboxItemRecord;
use crate::domain::inbox::write;

impl Inbox {
    /// `handleUpdate`: `title` and `content` (when given) in one transaction,
    /// with one clock tick and `modifiedAt`, as desktop's single `UPDATE` does.
    /// Neither given still touches `modifiedAt`.
    pub fn update(
        &self,
        id: String,
        title: Option<String>,
        content: Option<String>,
    ) -> Result<InboxItemRecord, StorageError> {
        self.item(move |conn, device, now| {
            write::update(
                conn,
                &id,
                title.as_deref(),
                content.as_deref().map(Some),
                device,
                now,
            )
        })
    }
}

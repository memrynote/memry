//! The core's half of desktop's `convertToReminder`: desktop makes the reminder's note as a
//! vault file first, so only the reminder and the capture's filed mark are written here, and
//! they commit together.

use crate::api::errors::StorageError;
use crate::api::inbox::Inbox;
use crate::domain::inbox::convert;

impl Inbox {
    /// [`convert::remind_filed_note`]: the reminder on `note_id` and the capture filed to
    /// `note_path`, in one transaction. Returns the reminder id.
    pub fn remind_filed_note(
        &self,
        id: String,
        note_id: String,
        note_path: String,
        remind_at: String,
        title: String,
    ) -> Result<String, StorageError> {
        self.write(move |conn, device, now| {
            convert::remind_filed_note(
                conn, &id, &note_id, &note_path, &remind_at, &title, device, now,
            )
        })
    }
}

//! A source's pull failed. The desktop shell stores the failure's text as the synced `lastError`
//! (`recordSyncError` / CalDAV `recordFailure`). Not exported: the phone keeps
//! `provider_source_error`, whose caller sends a bare code (`"pull"`) and leaves `lastError` alone.

use crate::api::calendar::VaultCalendar;
use crate::api::errors::StorageError;
use crate::domain::calendar_items::providers::google;

/// `message.slice(0, 200)`: the first 200 UTF-16 units. A character the cut would split is left
/// out, where JS keeps half of its surrogate pair.
fn first_200_units(text: &str) -> String {
    let mut units = 0;
    text.chars()
        .take_while(|c| {
            units += c.len_utf16();
            units <= 200
        })
        .collect()
}

impl VaultCalendar {
    /// The synced row says the pull failed and `lastError` carries `error`, cut as Electron cuts it.
    pub fn provider_source_failed(
        &self,
        source_id: String,
        error: &str,
    ) -> Result<(), StorageError> {
        self.mark_source_error(source_id, Some(first_200_units(error)))
    }

    /// The row's status becomes `error`; `last_error` `None` leaves `lastError` as it is.
    pub(super) fn mark_source_error(
        &self,
        source_id: String,
        last_error: Option<String>,
    ) -> Result<(), StorageError> {
        self.write(move |conn, device, now| {
            let (cursor, archived): (Option<String>, Option<String>) = conn
                .query_row(
                    "SELECT sync_cursor, archived_at FROM calendar_sources WHERE id = ?1",
                    [&source_id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .map_err(crate::domain::notes::failed)?;
            // A disconnect archived the source while its pass was out: the row stays as the
            // disconnect left it, as a pull that lands then takes nothing (`rereadSyncableSource`).
            if archived.is_some() {
                return Ok(());
            }
            google::set_source_cursor(
                conn,
                &source_id,
                cursor.as_deref(),
                "error",
                last_error.as_deref().map(Some),
                device,
                now,
            )
        })
    }
}

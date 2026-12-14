//! `NoteOpens`: the notes and journal days this device opened, Quick Open's
//! list before anything is typed. The rules (cap, dedupe, liveness, the
//! recently-modified fallback) are [`crate::domain::search::opens`]'s.

use crate::api::errors::StorageError;
use crate::api::search::SearchResult;
use crate::domain::search::opens;
use crate::storage::Db;

/// One listed item and when it was opened (last modified, for the
/// fallback), in epoch milliseconds.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct NoteOpen {
    pub result: SearchResult,
    pub opened_at: i64,
}

/// Opened notes over one opened vault. Reads only `data.db`.
#[derive(uniffi::Object)]
pub struct NoteOpens {
    data: Db,
}

impl NoteOpens {
    /// Built by [`crate::api::vault::Vault::note_opens`].
    pub(crate) fn over(data: Db) -> Self {
        Self { data }
    }
}

#[uniffi::export]
impl NoteOpens {
    /// Records that the note or journal day `id` was opened.
    pub fn record(&self, id: String, title: String) -> Result<(), StorageError> {
        self.data
            .call_blocking(move |data| opens::record(data, &id, &title, now_ms()))
    }

    /// The opened items still live, newest first, at most thirty, shaped as
    /// search results; the most recently modified notes while there are none.
    pub fn list(&self) -> Result<Vec<NoteOpen>, StorageError> {
        self.data.call_blocking(|data| {
            Ok(opens::list(data)?
                .into_iter()
                .map(|opened| NoteOpen {
                    result: SearchResult::from(opened.hit),
                    opened_at: opened.opened_at,
                })
                .collect())
        })
    }
}

/// Wall clock, in epoch milliseconds (data-model §A.6).
fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or_default()
}

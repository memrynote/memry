//! Reads only the desktop shell makes, so not exported over UniFFI: the source URLs behind
//! desktop's capture patterns (`handleGetPatterns` `topDomains`) and the archive page.

use crate::api::errors::StorageError;
use crate::api::inbox::Inbox;
use crate::api::inbox_records::InboxItemRecord;
use crate::domain::inbox;
use crate::domain::notes::failed;

impl Inbox {
    /// The non-empty `source_url` of every live capture created at or after `since_ms`, oldest
    /// first.
    pub fn source_urls_since(&self, since_ms: i64) -> Result<Vec<String>, StorageError> {
        self.db.read_blocking(move |conn| {
            let mut statement = conn
                .prepare(
                    "SELECT source_url FROM inbox_items
                      WHERE deleted_at IS NULL AND created_at >= ?1
                        AND source_url IS NOT NULL AND source_url != ''
                      ORDER BY created_at, id",
                )
                .map_err(failed)?;
            let rows = statement
                .query_map([since_ms], |row| row.get::<_, String>(0))
                .map_err(failed)?;
            rows.collect::<Result<Vec<_>, _>>().map_err(failed)
        })
    }

    /// `handleListArchived`: one page of archived captures and the count of every match, read
    /// together. `search` is matched untrimmed, as desktop's `'%' + search + '%'`; iOS's
    /// [`Inbox::archived`] trims it.
    pub fn archived_page(
        &self,
        search: Option<String>,
        limit: i64,
        offset: i64,
    ) -> Result<(Vec<InboxItemRecord>, i64), StorageError> {
        self.db.read_blocking(move |conn| {
            let search = search.as_deref();
            let rows = inbox::archived_matching(conn, search, limit, offset)?;
            let total = inbox::archived_count(conn, search)?;
            Ok((rows.into_iter().map(InboxItemRecord::from).collect(), total))
        })
    }
}

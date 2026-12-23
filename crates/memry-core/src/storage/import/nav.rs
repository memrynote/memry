//! The device-local navigation state of the import: the recently opened trail, the search
//! sheet's recents and the graph view's saved layouts. Each is written through its owner, so the
//! owner's cap, order and key rules hold for imported rows as for new ones. Nothing here syncs.

use super::{ImportWriter, failed};
use crate::api::errors::StorageError;
use crate::domain::graph::layouts;
use crate::domain::recently_opened;
use crate::domain::search::recents;
use crate::domain::search::{HitKind, MatchKind, SearchHit};
use crate::storage::nested_tx;

/// One `recently_opened` row; `opened_at` in epoch ms.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportOpened {
    pub item_type: String,
    pub item_id: String,
    pub opened_at: i64,
}

/// One search recent; `visited_at` in epoch ms.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportSearchRecent {
    /// `note`, `journal`, `task` or `inbox`.
    pub item_type: String,
    pub item_id: String,
    pub title: String,
    pub query: String,
    pub icon: Option<String>,
    pub visited_at: i64,
}

/// One saved graph layout; `layout_json` as stored, read or not; `updated_at` in epoch ms.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportGraphLayout {
    pub view_key: String,
    pub layout_json: String,
    pub updated_at: i64,
}

impl ImportWriter {
    /// Records `rows` in order through [`recently_opened::record`], so pass them oldest first.
    /// Returns how many rows the trail holds after its cap.
    pub fn put_recently_opened(&mut self, rows: &[ImportOpened]) -> Result<u64, StorageError> {
        let tx = nested_tx::begin(&self.data).map_err(failed)?;
        for row in rows {
            recently_opened::record(&tx, &row.item_type, &row.item_id, row.opened_at)?;
        }
        let kept = count(&tx, "recently_opened")?;
        tx.commit().map_err(failed)?;
        Ok(kept)
    }

    /// Records `rows` in order through [`recents::record`] under `cap`, so pass them oldest
    /// first. Returns how many recents the table holds after the cap.
    pub fn put_search_recents(
        &mut self,
        rows: &[ImportSearchRecent],
        cap: u32,
    ) -> Result<u64, StorageError> {
        let tx = nested_tx::begin(&self.data).map_err(failed)?;
        for row in rows {
            let kind = match row.item_type.as_str() {
                "note" => HitKind::Note {
                    emoji: None,
                    icon_color: None,
                    folder_path: None,
                },
                // `record` stores the type only; a reader resolves the date.
                "journal" => HitKind::Journal {
                    date: String::new(),
                },
                "task" => HitKind::Task,
                "inbox" => HitKind::Inbox,
                other => {
                    return Err(StorageError::Invalid {
                        what: format!("not a search recent type: {other}"),
                    });
                }
            };
            let hit = SearchHit {
                id: row.item_id.clone(),
                title: row.title.clone(),
                kind,
                score: 0.0,
                snippet: Vec::new(),
                match_kind: MatchKind::Body,
                matched_name: None,
            };
            recents::record(
                &tx,
                &hit,
                &row.query,
                row.icon.as_deref(),
                cap,
                row.visited_at,
            )?;
        }
        let kept = count(&tx, "search_recents")?;
        tx.commit().map_err(failed)?;
        Ok(kept)
    }

    /// Stores each layout through [`layouts::put_stored`], which refuses a view key the graph
    /// would refuse.
    pub fn put_graph_layouts(&mut self, rows: &[ImportGraphLayout]) -> Result<(), StorageError> {
        let tx = nested_tx::begin(&self.data).map_err(failed)?;
        for row in rows {
            layouts::put_stored(&tx, &row.view_key, &row.layout_json, row.updated_at)?;
        }
        tx.commit().map_err(failed)
    }
}

fn count(conn: &rusqlite::Connection, table: &str) -> Result<u64, StorageError> {
    conn.query_row(&format!("SELECT count(*) FROM {table}"), [], |row| {
        row.get::<_, i64>(0)
    })
    .map(|n| n as u64)
    .map_err(failed)
}

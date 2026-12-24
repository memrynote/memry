//! Readwise's device-local state (data migration 0039): the book-to-note links with their ids,
//! the highlight index as stored, and the run state Electron kept as `readwise.<key>` settings
//! rows. None syncs. The run state goes through [`readwise::set_run_state`], the one writer the
//! desktop run state uses.

use rusqlite::params;

use super::{ImportWriter, failed};
use crate::api::errors::StorageError;
use crate::domain::readwise;
use crate::storage::nested_tx;

/// One `readwise_links` row, id kept; `updated_at` in epoch ms.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportReadwiseLink {
    pub id: i64,
    pub readwise_book_id: Option<i64>,
    pub reader_document_id: Option<String>,
    pub note_id: String,
    pub state: String,
    pub updated_at: i64,
}

/// One `readwise_highlights` row as Electron stored it: the dates ISO text, `deleted` 0 or 1.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportReadwiseHighlight {
    pub highlight_id: i64,
    pub book_id: i64,
    pub highlighted_at: Option<String>,
    pub created_at: Option<String>,
    pub deleted: i64,
}

/// One run-state row: `key` without its `readwise.` prefix, `value` the stored text,
/// `modified_at` in epoch ms.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportReadwiseRunState {
    pub key: String,
    pub value: String,
    pub modified_at: i64,
}

impl ImportWriter {
    pub fn put_readwise_links(&mut self, rows: &[ImportReadwiseLink]) -> Result<(), StorageError> {
        let tx = nested_tx::begin(&self.data).map_err(failed)?;
        for row in rows {
            tx.execute(
                "INSERT INTO readwise_links
                   (id, readwise_book_id, reader_document_id, note_id, state, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    row.id,
                    row.readwise_book_id,
                    row.reader_document_id,
                    row.note_id,
                    row.state,
                    row.updated_at
                ],
            )
            .map_err(failed)?;
        }
        tx.commit().map_err(failed)
    }

    pub fn put_readwise_highlights(
        &mut self,
        rows: &[ImportReadwiseHighlight],
    ) -> Result<(), StorageError> {
        let tx = nested_tx::begin(&self.data).map_err(failed)?;
        for row in rows {
            tx.execute(
                "INSERT INTO readwise_highlights
                   (highlight_id, book_id, highlighted_at, created_at, deleted)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    row.highlight_id,
                    row.book_id,
                    row.highlighted_at,
                    row.created_at,
                    row.deleted
                ],
            )
            .map_err(failed)?;
        }
        tx.commit().map_err(failed)
    }

    pub fn put_readwise_run_state(
        &mut self,
        rows: &[ImportReadwiseRunState],
    ) -> Result<(), StorageError> {
        let tx = nested_tx::begin(&self.data).map_err(failed)?;
        for row in rows {
            readwise::set_run_state(&tx, &row.key, Some(&row.value), row.modified_at)?;
        }
        tx.commit().map_err(failed)
    }
}

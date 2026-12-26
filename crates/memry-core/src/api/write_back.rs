//! `WriteBackReader`: what the desktop write-back (Step 12e-3) reads from the core for a
//! note's file. Reached from [`crate::api::vault::Vault::write_back`]. Not exported over
//! UniFFI: iOS has no vault files. The rules are in [`crate::domain::write_back`]. Every
//! method blocks; the shell runs them off the async runtime.

use crate::api::errors::StorageError;
use crate::crdt::errors::CrdtError;
use crate::domain::note_files::LogMark;
use crate::domain::notes::{self, journal_day};
use crate::domain::write_back::{self, BodyRead, FirstFileBody};
use crate::markdown::convert::EmbedResolver;
use crate::markdown::convert::api::Converter;
use crate::storage::Db;

pub struct WriteBackReader {
    db: Db,
}

impl WriteBackReader {
    pub(crate) fn over(db: Db) -> Self {
        Self { db }
    }

    /// [`write_back::body_for_file`].
    pub fn body(
        &self,
        converter: &Converter,
        note_id: &str,
        note_path: &str,
        file_body: Option<&str>,
        embeds: &dyn EmbedResolver,
    ) -> Result<BodyRead, CrdtError> {
        self.db
            .call_blocking(move |conn| {
                Ok(write_back::body_for_file(
                    conn, converter, note_id, note_path, file_body, embeds,
                ))
            })
            .map_err(CrdtError::from)?
    }

    /// [`write_back::body_for_first_file`].
    pub fn first_body(
        &self,
        converter: &Converter,
        note_id: &str,
        note_path: &str,
        embeds: &dyn EmbedResolver,
    ) -> Result<FirstFileBody, CrdtError> {
        self.db
            .call_blocking(move |conn| {
                Ok(write_back::body_for_first_file(
                    conn, converter, note_id, note_path, embeds,
                ))
            })
            .map_err(CrdtError::from)?
    }

    /// [`write_back::body_mark`].
    pub fn body_mark(&self, note_id: &str) -> Result<LogMark, CrdtError> {
        self.db
            .call_blocking(move |conn| Ok(write_back::body_mark(conn, note_id)))
            .map_err(CrdtError::from)?
    }

    /// [`write_back::text_moved_since_stamp`].
    pub fn text_moved_since_stamp(
        &self,
        converter: &Converter,
        note_id: &str,
    ) -> Result<Option<bool>, CrdtError> {
        self.db
            .call_blocking(move |conn| {
                Ok(write_back::text_moved_since_stamp(conn, converter, note_id))
            })
            .map_err(CrdtError::from)?
    }

    /// [`write_back::keep_replaced`].
    pub fn keep_replaced(
        &self,
        note_id: &str,
        content: &str,
        body: &str,
    ) -> Result<bool, StorageError> {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX));
        self.db.call_blocking(move |conn| {
            Ok(write_back::keep_replaced(conn, note_id, content, body, now))
        })?
    }

    /// [`write_back::keep_outside_write`].
    pub fn keep_outside_write(
        &self,
        note_id: &str,
        content: &str,
        body: &str,
    ) -> Result<bool, StorageError> {
        let now = crate::api::tasks_write::now_ms();
        self.db.call_blocking(move |conn| {
            Ok(write_back::keep_outside_write(
                conn, note_id, content, body, now,
            ))
        })?
    }

    /// [`write_back::keep_restore_point`].
    pub fn keep_restore_point(
        &self,
        note_id: &str,
        content: &str,
        body: &str,
    ) -> Result<(), StorageError> {
        let now = crate::api::tasks_write::now_ms();
        self.db.call_blocking(move |conn| {
            Ok(write_back::keep_restore_point(
                conn, note_id, content, body, now,
            ))
        })?
    }

    /// [`notes::stamp_body_edit`]: an edit made in this app reached the note's file.
    pub fn stamp_body_edit(&self, note_id: &str) -> Result<bool, StorageError> {
        let now = crate::api::tasks_write::now_ms();
        self.db
            .call_blocking(move |conn| notes::stamp_body_edit(conn, note_id, now))
    }

    /// [`write_back::title`].
    pub fn title(&self, note_id: &str) -> Result<Option<String>, StorageError> {
        self.db
            .read_blocking(move |conn| write_back::title(conn, note_id))
    }

    /// [`journal_day::file_date`].
    pub fn file_date(&self, id: &str) -> Result<Option<String>, StorageError> {
        self.db
            .read_blocking(move |conn| journal_day::file_date(conn, id))
    }
}

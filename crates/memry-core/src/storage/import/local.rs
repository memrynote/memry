//! Device-local rows of the import that are no sync records: an Inbox capture's tags, its
//! pending file upload, its background jobs and the feedback on filing suggestions (Step 27),
//! and the events of a calendar feed
//! each device fetches itself (spec 007 §5 F1), and the calendars of a device-only provider.
//! Nothing here reaches `sync_items` or the outbox.
//! Also Electron's local settings rows into `local_settings` and the two `meta` keys Electron
//! keeps in its settings table. Neither syncs.

use rusqlite::params;

use super::{ImportWriter, failed};
use crate::api::errors::StorageError;
use crate::storage::{nested_tx, tag_folds};

/// One `inbox_item_tags` row; `created_at` in epoch ms.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportInboxTag {
    pub item_id: String,
    pub tag: String,
    pub created_at: i64,
}

/// One `inbox_attachment_uploads` row: a capture's file still waiting to upload.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportInboxUpload {
    pub item_id: String,
    pub created_at: i64,
}

/// One `inbox_jobs` row as `domain::inbox::jobs` stores it; instants in epoch ms.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportInboxJob {
    pub id: String,
    pub item_id: String,
    pub job_type: String,
    pub status: String,
    pub attempts: i64,
    pub max_attempts: i64,
    pub next_run_at: i64,
    pub last_error: Option<String>,
    pub started_at: Option<i64>,
    pub completed_at: Option<i64>,
    pub created_at: i64,
    pub updated_at: i64,
}

/// One `inbox_suggestion_feedback` row (`domain::inbox::feedback`): `accepted` 0 or 1, the tag
/// columns JSON text, `created_at` epoch ms.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportSuggestionFeedback {
    pub id: String,
    pub item_id: String,
    pub item_type: String,
    pub suggested_to: String,
    pub actual_to: String,
    pub accepted: bool,
    pub confidence: i64,
    pub suggested_tags: String,
    pub actual_tags: String,
    pub created_at: i64,
}

/// One `calendar_local_events` row: an event of a device-local mirror. Time columns are the
/// verbatim ISO text, JSON columns the stored text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportLocalEvent {
    pub id: String,
    pub source_id: String,
    pub remote_event_id: String,
    pub title: String,
    pub description: Option<String>,
    pub location: Option<String>,
    pub start_at: String,
    pub end_at: Option<String>,
    pub timezone: Option<String>,
    pub is_all_day: bool,
    pub status: String,
    pub recurrence_rule: Option<String>,
    pub attendees: Option<String>,
    pub reminders: Option<String>,
    pub conference_data: Option<String>,
    pub raw_payload: Option<String>,
    pub modified_at: Option<i64>,
}

/// One Electron `settings` row that stays on the device, under its Electron key and value.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportLocalSetting {
    pub key: String,
    pub value: String,
    /// Electron's `modified_at` in epoch ms.
    pub updated_at: i64,
}

impl ImportWriter {
    /// Writes `tags` in order and returns how many were stored: a tag already on the item (the
    /// core key ignores case, as Electron's `NOCASE` column compares) keeps the first one.
    pub fn put_inbox_tags(&mut self, tags: &[ImportInboxTag]) -> Result<u64, StorageError> {
        let tx = nested_tx::begin(&self.data).map_err(failed)?;
        let mut stored = 0;
        for tag in tags {
            stored += tx
                .execute(
                    "INSERT OR IGNORE INTO inbox_item_tags (item_id, tag, created_at)
                     VALUES (?1, ?2, ?3)",
                    params![tag.item_id, tag.tag, tag.created_at],
                )
                .map_err(failed)? as u64;
            tag_folds::settle_one(&tx, tag_folds::SOURCE_INBOX, &tag.item_id, &tag.tag)?;
        }
        tx.commit().map_err(failed)?;
        Ok(stored)
    }

    pub fn put_inbox_uploads(&mut self, uploads: &[ImportInboxUpload]) -> Result<(), StorageError> {
        let tx = nested_tx::begin(&self.data).map_err(failed)?;
        for upload in uploads {
            tx.execute(
                "INSERT INTO inbox_attachment_uploads (item_id, created_at) VALUES (?1, ?2)",
                params![upload.item_id, upload.created_at],
            )
            .map_err(failed)?;
        }
        tx.commit().map_err(failed)
    }

    /// Writes `jobs` with no current run (`run_id` NULL). A second job for one (capture, type)
    /// fails the call: the caller keeps one per pair, as `jobs::enqueue` does.
    pub fn put_inbox_jobs(&mut self, jobs: &[ImportInboxJob]) -> Result<(), StorageError> {
        let tx = nested_tx::begin(&self.data).map_err(failed)?;
        for job in jobs {
            tx.execute(
                "INSERT INTO inbox_jobs (id, item_id, type, status, run_id, attempts,
                   max_attempts, next_run_at, last_error, started_at, completed_at, created_at,
                   updated_at)
                 VALUES (?1, ?2, ?3, ?4, NULL, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                params![
                    job.id,
                    job.item_id,
                    job.job_type,
                    job.status,
                    job.attempts,
                    job.max_attempts,
                    job.next_run_at,
                    job.last_error,
                    job.started_at,
                    job.completed_at,
                    job.created_at,
                    job.updated_at,
                ],
            )
            .map_err(failed)?;
        }
        tx.commit().map_err(failed)
    }

    pub fn put_suggestion_feedback(
        &mut self,
        rows: &[ImportSuggestionFeedback],
    ) -> Result<(), StorageError> {
        let tx = nested_tx::begin(&self.data).map_err(failed)?;
        for f in rows {
            tx.execute(
                "INSERT INTO inbox_suggestion_feedback (id, item_id, item_type, suggested_to,
                   actual_to, accepted, confidence, suggested_tags, actual_tags, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                params![
                    f.id,
                    f.item_id,
                    f.item_type,
                    f.suggested_to,
                    f.actual_to,
                    f.accepted,
                    f.confidence,
                    f.suggested_tags,
                    f.actual_tags,
                    f.created_at,
                ],
            )
            .map_err(failed)?;
        }
        tx.commit().map_err(failed)
    }

    pub fn put_local_events(&mut self, events: &[ImportLocalEvent]) -> Result<(), StorageError> {
        let tx = nested_tx::begin(&self.data).map_err(failed)?;
        for e in events {
            tx.execute(
                "INSERT INTO calendar_local_events (id, source_id, remote_event_id, title,
                   description, location, start_at, end_at, timezone, is_all_day, status,
                   recurrence_rule, attendees, reminders, conference_data, raw_payload,
                   modified_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16,
                   ?17)",
                params![
                    e.id,
                    e.source_id,
                    e.remote_event_id,
                    e.title,
                    e.description,
                    e.location,
                    e.start_at,
                    e.end_at,
                    e.timezone,
                    e.is_all_day,
                    e.status,
                    e.recurrence_rule,
                    e.attendees,
                    e.reminders,
                    e.conference_data,
                    e.raw_payload,
                    e.modified_at,
                ],
            )
            .map_err(failed)?;
        }
        tx.commit().map_err(failed)
    }

    /// Records the calendars of a provider whose sources never leave the device, as
    /// `(provider, remote_id)`, so routing still finds their provider (`calendar_device_calendars`).
    pub fn put_device_calendars(
        &mut self,
        calendars: &[(String, String)],
    ) -> Result<(), StorageError> {
        let tx = nested_tx::begin(&self.data).map_err(failed)?;
        for (provider, remote_id) in calendars {
            tx.execute(
                "INSERT OR IGNORE INTO calendar_device_calendars (provider, remote_id)
                 VALUES (?1, ?2)",
                params![provider, remote_id],
            )
            .map_err(failed)?;
        }
        tx.commit().map_err(failed)
    }

    /// Writes `rows` into `local_settings` verbatim, in one transaction.
    pub fn put_local_settings(&mut self, rows: &[ImportLocalSetting]) -> Result<(), StorageError> {
        let tx = nested_tx::begin(&self.data).map_err(failed)?;
        for row in rows {
            tx.execute(
                "INSERT INTO local_settings (key, value, updated_at) VALUES (?1, ?2, ?3)",
                params![row.key, row.value, row.updated_at],
            )
            .map_err(failed)?;
        }
        tx.commit().map_err(failed)
    }

    /// Writes one `meta` row. A staged pair is new, so a key written twice is a defect of the
    /// caller and fails.
    pub fn put_meta(&mut self, key: &str, value: &str) -> Result<(), StorageError> {
        self.data
            .execute(
                "INSERT INTO meta (key, value) VALUES (?1, ?2)",
                params![key, value],
            )
            .map(drop)
            .map_err(failed)
    }
}

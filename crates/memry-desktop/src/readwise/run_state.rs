//! The device-local run state of `sync-state.ts`, over `readwise_run_state` (data migration
//! 0039). Keys and value text are desktop's (`readwise.<key>` there), so Step 36 copies the
//! rows unchanged. A value that does not parse costs a retry or a display, never a note: it is
//! logged and read as absent, as desktop does.

use std::collections::BTreeMap;
use std::sync::{Mutex, MutexGuard, PoisonError};

use memry_core::api::errors::StorageError;
use memry_core::api::readwise::ReadwiseStore;
use serde::{Deserialize, Serialize};

const CURSOR: &str = "cursor";
const RETRY_LIST: &str = "retryList";
const FULL_PASS: &str = "fullPass";
const LAST_RUN: &str = "lastRun";
const LAST_FULL_READ: &str = "lastFullRead";
const ERROR_TOAST: &str = "errorToastShown";
const READER_CURSOR: &str = "readerCursor";
pub(crate) const HIGHLIGHT_INDEX: &str = "highlightIndex";
pub(crate) const JOURNAL_PENDING: &str = "journalPending";

const SCOPE: &str = "ReadwiseState";

pub(super) const COVER_COPY_FAILED: &str = "Could not copy the initial Readwise cover for note ";

pub(super) fn cover_copy_failed(note_id: &str) -> String {
    format!("{COVER_COPY_FAILED}{note_id}")
}

/// A book the next run fetches by id (`RetryEntry`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RetryEntry {
    pub readwise_book_id: i64,
    pub reason: String,
    pub attempts: u32,
}

/// `ReadwiseRunCounts`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct RunCounts {
    pub books: u64,
    pub added: u64,
    pub updated: u64,
    pub appended: u64,
    pub deferred: u64,
    pub failed: u64,
    pub highlights: u64,
}

/// The error that parked the schedule (`AttentionKind`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Attention {
    InvalidToken,
    SubscriptionExpired,
}

/// `LastRun`. `attention` and `counts` are absent in a value an older build wrote.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LastRun {
    pub at: String,
    pub needs_attention: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attention: Option<Attention>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub counts: Option<RunCounts>,
}

/// Journal days still owed a write, `date -> book id -> arrivals` (`JournalPending`, #3476).
pub type JournalPending = BTreeMap<String, BTreeMap<String, u64>>;

/// `JournalPendingSchema`: a value with a count below 1 does not parse. A bad value costs this
/// device's pending journal lines, never a note.
pub(crate) fn parse_journal_pending(raw: Option<&str>) -> JournalPending {
    let Some(raw) = raw else {
        return JournalPending::new();
    };
    match serde_json::from_str::<JournalPending>(raw) {
        Ok(pending) if pending.values().flat_map(BTreeMap::values).all(|n| *n >= 1) => pending,
        _ => {
            tracing::warn!(
                scope = SCOPE,
                "dropping an unreadable Readwise journalPending"
            );
            JournalPending::new()
        }
    }
}

/// `setJournalPending`'s text: `None` deletes the key once nothing is owed.
pub(crate) fn journal_pending_text(pending: &JournalPending) -> Option<String> {
    (!pending.is_empty()).then(|| serde_json::to_string(pending).unwrap_or_default())
}

/// Held across `claimErrorToast`'s read and write, and across a run's end of the episode:
/// Electron's claim ran on one thread; here every status change asks from its own blocking
/// thread, and two concurrent asks each read no flag and both showed the toast (#7460).
static TOAST_EPISODE: Mutex<()> = Mutex::new(());

fn toast_lock() -> MutexGuard<'static, ()> {
    TOAST_EPISODE.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The run state of the open vault.
pub struct RunState {
    store: ReadwiseStore,
}

impl RunState {
    pub fn new(store: ReadwiseStore) -> Self {
        Self { store }
    }

    fn get(&self, key: &str) -> Result<Option<String>, StorageError> {
        self.store.run_state(key)
    }

    fn set(&self, key: &str, value: Option<&str>) -> Result<(), StorageError> {
        self.store.set_run_state(key, value)
    }

    fn json<T: for<'de> Deserialize<'de>>(&self, key: &str) -> Result<Option<T>, StorageError> {
        let Some(raw) = self.get(key)? else {
            return Ok(None);
        };
        match serde_json::from_str(&raw) {
            Ok(value) => Ok(Some(value)),
            Err(error) => {
                tracing::warn!(
                    scope = SCOPE,
                    key,
                    "dropping an unreadable Readwise {key}: {error}"
                );
                Ok(None)
            }
        }
    }

    fn put_json<T: Serialize>(&self, key: &str, value: &T) -> Result<(), StorageError> {
        let text = serde_json::to_string(value).map_err(|error| StorageError::Failed {
            what: error.to_string(),
        })?;
        self.set(key, Some(&text))
    }

    /// The newest highlight `updated_at` the last completed run applied, minus one second.
    pub fn cursor(&self) -> Result<Option<String>, StorageError> {
        self.get(CURSOR)
    }

    pub fn set_cursor(&self, cursor: &str) -> Result<(), StorageError> {
        self.set(CURSOR, Some(cursor))
    }

    pub fn retry_list(&self) -> Result<Vec<RetryEntry>, StorageError> {
        let list: Option<Vec<RetryEntry>> = self.json(RETRY_LIST)?;
        // `z.number().int().min(1)`: a list with a zero count does not parse in desktop either.
        Ok(match list {
            Some(list) if list.iter().all(|entry| entry.attempts >= 1) => list,
            Some(_) => {
                tracing::warn!(scope = SCOPE, "dropping an unreadable Readwise retryList");
                Vec::new()
            }
            None => Vec::new(),
        })
    }

    pub(super) fn owes_cover(&self, book_id: i64, note_id: &str) -> Result<bool, StorageError> {
        Ok(self.retry_list()?.iter().any(|entry| {
            entry.readwise_book_id == book_id
                && entry.reason.strip_prefix(COVER_COPY_FAILED) == Some(note_id)
        }))
    }

    /// A later cancellation, busy note or staging error must not erase the original
    /// copy failure. Only that reason authorizes finishing creation on the same note.
    pub fn add_retry(&self, book_id: i64, reason: &str) -> Result<(), StorageError> {
        let mut list = self.retry_list()?;
        match list
            .iter_mut()
            .find(|entry| entry.readwise_book_id == book_id)
        {
            Some(entry) => {
                if !entry.reason.starts_with(COVER_COPY_FAILED)
                    || reason.starts_with(COVER_COPY_FAILED)
                {
                    entry.reason = reason.to_owned();
                }
                entry.attempts = entry.attempts.saturating_add(1);
            }
            None => list.push(RetryEntry {
                readwise_book_id: book_id,
                reason: reason.to_owned(),
                attempts: 1,
            }),
        }
        self.put_json(RETRY_LIST, &list)
    }

    /// `removeRetry`; the key goes with the last entry.
    pub fn remove_retry(&self, book_id: i64) -> Result<(), StorageError> {
        let mut list = self.retry_list()?;
        let before = list.len();
        list.retain(|entry| entry.readwise_book_id != book_id);
        match (list.is_empty(), list.len() == before) {
            (true, _) => self.set(RETRY_LIST, None),
            (false, true) => Ok(()),
            (false, false) => self.put_json(RETRY_LIST, &list),
        }
    }

    /// A category or the Reader switch went on: the next run reads the whole export.
    pub fn full_pass_pending(&self) -> Result<bool, StorageError> {
        Ok(self.get(FULL_PASS)?.as_deref() == Some("true"))
    }

    pub fn set_full_pass_pending(&self, pending: bool) -> Result<(), StorageError> {
        self.set(FULL_PASS, pending.then_some("true"))
    }

    /// When a run last read the whole export, ISO on this device's clock.
    pub fn last_full_read(&self) -> Result<Option<String>, StorageError> {
        self.get(LAST_FULL_READ)
    }

    pub fn set_last_full_read(&self, at: &str) -> Result<(), StorageError> {
        self.set(LAST_FULL_READ, Some(at))
    }

    pub fn last_run(&self) -> Result<Option<LastRun>, StorageError> {
        self.json(LAST_RUN)
    }

    /// `setLastRun`: a run that needs no attention ends the error episode, so the next one
    /// may show its toast again (D19).
    pub fn set_last_run(&self, run: &LastRun) -> Result<(), StorageError> {
        let _episode = toast_lock();
        self.put_json(LAST_RUN, run)?;
        match run.needs_attention {
            true => Ok(()),
            false => self.set(ERROR_TOAST, None),
        }
    }

    /// `claimErrorToast`: true for the first ask of a parked episode, false after it and while
    /// not parked.
    pub fn claim_error_toast(&self) -> Result<bool, StorageError> {
        let _episode = toast_lock();
        let parked = self.last_run()?.is_some_and(|run| run.needs_attention);
        if !parked || self.get(ERROR_TOAST)?.is_some() {
            return Ok(false);
        }
        self.set(ERROR_TOAST, Some("true"))?;
        Ok(true)
    }

    pub(crate) fn store(&self) -> &ReadwiseStore {
        &self.store
    }

    /// Reader's own cursor: the newest document `updated_at` the last full Reader pass saw.
    pub fn reader_cursor(&self) -> Result<Option<String>, StorageError> {
        self.get(READER_CURSOR)
    }

    pub fn set_reader_cursor(&self, cursor: &str) -> Result<(), StorageError> {
        self.set(READER_CURSOR, Some(cursor))
    }

    /// A full export has filled the highlight index (#3476). Until it has, a run reads the
    /// whole export and counts no arrival, so the old highlights never reach the journal.
    pub fn highlight_index_ready(&self) -> Result<bool, StorageError> {
        Ok(self.get(HIGHLIGHT_INDEX)?.as_deref() == Some("ready"))
    }

    pub fn journal_pending(&self) -> Result<JournalPending, StorageError> {
        Ok(parse_journal_pending(self.get(JOURNAL_PENDING)?.as_deref()))
    }

    pub fn set_journal_pending(&self, pending: &JournalPending) -> Result<(), StorageError> {
        self.set(JOURNAL_PENDING, journal_pending_text(pending).as_deref())
    }
}

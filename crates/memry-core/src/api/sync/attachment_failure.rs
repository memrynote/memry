//! Why one re-drive download failed, and the schedule it earns the attachment
//! in `attachment_download_failures` (#5917, main `0ff277afb8`).
//!
//! The table and its retry rule belong to
//! [`crate::sync::attachments::store::download_failures`], in Electron's
//! shape. The iOS re-drive ([`super::VaultSync::redrive_attachments`]) asks
//! for an attachment once, whatever references it, so it records under
//! [`download_failures::EVERY_OWNER`]. This module only sorts its errors:
//!
//! - A 404 or 410, or a manifest no vault device signed, is the attachment
//!   missing: probed a day later, given up after three.
//! - Anything else answered about the attachment, a corrupt chunk among them
//!   (chapter 14 §14.7), is transient: backed off, never given up on.
//! - No connection or a key store that will not answer fails every attachment
//!   the same way. It is counted and not recorded, so the next trigger asks
//!   again as before.

use rusqlite::Connection;

use crate::api::errors::{ApiError, StorageError, SyncError};
use crate::sync::attachments::store::download_failures::{self, FailureReason};

/// Why one download failed, as a stable code a shell can log.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, uniffi::Enum)]
pub enum AttachmentFailureReason {
    /// The server answered 404 or 410 for the manifest or a chunk.
    NotFound,
    /// The manifest's signer could not be placed, or its signature failed.
    Unverified,
    /// The manifest or the bytes did not open or did not match.
    Corrupt,
    /// The server asked this device to slow down.
    RateLimited,
    /// A 5xx or a response that would not parse.
    Server,
    /// Any other refusal: a 4xx, an expired session, a revoked device.
    Refused,
    /// No connection: the request never got an answer.
    Network,
    /// The secure store would not hand over the key.
    KeyStore,
    /// The local database or disk failed.
    Storage,
    Other,
}

impl AttachmentFailureReason {
    /// Classifies the error one download ended with.
    pub fn of(error: &SyncError) -> Self {
        match error {
            SyncError::Api { source } => match source {
                ApiError::Status {
                    status: 404 | 410, ..
                } => Self::NotFound,
                ApiError::Status { status: 429, .. } | ApiError::RateLimited { .. } => {
                    Self::RateLimited
                }
                ApiError::Status { status, .. } if *status >= 500 => Self::Server,
                ApiError::MalformedResponse { .. } => Self::Server,
                ApiError::Transport { .. } => Self::Network,
                ApiError::Storage { .. } => Self::Storage,
                ApiError::NoMasterKey => Self::KeyStore,
                _ => Self::Refused,
            },
            SyncError::AttachmentUnverified { .. } => Self::Unverified,
            SyncError::AttachmentCorrupt { .. } | SyncError::Crypto { .. } => Self::Corrupt,
            SyncError::SecureStore { .. } | SyncError::Locked => Self::KeyStore,
            SyncError::Storage { .. } => Self::Storage,
            SyncError::Auth { .. } | SyncError::UnsupportedCryptoVersion { .. } => Self::Refused,
            SyncError::UnknownNote { .. } => Self::Other,
        }
    }

    /// The store's reason, or `None` for a failure of this device rather than
    /// of the attachment.
    fn kind(self) -> Option<FailureReason> {
        match self {
            Self::Network | Self::KeyStore => None,
            Self::NotFound | Self::Unverified => Some(FailureReason::Missing),
            _ => Some(FailureReason::Transient),
        }
    }
}

/// Records a failed re-drive of `attachment_id` at `now`. A failure of this
/// device records nothing.
pub(super) fn record(
    conn: &Connection,
    attachment_id: &str,
    reason: AttachmentFailureReason,
    error: &str,
    now: i64,
) -> Result<(), StorageError> {
    let Some(kind) = reason.kind() else {
        return Ok(());
    };
    download_failures::record_failure(
        conn,
        download_failures::EVERY_OWNER,
        attachment_id,
        kind,
        error,
        now,
    )
    .map(|_| ())
}

#[cfg(test)]
mod tests {
    use rusqlite::OptionalExtension as _;

    use super::*;
    use crate::storage::Db;
    use crate::storage::migrations::run_data;
    use crate::sync::attachments::store::download_failures::{
        MISSING_RETRY_MS as DAY, TRANSIENT_MAX_MS, clear_attachment,
    };

    const ID: &str = "0123456789abcdef0123456789abcdef";

    /// The next attempt the row holds, `None` when no row, `Some(None)` when
    /// none is left.
    fn next_attempt(db: &Db) -> Option<Option<i64>> {
        db.call_blocking(|conn| {
            conn.query_row(
                "SELECT next_attempt_at FROM attachment_download_failures WHERE attachment_id = ?1",
                [ID],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| StorageError::Failed {
                what: error.to_string(),
            })
        })
        .expect("read")
    }

    fn record_at(db: &Db, reason: AttachmentFailureReason, now: i64) {
        db.call_blocking(move |conn| record(conn, ID, reason, "failed", now))
            .expect("record");
    }

    fn migrated() -> Db {
        let db = Db::open_in_memory().expect("open");
        db.call_blocking(run_data).expect("migrate");
        db
    }

    #[test]
    fn a_404_is_probed_once_a_day_and_given_up_after_the_limit() {
        let db = migrated();
        record_at(&db, AttachmentFailureReason::NotFound, 0);
        assert_eq!(next_attempt(&db), Some(Some(DAY)));
        record_at(&db, AttachmentFailureReason::Unverified, DAY);
        assert_eq!(next_attempt(&db), Some(Some(2 * DAY)));
        record_at(&db, AttachmentFailureReason::NotFound, 2 * DAY);
        assert_eq!(next_attempt(&db), Some(None), "no automatic retry left");
    }

    #[test]
    fn a_transient_failure_backs_off_from_a_minute_to_six_hours() {
        let db = migrated();
        let mut waits = Vec::new();
        for reason in [AttachmentFailureReason::Server; 11]
            .into_iter()
            .chain([AttachmentFailureReason::Corrupt])
        {
            record_at(&db, reason, 0);
            waits.push(next_attempt(&db).flatten().expect("a next attempt"));
        }
        assert_eq!(&waits[..4], &[60_000, 120_000, 240_000, 480_000]);
        assert_eq!(waits[11], TRANSIENT_MAX_MS, "capped, never given up");
    }

    #[test]
    fn a_blip_does_not_spend_the_404_probes() {
        let db = migrated();
        record_at(&db, AttachmentFailureReason::NotFound, 0);
        record_at(&db, AttachmentFailureReason::NotFound, DAY);
        record_at(&db, AttachmentFailureReason::RateLimited, 2 * DAY);
        record_at(&db, AttachmentFailureReason::NotFound, 3 * DAY);
        assert_eq!(next_attempt(&db), Some(Some(4 * DAY)), "a first 404 again");
    }

    #[test]
    fn a_failure_of_this_device_records_nothing_and_a_landing_clears() {
        let db = migrated();
        record_at(&db, AttachmentFailureReason::Network, 0);
        record_at(&db, AttachmentFailureReason::KeyStore, 0);
        assert_eq!(next_attempt(&db), None);
        record_at(&db, AttachmentFailureReason::Corrupt, 0);
        db.call_blocking(|conn| clear_attachment(conn, ID))
            .expect("clear");
        assert_eq!(next_attempt(&db), None);
    }
}

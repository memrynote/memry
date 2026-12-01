//! `ExternalFeed`: an edit made outside the app, fed into a note's body, for the
//! desktop vault tier (Step 12e). Reached from
//! [`crate::api::vault::Vault::external_feed`]. Not exported over UniFFI: iOS has
//! no vault files to edit from outside. The rules are in
//! [`crate::domain::external_feed`]. Every method blocks; the shell runs them in
//! `spawn_blocking`.

use std::sync::Arc;

use crate::api::auth::LocalDevice;
use crate::api::errors::AuthError;
use crate::crdt::body_writes;
use crate::crdt::errors::CrdtError;
use crate::domain::external_feed::{self, AppRead, FeedInput, FeedOutcome, FirstBody};
use crate::domain::note_files::LogMark;
use crate::markdown::convert::api::Converter;
use crate::seams::secure_store::SecureStore;
use crate::storage::Db;

pub struct ExternalFeed {
    db: Db,
    device_id: String,
}

impl ExternalFeed {
    /// Built by [`crate::api::vault::Vault::external_feed`]. A feed is a write
    /// authored by this device, so it needs the device identity, as
    /// [`crate::api::notes_write::NotesWriter`] does, and fails the same way
    /// rather than write under a borrowed one.
    pub(crate) fn over(db: Db, store: &Arc<dyn SecureStore>) -> Result<Self, AuthError> {
        Ok(Self::for_device(
            db,
            &LocalDevice::from_store(store.as_ref())?,
        ))
    }

    /// Built by [`crate::api::vault::Vault`]'s `_for` accessors, for a process that holds only
    /// the public half of the device key.
    pub(crate) fn for_device(db: Db, device: &LocalDevice) -> Self {
        Self {
            db,
            device_id: device.device_id().to_owned(),
        }
    }

    /// Makes `input.markdown` the body of the note. See
    /// [`crate::domain::external_feed`] for what each outcome means.
    pub fn feed(
        &self,
        converter: &Converter,
        input: FeedInput<'_>,
    ) -> Result<FeedOutcome, CrdtError> {
        self.run(external_feed::feed_external_edit, converter, input)
    }

    /// [`Self::feed`] unless the document took an edit since `compared_at`. See
    /// [`external_feed::feed_external_edit_since`].
    pub fn feed_since(
        &self,
        converter: &Converter,
        input: FeedInput<'_>,
        compared_at: LogMark,
    ) -> Result<FeedOutcome, CrdtError> {
        self.run(
            |conn, converter, input, device_id, now_ms| {
                external_feed::feed_external_edit_since(
                    conn,
                    converter,
                    input,
                    compared_at,
                    device_id,
                    now_ms,
                )
            },
            converter,
            input,
        )
    }

    /// The app's own write of a note's body, after it read `read`. See
    /// [`external_feed::feed_app_edit`]. The editor host's windows hear it as a system write,
    /// not an outside edit: a save, a version restore or a rename the app made is not one that
    /// typing on its way to the host wins over.
    pub fn feed_app_edit(
        &self,
        converter: &Converter,
        input: FeedInput<'_>,
        read: AppRead<'_>,
    ) -> Result<FeedOutcome, CrdtError> {
        let device_id = self.device_id.clone();
        self.db
            .call_blocking(move |conn| {
                Ok(external_feed::feed_app_edit(
                    conn,
                    converter,
                    input,
                    read,
                    &device_id,
                    now_ms(),
                ))
            })
            .map_err(CrdtError::from)?
    }

    /// Gives the note the file's text when its body is empty, and leaves a body
    /// it has alone ([`FeedOutcome::BodyPresent`]).
    pub fn seed_body_if_empty(
        &self,
        converter: &Converter,
        input: FeedInput<'_>,
    ) -> Result<FeedOutcome, CrdtError> {
        self.run(external_feed::seed_body_if_empty, converter, input)
    }

    /// The body the file's text gives a note this device is about to create with id
    /// `input.note_id`, authored without the database ([`external_feed::first_body`]).
    pub fn first_body(&self, converter: &Converter, input: FeedInput<'_>) -> Option<FirstBody> {
        external_feed::first_body(converter, input, &self.device_id)
    }

    fn run(
        &self,
        step: impl FnOnce(
            &rusqlite::Connection,
            &Converter,
            FeedInput<'_>,
            &str,
            i64,
        ) -> Result<FeedOutcome, CrdtError>,
        converter: &Converter,
        input: FeedInput<'_>,
    ) -> Result<FeedOutcome, CrdtError> {
        let device_id = self.device_id.clone();
        self.db
            .call_blocking(move |conn| {
                // The editor host's windows hear the file's text as an outside edit.
                Ok(body_writes::as_external(|| {
                    step(conn, converter, input, &device_id, now_ms())
                }))
            })
            .map_err(CrdtError::from)?
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

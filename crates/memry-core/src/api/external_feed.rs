//! `ExternalFeed`: an edit made outside the app, fed into a note's body, for the
//! desktop vault tier (Step 12e). Reached from
//! [`crate::api::vault::Vault::external_feed`]. Not exported over UniFFI: iOS has
//! no vault files to edit from outside. The rules are in
//! [`crate::domain::external_feed`]. Every method blocks; the shell runs them in
//! `spawn_blocking`.

use std::sync::Arc;

use rusqlite::Connection;

use crate::api::auth::LocalDevice;
use crate::api::errors::{AuthError, StorageError};
use crate::api::task_store::StatusFollow;
use crate::api::tasks_write;
use crate::crdt::body_writes;
use crate::crdt::errors::CrdtError;
use crate::domain::calendar::LocalDateTime;
use crate::domain::external_feed::{self, AppRead, FeedInput, FeedOutcome, FirstBody};
use crate::domain::note_files::LogMark;
use crate::domain::note_tasks::{self, EditedCheckbox};
use crate::domain::notes::link_rewrite::{self, LinkNames};
use crate::domain::task_records;
use crate::domain::tasks::{self, Completing};
use crate::markdown::convert::api::Converter;
use crate::seams::secure_store::SecureStore;
use crate::storage::Db;
use crate::storage::repositories::instants;

pub struct ExternalFeed {
    db: Db,
    device_id: String,
    /// Where a followed checkbox's header status goes ([`crate::api::vault::Vault::follow_task_status`]).
    follow: StatusFollow,
}

impl ExternalFeed {
    /// Built by [`crate::api::vault::Vault::external_feed`]. A feed is a write
    /// authored by this device, so it needs the device identity, as
    /// [`crate::api::notes_write::NotesWriter`] does, and fails the same way
    /// rather than write under a borrowed one.
    pub(crate) fn over(
        db: Db,
        store: &Arc<dyn SecureStore>,
        follow: StatusFollow,
    ) -> Result<Self, AuthError> {
        Ok(Self::for_device(
            db,
            &LocalDevice::from_store(store.as_ref())?,
            follow,
        ))
    }

    /// Built by [`crate::api::vault::Vault`]'s `_for` accessors, for a process that holds only
    /// the public half of the device key.
    pub(crate) fn for_device(db: Db, device: &LocalDevice, follow: StatusFollow) -> Self {
        Self {
            db,
            device_id: device.device_id().to_owned(),
            follow,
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

    /// Re-points the links to `note_id`, named `from` and now `to`, in the document of
    /// `source_id` alone, for a source whose document is ahead of its file. See
    /// [`link_rewrite::rewrite_in_document`]. The editor host's windows hear it as a system write.
    pub fn rewrite_links(
        &self,
        source_id: &str,
        note_id: &str,
        names: (&LinkNames, &LinkNames),
    ) -> Result<bool, CrdtError> {
        let device_id = self.device_id.clone();
        self.db
            .call_blocking(move |conn| {
                Ok(link_rewrite::rewrite_in_document(
                    conn,
                    source_id,
                    note_id,
                    names,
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

    /// The checkbox of each task line in the note's body, by task id: what
    /// [`Self::follow_task_checkboxes`] compares the body with once an outside edit reached it.
    /// `None` when this vault holds no live note by that id.
    pub fn task_checkboxes(&self, note_id: &str) -> Result<Option<Vec<(String, bool)>>, CrdtError> {
        let note_id = note_id.to_owned();
        self.db
            .read_blocking(move |conn| Ok(note_tasks::read_checkbox_states(conn, &note_id)))
            .map_err(CrdtError::from)?
    }

    /// Completes or reopens the task of each line an outside edit ticked or unticked in the
    /// note's body (desktop's `reconcileTaskCheckboxesFromMarkdown`), `before` being
    /// [`Self::task_checkboxes`] read before the edit reached the body, and `file_modified_ms`
    /// the edited file's mtime. A task's completion goes through `tasks:complete`'s rules
    /// (Electron's domain `completeTask`): its subtasks stay as they are and a repeating one
    /// rolls. Returns the tasks that changed. A task whose write fails is logged and the rest
    /// go on: the file keeps saying what the user meant, and the row stays as it was. The notes
    /// whose header status a completion refreshed go to the vault's follower.
    pub fn follow_task_checkboxes(
        &self,
        note_id: &str,
        before: &[(String, bool)],
        file_modified_ms: i64,
        local_now: LocalDateTime,
    ) -> Result<Vec<String>, CrdtError> {
        let note_id = note_id.to_owned();
        let before = before.to_vec();
        let device_id = self.device_id.clone();
        let status = &self.follow;
        self.db
            .call_blocking(move |conn| {
                let after = match note_tasks::read_checkbox_states(conn, &note_id) {
                    Ok(Some(after)) => after,
                    Ok(None) => return Ok(Ok(Vec::new())),
                    Err(error) => return Ok(Err(error)),
                };
                let mut followed = Vec::new();
                for edit in note_tasks::edited_checkboxes(&before, &after) {
                    match follow(conn, &edit, file_modified_ms, local_now, &device_id, status) {
                        Ok(true) => followed.push(edit.task_id),
                        Ok(false) => {}
                        Err(error) => eprintln!(
                            "memry-core: task {} did not follow its checkbox in note {note_id}: {error}",
                            edit.task_id
                        ),
                    }
                }
                Ok(Ok(followed))
            })
            .map_err(CrdtError::from)?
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

/// Completes or reopens `edit`'s task when [`note_tasks::follows`] says the row follows it;
/// `false` for a task this vault does not hold live (the line names a deleted task).
fn follow(
    conn: &Connection,
    edit: &EditedCheckbox,
    file_modified_ms: i64,
    local_now: LocalDateTime,
    device_id: &str,
    status: &StatusFollow,
) -> Result<bool, StorageError> {
    let Some(task) = task_records::get(conn, &edit.task_id)? else {
        return Ok(false);
    };
    let task_modified_ms = task.modified_at.as_deref().and_then(instants::to_epoch_ms);
    let completed = task.completed_at.is_some();
    if !note_tasks::follows(edit, completed, task_modified_ms, file_modified_ms) {
        return Ok(false);
    }
    let now = now_ms();
    let before = tasks_write::source_notes(conn)?;
    let write = if edit.checked {
        let how = Completing {
            subtasks: false,
            roll: true,
            completed_at: None,
            stamp_done: true,
        };
        tasks::complete_with(conn, &edit.task_id, local_now, &how, device_id, now)?.write
    } else {
        tasks::uncomplete(conn, &edit.task_id, device_id, now)?
    };
    let (_, notes) = tasks_write::after(conn, &write, &before, device_id, now);
    status.reached(notes);
    Ok(true)
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

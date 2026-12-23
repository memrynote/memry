//! The edit commands of `ipc/inbox-crud-handlers.ts` (Step 27, #3544): `inbox:update`,
//! `archive`, `unarchive`, `addTag`, `removeTag`, `markViewed`, `deletePermanent`, `undoFile`
//! and `undoArchive`, each one call of `memry_desktop::services::inbox_items`. After a committed
//! write the shell asks for a push and sends the event, as `syncInboxUpdate` /
//! `syncInboxDelete` and `emitInboxEvent` do (a delete also tells the projection lanes), then the
//! calendar effects of `inbox/runtime-effects.ts:22-23`: `calendar:changed` for the capture's
//! projection and the Google push of its `inbox_snooze` source.

use std::sync::Arc;

use memry_desktop::services::inbox_items::{
    CaptureResponse, InboxActionResponse, InboxUpdateInput, Written, Wrote,
};
use memry_desktop::session::Session;
use memry_desktop::session::projection::{ProjectionEvent, feed};
use memry_desktop::telemetry::Service;
use tauri::{AppHandle, Manager, Runtime};

use super::blocking;
use super::calendar::{projection, source_changed};
use super::error::CommandError;
use super::inbox::opened;
use crate::events::{
    InboxArchivedEvent, InboxFiledEvent, InboxItemChanges, InboxSnoozedEvent, InboxUpdatedEvent,
    NoteTagsChangedEvent, broadcast,
};
use crate::notifications::NotificationWithdrawer;

/// Sends what a committed edit wrote: a push request, then its event.
fn announce<R: Runtime, T>(app: &AppHandle<R>, written: Written<T>) -> T {
    publish(app, written.wrote);
    written.response
}

/// Sends each write's event in order, then the calendar effects of the synced captures. Their
/// outbox rows ask for their own push.
pub(crate) fn publish<R: Runtime>(app: &AppHandle<R>, wrote: impl IntoIterator<Item = Wrote>) {
    let wrote: Vec<Wrote> = wrote.into_iter().collect();
    let synced: Vec<String> = wrote
        .iter()
        .filter_map(|w| w.synced().map(str::to_owned))
        .collect();
    let handled_ids: Vec<String> = wrote
        .iter()
        .filter_map(|w| match w {
            Wrote::Archived { id }
            | Wrote::Snoozed { id, .. }
            | Wrote::Filed { id, .. }
            | Wrote::Deleted { id } => Some(id.clone()),
            _ => None,
        })
        .collect();
    withdraw_reminder_notifications(app, &handled_ids);
    for wrote in wrote {
        match wrote {
            Wrote::Updated { id, changes } => broadcast(
                app,
                InboxUpdatedEvent {
                    id,
                    changes: (*changes).into(),
                },
            ),
            Wrote::Archived { id } => broadcast(app, InboxArchivedEvent { id }),
            Wrote::Snoozed { id, snooze_until } => {
                broadcast(app, InboxSnoozedEvent { id, snooze_until });
            }
            Wrote::Tagged { id, tags } => broadcast(
                app,
                InboxUpdatedEvent {
                    id,
                    changes: InboxItemChanges {
                        tags: Some(tags),
                        ..InboxItemChanges::default()
                    },
                },
            ),
            Wrote::Filed {
                id,
                filed_to,
                filed_action,
            } => {
                broadcast(
                    app,
                    InboxFiledEvent {
                        id,
                        filed_to,
                        filed_action,
                    },
                );
                broadcast(app, NoteTagsChangedEvent);
            }
            // `syncInboxDelete` (`inbox/runtime-effects.ts:28`): the voice lane drops the
            // capture's vectors.
            Wrote::Deleted { id } => {
                if let Some(session) = app.try_state::<Session>() {
                    feed::publish(&session, ProjectionEvent::InboxDeleted { item_id: id });
                }
            }
            Wrote::Unsnoozed { .. } => {}
        }
    }
    calendar_effects(app, &synced);
}

/// Withdraws delivered OS notifications for any handled (`archived`/`filed`/`snoozed`/`deleted`)
/// inbox items of type `'reminder'`, so their banners disappear immediately.
fn withdraw_reminder_notifications<R: Runtime>(app: &AppHandle<R>, ids: &[String]) {
    if ids.is_empty() {
        return;
    }
    let Some(withdrawer) = app.try_state::<NotificationWithdrawer>() else {
        return;
    };
    let Some(open) = app.try_state::<Session>().and_then(|s| s.current()) else {
        return;
    };
    for rem_id in
        memry_desktop::tasks::reminders::reminder_ids_for_inbox_items(&open.vault.db_handle(), ids)
    {
        withdrawer.withdraw(rem_id);
    }
}

/// `emitCalendarProjectionChanged` (`entityType: projection`, `id: inbox:<id>`) for each synced
/// capture, then one `scheduleGoogleCalendarSourceSync` for them all ([`source_changed`]).
pub fn calendar_effects<R: Runtime>(app: &AppHandle<R>, ids: &[String]) {
    source_changed(app, ids.iter().map(|id| projection(format!("inbox:{id}"))));
}

/// `inbox:update`: title and/or body; a refusal answers `success: false`.
#[tauri::command]
#[specta::specta]
pub async fn inbox_update<R: Runtime>(
    app: AppHandle<R>,
    input: InboxUpdateInput,
) -> Result<CaptureResponse, CommandError> {
    blocking("inbox_update", move || {
        let written = opened(&app)?.update(input);
        Ok(announce(&app, written))
    })
    .await
}

/// `inbox:archive`, tracked as `inbox_archived`.
#[tauri::command]
#[specta::specta]
pub async fn inbox_archive<R: Runtime>(
    app: AppHandle<R>,
    id: String,
) -> Result<InboxActionResponse, CommandError> {
    blocking("inbox_archive", move || {
        let response = announce(&app, opened(&app)?.archive(id));
        if let Some(telemetry) = app.try_state::<Arc<Service>>() {
            let mut event = Service::event("inbox_archived", "inbox", "archived");
            event.result = Some(
                if response.success {
                    "success"
                } else {
                    "failed"
                }
                .to_owned(),
            );
            telemetry.track_main_event(event);
        }
        Ok(response)
    })
    .await
}

/// `inbox:unarchive`.
#[tauri::command]
#[specta::specta]
pub async fn inbox_unarchive<R: Runtime>(
    app: AppHandle<R>,
    id: String,
) -> Result<InboxActionResponse, CommandError> {
    blocking("inbox_unarchive", move || {
        let written = opened(&app)?.unarchive(id);
        Ok(announce(&app, written))
    })
    .await
}

/// `inbox:undoArchive`: the archive toast's undo, the same write as `inbox:unarchive`.
#[tauri::command]
#[specta::specta]
pub async fn inbox_undo_archive<R: Runtime>(
    app: AppHandle<R>,
    id: String,
) -> Result<InboxActionResponse, CommandError> {
    blocking("inbox_undo_archive", move || {
        let written = opened(&app)?.unarchive(id);
        Ok(announce(&app, written))
    })
    .await
}

/// `inbox:undoFile`: the capture is back in the inbox; the filed note stays.
#[tauri::command]
#[specta::specta]
pub async fn inbox_undo_file<R: Runtime>(
    app: AppHandle<R>,
    id: String,
) -> Result<InboxActionResponse, CommandError> {
    blocking("inbox_undo_file", move || {
        let written = opened(&app)?.undo_file(id);
        Ok(announce(&app, written))
    })
    .await
}

/// `inbox:markViewed`.
#[tauri::command]
#[specta::specta]
pub async fn inbox_mark_viewed<R: Runtime>(
    app: AppHandle<R>,
    item_id: String,
) -> Result<InboxActionResponse, CommandError> {
    blocking("inbox_mark_viewed", move || {
        let written = opened(&app)?.mark_viewed(item_id);
        Ok(announce(&app, written))
    })
    .await
}

/// `inbox:deletePermanent`: a tombstone that syncs, then the capture's files.
#[tauri::command]
#[specta::specta]
pub async fn inbox_delete_permanent<R: Runtime>(
    app: AppHandle<R>,
    id: String,
) -> Result<InboxActionResponse, CommandError> {
    blocking("inbox_delete_permanent", move || {
        let written = opened(&app)?.delete_permanent(id);
        Ok(announce(&app, written))
    })
    .await
}

/// `inbox:addTag`: device-local, no event and no push.
#[tauri::command]
#[specta::specta]
pub async fn inbox_add_tag<R: Runtime>(
    app: AppHandle<R>,
    item_id: String,
    tag: String,
) -> Result<InboxActionResponse, CommandError> {
    blocking("inbox_add_tag", move || {
        Ok(opened(&app)?.add_tag(item_id, tag))
    })
    .await
}

/// `inbox:removeTag`: device-local, no event and no push.
#[tauri::command]
#[specta::specta]
pub async fn inbox_remove_tag<R: Runtime>(
    app: AppHandle<R>,
    item_id: String,
    tag: String,
) -> Result<InboxActionResponse, CommandError> {
    blocking("inbox_remove_tag", move || {
        Ok(opened(&app)?.remove_tag(item_id, tag))
    })
    .await
}

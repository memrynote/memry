//! Converting a capture into a task, an event or a reminder (`convertToTask`, `convertToEvent`
//! and `convertToReminder` of `inbox/filing.ts:889-1122`); `convertToNote` is
//! [`InboxItems::file`] with [`FileTarget::NewNote`](super::FileTarget::NewNote).
//!
//! Electron committed the target, then marked the capture filed, so a failure between the two
//! left the target beside a capture still in the inbox, and converting it again made a second
//! one. Here the target row and the filed mark commit in one core transaction: a failure leaves
//! the capture unfiled with all its content and no target. A reminder's note is a vault file,
//! made first through the filing journal as `convertToNote`'s: a failure after it leaves the
//! capture unfiled and the note journaled, and converting it again takes that note.

use chrono::Local;
use memry_core::api::errors::StorageError;
use memry_core::domain::inbox::NOTE_ONLY_TYPES;
use memry_core::storage::repositories::instants;
use serde::{Deserialize, Serialize};

use super::InboxItems;
use super::crud::{Written, Wrote};
use super::filing::one_filing;
use super::journal::drop_journal;
use crate::notes::service::NotesService;
use crate::session::OpenVault;

/// `convertToNote`'s `options`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ConvertNoteOptions {
    #[serde(default)]
    #[specta(optional)]
    pub plain_checklists: Option<bool>,
}

/// `convertToTask`'s `input`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ConvertTaskInput {
    #[serde(default)]
    #[specta(optional)]
    pub project_id: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub due_date: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub due_time: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub priority: Option<i64>,
}

/// `convertToEvent`'s `input`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ConvertEventInput {
    pub start_at: String,
    #[serde(default)]
    #[specta(optional)]
    pub end_at: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub is_all_day: Option<bool>,
    #[serde(default)]
    #[specta(optional)]
    pub location: Option<String>,
}

/// `convertToReminder`'s `input`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ConvertReminderInput {
    pub remind_at: String,
    #[serde(default)]
    #[specta(optional)]
    pub plain_checklists: Option<bool>,
}

/// `convertToTask`'s answer: `taskId` is `null` on a refusal.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ConvertTaskResponse {
    pub success: bool,
    pub task_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub error: Option<String>,
}

/// `convertToEvent`'s answer: `eventId` is `null` on a refusal.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ConvertEventResponse {
    pub success: bool,
    pub event_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub error: Option<String>,
}

/// `convertToReminder`'s answer: `noteId` is `null` on a refusal.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ConvertReminderResponse {
    pub success: bool,
    pub note_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub error: Option<String>,
}

/// A reminder conversion, and the reminder it made, for `reminder:created`.
#[derive(Debug, Clone, PartialEq)]
pub struct Reminded {
    pub written: Written<ConvertReminderResponse>,
    pub reminder_id: Option<String>,
}

/// The `error` desktop answers: the rule's own text, else the failure's.
fn refusal(error: &StorageError) -> String {
    match error {
        StorageError::Invalid { what } | StorageError::NotFound { what } => what.clone(),
        error => error.to_string(),
    }
}

/// The local wall clock the core titles a capture with (`Inbox Note - …`).
fn local_now() -> String {
    Local::now().format("%Y-%m-%dT%H:%M").to_string()
}

fn filed(id: String, filed_to: String, filed_action: &str) -> Option<Wrote> {
    Some(Wrote::Filed {
        id,
        filed_to,
        filed_action: filed_action.to_owned(),
    })
}

impl InboxItems {
    /// `convertToTask`: the task (in the inbox project unless `projectId` names one) and the
    /// filed mark, `filedTo = taskId`, in one transaction.
    pub fn convert_to_task(
        &self,
        id: String,
        input: ConvertTaskInput,
    ) -> Written<ConvertTaskResponse> {
        let refused = |error: String| Written {
            response: ConvertTaskResponse {
                success: false,
                task_id: None,
                error: Some(error),
            },
            wrote: None,
        };
        let _filing = one_filing();
        if let Err(error) = self.unfiled(&id) {
            return refused(error);
        }
        let converted = self.inbox.convert_to_task(
            id.clone(),
            input.project_id,
            input.due_date,
            input.due_time,
            input.priority.unwrap_or(0),
            local_now(),
        );
        let task_id = match converted.map(|filed| filed.filed_to) {
            Ok(task_id) => task_id,
            Err(error) => {
                tracing::warn!(scope = "Inbox", %error, "a capture was not converted to a task");
                return refused(refusal(&error));
            }
        };
        self.reindex(&id);
        Written {
            response: ConvertTaskResponse {
                success: true,
                task_id: Some(task_id.clone()),
                error: None,
            },
            wrote: filed(id, task_id, "task"),
        }
    }

    /// `convertToEvent`: a memrynote event in `UTC` and the filed mark, `filedTo = eventId`, in
    /// one transaction.
    pub fn convert_to_event(
        &self,
        id: String,
        input: ConvertEventInput,
    ) -> Written<ConvertEventResponse> {
        let refused = |error: String| Written {
            response: ConvertEventResponse {
                success: false,
                event_id: None,
                error: Some(error),
            },
            wrote: None,
        };
        let _filing = one_filing();
        if let Err(error) = self.unfiled(&id) {
            return refused(error);
        }
        let converted = self.inbox.convert_to_event(
            id.clone(),
            input.start_at,
            input.end_at,
            input.is_all_day.unwrap_or(false),
            input.location,
            local_now(),
        );
        let event_id = match converted.map(|filed| filed.filed_to) {
            Ok(event_id) => event_id,
            Err(error) => {
                tracing::warn!(scope = "Inbox", %error, "a capture was not converted to an event");
                return refused(refusal(&error));
            }
        };
        self.reindex(&id);
        Written {
            response: ConvertEventResponse {
                success: true,
                event_id: Some(event_id.clone()),
                error: None,
            },
            wrote: filed(id, event_id, "event"),
        }
    }

    /// `convertToReminder`: the capture's note at the default folder, as `convertToNote`'s, then
    /// the note's reminder and the filed mark, `filedTo` = the note's path, in one transaction.
    pub fn convert_to_reminder(
        &self,
        notes: &NotesService,
        open: &OpenVault,
        id: String,
        input: ConvertReminderInput,
        now_ms: i64,
    ) -> Reminded {
        let refused = |error: String| Reminded {
            written: Written {
                response: ConvertReminderResponse {
                    success: false,
                    note_id: None,
                    error: Some(error),
                },
                wrote: None,
            },
            reminder_id: None,
        };
        let _filing = one_filing();
        let item = match self.unfiled(&id) {
            Ok(item) => item,
            Err(error) => return refused(error),
        };
        if NOTE_ONLY_TYPES.contains(&item.item_type.as_str()) {
            return refused("Only text and voice items can become a reminder".to_owned());
        }
        match instants::to_epoch_ms(&input.remind_at) {
            Some(at) if at > now_ms => {}
            Some(_) => return refused("Reminder time must be in the future".to_owned()),
            None => return refused(format!("`{}` is not an ISO datetime", input.remind_at)),
        }
        let plain = input.plain_checklists.unwrap_or(false);
        let (journaled, path, title) = match self.filed_note(notes, open, &item, "", &[], plain) {
            Ok(note) => note,
            Err(error) => {
                tracing::warn!(scope = "Inbox", %error, "a capture's reminder note was not made");
                return refused(error.to_string());
            }
        };
        let note_id = journaled.note_id;
        let reminded = self.inbox.remind_filed_note(
            id.clone(),
            note_id.clone(),
            path.clone(),
            input.remind_at,
            title,
        );
        let reminder_id = match reminded {
            Ok(reminder_id) => reminder_id,
            Err(error) => {
                // The journal keeps the note, so converting again takes it.
                tracing::warn!(scope = "Inbox", %error, "a capture's note was made but no reminder");
                return refused(refusal(&error));
            }
        };
        drop_journal(&self.vault, &id);
        self.reindex(&id);
        Reminded {
            written: Written {
                response: ConvertReminderResponse {
                    success: true,
                    note_id: Some(note_id),
                    error: None,
                },
                wrote: filed(id, path, "reminder"),
            },
            reminder_id: Some(reminder_id),
        }
    }
}

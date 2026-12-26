//! The journal commands of Step 13m (`journal:getEntry`, `journal:createEntry`,
//! `journal:updateEntry`, `journal:deleteEntry`, the calendar's `getHeatmap`,
//! `getMonthEntries`, `getYearStats` and `getStreak`, the charts' `getPropertyRows` and the day
//! panel's `getDayContext` and On this day's `getSameDayEntries` of `ipc/journal-handlers.ts`), each one call of
//! `memry_desktop::journal`. A create, an update and a delete send their journal event after
//! the write; a create and an update once the note index measured the day's file, so the
//! calendar's refetch on the event reads the saved counts (`shell::journal_events::measure`).

use std::sync::Arc;
use std::time::Instant;

use memry_desktop::journal::JournalEntryView;
use memry_desktop::journal::append_blocks::AppendBlocksToDayInput;
use memry_desktop::journal::calendar::{
    self, HeatmapEntryView, MonthEntryView, MonthStatsView, StreakView,
};
use memry_desktop::journal::day_context::DayContextView;
use memry_desktop::journal::property_rows::PropertyRowsView;
use memry_desktop::journal::same_day::{self, SameDayEntryView};
use memry_desktop::journal::update::{DayUpdate, DayUpdated, InlineTags};
use memry_desktop::journal::write::NewDay;
use memry_desktop::notes::error::NotesError;
use memry_desktop::session::OpenVault;
use memry_desktop::tags::{self, view::JournalTagCount};
use memry_desktop::telemetry::Service;
use memry_desktop::vault::config::VaultConfig;
use memry_desktop::vault::config::settings::vault_settings;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::{AppHandle, Manager, Runtime};

use super::error::CommandError;
use super::folders::{Refused, announce_followed, settings_or_failed};
use super::{blocking, notes};
use crate::events::{
    JournalEntryCreatedEvent, JournalEntryDeletedEvent, JournalEntryUpdatedEvent, broadcast,
};
use crate::shell::{journal_events, telemetry_hooks};

/// `CreateEntryInputSchema`.
#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct JournalCreateInput {
    pub date: String,
    #[serde(default)]
    pub content: Option<String>,
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    #[serde(default)]
    pub properties: Option<Map<String, Value>>,
}

/// `UpdateEntryInputSchema`.
#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct JournalUpdateInput {
    pub date: String,
    #[serde(default)]
    pub content: Option<String>,
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    #[serde(default)]
    pub inline_tags: Option<JournalInlineTags>,
    #[serde(default)]
    pub properties: Option<Map<String, Value>>,
}

/// The `#tags` typed into or deleted from the body (`UpdateEntryInputSchema.inlineTags`).
#[derive(Debug, Clone, Deserialize, specta::Type)]
pub struct JournalInlineTags {
    #[serde(default)]
    pub add: Option<Vec<String>>,
    #[serde(default)]
    pub remove: Option<Vec<String>>,
}

/// `journal:updateEntry`'s answer: the day's entry, and whether the save kept an outside edit it
/// replaced as a version, as `NoteUpdatedView` says for a note (#7732).
#[derive(Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct JournalUpdatedView {
    #[serde(flatten)]
    pub entry: JournalEntryView,
    /// The save went over an outside edit the editor never had an event for, kept as a version.
    pub kept_outside_edit: bool,
    /// The content hash of the replaced file's text as the entry reads it (trimmed), when that
    /// file is a version: the editor compares it with the outside text it held back.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub kept_replaced_hash: Option<String>,
}

/// `DeleteEntryOutputSchema`.
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct JournalDeleteOutput {
    pub success: bool,
}

fn failed(error: &NotesError) -> CommandError {
    CommandError::from_core(error)
}

/// A journal command that landed, for [`announce`].
pub enum Landed<'a> {
    /// A read; `found` when the day has an entry.
    Read {
        found: bool,
    },
    Created(&'a JournalEntryView),
    /// An update; one that made the day lands as a create.
    Saved(&'a DayUpdated),
    /// `success` when the day had an entry to delete.
    Deleted {
        date: String,
        success: bool,
    },
}

/// What Electron's handlers send once the command landed: `journal_opened` for a read that
/// found the entry, `journal:entryCreated` and `journal:entryUpdated` with the entry, and
/// `journal:entryDeleted` only when an entry was deleted. An update that made the day sends
/// only `journal:entryCreated`, as Electron's does. Public for `tests/journal.rs`: a lib unit
/// test that links the Tauri runtime cannot load on Windows (see `build.rs`).
pub fn announce<R: Runtime>(app: &AppHandle<R>, landed: Landed<'_>) {
    match landed {
        Landed::Read { found: true } => {
            if let Some(telemetry) = app.try_state::<Arc<Service>>() {
                let mut event = Service::event("journal_opened", "journal", "opened");
                event.object_type = Some("journal".to_owned());
                event.result = Some("success".to_owned());
                telemetry.track_main_event(event);
            }
        }
        Landed::Created(entry) => broadcast(
            app,
            JournalEntryCreatedEvent {
                date: entry.date.clone(),
                entry: entry.clone(),
                source: None,
            },
        ),
        Landed::Saved(DayUpdated {
            entry,
            created: true,
            ..
        }) => announce(app, Landed::Created(entry)),
        Landed::Saved(DayUpdated {
            entry,
            created: false,
            ..
        }) => broadcast(
            app,
            JournalEntryUpdatedEvent {
                date: entry.date.clone(),
                entry: entry.clone(),
                source: None,
            },
        ),
        Landed::Deleted {
            date,
            success: true,
        } => broadcast(app, JournalEntryDeletedEvent { date, source: None }),
        Landed::Read { found: false } | Landed::Deleted { success: false, .. } => {}
    }
}

/// The day's entry, `null` when it has no file. Browsing never makes a day.
#[tauri::command]
#[specta::specta]
pub async fn journal_get_entry<R: Runtime>(
    app: AppHandle<R>,
    date: String,
) -> Result<Option<JournalEntryView>, CommandError> {
    blocking("journal_get_entry", move || {
        let open = notes::open_vault(&app)?;
        let service = notes::service(&app)?;
        let day = service.journal(&open).map_err(|error| failed(&error))?;
        let entry = service
            .day_entry(&open, &day, &date)
            .map_err(|error| failed(&error))?;
        let found = entry.is_some();
        announce(&app, Landed::Read { found });
        Ok(entry)
    })
    .await
}

/// The day made on its first write; a day that has a file is answered as it is. A journal
/// setting that followed its folder first (moved outside the app, or by a folder move a crash
/// cut short) is heard by every window ([`announce_followed`]).
#[tauri::command]
#[specta::specta]
pub async fn journal_create_entry<R: Runtime>(
    app: AppHandle<R>,
    input: JournalCreateInput,
) -> Result<JournalEntryView, CommandError> {
    blocking("journal_create_entry", move || {
        let open = notes::open_vault(&app)?;
        let before = vault_settings(Some(&open.path));
        let day = NewDay {
            date: input.date,
            content: input.content.unwrap_or_default(),
            tags: input.tags.unwrap_or_default(),
            properties: input.properties.unwrap_or_default(),
        };
        let started = Instant::now();
        let save_key = format!("journal:{}:{}", open.vault_id, day.date);
        let entry = notes::service(&app)?.create_day(&open, day);
        announce_followed(&app, &open.path, &before);
        let entry = match entry {
            Ok(entry) => entry,
            Err(error) => {
                let err = settings_or_failed(&app, &error, Refused::JournalDay);
                telemetry_hooks::record_note_save_failed(
                    &app,
                    "journal",
                    &save_key,
                    "ipc_update",
                    "unresolved",
                    &err.code,
                );
                return Err(err);
            }
        };
        let duration_ms = telemetry_hooks::elapsed_ms(started);
        telemetry_hooks::record_note_save_succeeded(
            &app,
            "journal",
            &save_key,
            "ipc_update",
            duration_ms,
        );
        telemetry_hooks::track_journal_updated(&app, &entry.date, duration_ms);
        journal_events::measure(&app, &entry.id, &entry.date);
        announce(&app, Landed::Created(&entry));
        Ok(entry)
    })
    .await
}

/// The day edited: its text, tags or properties; a day with no file is made. A journal setting
/// that followed its folder first, as a day create does, is heard by every window
/// ([`announce_followed`]).
#[tauri::command]
#[specta::specta]
pub async fn journal_update_entry<R: Runtime>(
    app: AppHandle<R>,
    input: JournalUpdateInput,
) -> Result<JournalUpdatedView, CommandError> {
    blocking("journal_update_entry", move || {
        let open = notes::open_vault(&app)?;
        // Any named field rewrites the file (a tag edit writes its `tags:`, #5509).
        let rewrites_file = input.content.is_some()
            || input.properties.is_some()
            || input.tags.is_some()
            || input.inline_tags.is_some();
        let update = DayUpdate {
            date: input.date,
            content: input.content,
            tags: input.tags,
            inline_tags: input.inline_tags.map(|tags| InlineTags {
                add: tags.add.unwrap_or_default(),
                remove: tags.remove.unwrap_or_default(),
            }),
            properties: input.properties,
        };
        let service = notes::service(&app)?;
        let updated = landed(&app, &open, update.date.clone(), rewrites_file, || {
            service.update_day(&open, update)
        })?;
        Ok(JournalUpdatedView {
            entry: updated.entry,
            kept_outside_edit: updated.kept_outside_edit,
            kept_replaced_hash: updated.kept_replaced_hash,
        })
    })
    .await
}

/// A block moved from the block side menu onto a journal day (`notes:append-blocks-to-journal`):
/// appended to the day, which is made when it has no file, and told as an update is. The
/// renderer removes the block from its source only once this answers.
#[tauri::command]
#[specta::specta]
pub async fn journal_append_blocks<R: Runtime>(
    app: AppHandle<R>,
    input: AppendBlocksToDayInput,
) -> Result<JournalEntryView, CommandError> {
    blocking("journal_append_blocks", move || {
        let open = notes::open_vault(&app)?;
        let service = notes::service(&app)?;
        landed(&app, &open, input.date.clone(), true, || {
            service.append_blocks_to_day(&open, input)
        })
        .map(|updated| updated.entry)
    })
    .await
}

/// A day update told as `journal:updateEntry` tells it ([`told`]).
fn landed<R: Runtime>(
    app: &AppHandle<R>,
    open: &OpenVault,
    date: String,
    rewrites_file: bool,
    update: impl FnOnce() -> Result<DayUpdated, NotesError>,
) -> Result<DayUpdated, CommandError> {
    let started = Instant::now();
    let before = vault_settings(Some(&open.path));
    let save_key = format!("journal:{}:{date}", open.vault_id);
    let updated = update();
    if updated.is_err() {
        announce_followed(app, &open.path, &before);
    }
    let updated = match updated {
        Ok(updated) => updated,
        Err(error) => {
            let err = settings_or_failed(app, &error, Refused::JournalDay);
            telemetry_hooks::record_note_save_failed(
                app,
                "journal",
                &save_key,
                "ipc_update",
                // This command retains no edit and schedules no retry.
                "unresolved",
                &err.code,
            );
            return Err(err);
        }
    };
    let duration_ms = telemetry_hooks::elapsed_ms(started);
    if rewrites_file {
        telemetry_hooks::record_note_save_succeeded(
            app,
            "journal",
            &save_key,
            "ipc_update",
            duration_ms,
        );
    }
    telemetry_hooks::track_journal_updated(app, &updated.entry.date, duration_ms);
    told(app, open, &before, rewrites_file, &updated);
    Ok(updated)
}

/// What a day update that landed tells: a journal setting that followed its folder since
/// `before` ([`announce_followed`]), the day's measures when its file changed or was made, and
/// the entry event. The sticky's journal send (`super::sticky_send`) is told through it too.
pub(crate) fn told<R: Runtime>(
    app: &AppHandle<R>,
    open: &OpenVault,
    before: &VaultConfig,
    rewrites_file: bool,
    updated: &DayUpdated,
) {
    announce_followed(app, &open.path, before);
    if rewrites_file || updated.created {
        journal_events::measure(app, &updated.entry.id, &updated.entry.date);
    }
    announce(app, Landed::Saved(updated));
}

/// `success` is whether the day had an entry to delete. A kept day's text the trash cannot take
/// fails the delete with `note_trash_unavailable`, and the renderer asks the user before it
/// deletes again with `permanent` (#4140).
#[tauri::command]
#[specta::specta]
pub async fn journal_delete_entry<R: Runtime>(
    app: AppHandle<R>,
    date: String,
    permanent: Option<bool>,
) -> Result<JournalDeleteOutput, CommandError> {
    blocking("journal_delete_entry", move || {
        let open = notes::open_vault(&app)?;
        let success = notes::service(&app)?
            .delete_day(&open, &date, permanent.unwrap_or(false))
            .map_err(|error| failed(&error))?;
        announce(&app, Landed::Deleted { date, success });
        Ok(JournalDeleteOutput { success })
    })
    .await
}

/// What `journal_cross_into_notes` did.
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct JournalCrossOutput {
    /// How many of the days asked about became notes.
    pub crossed: u32,
}

/// Turns the held journal days `note_ids`, renamed outside the app away from their day, into
/// notes (`VaultNotice::JournalDaysRenamed`, `memry_desktop::journal::cross`), as Electron's
/// watcher crosses such a file at the rename. Each day that went sends `journal:entryDeleted`.
#[tauri::command]
#[specta::specta]
pub async fn journal_cross_into_notes<R: Runtime>(
    app: AppHandle<R>,
    note_ids: Vec<String>,
) -> Result<JournalCrossOutput, CommandError> {
    blocking("journal_cross_into_notes", move || {
        let open = notes::open_vault(&app)?;
        let dates = notes::service(&app)?
            .cross_renamed_days(&open, &note_ids)
            .map_err(|error| failed(&error))?;
        let crossed = u32::try_from(dates.len()).unwrap_or(u32::MAX);
        for date in dates {
            announce(
                &app,
                Landed::Deleted {
                    date,
                    success: true,
                },
            );
        }
        Ok(JournalCrossOutput { crossed })
    })
    .await
}

/// The live days of the year the calendar shows (`journal:getHeatmap`), oldest first.
#[tauri::command]
#[specta::specta]
pub async fn journal_get_heatmap<R: Runtime>(
    app: AppHandle<R>,
    year: u32,
) -> Result<Vec<HeatmapEntryView>, CommandError> {
    blocking("journal_get_heatmap", move || {
        let open = notes::open_vault(&app)?;
        let journal = notes::service(&app)?
            .journal(&open)
            .map_err(|error| failed(&error))?;
        calendar::heatmap(&open, &journal, year).map_err(|error| failed(&error))
    })
    .await
}

/// The live days of a month (1-12) with their previews (`journal:getMonthEntries`), newest
/// first.
#[tauri::command]
#[specta::specta]
pub async fn journal_get_month_entries<R: Runtime>(
    app: AppHandle<R>,
    year: u32,
    month: u32,
) -> Result<Vec<MonthEntryView>, CommandError> {
    blocking("journal_get_month_entries", move || {
        let open = notes::open_vault(&app)?;
        let journal = notes::service(&app)?
            .journal(&open)
            .map_err(|error| failed(&error))?;
        calendar::month_entries(&open, &journal, year, month).map_err(|error| failed(&error))
    })
    .await
}

/// One row per month of the year that has a live day (`journal:getYearStats`).
#[tauri::command]
#[specta::specta]
pub async fn journal_get_year_stats<R: Runtime>(
    app: AppHandle<R>,
    year: u32,
) -> Result<Vec<MonthStatsView>, CommandError> {
    blocking("journal_get_year_stats", move || {
        let open = notes::open_vault(&app)?;
        let journal = notes::service(&app)?
            .journal(&open)
            .map_err(|error| failed(&error))?;
        calendar::year_stats(&open, &journal, year).map_err(|error| failed(&error))
    })
    .await
}

/// The current and longest runs of live days (`journal:getStreak`).
#[tauri::command]
#[specta::specta]
pub async fn journal_get_streak<R: Runtime>(app: AppHandle<R>) -> Result<StreakView, CommandError> {
    blocking("journal_get_streak", move || {
        let open = notes::open_vault(&app)?;
        let journal = notes::service(&app)?
            .journal(&open)
            .map_err(|error| failed(&error))?;
        calendar::streak(&journal).map_err(|error| failed(&error))
    })
    .await
}

/// Each tag of the notes and journal days with its count, most used first
/// (`journal:getAllTags`).
#[tauri::command]
#[specta::specta]
pub async fn journal_get_all_tags<R: Runtime>(
    app: AppHandle<R>,
) -> Result<Vec<JournalTagCount>, CommandError> {
    blocking("journal_get_all_tags", move || {
        tags::note_counts(&notes::open_vault(&app)?)
            .map_err(|error| CommandError::from_core(&error))
    })
    .await
}

/// The live days in `from..=to` with their property values, and every property in use
/// (`journal:getPropertyRows`).
#[tauri::command]
#[specta::specta]
pub async fn journal_get_property_rows<R: Runtime>(
    app: AppHandle<R>,
    from: String,
    to: String,
) -> Result<PropertyRowsView, CommandError> {
    blocking("journal_get_property_rows", move || {
        notes::service(&app)?
            .journal_property_rows(&notes::open_vault(&app)?, &from, &to)
            .map_err(|error| failed(&error))
    })
    .await
}

/// The tasks due on `date` and the count overdue before it (`journal:getDayContext`).
#[tauri::command]
#[specta::specta]
pub async fn journal_get_day_context<R: Runtime>(
    app: AppHandle<R>,
    date: String,
) -> Result<DayContextView, CommandError> {
    blocking("journal_get_day_context", move || {
        notes::service(&app)?
            .journal_day_context(&notes::open_vault(&app)?, &date)
            .map_err(|error| failed(&error))
    })
    .await
}

/// The live days of other years that show as the same day as `date`, newest first, days
/// without text left out (`journal:getSameDayEntries`).
#[tauri::command]
#[specta::specta]
pub async fn journal_get_same_day_entries<R: Runtime>(
    app: AppHandle<R>,
    date: String,
) -> Result<Vec<SameDayEntryView>, CommandError> {
    blocking("journal_get_same_day_entries", move || {
        let open = notes::open_vault(&app)?;
        let journal = notes::service(&app)?
            .journal(&open)
            .map_err(|error| failed(&error))?;
        same_day::same_day_entries(&open, &journal, &date).map_err(|error| failed(&error))
    })
    .await
}

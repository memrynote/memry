//! `VaultCalendar`: every calendar read and record write over one vault (spec 007
//! CL012, CL013, CL015, CL018). Built by [`crate::api::vault::Vault::calendar`].
//!
//! Reads answer desktop's calendar IPC for the same rows: the range
//! projection (`GET_RANGE`), search, sources, one event, one imported event.
//! Writes emit the record shapes desktop's handlers emit, each in one
//! transaction with its outbox rows; the shell schedules a sync pass after
//! any of them (`requestVaultSync`).

use std::collections::HashMap;
use std::sync::Arc;

use serde_json::Value;

use crate::api::auth::LocalDevice;
use crate::api::calendar_notification_schedule::{
    self, CalendarAlertWindow, UpcomingCalendarAlert,
};
use crate::api::calendar_records::{
    CalendarEventChanges, CalendarEventDraft, CalendarEventRecord, CalendarExternalEventRecord,
    CalendarItem, CalendarLinkedProject, CalendarRangeRequest, CalendarSourceRecord, CalendarZone,
};
use crate::api::calendar_series::SeriesZoneTables;
use crate::api::errors::{AuthError, StorageError};
use crate::domain::calendar_items::device_sources::{
    self, AccountState, DeviceEvent, DeviceSource,
};
use crate::domain::calendar_items::event_search::{self, EventSearchHit};
use crate::domain::calendar_items::event_series::ZoneBook;
use crate::domain::calendar_items::projection::{self, ProjectionItem, RangeInput};
use crate::domain::calendar_items::providers;
use crate::domain::calendar_items::reads;
use crate::domain::calendar_items::rows;
use crate::domain::calendar_items::selection::{self, SelectionRefusal};
use crate::domain::calendar_items::series_delete;
use crate::domain::calendar_items::write::{self, EventPatch, NewEvent, PromoteRefusal};
use crate::domain::calendar_items::zone::FixedZone;
use crate::seams::secure_store::SecureStore;
use crate::storage::Db;

/// Named `VaultCalendar`, not `Calendar`: the generated Swift type would
/// shadow `Foundation.Calendar` across the whole app.
#[derive(uniffi::Object)]
pub struct VaultCalendar {
    pub(crate) db: Db,
    pub(crate) device_id: String,
}

impl VaultCalendar {
    /// The device id comes from the keychain's signing key, as `Tasks` and
    /// `Inbox` derive it, so every write surface ticks the same clock entry.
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

    pub(crate) fn write<T, F>(&self, f: F) -> Result<T, StorageError>
    where
        F: FnOnce(&rusqlite::Connection, &str, i64) -> Result<T, StorageError> + Send + 'static,
        T: Send + 'static,
    {
        let device = self.device_id.clone();
        self.db
            .call_blocking(move |conn| f(conn, &device, now_ms()))
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

fn range_input(request: CalendarRangeRequest, zone: &CalendarZone) -> RangeInput {
    RangeInput {
        start_at: request.start_at,
        end_at: request.end_at,
        include_unselected_sources: request.include_unselected_sources,
        include_completed_tasks: false,
        include_external: true,
        external_providers: None,
        enabled_property_names: request.enabled_property_names,
        show_notes_by_created: request.show_notes_by_created,
        local_timezone: zone.identifier.clone(),
        include_task_occurrences: false,
        now_ms: now_ms(),
        event_zones: None,
    }
}

impl VaultCalendar {
    fn read_range(
        &self,
        request: CalendarRangeRequest,
        zone: CalendarZone,
        include_task_occurrences: bool,
    ) -> Result<Vec<CalendarItem>, StorageError> {
        self.db.read_blocking(move |conn| {
            let mut input = range_input(request, &zone);
            input.include_task_occurrences = include_task_occurrences;
            Ok(projection::range(conn, &zone, &input)?
                .into_iter()
                .map(CalendarItem::from)
                .collect())
        })
    }
}

fn invalid(what: &str) -> StorageError {
    StorageError::Invalid {
        what: what.to_owned(),
    }
}

/// Desktop's calendar handlers, in the shapes they answer with. Not on the FFI surface.
impl VaultCalendar {
    /// `GET_RANGE` with every input desktop's handler takes (completed tasks, the external
    /// provider filter), in the projection's own shape (`task` included).
    pub fn project(
        &self,
        input: RangeInput,
        zone: CalendarZone,
    ) -> Result<Vec<ProjectionItem>, StorageError> {
        self.db
            .read_blocking(move |conn| projection::range(conn, &zone, &input))
    }

    /// `SEARCH_EVENTS`: events whose title contains `query`, nearest to `now` (an ISO
    /// instant) first, at most `limit` ([`event_search::search`]).
    pub fn search_titles(
        &self,
        query: String,
        limit: usize,
        now: String,
        include_external: bool,
    ) -> Result<Vec<EventSearchHit>, StorageError> {
        self.db.read_blocking(move |conn| {
            event_search::search(conn, &query, limit, &now, include_external)
        })
    }

    /// `LIST_EVENTS`: every event by start, archived ones only when asked ([`reads::events`]).
    pub fn events(&self, include_archived: bool) -> Result<Vec<reads::ListedEvent>, StorageError> {
        self.db
            .read_blocking(move |conn| reads::events(conn, include_archived))
    }

    /// Live event titles for `ids`, in one batched read ([`reads::event_titles_by_ids`]).
    pub fn event_titles(&self, ids: &[String]) -> Result<HashMap<String, String>, StorageError> {
        let refs: Vec<&str> = ids.iter().map(String::as_str).collect();
        self.db
            .read_blocking(|conn| reads::event_titles_by_ids(conn, &refs))
    }

    /// `readDefaultWriteTarget`: the provider and remote calendar tasks, reminders, snoozes and
    /// untargeted events go to ([`providers::default_target`]).
    pub fn default_target(&self) -> Result<Option<(String, String)>, StorageError> {
        self.db.read_blocking(providers::default_target)
    }

    /// `UPDATE_EVENT`, with the fields whose clocks ticked (desktop's `itemCount`).
    pub fn update_event_fields(
        &self,
        id: String,
        changes: CalendarEventChanges,
    ) -> Result<(CalendarEventRecord, Vec<String>), StorageError> {
        self.write(move |conn, device, now| {
            let patch = EventPatch {
                title: changes.title,
                description: changes.description.into_patch(),
                location: changes.location.into_patch(),
                start_at: changes.start_at,
                end_at: changes.end_at.into_patch(),
                timezone: changes.timezone,
                is_all_day: changes.is_all_day,
                target_calendar_id: changes.target_calendar_id.into_patch(),
                color: changes.color.into_patch(),
                reminders: changes
                    .reminders_json
                    .into_patch()
                    .map(calendar_notification_schedule::parse_reminders)
                    .transpose()?,
                ..EventPatch::default()
            };
            let changed = write::update_event(conn, &id, &patch, device, now)?;
            let record = reads::event(conn, &id)?
                .ok_or_else(|| invalid("the event could not be read back"))?;
            Ok((record, changed))
        })
    }

    /// Every imported event, archived ones and this device's subscribed-calendar mirrors
    /// included ([`rows::external_events`]).
    pub fn external_event_rows(&self) -> Result<Vec<rows::ExternalEventRow>, StorageError> {
        self.db.read_blocking(rows::external_events)
    }

    /// Every binding, archived ones included ([`rows::bindings`]).
    pub fn binding_rows(&self) -> Result<Vec<rows::BindingRow>, StorageError> {
        self.db.read_blocking(rows::bindings)
    }

    /// One source by id, a removed one included ([`reads::source`]).
    pub fn source(&self, id: String) -> Result<Option<CalendarSourceRecord>, StorageError> {
        self.db.read_blocking(move |conn| reads::source(conn, &id))
    }

    /// The device-local sources of `provider` ([`device_sources`]): macOS Calendar's rows,
    /// never synced.
    pub fn device_sources(&self, provider: String) -> Result<Vec<DeviceSource>, StorageError> {
        self.db
            .read_blocking(move |conn| device_sources::list(conn, &provider))
    }

    /// Writes one device-local source whole; nothing is enqueued.
    pub fn device_source_upsert(&self, source: DeviceSource) -> Result<(), StorageError> {
        self.write(move |conn, _, _| device_sources::upsert(conn, &source))
    }

    /// Deletes device-local sources with their events; returns how many went.
    pub fn device_source_remove(&self, ids: Vec<String>) -> Result<usize, StorageError> {
        self.write(move |conn, _, _| device_sources::remove(conn, &ids))
    }

    /// One device calendar's read outcome, `Ok(at)` or `Err(code)`; whether the row exists.
    pub fn device_source_record_read(
        &self,
        id: String,
        outcome: Result<String, String>,
    ) -> Result<bool, StorageError> {
        self.write(move |conn, _, now| {
            device_sources::record_read(conn, &id, outcome.as_deref().map_err(String::as_str), now)
        })
    }

    /// A device account's permission and read state ([`device_sources::record_account_state`]).
    pub fn device_source_record_account_state(
        &self,
        id: String,
        state: AccountState,
    ) -> Result<Option<(DeviceSource, bool)>, StorageError> {
        self.write(move |conn, _, now| device_sources::record_account_state(conn, &id, state, now))
    }

    /// A device calendar's mirror made equal to `events` from `window_start` on; `None` when
    /// `source_id` is not a device source.
    pub fn device_events_apply(
        &self,
        source_id: String,
        events: Vec<DeviceEvent>,
        window_start: String,
    ) -> Result<Option<usize>, StorageError> {
        self.write(move |conn, _, now| {
            device_sources::apply_events(conn, &source_id, &events, &window_start, now)
        })
    }

    /// Drops the mirrored events of device sources; returns how many went.
    pub fn device_events_purge(&self, source_ids: Vec<String>) -> Result<usize, StorageError> {
        self.write(move |conn, _, _| device_sources::purge_events(conn, &source_ids))
    }

    /// Marks a calendar event alert dismissed so it will not repeat.
    pub fn dismiss_event_alert(&self, alert_key: String) -> Result<(), StorageError> {
        self.write(move |conn, _, now| {
            crate::domain::calendar_items::alerts::dismiss_alert(conn, &alert_key, now)
        })
    }

    /// Snoozes a calendar event alert until `snooze_until_ms`.
    pub fn snooze_event_alert(
        &self,
        alert_key: String,
        snooze_until_ms: i64,
    ) -> Result<(), StorageError> {
        self.write(move |conn, _, _| {
            crate::domain::calendar_items::alerts::snooze_alert(conn, &alert_key, snooze_until_ms)
        })
    }
}

#[uniffi::export]
impl VaultCalendar {
    /// `GET_RANGE`: every item overlapping `[start_at, end_at)`, sorted.
    pub fn range(
        &self,
        request: CalendarRangeRequest,
        zone: CalendarZone,
    ) -> Result<Vec<CalendarItem>, StorageError> {
        self.read_range(request, zone, false)
    }

    /// Calendar display windows include read-only previews of later task due dates.
    pub fn range_with_task_occurrences(
        &self,
        request: CalendarRangeRequest,
        zone: CalendarZone,
    ) -> Result<Vec<CalendarItem>, StorageError> {
        self.read_range(request, zone, true)
    }

    /// `CalendarSearch`: the range (unselected sources included) filtered by
    /// title or preview, nearest first. The shell limits results after applying its saved view.
    pub fn search(
        &self,
        query: String,
        request: CalendarRangeRequest,
        zone: CalendarZone,
        now_ms: i64,
    ) -> Result<Vec<CalendarItem>, StorageError> {
        self.db.read_blocking(move |conn| {
            let mut input = range_input(request, &zone);
            input.include_unselected_sources = true;
            Ok(
                projection::search(conn, &zone, &input, &query, now_ms, usize::MAX)?
                    .into_iter()
                    .map(CalendarItem::from)
                    .collect(),
            )
        })
    }

    /// `LIST_SOURCES`: live accounts and calendars, accounts first.
    pub fn sources(&self) -> Result<Vec<CalendarSourceRecord>, StorageError> {
        self.db.read_blocking(reads::sources)
    }

    /// `GET_EVENT`, with its live binding.
    pub fn event(&self, id: String) -> Result<Option<CalendarEventRecord>, StorageError> {
        self.db.read_blocking(move |conn| reads::event(conn, &id))
    }

    /// `GET_EXTERNAL_EVENT` (read-only card details).
    pub fn external_event(
        &self,
        id: String,
    ) -> Result<Option<CalendarExternalEventRecord>, StorageError> {
        self.db
            .read_blocking(move |conn| reads::external_event(conn, &id))
    }

    /// Projects linking this event.
    pub fn linked_projects(
        &self,
        event_id: String,
    ) -> Result<Vec<CalendarLinkedProject>, StorageError> {
        self.db
            .read_blocking(move |conn| reads::linked_projects(conn, &event_id))
    }

    /// The time zones of live series, for the shell to resolve.
    pub fn series_timezones(&self) -> Result<Vec<String>, StorageError> {
        self.db.read_blocking(series_delete::series_timezones)
    }

    /// Device-local scheduling preview. This read does not mark an alert fired.
    pub fn upcoming_alerts(
        &self,
        now_ms: i64,
        horizon_ms: i64,
        zones: SeriesZoneTables,
    ) -> Result<Vec<UpcomingCalendarAlert>, StorageError> {
        self.db.read_blocking(move |conn| {
            calendar_notification_schedule::schedule(conn, now_ms, horizon_ms, &zones, false)
                .map(|window| window.alerts)
        })
    }

    /// Current alarms for unended events, including alarms that already fired.
    /// The shell decides whether an elapsed alarm has a pending snooze or repeat.
    pub fn active_alerts(
        &self,
        now_ms: i64,
        horizon_ms: i64,
        zones: SeriesZoneTables,
    ) -> Result<CalendarAlertWindow, StorageError> {
        self.db.read_blocking(move |conn| {
            calendar_notification_schedule::schedule(conn, now_ms, horizon_ms, &zones, true)
        })
    }

    /// `CREATE_EVENT`. Returns the new event.
    pub fn create_event(
        &self,
        draft: CalendarEventDraft,
    ) -> Result<CalendarEventRecord, StorageError> {
        self.write(move |conn, device, now| {
            let id = write::create_event(
                conn,
                &NewEvent {
                    title: draft.title,
                    description: draft.description,
                    location: draft.location,
                    start_at: draft.start_at,
                    end_at: draft.end_at,
                    timezone: draft.timezone,
                    is_all_day: draft.is_all_day,
                    target_calendar_id: draft.target_calendar_id,
                    color: draft.color,
                    recurrence_rule: None,
                    reminders: draft
                        .reminders_json
                        .map(|raw| calendar_notification_schedule::parse_reminders(Some(raw)))
                        .transpose()?,
                },
                device,
                now,
            )?;
            reads::event(conn, &id)?
                .ok_or_else(|| invalid("the created event could not be read back"))
        })
    }

    /// `UPDATE_EVENT` (also move and resize).
    pub fn update_event(
        &self,
        id: String,
        changes: CalendarEventChanges,
    ) -> Result<CalendarEventRecord, StorageError> {
        self.update_event_fields(id, changes)
            .map(|(record, _)| record)
    }

    /// `DELETE_EVENT`.
    pub fn delete_event(&self, id: String) -> Result<(), StorageError> {
        // The FFI shell reads no zones: wall clocks in UTC name the same instants back.
        let named = std::collections::HashMap::new();
        self.write(move |conn, device, now| {
            let book = ZoneBook {
                named: &named,
                device: &FixedZone(0),
                device_name: "UTC",
            };
            series_delete::delete_event(conn, &book, &id, device, now)
        })
    }

    /// `PROMOTE_EXTERNAL_EVENT`: the id of the editable memrynote copy.
    pub fn promote(&self, external_event_id: String) -> Result<String, StorageError> {
        self.write(move |conn, device, now| {
            match write::promote(conn, &external_event_id, device, now)? {
                Ok(id) => Ok(id),
                Err(PromoteRefusal::NotFound) => Err(StorageError::NotFound {
                    what: "that imported event is no longer here".to_owned(),
                }),
                Err(PromoteRefusal::SourceMissing) => {
                    Err(invalid("that event's calendar is no longer connected"))
                }
                Err(PromoteRefusal::ReadOnly) => {
                    Err(invalid("events from a subscribed calendar are read-only"))
                }
            }
        })
    }

    /// `UPDATE_SOURCE_SELECTION`.
    pub fn set_source_selected(
        &self,
        source_id: String,
        selected: bool,
    ) -> Result<(), StorageError> {
        self.write(move |conn, device, now| {
            match selection::set_source_selection(conn, &source_id, selected, device, now)? {
                Ok(()) => Ok(()),
                Err(SelectionRefusal::NotFound) => Err(StorageError::NotFound {
                    what: "that calendar is no longer here".to_owned(),
                }),
                Err(SelectionRefusal::NotACalendar) => {
                    Err(invalid("only calendars can be shown or hidden"))
                }
            }
        })
    }

    /// Private annotations never change the provider's event, even for read-only calendars.
    pub fn set_event_tags(
        &self,
        id: String,
        external: bool,
        tags: Vec<String>,
    ) -> Result<(), StorageError> {
        self.write(move |conn, device, now| {
            crate::domain::calendar_items::facets::set_tags(conn, &id, external, tags, device, now)
        })
    }

    /// EventKit on iOS is read directly rather than through the SQLite mirror.
    pub fn device_event_tags(
        &self,
        ids: Vec<String>,
    ) -> Result<HashMap<String, Vec<String>>, StorageError> {
        self.db.read_blocking(move |conn| {
            crate::domain::calendar_items::facets::device_tags(conn, ids)
        })
    }

    /// A synced calendar setting (D3a) as JSON text, or `nil` when no device
    /// has set it. `path` must start with `calendar.`.
    pub fn setting(&self, path: String) -> Result<Option<String>, StorageError> {
        if !path.starts_with("calendar.") {
            return Err(invalid("only calendar settings are read here"));
        }
        self.db.read_blocking(move |conn| {
            Ok(crate::domain::settings::read(conn, &path)?.map(|value| value.to_string()))
        })
    }

    /// Writes one synced calendar setting (D3a), its own field clock ticked.
    pub fn set_setting(&self, path: String, value_json: String) -> Result<(), StorageError> {
        if !path.starts_with("calendar.") {
            return Err(invalid("only calendar settings are written here"));
        }
        let value: Value =
            serde_json::from_str(&value_json).map_err(|_| invalid("a setting value is JSON"))?;
        self.write(move |conn, device, now| {
            crate::domain::settings::set(conn, &path, value, device, now).map(|_| ())
        })
    }
}

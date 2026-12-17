//! `calendar` (`runCalendar`, `apps/cli/src/cli-commands-misc.ts:23-224`) on the app's calendar
//! service (`memry_desktop::calendar::service`) over the domain open: events, imported events,
//! bindings and the range. The subcommands `runCalendarExtras` adds are in
//! [`crate::calendar_extras`], and `calendar ics` in [`crate::calendar_ics`].
//!
//! The TypeScript printed Electron's table rows, so each printer below writes the keys of
//! `toEvent`, `toExternalEvent` and `toBinding` (`packages/app-core/src/calendar.ts:38-131`) in
//! their order.

use std::io::Write;
use std::path::PathBuf;
use std::sync::Arc;

use memry_core::domain::calendar_items::rows::{BindingRow, ExternalEventRow};
use memry_core::storage::repositories::instants;
use memry_desktop::calendar::service::{
    CalendarCreateEventInput, CalendarError, CalendarListEventsInput, CalendarRangeInput,
    CalendarService, CalendarUpdateEventInput,
};
use memry_desktop::calendar::views::CalendarEventView;
use memry_desktop::registry::AppConfig;
use memry_desktop::session::{HeadlessDomain, OpenVault};
use memry_desktop::settings::SettingsService;
use serde_json::{Value, json};

use crate::context::{VaultContext, storage_error};
use crate::output::print;
use crate::parse::ParsedCli;
use crate::values::require_first;
use crate::{CliError, CliIo, CliResult, Opener, calendar_extras, calendar_ics};

const USAGE: &str = "Usage: memrynote [--vault <path>] calendar events create|get|list|update|delete OR calendar sources|select-source|provider-status|google-settings|set-default-google-calendar|range|external|bindings|linked-notes|providers|provider-calendars|refresh|set-default-calendar|ics|retry-sync|writer-compat (events also: search)";

/// The process cannot tell whether the app is open, and the app neither hears this write nor
/// pushes it until its next calendar sync, so a write always says this.
const APP_NOTICE: &str = "If MemryNote is open, its calendar shows this change once you reopen it, and changes to Google or Apple calendars go out at its next calendar sync (within 5 minutes).";

/// The subcommands that write: events create|update|delete, external promote, select-source and
/// the default Google calendar.
fn writes(parsed: &ParsedCli) -> bool {
    let action = parsed.positionals.first().map(String::as_str);
    match parsed.subcommand.as_deref() {
        Some("events") => matches!(action, Some("create" | "update" | "delete")),
        Some("external") => action == Some("promote"),
        Some("select-source" | "set-default-calendar" | "set-default-google-calendar") => true,
        _ => false,
    }
}

/// The open vault and the app's calendar owners on it.
pub(crate) struct Calendar<'a> {
    pub open: &'a OpenVault,
    pub service: CalendarService,
    pub settings: SettingsService,
}

/// Every subcommand runs on the domain open, whose device the service's writes tick their clocks
/// under.
pub(crate) fn opener(_: &ParsedCli) -> Opener {
    Opener::Domain(run)
}

fn run(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    _vault: &VaultContext,
    domain: &HeadlessDomain,
) -> CliResult {
    // Only `general` and `editor` mirror into `memry-config.json`, and the calendar writes no
    // other group, so the settings service runs on a config that holds nothing and is never
    // written (an unreadable path refuses every write).
    let settings =
        SettingsService::on_device(domain.device(), Arc::new(AppConfig::load(PathBuf::new())));
    let calendar = Calendar {
        open: &domain.open,
        service: CalendarService::new(domain.device(), settings.clone()),
        settings,
    };
    let value = match calendar_extras::run(parsed, &calendar)? {
        Some(value) => value,
        None => match parsed.subcommand.as_deref() {
            Some("range") => range(parsed, &calendar)?,
            Some("external") => external(parsed, &calendar)?,
            Some("bindings") => bindings(parsed, &calendar)?,
            Some("events") => events(parsed, &calendar)?,
            Some("ics") => calendar_ics::run(parsed, &calendar, domain)?,
            _ => return Err(USAGE.into()),
        },
    };
    if writes(parsed) && value.get("success") != Some(&Value::Bool(false)) {
        // Straight to the process's stderr, as `readwise set-options` does: stdout keeps the
        // TypeScript's bytes.
        let _ = writeln!(std::io::stderr().lock(), "{APP_NOTICE}");
    }
    print(io, parsed.json, Some(&value));
    Ok(())
}

/// A calendar owner's error in its own words; a vault the app holds past the busy timeout is
/// [`crate::context::BUSY`].
pub(crate) fn calendar_error(error: CalendarError) -> CliError {
    match error {
        CalendarError::Storage(error) => storage_error(error),
        other => CliError(other.to_string()),
    }
}

/// `parseBooleanFlag`: absent is `None`; the value goes through `parseCliValue`, which must give
/// a boolean.
pub(crate) fn boolean_flag(parsed: &ParsedCli, key: &str) -> Result<Option<bool>, CliError> {
    if !parsed.flags.has(key) {
        return Ok(None);
    }
    let value = parsed.flags.get(key).unwrap_or("true");
    let number = !value.is_empty() && crate::values::js_number(value).is_finite();
    match serde_json::from_str::<Value>(value) {
        Ok(Value::Bool(flag)) if !number => Ok(Some(flag)),
        _ => Err(format!("Invalid boolean: --{key}").into()),
    }
}

/// `--include-task-occurrences` and `--include-completed-tasks` (#7719) ask for what the app's
/// calendar page shows (`pages/calendar.tsx` `rangeInput`): the next due dates of repeating tasks,
/// and completed tasks. Both are additions and default to the service's `false`, so a range
/// without them prints what it printed before.
fn range(parsed: &ParsedCli, calendar: &Calendar<'_>) -> Result<Value, CliError> {
    let input = CalendarRangeInput {
        start_at: parsed.flags.get("start").unwrap_or_default().to_owned(),
        end_at: parsed.flags.get("end").unwrap_or_default().to_owned(),
        include_unselected_sources: Some(parsed.flags.has("include-unselected")),
        include_completed_tasks: boolean_flag(parsed, "include-completed-tasks")?,
        include_task_occurrences: boolean_flag(parsed, "include-task-occurrences")?,
        include_external: None,
        external_providers: None,
    };
    let items = calendar
        .service
        .range(calendar.open, input)
        .map_err(calendar_error)?;
    Ok(json!({ "items": serde_json::to_value(items).unwrap_or_default() }))
}

fn events(parsed: &ParsedCli, calendar: &Calendar<'_>) -> Result<Value, CliError> {
    let action = require_first(&parsed.positionals, "calendar events action")?;
    let args = &parsed.positionals[1..];
    let flag = |key| parsed.flags.get(key).map(str::to_owned);
    let (service, open) = (&calendar.service, calendar.open);
    match action {
        "create" => {
            let title = require_first(args, "calendar event title")?;
            let start_at = flag("start").unwrap_or_default();
            let input = CalendarCreateEventInput {
                title: title.trim().to_owned(),
                description: flag("description"),
                location: flag("location"),
                end_at: flag("end"),
                timezone: Some(flag("timezone").unwrap_or_else(|| "UTC".to_owned())),
                is_all_day: Some(boolean_flag(parsed, "all-day")?.unwrap_or(false)),
                target_calendar_id: None,
                color: None,
                start_at,
                recurrence_rule: None,
                reminders: None,
            };
            if input.title.is_empty() {
                return Err("Calendar event title is required".into());
            }
            if input.start_at.trim().is_empty() {
                return Err("Calendar event start is required".into());
            }
            let created = service.create_event(open, input).map_err(calendar_error)?;
            Ok(event_json(created))
        }
        "get" => {
            let id = require_first(args, "calendar event id")?;
            let listed = service.events(
                open,
                CalendarListEventsInput {
                    include_archived: Some(true),
                },
            );
            let event = listed
                .map_err(calendar_error)?
                .into_iter()
                .find(|e| e.id == id);
            Ok(event.map_or(Value::Null, event_json))
        }
        "list" => {
            let (start, end) = (parsed.flags.get("start"), parsed.flags.get("end"));
            let input = CalendarListEventsInput {
                include_archived: Some(parsed.flags.has("archived")),
            };
            let listed = service.events(open, input).map_err(calendar_error)?;
            Ok(Value::Array(
                listed
                    .into_iter()
                    .filter(|e| start.is_none_or(|start| e.start_at.as_str() >= start))
                    .filter(|e| end.is_none_or(|end| e.start_at.as_str() <= end))
                    .map(event_json)
                    .collect(),
            ))
        }
        "update" => {
            let id = require_first(args, "calendar event id")?;
            let present = |key| parsed.flags.has(key).then(|| flag(key));
            let input = CalendarUpdateEventInput {
                id: id.to_owned(),
                title: flag("title"),
                start_at: flag("start"),
                end_at: present("end"),
                timezone: flag("timezone"),
                description: present("description"),
                location: present("location"),
                is_all_day: boolean_flag(parsed, "all-day")?,
                target_calendar_id: None,
                color: None,
                recurrence_rule: None,
                reminders: None,
            };
            match service.update_event(open, input) {
                Ok((event, _)) => Ok(event_json(event)),
                Err(CalendarError::NotFound(_)) => {
                    Err(format!("Calendar event not found: {id}").into())
                }
                Err(error) => Err(calendar_error(error)),
            }
        }
        "delete" => {
            if !parsed.flags.has("yes") {
                return Err("Pass --yes to delete a calendar event".into());
            }
            let id = require_first(args, "calendar event id")?;
            // The TypeScript deleted by id and answered `true` whether or not a row went.
            match service.delete_event(open, id.to_owned()) {
                Ok(()) | Err(CalendarError::NotFound(_)) => Ok(json!({ "success": true })),
                Err(error) => Err(calendar_error(error)),
            }
        }
        _ => Err(
            "Usage: memrynote [--vault <path>] calendar events create|get|list|update|delete"
                .into(),
        ),
    }
}

fn external(parsed: &ParsedCli, calendar: &Calendar<'_>) -> Result<Value, CliError> {
    let action = require_first(&parsed.positionals, "calendar external action")?;
    let args = &parsed.positionals[1..];
    let rows = || {
        calendar
            .service
            .external_event_rows(calendar.open)
            .map_err(calendar_error)
    };
    match action {
        "list" => {
            let flag = |key| parsed.flags.get(key);
            let archived = parsed.flags.has("archived");
            let events = rows()?
                .into_iter()
                .filter(|e| archived || e.archived_at.is_none())
                .filter(|e| flag("source").is_none_or(|source| e.source_id == source))
                .filter(|e| flag("start").is_none_or(|start| e.start_at.as_str() >= start))
                .filter(|e| flag("end").is_none_or(|end| e.start_at.as_str() <= end))
                .map(external_json)
                .collect();
            Ok(json!({ "events": Value::Array(events) }))
        }
        "get" => {
            let id = require_first(args, "external calendar event id")?;
            let event = rows()?.into_iter().find(|e| e.id == id);
            Ok(event.map_or(Value::Null, external_json))
        }
        "promote" => {
            let id = require_first(args, "external calendar event id")?;
            match calendar.service.promote(calendar.open, id.to_owned()) {
                Ok(event_id) => Ok(json!({ "success": true, "eventId": event_id })),
                Err(CalendarError::NotFound(_)) => {
                    Err(format!("External calendar event not found: {id}").into())
                }
                Err(error) => Err(calendar_error(error)),
            }
        }
        _ => Err("Usage: memrynote [--vault <path>] calendar external list|get|promote".into()),
    }
}

fn bindings(parsed: &ParsedCli, calendar: &Calendar<'_>) -> Result<Value, CliError> {
    let action = require_first(&parsed.positionals, "calendar bindings action")?;
    let args = &parsed.positionals[1..];
    let rows = || {
        calendar
            .service
            .binding_rows(calendar.open)
            .map_err(calendar_error)
    };
    match action {
        "list" => {
            let flag = |key| parsed.flags.get(key);
            let archived = parsed.flags.has("archived");
            let bindings = rows()?
                .into_iter()
                .filter(|b| archived || b.archived_at.is_none())
                .filter(|b| flag("source-type").is_none_or(|t| b.source_type == t))
                .filter(|b| flag("source").is_none_or(|id| b.source_id == id))
                .filter(|b| flag("provider").is_none_or(|p| b.provider == p))
                .map(binding_json)
                .collect();
            Ok(json!({ "bindings": Value::Array(bindings) }))
        }
        "get" => {
            let id = require_first(args, "binding id")?;
            let binding = rows()?.into_iter().find(|b| b.id == id);
            Ok(binding.map_or(Value::Null, binding_json))
        }
        _ => Err("Usage: memrynote [--vault <path>] calendar bindings list|get".into()),
    }
}

/// `toEvent`.
fn event_json(e: CalendarEventView) -> Value {
    json!({
        "id": e.id,
        "title": e.title,
        "description": e.description,
        "location": e.location,
        "startAt": e.start_at,
        "endAt": e.end_at,
        "timezone": e.timezone,
        "isAllDay": e.is_all_day,
        "recurrenceRule": e.recurrence_rule,
        "recurrenceExceptions": e.recurrence_exceptions,
        "attendees": e.attendees,
        "reminders": e.reminders,
        "visibility": e.visibility,
        "colorId": e.color_id,
        "conferenceData": e.conference_data,
        "targetCalendarId": e.target_calendar_id,
        "archivedAt": e.archived_at,
        "createdAt": e.created_at,
        "modifiedAt": e.modified_at,
    })
}

/// A rich field's stored JSON text; text that does not parse prints as `null`.
fn parsed_json(text: Option<String>) -> Value {
    text.and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or(Value::Null)
}

fn iso(ms: Option<i64>) -> Option<String> {
    ms.and_then(instants::to_iso8601)
}

/// `toExternalEvent`.
fn external_json(e: ExternalEventRow) -> Value {
    json!({
        "id": e.id,
        "sourceId": e.source_id,
        "remoteEventId": e.remote_event_id,
        "remoteEtag": e.remote_etag,
        "remoteUpdatedAt": e.remote_updated_at,
        "title": e.title,
        "description": e.description,
        "location": e.location,
        "startAt": e.start_at,
        "endAt": e.end_at,
        "timezone": e.timezone,
        "isAllDay": e.is_all_day,
        "status": e.status,
        "recurrenceRule": parsed_json(e.recurrence_rule_json),
        "attendees": parsed_json(e.attendees_json),
        "reminders": parsed_json(e.reminders_json),
        "visibility": e.visibility,
        "colorId": e.color_id,
        "conferenceData": parsed_json(e.conference_data_json),
        "rawPayload": parsed_json(e.raw_payload_json),
        "archivedAt": e.archived_at,
        "syncedAt": iso(e.synced_at),
        "createdAt": iso(e.created_at),
        "modifiedAt": iso(e.modified_at),
    })
}

/// `toBinding`. `createdAt` is the text the record carried, as Electron stored it.
fn binding_json(b: BindingRow) -> Value {
    json!({
        "id": b.id,
        "sourceType": b.source_type,
        "sourceId": b.source_id,
        "provider": b.provider,
        "remoteCalendarId": b.remote_calendar_id,
        "remoteEventId": b.remote_event_id,
        "ownershipMode": b.ownership_mode,
        "writebackMode": b.writeback_mode,
        "remoteVersion": b.remote_version,
        "lastLocalSnapshot": parsed_json(b.last_local_snapshot_json),
        "archivedAt": b.archived_at,
        "syncedAt": iso(b.synced_at),
        "createdAt": b.created_at_raw.or_else(|| iso(b.created_at)),
        "modifiedAt": iso(b.modified_at),
    })
}

#[cfg(test)]
mod tests {
    use crate::{Opener, opener_of};

    #[test]
    fn calendar_ics_runs_on_the_domain_open() {
        for line in [
            "calendar ics subscribe x",
            "calendar ics unsubscribe x --yes",
            "calendar ics update x --name y",
            "calendar ics refresh x",
            "calendar ics",
        ] {
            assert!(matches!(opener_of(line), Some(Opener::Domain(_))), "{line}");
        }
    }
}

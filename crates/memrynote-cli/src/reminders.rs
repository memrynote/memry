//! `reminders` (`runReminders`, `apps/cli/src/cli-commands-library.ts:102-212`; the service is
//! `packages/app-core/src/reminders.ts`) over the app's reminder service
//! (`memry_desktop::tasks::reminder_service`), which owns every rule of a reminder. The reads
//! open the vault to read; the [`WRITES`] open it as the domain owners take it
//! ([`crate::context::open_domain`]) and write under the device of `device-id.pub`.
//!
//! The output keeps the TypeScript record (`ReminderRecord`): a read prints the reminder without
//! the target the app resolves beside it.

use std::time::{SystemTime, UNIX_EPOCH};

use memry_core::api::errors::AuthError;
use memry_desktop::session::HeadlessDomain;
use memry_desktop::tasks::reminder_contract::{
    ReminderCreateInput, ReminderListInput, ReminderSnoozeInput, ReminderStatus,
    ReminderStatusFilter, ReminderTargetInput, ReminderTargetType, ReminderUpdateInput,
    ReminderView, ReminderWithTargetView,
};
use memry_desktop::tasks::reminder_service::{ReminderError, ReminderService};
use serde_json::{Value, json};

use crate::context::{VaultContext, storage_error};
use crate::output::print;
use crate::parse::ParsedCli;
use crate::values::{parse_number, require_first};
use crate::{CliError, CliIo, CliResult, Opener};

const USAGE: &str = "Usage: memrynote [--vault <path>] reminders create|get|update|list|for-target|due|upcoming|dismiss|snooze|count-pending|bulk-dismiss|delete";

/// The subcommands that write, which open the vault for the domain owners.
const WRITES: [&str; 6] = [
    "create",
    "update",
    "dismiss",
    "snooze",
    "bulk-dismiss",
    "delete",
];

pub(crate) fn opener(parsed: &ParsedCli) -> Opener {
    if WRITES.contains(&parsed.subcommand.as_deref().unwrap_or_default()) {
        Opener::Domain(write)
    } else {
        Opener::Read(read)
    }
}

fn read(parsed: &ParsedCli, io: &mut dyn CliIo, vault: &VaultContext) -> CliResult {
    // A read never asks for the device; only the service's writes do.
    let service = ReminderService::new(vault.vault.db_handle(), || {
        Err(AuthError::InvalidState {
            action: "write a reminder".to_owned(),
            state: "a read-only open".to_owned(),
        })
    });
    let flags = &parsed.flags;
    let value = match parsed.subcommand.as_deref() {
        Some("get") => {
            let id = require_first(&parsed.positionals, "reminder id")?;
            service
                .get(id)
                .map_err(|error| reminder_error(error, id))?
                .map_or(Value::Null, |found| record(&found.reminder))
        }
        Some("list") => {
            let target_type = flags
                .has("target-type")
                .then(|| target_type(flags.get("target-type")))
                .transpose()?;
            let status = status(flags.get("status"))?;
            let limit = parse_number(flags.get("limit"), 50.0)?;
            let offset = parse_number(flags.get("offset"), 0.0)?;
            let input = ReminderListInput {
                target_type,
                target_id: flags.get("target-id").map(str::to_owned),
                status: status.map(ReminderStatusFilter::One),
                from_date: flags.get("from").map(str::to_owned),
                to_date: flags.get("to").map(str::to_owned),
                limit: Some(whole(limit)),
                offset: Some(offset_of(offset, flags.get("offset"))?),
            };
            let page = service
                .list(&input)
                .map_err(|error| reminder_error(error, ""))?;
            json!({
                "reminders": records(&page.reminders),
                "total": page.total,
                "hasMore": page.has_more,
            })
        }
        Some("for-target") => {
            let input = ReminderTargetInput {
                target_type: target_type(parsed.positionals.first().map(String::as_str))?,
                target_id: parsed.positionals.get(1).cloned().unwrap_or_default(),
            };
            let found = service
                .for_target(&input)
                .map_err(|error| reminder_error(error, ""))?;
            Value::Array(found.iter().map(record).collect())
        }
        Some("due") => {
            let due = service
                .due(now_ms())
                .map_err(|error| reminder_error(error, ""))?;
            records(&due)
        }
        Some("upcoming") => {
            let days = parse_number(flags.get("days"), 7.0)?;
            let page = service
                .upcoming(Some(whole(days)), now_ms())
                .map_err(|error| reminder_error(error, ""))?;
            records(&page.reminders)
        }
        Some("count-pending") => json!(
            service
                .count_pending()
                .map_err(|error| reminder_error(error, ""))?
        ),
        _ => return Err(USAGE.into()),
    };
    print(io, parsed.json, Some(&value));
    Ok(())
}

fn write(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    vault: &VaultContext,
    domain: &HeadlessDomain,
) -> CliResult {
    let device = domain.local_device.device_id().to_owned();
    let service = ReminderService::new(vault.vault.db_handle(), move || Ok(device.clone()));
    let (flags, positionals) = (&parsed.flags, &parsed.positionals);
    let now = now_ms();
    let value = match parsed.subcommand.as_deref() {
        Some("create") => {
            let input = create_input(parsed)?;
            let made = service
                .create(&input, now)
                .map_err(|error| reminder_error(error, ""))?;
            record(&made.value)
        }
        Some("update") => {
            let id = require_first(positionals, "reminder id")?;
            let input = ReminderUpdateInput {
                id: id.to_owned(),
                remind_at: flags.get("at").map(str::to_owned),
                title: nullable(parsed, "title"),
                note: nullable(parsed, "note"),
            };
            match service.update(&input, now) {
                Ok(updated) => record(&updated.value),
                // `update` answers null for an id no reminder has.
                Err(ReminderError::NotFound) => Value::Null,
                Err(error) => return Err(reminder_error(error, id)),
            }
        }
        Some("dismiss") => {
            let id = require_first(positionals, "reminder id")?;
            let dismissed = service
                .dismiss(id, now)
                .map_err(|error| reminder_error(error, id))?;
            record(&dismissed.value)
        }
        Some("snooze") => {
            let id = require_first(positionals, "reminder id")?;
            let until = flags
                .get("until")
                .or(positionals.get(1).map(String::as_str))
                .unwrap_or_default();
            let input = ReminderSnoozeInput {
                id: id.to_owned(),
                snooze_until: until.to_owned(),
            };
            let snoozed = service
                .snooze(&input, now)
                .map_err(|error| reminder_error(error, id))?;
            record(&snoozed.value)
        }
        Some("bulk-dismiss") => {
            // An empty id names no reminder, and no id dismisses nothing, as the TypeScript's
            // loop finds no row for either.
            let ids: Vec<String> = positionals
                .iter()
                .filter(|id| !id.is_empty())
                .cloned()
                .collect();
            let dismissed = if ids.is_empty() {
                0
            } else {
                let done = service.bulk_dismiss(&ids, now);
                if let Some(error) = done.failure {
                    // Each dismiss is its own write: say how many landed, so a rerun is safe.
                    let CliError(message) = reminder_error(error, "");
                    return Err(format!(
                        "{message} ({} of {} reminders were dismissed before it; run the command again to dismiss the rest)",
                        done.dismissed.len(),
                        ids.len()
                    )
                    .into());
                }
                done.dismissed.len()
            };
            json!({ "success": true, "dismissedCount": dismissed })
        }
        Some("delete") => {
            if !flags.has("yes") {
                return Err("Pass --yes to delete a reminder".into());
            }
            let id = require_first(positionals, "reminder id")?;
            match service.delete(id, now) {
                // A reminder that is already gone is deleted, as the TypeScript answers.
                Ok(_) | Err(ReminderError::NotFound) => json!({ "success": true }),
                Err(error) => return Err(reminder_error(error, id)),
            }
        }
        _ => return Err(USAGE.into()),
    };
    print(io, parsed.json, Some(&value));
    Ok(())
}

/// The arguments of `create`, refused in the TypeScript's order and words: the target type, the
/// highlight offsets, then (`app.reminders.create`) the target id and the highlight text.
fn create_input(parsed: &ParsedCli) -> Result<ReminderCreateInput, CliError> {
    let flags = &parsed.flags;
    let target_type = target_type(parsed.positionals.first().map(String::as_str))?;
    let offset = |key: &str| -> Result<Option<i64>, CliError> {
        if !flags.has(key) {
            return Ok(None);
        }
        let value = parse_number(flags.get(key), 0.0)?;
        if value.fract() != 0.0 || value.abs() > 9_007_199_254_740_991.0 {
            return Err(format!("--{key} must be a whole number").into());
        }
        Ok(Some(value as i64))
    };
    let (highlight_start, highlight_end) = (offset("highlight-start")?, offset("highlight-end")?);
    let target_id = parsed.positionals.get(1).cloned().unwrap_or_default();
    if target_id.trim().is_empty() {
        return Err("Reminder target id is required".into());
    }
    let highlight_text = flags.get("highlight-text").map(str::to_owned);
    if target_type == ReminderTargetType::Highlight
        && highlight_text
            .as_deref()
            .is_none_or(|text| text.trim().is_empty())
    {
        return Err("Highlight reminders require --highlight-text".into());
    }
    Ok(ReminderCreateInput {
        target_type,
        target_id,
        remind_at: flags.get("at").unwrap_or_default().to_owned(),
        title: flags.get("title").map(str::to_owned),
        note: flags.get("note").map(str::to_owned),
        highlight_text,
        highlight_start,
        highlight_end,
        anchor_id: None,
    })
}

/// `parseReminderTargetType`.
fn target_type(value: Option<&str>) -> Result<ReminderTargetType, CliError> {
    Ok(match value {
        Some("note") => ReminderTargetType::Note,
        Some("journal") => ReminderTargetType::Journal,
        Some("highlight") => ReminderTargetType::Highlight,
        Some("task") => ReminderTargetType::Task,
        Some("note_date") => ReminderTargetType::NoteDate,
        _ => {
            return Err(
                "Reminder target type must be note, journal, highlight, task, or note_date".into(),
            );
        }
    })
}

/// `parseReminderStatus`: none for an absent or empty flag.
fn status(value: Option<&str>) -> Result<Option<ReminderStatus>, CliError> {
    Ok(match value {
        None | Some("") => None,
        Some("pending") => Some(ReminderStatus::Pending),
        Some("triggered") => Some(ReminderStatus::Triggered),
        Some("dismissed") => Some(ReminderStatus::Dismissed),
        Some("snoozed") => Some(ReminderStatus::Snoozed),
        Some(other) => return Err(format!("Invalid reminder status: {other}").into()),
    })
}

/// `parseNullableFlag`: absent leaves the field alone, the word `null` clears it.
fn nullable(parsed: &ParsedCli, key: &str) -> Option<Option<String>> {
    parsed.flags.has(key).then(|| {
        parsed
            .flags
            .get(key)
            .filter(|value| *value != "null")
            .map(str::to_owned)
    })
}

/// A count the service takes whole; anything else is 0, which its own range check refuses.
fn whole(value: f64) -> u32 {
    if value.fract() == 0.0 && (0.0..=f64::from(u32::MAX)).contains(&value) {
        value as u32
    } else {
        0
    }
}

fn offset_of(value: f64, text: Option<&str>) -> Result<u32, CliError> {
    if value.fract() == 0.0 && (0.0..=f64::from(u32::MAX)).contains(&value) {
        Ok(value as u32)
    } else {
        Err(format!("Invalid offset: {}", text.unwrap_or_default()).into())
    }
}

/// `ReminderRecord`: the reminder without the target the app resolves beside it.
fn record(reminder: &ReminderView) -> Value {
    serde_json::to_value(reminder).expect("a reminder serializes")
}

fn records(found: &[ReminderWithTargetView]) -> Value {
    Value::Array(found.iter().map(|found| record(&found.reminder)).collect())
}

/// The message of a reminder command's failure; `id` names the reminder a not-found is about.
fn reminder_error(error: ReminderError, id: &str) -> CliError {
    match error {
        ReminderError::NotFound => CliError(format!("Reminder not found: {id}")),
        ReminderError::Storage(error) => storage_error(error),
        error => CliError(error.to_string()),
    }
}

pub(crate) fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| {
            i64::try_from(since.as_millis()).unwrap_or(i64::MAX)
        })
}

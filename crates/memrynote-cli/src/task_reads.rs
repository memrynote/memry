//! `tasks today|upcoming|overdue|stats` (`createTasksService`, `packages/app-core/src/tasks.ts:429-456`)
//! and `tasks activity` (`runTaskActivity`, `apps/cli/src/commands/project-links.ts:170-191`).
//! The day views are the TypeScript's filters over the app's task list ([`tasks::every`]), on
//! the UTC date `todayIso` gave; the feed is the app's own (`TasksService::activity`).

use memry_desktop::session::HeadlessDomain;
use memry_desktop::tasks::contract::TaskView;
use memry_desktop::tasks::service::TasksService;
use memry_desktop::tasks::write_contract::TaskActivityListInput;
use serde_json::{Value, json};

use crate::context::{VaultContext, storage_error};
use crate::journal::{date_of_number, day_number, today};
use crate::output::print;
use crate::parse::ParsedCli;
use crate::tasks::{self, record, whole};
use crate::values::{parse_number, require_first};
use crate::{CliError, CliIo, CliResult};

/// The subcommands this module reads.
pub(crate) const READS: [&str; 5] = ["today", "upcoming", "overdue", "stats", "activity"];

pub(crate) fn read(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    _: &VaultContext,
    domain: &HeadlessDomain,
) -> CliResult {
    let tasks = TasksService::open_for(&domain.open, &domain.local_device);
    let flags = &parsed.flags;
    let date = || flags.get("date").map_or_else(today, str::to_owned);
    let value = match parsed.subcommand.as_deref().unwrap_or_default() {
        "activity" => activity(&tasks, parsed)?,
        "today" => {
            let date = date();
            listed(&tasks, |due| due.is_some_and(|due| due == date))?
        }
        "upcoming" => {
            let days = match flags.has("days") {
                true => parse_number(flags.get("days"), 7.0)?,
                false => 7.0,
            };
            let from = flags.get("from").map_or_else(today, str::to_owned);
            let until = add_days(&from, days)?;
            listed(&tasks, |due| {
                let due = due.unwrap_or_default();
                due >= from.as_str() && due <= until.as_str()
            })?
        }
        "overdue" => {
            let date = date();
            listed(&tasks, |due| due.is_some_and(|due| due < date.as_str()))?
        }
        _ => stats(&tasks, &date())?,
    };
    print(io, parsed.json, Some(&value));
    Ok(())
}

/// The open, unarchived tasks whose due date passes `keep`, in position order (`list`).
fn listed(tasks: &TasksService, keep: impl Fn(Option<&str>) -> bool) -> Result<Value, CliError> {
    let mut found: Vec<TaskView> = tasks::every(tasks, false, false)?;
    found.retain(|task| keep(task.due_date.as_deref()));
    found.sort_by_key(|task| task.position);
    Ok(Value::Array(found.iter().map(record).collect()))
}

/// `stats`: every task, the completed and archived ones too, counted against `date`.
fn stats(tasks: &TasksService, date: &str) -> Result<Value, CliError> {
    let all = tasks::every(tasks, true, true)?;
    let count = |keep: &dyn Fn(&TaskView) -> bool| all.iter().filter(|task| keep(task)).count();
    let open = |task: &TaskView| task.completed_at.is_none();
    Ok(json!({
        "total": all.len(),
        "completed": count(&|task| task.completed_at.is_some()),
        "archived": count(&|task| task.archived_at.is_some()),
        "overdue": count(&|task| open(task) && task.due_date.as_deref().is_some_and(|due| due < date)),
        "dueToday": count(&|task| open(task) && task.due_date.as_deref() == Some(date)),
    }))
}

/// `addDays`: `days` after the UTC midnight of `date` as `toISOString` dates it. A date
/// `new Date` cannot read, or a sum past its range, throws `RangeError: Invalid time value`.
fn add_days(date: &str, days: f64) -> Result<String, CliError> {
    let invalid = || CliError::from("Invalid time value");
    let first = day_number(date).ok_or_else(invalid)?;
    let day_of_month = date[8..].parse::<f64>().map_err(|_| invalid())?;
    // `setUTCDate(getUTCDate() + days)` truncates the sum, not `days`.
    let offset = (day_of_month + days).trunc() - day_of_month;
    let day = first as f64 + offset;
    // `new Date` holds 100,000,000 days either side of 1970-01-01.
    if !day.is_finite() || day.abs() > 100_000_000.0 {
        return Err(invalid());
    }
    let text = date_of_number(day as i64);
    let (year, rest) = text.split_at(text.len() - 6);
    Ok(match year.parse::<i64>() {
        Ok(year) if (0..=9999).contains(&year) => text,
        Ok(year) if year < 0 => format!("-{:06}{rest}", -year),
        _ => format!("+{year:0>6}{rest}"),
    })
}

/// `taskActivity.list`: one task's feed, newest first, with this device's rows marked.
fn activity(tasks: &TasksService, parsed: &ParsedCli) -> Result<Value, CliError> {
    let flags = &parsed.flags;
    let task_id = require_first(&parsed.positionals, "task id")?;
    let number = |key: &str, fallback: i64| match flags.has(key) {
        true => whole(flags.get(key), fallback).map(Some),
        false => Ok(None),
    };
    let actions = flags.list("action");
    let input = TaskActivityListInput {
        task_id: task_id.to_owned(),
        limit: number("limit", 50)?,
        offset: number("offset", 0)?,
        actions: (!actions.is_empty()).then(|| actions.to_vec()),
    };
    let page = tasks.activity(input).map_err(storage_error)?;
    let entries: Vec<Value> = page
        .entries
        .into_iter()
        .map(|entry| {
            json!({
                "id": entry.id,
                "taskId": entry.task_id,
                "action": entry.action,
                "field": entry.field,
                "oldValue": entry.old_value,
                "newValue": entry.new_value,
                "actor": entry.actor,
                "isThisDevice": entry.is_this_device,
                "createdAt": entry.created_at,
            })
        })
        .collect();
    Ok(json!({ "entries": entries, "total": page.total, "hasMore": page.has_more }))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `addDays` as V8 runs it: the month rolls over, the sum is truncated, years past 9999 take
    /// the expanded form, and text `new Date` cannot read throws.
    #[test]
    fn add_days_follows_javascript_dates() {
        assert_eq!(add_days("2026-02-27", 7.0).unwrap(), "2026-03-06");
        assert_eq!(add_days("2026-03-05", -1.5).unwrap(), "2026-03-03");
        assert_eq!(add_days("2026-03-05", 1.5).unwrap(), "2026-03-06");
        assert_eq!(add_days("9999-12-31", 1.0).unwrap(), "+010000-01-01");
        assert_eq!(add_days("0000-01-01", -1.0).unwrap(), "-000001-12-31");
        for (date, days) in [("soon", 7.0), ("2026-13-01", 7.0), ("2026-03-01", 1e9)] {
            assert_eq!(
                add_days(date, days),
                Err("Invalid time value".into()),
                "{date}"
            );
        }
    }

    /// The day views and the feed read under the device; they write nothing.
    #[test]
    fn day_views_and_the_feed_open_the_domain() {
        for line in [
            "tasks today",
            "tasks upcoming",
            "tasks overdue",
            "tasks stats",
            "tasks activity",
        ] {
            assert!(
                matches!(crate::opener_of(line), Some(crate::Opener::Domain(_))),
                "{line}"
            );
        }
    }
}

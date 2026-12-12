//! `journal` (`runJournal`, `apps/cli/src/cli-commands-work.ts:585-657`; the `journal` service of
//! `apps/cli/src/app-core/memry-app.ts:390-487` and `app-core/journal-properties.ts`).
//!
//! The reads list the days the vault's index holds a file for and print what the TypeScript
//! computed from them: each day as `readNote`'s record ([`record`]), the heatmap, the year's
//! counts, the tags and the streak. `write`, `append` and `delete` go through the app's own day
//! operations on the headless writer (`NotesService::update_day`, `delete_day`). `context`
//! reads the tasks and `properties` the property definitions, so both open the domain.

use std::collections::{BTreeSet, HashMap};
use std::time::{SystemTime, UNIX_EPOCH};

use memry_core::domain::note_list::{ListedNote, NoteListQuery, NoteSort};
use memry_core::domain::property_values::property_type;
use memry_core::domain::task_filter::locale_compare;
use memry_core::markdown::frontmatter::{js_trim, json_to_yaml};
use memry_desktop::journal::update::DayUpdate;
use memry_desktop::notes::properties::definition_types;
use memry_desktop::session::{HeadlessDomain, HeadlessWriter};
use serde_json::{Map, Value, json};

use crate::context::{VaultContext, notes_error, storage_error};
use crate::note_record::record;
use crate::output::{f64_to_string, print};
use crate::parse::ParsedCli;
use crate::values::{parse_number, require_first};
use crate::{CliError, CliIo, CliResult, Opener};

const USAGE: &str = "Usage: memrynote [--vault <path>] journal get|write|append|delete|month|heatmap|stats|context|tags|streak|properties";

/// How many days the TypeScript read (`notes.list({ journalOnly: true, limit: 10000 })`).
const DAY_LIMIT: usize = 10_000;

pub(crate) fn opener(parsed: &ParsedCli) -> Opener {
    match parsed.subcommand.as_deref().unwrap_or_default() {
        "write" | "append" | "delete" => Opener::Writer(write),
        "context" | "properties" => Opener::Domain(domain),
        _ => Opener::Read(read),
    }
}

fn read(parsed: &ParsedCli, io: &mut dyn CliIo, vault: &VaultContext) -> CliResult {
    let date_of = |row: &ListedNote| row.journal_date.clone().unwrap_or_default();
    let value = match parsed.subcommand.as_deref() {
        Some("get") => {
            let date = require_first(&parsed.positionals, "journal date")?;
            day_record(vault, date)?
        }
        Some("month") => {
            let (year, month) = (year(parsed)?, parse_number(positional(parsed, 1), 0.0)?);
            let prefix = format!("{}-{:0>2}-", f64_to_string(year), f64_to_string(month));
            let days = days(vault)?.into_iter();
            let month = days.filter(|row| date_of(row).starts_with(&prefix));
            Value::Array(records(vault, month)?)
        }
        Some("heatmap") => {
            let prefix = format!("{}-", f64_to_string(year(parsed)?));
            let mut out = Vec::new();
            for row in days(vault)?
                .into_iter()
                .filter(|row| date_of(row).starts_with(&prefix))
            {
                let words = record(&vault.root, &row)?["wordCount"].clone();
                out.push(json!({ "date": date_of(&row), "count": 1, "wordCount": words }));
            }
            Value::Array(out)
        }
        Some("stats") => {
            let year = year(parsed)?;
            let prefix = format!("{}-", f64_to_string(year));
            let days = days(vault)?.into_iter();
            let days: Vec<_> = days
                .filter(|row| date_of(row).starts_with(&prefix))
                .collect();
            let mut words = 0;
            for row in &days {
                words += record(&vault.root, row)?["wordCount"]
                    .as_u64()
                    .unwrap_or_default();
            }
            json!({ "year": year, "entries": days.len(), "words": words })
        }
        Some("tags") => tags(vault)?,
        Some("streak") => {
            let dates: BTreeSet<String> = days(vault)?.iter().map(date_of).collect();
            streak(&dates, &today())
        }
        _ => return Err(USAGE.into()),
    };
    print(io, parsed.json, Some(&value));
    Ok(())
}

fn write(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    vault: &VaultContext,
    writer: &HeadlessWriter,
) -> CliResult {
    let value = match parsed.subcommand.as_deref() {
        Some("delete") => {
            if !parsed.flags.has("yes") {
                return Err("Pass --yes to delete a journal entry".into());
            }
            let date = require_first(&parsed.positionals, "journal date")?;
            // `--yes` is the user's word that a kept day's text the trash refuses goes for good.
            let success = match day(vault, date)? {
                Some(_) => writer
                    .notes
                    .delete_day(&writer.open, date, true)
                    .map_err(notes_error)?,
                None => false,
            };
            json!({ "success": success })
        }
        Some(verb @ ("write" | "append")) => {
            let date = require_first(&parsed.positionals, "journal date")?;
            let given = positional(parsed, 1).unwrap_or_default();
            // `upsertJournal`: `append` puts its text on a line of its own after the day's
            // (`notes.update`), and an empty one leaves the day as it is.
            let content = match (verb, day(vault, date)?) {
                ("append", Some(_)) if given.is_empty() => None,
                ("append", Some(row)) => {
                    let body = record(&vault.root, &row)?["content"].clone();
                    let body = body.as_str().unwrap_or_default();
                    Some(js_trim(&format!("{body}\n{given}")).to_owned())
                }
                _ => Some(given.to_owned()),
            };
            if let Some(content) = content {
                let update = DayUpdate {
                    date: date.to_owned(),
                    content: Some(content),
                    ..DayUpdate::default()
                };
                writer
                    .notes
                    .update_day(&writer.open, update)
                    .map_err(notes_error)?;
            }
            day_record(vault, date)?
        }
        _ => unreachable!("opener routes only write, append and delete here"),
    };
    print(io, parsed.json, Some(&value));
    Ok(())
}

fn domain(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    vault: &VaultContext,
    domain: &HeadlessDomain,
) -> CliResult {
    let value = match parsed.subcommand.as_deref() {
        Some("context") => {
            let date = require_first(&parsed.positionals, "journal date")?;
            day_context(domain, date)?
        }
        Some("properties") => {
            let from = require_first(&parsed.positionals, "from date (YYYY-MM-DD)")?;
            let to = positional(parsed, 1).unwrap_or(from);
            properties(vault, domain, from, to)?
        }
        _ => unreachable!("opener routes only context and properties here"),
    };
    print(io, parsed.json, Some(&value));
    Ok(())
}

fn positional(parsed: &ParsedCli, index: usize) -> Option<&str> {
    parsed.positionals.get(index).map(String::as_str)
}

fn year(parsed: &ParsedCli) -> Result<f64, CliError> {
    parse_number(
        Some(require_first(&parsed.positionals, "journal year")?),
        0.0,
    )
}

/// The days with a file, last modified first, at most [`DAY_LIMIT`].
fn days(vault: &VaultContext) -> Result<Vec<ListedNote>, CliError> {
    let query = NoteListQuery {
        sort: NoteSort::Modified,
        ascending: false,
        limit: u32::MAX,
        include_journals: true,
        ..NoteListQuery::default()
    };
    let page = vault
        .vault
        .note_files()
        .list_notes(query)
        .map_err(storage_error)?;
    let days = page
        .notes
        .into_iter()
        .filter(|row| row.journal_date.is_some());
    Ok(days.take(DAY_LIMIT).collect())
}

/// The day of `date` (`getJournalNoteMetadataByDate`).
fn day(vault: &VaultContext, date: &str) -> Result<Option<ListedNote>, CliError> {
    let mut days = days(vault)?.into_iter();
    Ok(days.find(|row| row.journal_date.as_deref() == Some(date)))
}

/// `getJournalByDate`: the day's record, `null` when it has none.
fn day_record(vault: &VaultContext, date: &str) -> Result<Value, CliError> {
    match day(vault, date)? {
        Some(row) => record(&vault.root, &row),
        None => Ok(Value::Null),
    }
}

fn records(
    vault: &VaultContext,
    rows: impl Iterator<Item = ListedNote>,
) -> Result<Vec<Value>, CliError> {
    rows.map(|row| record(&vault.root, &row)).collect()
}

/// Counts by key, in first-seen order (a JavaScript `Map`).
type Counts = Vec<(String, u64)>;

fn bump(counts: &mut Counts, key: &str) {
    match counts.iter_mut().find(|(seen, _)| seen == key) {
        Some((_, count)) => *count += 1,
        None => counts.push((key.to_owned(), 1)),
    }
}

/// `allTags`: each trimmed tag of the days and how many days carry it, by `localeCompare`.
fn tags(vault: &VaultContext) -> Result<Value, CliError> {
    let mut counts = Counts::new();
    for row in days(vault)? {
        for tag in record(&vault.root, &row)?["tags"]
            .as_array()
            .into_iter()
            .flatten()
        {
            let tag = js_trim(tag.as_str().unwrap_or_default());
            if tag.is_empty() {
                continue;
            }
            bump(&mut counts, tag);
        }
    }
    counts.sort_by(|a, b| locale_compare(&a.0, &b.0));
    let tags = counts.into_iter();
    Ok(Value::Array(
        tags.map(|(tag, count)| json!({ "tag": tag, "count": count }))
            .collect(),
    ))
}

/// `streak`: the run of days up to `today` (UTC), and the longest run of consecutive days.
fn streak(dates: &BTreeSet<String>, today: &str) -> Value {
    let mut current = 0;
    let mut cursor = day_number(today);
    while let Some(day) = cursor.filter(|day| dates.contains(&date_of_number(*day))) {
        current += 1;
        cursor = Some(day - 1);
    }
    let (mut longest, mut run) = (0, 0);
    let mut previous: Option<i64> = None;
    for date in dates {
        let day = day_number(date);
        run = match (previous, day) {
            (Some(previous), Some(day)) if day - 1 == previous => run + 1,
            _ => 1,
        };
        longest = longest.max(run);
        previous = day;
    }
    json!({ "current": current, "longest": longest })
}

/// Today's UTC date, `YYYY-MM-DD` (`dateKey(new Date())`).
pub(crate) fn today() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs());
    date_of_number(i64::try_from(secs / 86_400).unwrap_or_default())
}

/// Days since 1970-01-01 of a `YYYY-MM-DD` date, `None` for any other text.
pub(crate) fn day_number(date: &str) -> Option<i64> {
    let mut parts = date.splitn(3, '-');
    let mut next = |len: usize| {
        let part = parts.next().filter(|part| part.len() == len)?;
        part.bytes()
            .all(|b| b.is_ascii_digit())
            .then(|| part.parse::<i64>().ok())?
    };
    let (y, m, d) = (next(4)?, next(2)?, next(2)?);
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    // Howard Hinnant's `days_from_civil`.
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * ((m + 9) % 12) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some(era * 146_097 + doe - 719_468)
}

/// `YYYY-MM-DD` of a day number (`civil_from_days`).
pub(crate) fn date_of_number(days: i64) -> String {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}")
}

/// `dayContext`: the open tasks due on `date` in position order, and how many open tasks are
/// due before it (`tasks.today`, `tasks.overdue`).
fn day_context(domain: &HeadlessDomain, date: &str) -> Result<Value, CliError> {
    let tasks = domain.open.vault.tasks_for(&domain.local_device);
    let tasks = tasks.all().map_err(storage_error)?;
    let open = tasks
        .iter()
        .filter(|task| task.completed_at.is_none() && task.archived_at.is_none());
    let overdue = open
        .clone()
        .filter(|task| task.due_date.as_deref().is_some_and(|due| due < date))
        .count();
    let due = open.filter(|task| task.due_date.as_deref() == Some(date));
    let tasks: Vec<Value> = due
        .map(|task| {
            let mut out = Map::new();
            out.insert("id".into(), json!(task.id));
            out.insert("title".into(), json!(task.title));
            out.insert("completed".into(), json!(false));
            let priority = match task.priority {
                p if p >= 4 => Some("urgent"),
                3 => Some("high"),
                2 => Some("medium"),
                1 => Some("low"),
                _ => None,
            };
            if let Some(priority) = priority {
                out.insert("priority".into(), json!(priority));
            }
            out.insert("isOverdue".into(), json!(false));
            Value::Object(out)
        })
        .collect();
    Ok(json!({ "date": date, "tasks": tasks, "events": [], "overdueCount": overdue }))
}

/// `journalPropertyRows`: the days in `from..=to` with their properties, oldest first, and every
/// property any day has, its type (the definition's, else the type most of its values infer)
/// and how many days carry it, most used first.
fn properties(
    vault: &VaultContext,
    domain: &HeadlessDomain,
    from: &str,
    to: &str,
) -> Result<Value, CliError> {
    for (label, value) in [("from", from), ("to", to)] {
        let digits =
            |range: std::ops::Range<usize>| value.as_bytes()[range].iter().all(u8::is_ascii_digit);
        let dated = value.len() == 10
            && value.as_bytes()[4] == b'-'
            && value.as_bytes()[7] == b'-'
            && digits(0..4)
            && digits(5..7)
            && digits(8..10);
        if !dated {
            return Err(format!("Invalid {label} date (YYYY-MM-DD): {value}").into());
        }
    }
    let mut days = days(vault)?;
    days.sort_by(|a, b| a.journal_date.cmp(&b.journal_date));
    let mut rows = Vec::new();
    // name -> type -> count, each in first-seen order.
    let mut by_name: Vec<(String, Counts)> = Vec::new();
    for row in &days {
        let note = record(&vault.root, row)?;
        let date = row.journal_date.clone().unwrap_or_default();
        let properties = note["properties"].as_object().cloned().unwrap_or_default();
        for (name, value) in &properties {
            let type_name = property_type(name, &json_to_yaml(value), None);
            let types = match by_name.iter().position(|(seen, _)| seen == name) {
                Some(index) => &mut by_name[index].1,
                None => {
                    by_name.push((name.clone(), Vec::new()));
                    &mut by_name.last_mut().expect("pushed").1
                }
            };
            bump(types, &type_name);
        }
        if (from..=to).contains(&date.as_str()) {
            rows.push(json!({
                "id": row.id,
                "date": date,
                "path": row.path,
                "title": row.title,
                "properties": properties,
            }));
        }
    }
    let defined: HashMap<String, String> =
        definition_types(&vault.root, &vault.vault, &domain.device());
    let mut summary: Vec<(String, String, u64)> = by_name
        .into_iter()
        .map(|(name, mut types)| {
            let total = types.iter().map(|(_, count)| count).sum();
            types.sort_by_key(|(_, count)| std::cmp::Reverse(*count));
            let inferred = types.into_iter().next().map(|(type_name, _)| type_name);
            let type_name = defined.get(&name).cloned().or(inferred).unwrap_or_default();
            (name, type_name, total)
        })
        .collect();
    summary.sort_by(|a, b| b.2.cmp(&a.2).then_with(|| locale_compare(&a.0, &b.0)));
    let summary = summary
        .into_iter()
        .map(|(name, type_name, count)| json!({ "name": name, "type": type_name, "count": count }));
    Ok(json!({ "rows": rows, "properties": summary.collect::<Vec<_>>() }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dates(list: &[&str]) -> BTreeSet<String> {
        list.iter().map(|date| (*date).to_owned()).collect()
    }

    #[test]
    /// The expected values are the TypeScript `streak` run on the same dates and day.
    fn streak_counts_back_from_today_and_finds_the_longest_run() {
        let list = dates(&[
            "2024-02-28",
            "2024-02-29",
            "2024-03-01",
            "2024-12-31",
            "2025-01-01",
        ]);
        assert_eq!(
            streak(&list, "2025-01-01"),
            json!({ "current": 2, "longest": 3 })
        );
        assert_eq!(
            streak(&list, "2025-01-02"),
            json!({ "current": 0, "longest": 3 })
        );
        assert_eq!(
            streak(&dates(&[]), "2025-01-02"),
            json!({ "current": 0, "longest": 0 })
        );
        assert_eq!(
            date_of_number(day_number("2000-03-01").unwrap() - 1),
            "2000-02-29"
        );
        assert_eq!(
            date_of_number(day_number("1970-01-01").unwrap()),
            "1970-01-01"
        );
    }
}

//! The `inbox` commands that file, convert, batch or undo captures (`runInbox`,
//! `apps/cli/src/cli-commands-work.ts:468-555`, and `runInboxExtras`,
//! `apps/cli/src/commands/inbox.ts:49-124`), with the captures and the retry of
//! [`crate::inbox_capture`]. Each is the app's own operation on [`InboxItems`]: a filing makes its
//! note through the notes service of the headless writer ([`WRITER`]), the rest run on the domain
//! open ([`DOMAIN`]). The output keeps the TypeScript's shapes and messages.
//!
//! The app's filing lock is per process, so a command here refuses a capture whose filing journal
//! is on disk (a filing the app runs, or one a crash cut, which the app keeps for its retry), as
//! `inbox archive` and `delete` do.

use memry_core::api::inbox_records::InboxItemRecord;
use memry_desktop::services::inbox_items::{
    BulkArchiveInput, BulkFileDestination, BulkFileInput, BulkResponse, BulkSnoozeInput,
    BulkTagInput, ConvertEventInput, ConvertReminderInput, ConvertTaskInput, DestinationKind,
    FileTarget, FilingTarget, InboxItems, check_bulk_archive, check_bulk_file, check_bulk_tag,
    check_tags,
};
use memry_desktop::session::{HeadlessDomain, HeadlessWriter};
use serde_json::{Value, json};

use crate::context::{VaultContext, storage_error};
use crate::inbox::{ID, Opened, record, refused, snooze_until};
use crate::inbox_capture::{self, notice, tags};
use crate::output::print;
use crate::parse::ParsedCli;
use crate::values::{parse_boolean_flag, require_first};
use crate::{CliError, CliIo, CliResult};

/// The subcommands whose filing makes or edits a note, on the headless writer.
pub(crate) const WRITER: [&str; 6] = [
    "file",
    "bulk-file",
    "file-all-stale",
    "convert-note",
    "convert-reminder",
    "link-note",
];

/// The subcommands of this module on the domain open.
pub(crate) const DOMAIN: [&str; 12] = [
    "capture-link",
    "capture-file",
    "capture-image",
    "capture-pdf",
    "capture-voice",
    "convert-task",
    "convert-event",
    "bulk-tag",
    "bulk-snooze",
    "bulk-archive",
    "undo",
    "retry",
];

/// The open app lists its inbox once and then only on its own `inbox:*` events, which a write
/// here does not send; a restart lists it again.
const INBOX_NOTICE: &str =
    "If MemryNote is open, its inbox shows this change after you restart MemryNote.";
const TASKS_NOTICE: &str =
    "If MemryNote is open, its Tasks page shows this change once you open the page again.";
const CALENDAR_NOTICE: &str =
    "If MemryNote is open, its calendar shows this change once you reopen it.";

/// `requireFlag` (`commands/inbox.ts:13-17`): a bare flag is missing too.
fn require_flag<'a>(parsed: &'a ParsedCli, key: &str) -> Result<&'a str, CliError> {
    match parsed.flags.get(key) {
        Some(value) if value != "true" => Ok(value),
        _ => Err(format!("Missing --{key}").into()),
    }
}

/// `requireSuccess`: the owner's refusal is the command's failure.
fn success(error: Option<String>) -> CliResult {
    error.map_or(Ok(()), |error| Err(CliError(error)))
}

/// `printBulk`: the result, then a failure naming the first refused item.
fn print_bulk(io: &mut dyn CliIo, json: bool, response: &BulkResponse) -> CliResult {
    print(io, json, Some(&json!(response)));
    match response.errors.first() {
        Some(first) if !response.success => Err(CliError(format!(
            "{} inbox item(s) failed: {}",
            response.errors.len(),
            first.error
        ))),
        _ => Ok(()),
    }
}

fn not_filing_any(inbox: &Opened, ids: &[String]) -> CliResult {
    ids.iter().try_for_each(|id| inbox.not_filing(id))
}

pub(crate) fn writer(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    vault: &VaultContext,
    writer: &HeadlessWriter,
) -> CliResult {
    let inbox = Opened {
        items: InboxItems::open_for(&writer.open, &writer.local_device),
        core: vault.vault.inbox_for(&writer.local_device),
    };
    let (notes, open) = (&writer.notes, &writer.open);
    let id = || require_first(&parsed.positionals, ID);
    let subcommand = parsed.subcommand.as_deref().unwrap_or_default();
    let value = match subcommand {
        "file" => {
            let id = id()?;
            let folder = require_flag(parsed, "folder")?;
            let tags = tags(parsed);
            check_tags(&tags).map_err(CliError)?;
            inbox.not_filing(id)?;
            let target = FileTarget::Folder {
                path: folder_path(folder),
                tags,
            };
            let written = inbox.items.file(notes, open, id.to_owned(), target, false);
            success(written.response.error.clone())?;
            json!(written.response)
        }
        "bulk-file" | "file-all-stale" => {
            let written = if subcommand == "bulk-file" {
                if parsed.positionals.is_empty() {
                    return Err("Missing inbox item ids".into());
                }
                let input = BulkFileInput {
                    item_ids: parsed.positionals.clone(),
                    destination: BulkFileDestination {
                        kind: DestinationKind::Folder,
                        path: Some(folder_path(require_flag(parsed, "folder")?)),
                        note_id: None,
                    },
                    tags: Some(tags(parsed)),
                    plain_checklists: None,
                };
                check_bulk_file(&input).map_err(CliError)?;
                not_filing_any(&inbox, &input.item_ids)?;
                inbox.items.bulk_file(notes, open, input)
            } else {
                if !parsed.flags.has("yes") {
                    return Err(
                        "Pass --yes to file every stale inbox item into the Unsorted folder".into(),
                    );
                }
                let live: Vec<String> = inbox
                    .core
                    .list(true)
                    .map_err(storage_error)?
                    .into_iter()
                    .map(|item| item.id)
                    .collect();
                not_filing_any(&inbox, &live)?;
                inbox.items.file_all_stale(notes, open)
            };
            if written.response.processed_count > 0 {
                notice(INBOX_NOTICE);
            }
            return print_bulk(io, parsed.json, &written.response);
        }
        "convert-note" => {
            let id = id()?;
            inbox.not_filing(id)?;
            json!(
                inbox
                    .items
                    .file(notes, open, id.to_owned(), FileTarget::NewNote, false)
                    .response
            )
        }
        "convert-reminder" => {
            let id = id()?;
            let at = require_flag(parsed, "at")?;
            inbox.not_filing(id)?;
            let input = ConvertReminderInput {
                remind_at: at.to_owned(),
                plain_checklists: None,
            };
            let now = crate::reminders::now_ms();
            let reminded = inbox
                .items
                .convert_to_reminder(notes, open, id.to_owned(), input, now);
            let response = reminded.written.response;
            match response.error {
                Some(error) if error == format!("`{at}` is not an ISO datetime") => {
                    return Err("Invalid reminder time".into());
                }
                error => success(error)?,
            }
            json!({ "success": true, "noteId": response.note_id })
        }
        "link-note" => {
            let id = id()?;
            let note_id = parsed.positionals.get(1).cloned().unwrap_or_default();
            inbox.not_filing(id)?;
            let targets = vec![FilingTarget::Note { note_id }];
            let written = inbox.items.link(
                notes,
                open,
                id.to_owned(),
                targets,
                "",
                &tags(parsed),
                false,
                None,
            );
            match written.response.error {
                None => json!({ "success": true }),
                Some(error) => json!({ "success": false, "error": error }),
            }
        }
        other => unreachable!("`inbox {other}` is not a filing"),
    };
    if value["success"] == Value::Bool(true) {
        notice(INBOX_NOTICE);
    }
    print(io, parsed.json, Some(&value));
    Ok(())
}

/// The folder a filing names: `.` and `""` are the default, as `normalizePath(folder) ||
/// undefined`.
fn folder_path(folder: &str) -> String {
    match folder.trim_matches(['/', '\\']) {
        "." => String::new(),
        folder => folder.to_owned(),
    }
}

pub(crate) fn domain(
    inbox: &Opened,
    vault: &VaultContext,
    domain: &HeadlessDomain,
    parsed: &ParsedCli,
) -> Result<Value, CliError> {
    let id = || require_first(&parsed.positionals, ID);
    let flag = |key: &str| parsed.flags.get(key);
    let subcommand = parsed.subcommand.as_deref().unwrap_or_default();
    let captured = |item: InboxItemRecord| {
        notice(INBOX_NOTICE);
        record(item)
    };
    Ok(match subcommand {
        "capture-link" => captured(inbox_capture::capture_link(inbox, parsed)?),
        "capture-file" => captured(inbox_capture::capture_file(inbox, vault, parsed)?),
        "capture-image" | "capture-pdf" | "capture-voice" => {
            let kind = &subcommand["capture-".len()..];
            captured(inbox_capture::capture_binary(inbox, vault, parsed, kind)?)
        }
        "convert-task" => {
            let id = id()?;
            inbox.not_filing(id)?;
            // The task lands in the Inbox project, seeded here as `tasks create` seeds it.
            vault
                .vault
                .tasks_for(&domain.local_device)
                .ensure_inbox()
                .map_err(storage_error)?;
            let written = inbox
                .items
                .convert_to_task(id.to_owned(), ConvertTaskInput::default());
            match written.response.task_id {
                Some(task) => {
                    notice(INBOX_NOTICE);
                    notice(TASKS_NOTICE);
                    json!({ "success": true, "filedTo": format!("task:{task}"), "taskId": task })
                }
                None => json!({
                    "success": false,
                    "filedTo": null,
                    "error": written.response.error,
                }),
            }
        }
        "convert-event" => {
            let id = id()?;
            let input = ConvertEventInput {
                start_at: require_flag(parsed, "start")?.to_owned(),
                end_at: flag("end").map(str::to_owned),
                is_all_day: Some(parse_boolean_flag(&parsed.flags, "all-day")?.unwrap_or(false)),
                location: flag("location").map(str::to_owned),
            };
            inbox.not_filing(id)?;
            let written = inbox.items.convert_to_event(id.to_owned(), input);
            success(written.response.error.clone())?;
            notice(INBOX_NOTICE);
            notice(CALENDAR_NOTICE);
            json!(written.response)
        }
        "bulk-tag" => {
            let input = BulkTagInput {
                item_ids: parsed.positionals.clone(),
                tags: tags(parsed),
            };
            check_bulk_tag(&input).map_err(refused)?;
            bulk(
                inbox.items.bulk_tag(input).response,
                |_, error| match error {
                    "Item not found" => "Inbox item not found".to_owned(),
                    error => error.to_owned(),
                },
            )
        }
        "bulk-snooze" => {
            let input = BulkSnoozeInput {
                item_ids: Some(parsed.positionals.clone()),
                snooze_until: Some(snooze_until(flag("until").unwrap_or_default())),
                reason: flag("reason").map(str::to_owned),
            };
            check_bulk_archive(&BulkArchiveInput {
                item_ids: parsed.positionals.clone(),
            })
            .map_err(refused)?;
            bulk(
                inbox.items.bulk_snooze(Some(input)).response,
                |id, error| match error {
                    "Invalid snooze date format" | "snoozeUntil is required" => {
                        "Invalid snooze date".to_owned()
                    }
                    "Snooze time must be in the future" => {
                        "Snooze date must be in the future".to_owned()
                    }
                    "Item not found" => format!("Inbox item not found: {id}"),
                    error => error.to_owned(),
                },
            )
        }
        "bulk-archive" => {
            let input = BulkArchiveInput {
                item_ids: parsed.positionals.clone(),
            };
            check_bulk_archive(&input).map_err(refused)?;
            not_filing_any(inbox, &input.item_ids)?;
            bulk(
                inbox.items.bulk_archive(input).response,
                |id, error| match error {
                    "Item not found" => format!("Inbox item not found: {id}"),
                    error => error.to_owned(),
                },
            )
        }
        "undo" => {
            let action = require_first(&parsed.positionals, "undo action (archive|file)")?;
            let id = require_first(&parsed.positionals[1..], ID)?;
            let written = match action {
                "archive" => inbox.items.unarchive(id.to_owned()),
                "file" => inbox.items.undo_file(id.to_owned()),
                _ => return Err("Usage: memrynote inbox undo archive|file <inbox item id>".into()),
            };
            success(written.response.error.clone())?;
            notice(INBOX_NOTICE);
            json!(written.response)
        }
        "retry" => {
            inbox_capture::retry(inbox, id()?)?;
            json!({ "success": true })
        }
        other => unreachable!("`inbox {other}` is not a filing"),
    })
}

/// A bulk edit's answer with each refusal in the TypeScript's words; a write says the notice.
fn bulk(mut response: BulkResponse, words: impl Fn(&str, &str) -> String) -> Value {
    for failure in &mut response.errors {
        failure.error = words(&failure.item_id, &failure.error);
    }
    if response.processed_count > 0 {
        notice(INBOX_NOTICE);
    }
    json!(response)
}

#[cfg(test)]
mod tests {
    use super::folder_path;
    use crate::{Opener, opener_of};

    #[test]
    fn a_dot_folder_is_the_default_folder() {
        assert_eq!(folder_path("."), "");
        assert_eq!(folder_path("/Projects/"), "Projects");
    }

    /// A filing that makes a note gets the headless writer, the rest the domain open, and an
    /// unknown subcommand opens to read for its usage error.
    #[test]
    fn filings_open_the_writer_and_the_rest_the_domain() {
        for line in [
            "inbox file x",
            "inbox link-note x y",
            "inbox file-all-stale --yes",
        ] {
            assert!(matches!(opener_of(line), Some(Opener::Writer(_))), "{line}");
        }
        for line in [
            "inbox convert-task x",
            "inbox undo file x",
            "inbox capture-link u",
        ] {
            assert!(matches!(opener_of(line), Some(Opener::Domain(_))), "{line}");
        }
        assert!(matches!(opener_of("inbox frob"), Some(Opener::Read(_))));
    }
}

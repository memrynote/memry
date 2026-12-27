//! `inbox` (`runInbox`, `apps/cli/src/cli-commands-work.ts:362-569`, and `runInboxExtras`,
//! `apps/cli/src/commands/inbox.ts:40-163`; the services are `createInboxService` of
//! `apps/cli/src/app-core/inbox.ts` and `createInboxFilingService` of `inbox-filing.ts`). The
//! [`PORTED`] subcommands run on the domain open: every write goes through the app's inbox owner
//! ([`InboxItems`]), and the reads [`crate::inbox_reads`] shapes come from the core's rows. The
//! filings, conversions, bulk edits, other captures and undos are [`crate::inbox_filing`]'s.

use memry_core::api::auth::LocalDevice;
use memry_core::api::errors::StorageError;
use memry_core::api::inbox::Inbox;
use memry_core::api::inbox_records::InboxItemRecord;
use memry_core::markdown::frontmatter::{iso_string, js_trim};
use memry_desktop::services::inbox_items::{
    CaptureTextInput, FilingHistoryInput, InboxItems, InboxJobListInput, InboxUpdateInput,
    check_capture_text,
};
use memry_desktop::session::HeadlessDomain;
use serde_json::{Value, json};

use crate::context::{VaultContext, storage_error};
use crate::output::print;
use crate::parse::ParsedCli;
use crate::values::{parse_number, require_first};
use crate::{CliError, CliIo, CliResult, Opener, inbox_filing, inbox_reads};

/// The usage error of `runInbox` (`cli-commands-work.ts:565-567`); it names every subcommand of
/// it and of `runInboxExtras`.
const USAGE: &str = "Usage: memrynote [--vault <path>] inbox capture|capture-link|capture-file|get|list|tags|stats|patterns|archived|filing-history|stale-threshold|set-stale-threshold|update|add-tag|remove-tag|mark-viewed|convert-note|convert-task|link-note|snooze|unsnooze|snoozed|bulk-tag|bulk-snooze|bulk-archive|archive|unarchive|delete|file|bulk-file|file-all-stale|convert-event|convert-reminder|suggestions|undo|capture-image|capture-pdf|capture-voice|jobs|retry";

/// The subcommands this crate runs, each on the domain open.
const PORTED: [&str; 22] = [
    "capture",
    "get",
    "list",
    "tags",
    "stats",
    "patterns",
    "archived",
    "filing-history",
    "stale-threshold",
    "set-stale-threshold",
    "update",
    "add-tag",
    "remove-tag",
    "mark-viewed",
    "snooze",
    "unsnooze",
    "snoozed",
    "archive",
    "unarchive",
    "delete",
    "suggestions",
    "jobs",
];

pub(crate) const ID: &str = "inbox item id";

/// A filing journal names the capture ([`Opened::not_filing`]).
pub(crate) const FILING: &str = "MemryNote is filing this inbox item, or a filing of it did not finish. Open MemryNote and file, archive or delete it there.";

/// Read-only inbox commands that only query `data.db` (`inbox_for`) and never touch `index.db`.
const DATA_READS: [&str; 6] = ["get", "list", "tags", "stats", "archived", "snoozed"];

/// The filings that make a note run on the headless writer, pure reads run on the data-only
/// domain open, the other subcommands on the full domain open; an unknown one opens to read
/// and fails with the usage line.
pub(crate) fn opener(parsed: &ParsedCli) -> Opener {
    let subcommand = parsed.subcommand.as_deref().unwrap_or_default();
    if DATA_READS.contains(&subcommand) {
        Opener::domain_data(run_read)
    } else if PORTED.contains(&subcommand) || inbox_filing::DOMAIN.contains(&subcommand) {
        Opener::domain(run)
    } else if inbox_filing::WRITER.contains(&subcommand) {
        Opener::Writer(inbox_filing::writer)
    } else {
        Opener::Read(|_, _, _| Err(USAGE.into()))
    }
}

fn run_read(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    vault: &VaultContext,
    device: &LocalDevice,
) -> CliResult {
    let core = vault.vault.inbox_for(device);
    let value = match parsed.subcommand.as_deref().unwrap_or_default() {
        "get" => core
            .get(require_first(&parsed.positionals, ID)?.to_owned())
            .map_err(storage_error)?
            .map_or(Value::Null, record),
        _ => inbox_reads::run(&core, parsed)?,
    };
    print(io, parsed.json, Some(&value));
    Ok(())
}

/// The app's inbox owner for the writes, the core's inbox for the rows the commands print.
pub(crate) struct Opened {
    pub items: InboxItems,
    pub core: std::sync::Arc<Inbox>,
}

impl Opened {
    /// The capture `id` as the commands print it, or `Inbox item not found: <id>`.
    pub(crate) fn found(&self, id: &str) -> Result<InboxItemRecord, CliError> {
        self.core
            .get(id.to_owned())
            .map_err(storage_error)?
            .ok_or_else(|| not_found(id))
    }

    /// Refuses while a filing journal names capture `id`: the app's filing lock is per process,
    /// so an archive or delete here could cut into a filing the app is running, or one a crash
    /// left for the app's next open to finish.
    pub(crate) fn not_filing(&self, id: &str) -> CliResult {
        if self.items.filing_pending(id) {
            return Err(FILING.into());
        }
        Ok(())
    }
}

fn run(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    vault: &VaultContext,
    domain: &HeadlessDomain,
) -> CliResult {
    let inbox = Opened {
        items: InboxItems::open_for(&domain.open, &domain.local_device),
        core: vault.vault.inbox_for(&domain.local_device),
    };
    let id = || require_first(&parsed.positionals, ID);
    let flag = |key: &str| parsed.flags.get(key);
    let value = match parsed.subcommand.as_deref().unwrap_or_default() {
        "capture" => capture(&inbox, parsed)?,
        "get" => inbox
            .core
            .get(id()?.to_owned())
            .map_err(storage_error)?
            .map_or(Value::Null, record),
        "update" => update(&inbox, id()?, flag("title"), flag("content"))?,
        "add-tag" => {
            let id = id()?;
            inbox.found(id)?;
            let tag = js_trim(parsed.positionals.get(1).map_or("", String::as_str));
            if tag.is_empty() {
                return Err("Inbox tag is required".into());
            }
            answered(inbox.items.add_tag(id.to_owned(), tag.to_owned()).error)?;
            record(inbox.found(id)?)
        }
        "remove-tag" => {
            let id = id()?;
            let tag = parsed.positionals.get(1).cloned().unwrap_or_default();
            answered(inbox.items.remove_tag(id.to_owned(), tag).error)?;
            record(inbox.found(id)?)
        }
        "mark-viewed" => {
            let id = id()?;
            inbox.found(id)?;
            answered(inbox.items.mark_viewed(id.to_owned()).response.error)?;
            record(inbox.found(id)?)
        }
        "snooze" => snooze(
            &inbox,
            id()?,
            flag("until").unwrap_or_default(),
            flag("reason"),
        )?,
        "unsnooze" => {
            let id = id()?;
            if inbox.found(id)?.snoozed_until_ms.is_some() {
                answered(inbox.items.unsnooze(id.to_owned()).response.error)?;
            }
            record(inbox.found(id)?)
        }
        "archive" => {
            let id = id()?;
            inbox.found(id)?;
            inbox.not_filing(id)?;
            answered(inbox.items.archive(id.to_owned()).response.error)?;
            record(inbox.found(id)?)
        }
        "unarchive" => {
            let id = id()?;
            if inbox.found(id)?.archived_at_ms.is_some() {
                answered(inbox.items.unarchive(id.to_owned()).response.error)?;
            }
            record(inbox.found(id)?)
        }
        "delete" => {
            if !parsed.flags.has("yes") {
                return Err("Pass --yes to delete an inbox item".into());
            }
            let id = id()?;
            inbox.not_filing(id)?;
            delete(&inbox, id)?
        }
        "stale-threshold" => Value::from(inbox.items.stale_threshold()),
        "set-stale-threshold" => {
            let days = parse_number(
                Some(require_first(&parsed.positionals, "stale threshold days")?),
                7.0,
            )?;
            inbox
                .items
                .save_stale_threshold(days.trunc())
                .map_err(storage_error)?;
            json!({ "success": true })
        }
        "patterns" => json!(inbox.items.patterns().map_err(refused)?),
        "filing-history" => {
            let limit = parse_number(flag("limit"), 20.0)?.clamp(1.0, 100.0);
            let input = FilingHistoryInput {
                limit: Some(limit as u32),
            };
            json!(inbox.items.filing_history(input).map_err(refused)?)
        }
        "suggestions" => {
            let id = id()?;
            inbox.found(id)?;
            json!(
                inbox
                    .items
                    .suggestions(&vault.vault.note_files(), id, |_| None)
            )
        }
        "jobs" => jobs(&inbox, parsed)?,
        sub if inbox_filing::DOMAIN.contains(&sub) => {
            inbox_filing::domain(&inbox, vault, domain, parsed)?
        }
        _ => inbox_reads::run(&inbox.core, parsed)?,
    };
    print(io, parsed.json, Some(&value));
    Ok(())
}

fn not_found(id: &str) -> CliError {
    CliError(format!("Inbox item not found: {id}"))
}

/// A core refusal in its own words; a vault the app holds is [`crate::context::BUSY`].
pub(crate) fn refused(error: StorageError) -> CliError {
    match error {
        StorageError::Invalid { what } => CliError(what),
        error => storage_error(error),
    }
}

/// The owner's `{ success: false, error }` as the command's failure.
pub(crate) fn answered(error: Option<String>) -> CliResult {
    error.map_or(Ok(()), |error| Err(CliError(error)))
}

/// `toInboxRecord` (`apps/cli/src/app-core/inbox.ts:46-69`) over the core's row.
pub(crate) fn record(item: InboxItemRecord) -> Value {
    let date = |ms: Option<i64>| ms.map_or(Value::Null, |ms| Value::String(iso_string(ms)));
    let metadata = item
        .metadata_json
        .as_deref()
        .and_then(|raw| serde_json::from_str(raw).ok())
        .unwrap_or(Value::Null);
    json!({
        "id": item.id,
        "type": item.item_type,
        "title": item.title,
        "content": item.content,
        "createdAt": iso_string(item.created_at_ms),
        "modifiedAt": iso_string(item.modified_at_ms.unwrap_or(item.created_at_ms)),
        "filedAt": date(item.filed_at_ms),
        "filedTo": item.filed_to,
        "filedAction": item.filed_action,
        "archivedAt": date(item.archived_at_ms),
        "viewedAt": date(item.viewed_at_ms),
        "snoozedUntil": date(item.snoozed_until_ms),
        "snoozeReason": item.snooze_reason,
        "processingStatus": item
            .processing_status
            .filter(|status| !status.is_empty())
            .unwrap_or_else(|| "complete".to_owned()),
        "sourceUrl": item.source_url,
        "sourceTitle": item.source_title,
        "metadata": metadata,
        "attachmentPath": item.attachment_path,
        "thumbnailPath": item.thumbnail_path,
        "tags": item.tags,
    })
}

/// `captureText`: the title is the content's first 80 UTF-16 units unless `--title` names one,
/// and a capture is never answered as a duplicate of an earlier one, as the TypeScript never
/// looked. The app's schema (`CaptureTextSchema`) holds.
fn capture(inbox: &Opened, parsed: &ParsedCli) -> Result<Value, CliError> {
    let content = require_first(&parsed.positionals, "inbox content")?;
    let title = parsed.flags.get("title").map_or_else(
        || String::from_utf16_lossy(&content.encode_utf16().take(80).collect::<Vec<_>>()),
        str::to_owned,
    );
    let input = CaptureTextInput {
        content: content.to_owned(),
        title: Some(title),
        tags: Some(
            parsed
                .flags
                .list("tag")
                .iter()
                .map(|tag| js_trim(tag).to_owned())
                .filter(|tag| !tag.is_empty())
                .collect(),
        ),
        force: Some(true),
        source: Some("api".to_owned()),
    };
    check_capture_text(&input).map_err(refused)?;
    let response = inbox.items.capture_text(input);
    answered(response.error)?;
    let id = response.item.ok_or("Inbox item not found after create")?.id;
    Ok(record(inbox.found(&id)?))
}

/// `update`: a title is trimmed and must not be empty; the app's schema holds.
fn update(
    inbox: &Opened,
    id: &str,
    title: Option<&str>,
    content: Option<&str>,
) -> Result<Value, CliError> {
    let title = title.map(js_trim);
    if title == Some("") {
        return Err("Inbox title is required".into());
    }
    let written = inbox.items.update(InboxUpdateInput {
        id: id.to_owned(),
        title: title.map(str::to_owned),
        content: content.map(str::to_owned),
    });
    match written.response.error.as_deref() {
        Some("Item not found") => Err(not_found(id)),
        _ => answered(written.response.error),
    }?;
    Ok(record(inbox.found(id)?))
}

/// `snooze`: until an instant in the future. `--until` is RFC 3339, or a date, which
/// JavaScript's `Date` reads as UTC midnight.
fn snooze(inbox: &Opened, id: &str, until: &str, reason: Option<&str>) -> Result<Value, CliError> {
    let written = inbox.items.snooze(
        id.to_owned(),
        &snooze_until(until),
        reason.map(str::to_owned),
    );
    match written.response.error.as_deref() {
        None => Ok(record(inbox.found(id)?)),
        Some("Invalid snooze date format") => Err("Invalid snooze date".into()),
        Some("Snooze time must be in the future") => {
            Err("Snooze date must be in the future".into())
        }
        Some("Item not found") => Err(not_found(id)),
        Some(error) => Err(error.into()),
    }
}

/// `--until` as the app takes it: a date is UTC midnight, as JavaScript's `Date` reads it.
pub(crate) fn snooze_until(until: &str) -> String {
    let date_only = until.len() == 10 && until.as_bytes()[4] == b'-' && until.as_bytes()[7] == b'-';
    if date_only {
        format!("{until}T00:00:00.000Z")
    } else {
        until.to_owned()
    }
}

/// `deletePermanent`: the app's delete (a tombstone, then an unfiled capture's files); an id with
/// no capture answers `success` as the TypeScript's `DELETE` did.
fn delete(inbox: &Opened, id: &str) -> Result<Value, CliError> {
    match inbox.items.delete_permanent(id.to_owned()).response.error {
        None => Ok(json!({ "success": true })),
        Some(error) if error == "Item not found" => Ok(json!({ "success": true })),
        Some(error) => Err(CliError(error)),
    }
}

/// `jobs`: the jobs of `--item` captures in `--status` statuses (every one when none is
/// named), soonest first.
fn jobs(inbox: &Opened, parsed: &ParsedCli) -> Result<Value, CliError> {
    let mut found = inbox
        .items
        .jobs(InboxJobListInput {
            item_ids: Some(parsed.flags.list("item").to_vec()),
            statuses: Some(parsed.flags.list("status").to_vec()),
        })
        .map_err(refused)?;
    found.jobs.sort_by(|a, b| a.run_at.cmp(&b.run_at));
    Ok(json!(found))
}

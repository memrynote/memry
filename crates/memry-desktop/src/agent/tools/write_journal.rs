//! `vault_update_journal_entry`: Electron's handler (`tools/write-tools.ts:438-452`) over
//! `journal.update` (`tools/journal-handles.ts:61-91`), which saves the day through
//! `updateJournalEntry` (`journal/update-entry.ts:58`).
//!
//! The registry has validated the arguments and the write gate has approved the call. The day
//! is saved by the journal owner the app's `journal_update_entry` command uses
//! ([`NotesService::update_day`]): the body replaces the day's (Electron's tool has no `mode`),
//! a day with no file is made, the frontmatter keeps its keys, and named tags and properties
//! are written. The body's checklist lines become tasks or are marked plain as for a note
//! (`writeAgentBody`), and the reply is the day as stored with the `j<date>` id the tool has
//! always returned, the frontmatter keys the save dropped, the tasks it created, and a warning
//! when the stored body is not the one sent.

use std::sync::Arc;

use chrono::{Local, Utc};
use memry_core::markdown::frontmatter::{YamlValue, parse_markdown_note};
use memry_core::markdown::shared::checklist_plain::{
    lines_already_in, mark_added_checklist_lines_plain,
};
use memry_core::seams::secure_store::SecureStore;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use super::read_note::file_spelled;
use super::write_notes::{
    NoteWrites, announce_followed, body_warnings, checklists_become_tasks, insert_created_tasks,
    object, push_landed, refused, task_writes, with_warnings,
};
use super::{arg, internal};
use crate::agent::mcp::ToolError;
use crate::import::checklist::convert_checklists_to_tasks;
use crate::journal::update::DayUpdate;
use crate::journal::{JournalEntryView, read_entry};
use crate::notes::error::NotesError;
use crate::session::OpenVault;
use crate::vault::config::settings::vault_settings;

pub const TOOL: &str = "vault_update_journal_entry";

pub fn call(
    args: &Value,
    open: &OpenVault,
    writes: &NoteWrites,
    identity: Arc<dyn SecureStore>,
) -> Result<Value, ToolError> {
    let date = arg(args, "date").unwrap_or_default();
    // `generateJournalId`: the id the checklist's tasks name and the reply returns.
    let id = format!("j{date}");
    let journal = writes.notes.journal(open).map_err(internal)?;
    let day = read_entry(open, &journal, date).map_err(refused)?;
    let keys_before = day
        .as_ref()
        .map(|(_, raw)| frontmatter_keys(raw))
        .unwrap_or_default();
    let previous = day.map(|(view, _)| view.content).unwrap_or_default();
    let tags = args["tags"].as_array().map(|tags| {
        tags.iter()
            .filter_map(Value::as_str)
            .map(str::to_owned)
            .collect()
    });
    let update = DayUpdate {
        date: date.to_owned(),
        content: None,
        tags,
        inline_tags: None,
        properties: args["properties"].as_object().cloned(),
    };
    let rewrites_file = args.get("content_markdown").is_some()
        || update.tags.is_some()
        || update.properties.is_some();
    let root = open.path.as_path();
    let before = vault_settings(Some(root));
    let save = |update: DayUpdate| {
        let saved = writes.notes.update_day(open, update);
        match &saved {
            Ok(saved) => writes.events.day_saved(open, &before, rewrites_file, saved),
            Err(_) => announce_followed(writes, root, &before),
        }
        saved
    };
    let (saved, tasks, sent) = match arg(args, "content_markdown") {
        None => (save(update), Vec::new(), None),
        Some(markdown) if checklists_become_tasks(open, Arc::clone(&identity)) => {
            let task_writes = task_writes(open, writes, identity)?;
            let kept = lines_already_in(markdown, &previous);
            let planned = convert_checklists_to_tasks(
                &task_writes,
                || task_writes.import_target(),
                &id,
                markdown,
                |index| kept.contains(&index),
                Utc::now(),
                &Local,
            );
            let created = planned.created;
            let content = Some(planned.markdown.clone());
            let saved = save(DayUpdate { content, ..update })
                .inspect_err(|_| task_writes.delete_imported_tasks(&id, &created));
            push_landed(writes, &task_writes);
            (saved, created, Some(planned.markdown))
        }
        Some(markdown) => {
            let plain = mark_added_checklist_lines_plain(markdown, &previous);
            let content = Some(plain.clone());
            (
                save(DayUpdate { content, ..update }),
                Vec::new(),
                Some(plain),
            )
        }
    };
    saved.map_err(refused)?;
    let stored = read_entry(open, &journal, date);
    let mut reply = object(stored_day_reply(&stored, &id));
    reply.insert("id".to_owned(), json!(id));
    let keys_after = match &stored {
        Ok(Some((_, raw))) => frontmatter_keys(raw),
        _ => Vec::new(),
    };
    let dropped: Vec<String> = keys_before
        .into_iter()
        .filter(|key| !keys_after.contains(key))
        .collect();
    if !dropped.is_empty() {
        reply.insert("frontmatter_removed".to_owned(), json!(dropped));
    }
    insert_created_tasks(&mut reply, &tasks);
    // `storedJournalBody`: the day's text as a read returns it; only a call that sent one.
    let warnings = match (&sent, &stored) {
        (Some(sent), Ok(stored)) => {
            body_warnings(sent, stored.as_ref().map(|(view, _)| view.content.as_str()))
        }
        _ => Vec::new(),
    };
    Ok(with_warnings(reply, warnings))
}

/// `readStoredJournalEntry` (`tools/stored-records.ts:53`) through `afterWrite`: the day as
/// stored, `{id}` when it does not read back, with a warning when the read failed.
fn stored_day_reply(
    stored: &Result<Option<(JournalEntryView, String)>, NotesError>,
    id: &str,
) -> Value {
    match stored {
        Ok(Some((view, raw))) => {
            let body = parse_markdown_note(raw)
                .map(|parsed| parsed.content)
                .unwrap_or_default();
            json!({
                "id": view.id,
                "date": view.date,
                "tags": view.tags,
                "properties": file_spelled(view.properties.clone().unwrap_or_default()),
                "body_bytes": body.len(),
                "body_sha256": hex::encode(Sha256::digest(body.as_bytes())),
            })
        }
        Ok(None) => json!({ "id": id }),
        Err(error) => json!({
            "id": id,
            "warnings": [format!(
                "The write landed, but reading it back failed ({error}). \
                 Read the record to see what was stored."
            )],
        }),
    }
}

/// The keys of the day file's frontmatter, none when it has none or does not parse.
fn frontmatter_keys(raw: &str) -> Vec<String> {
    match parse_markdown_note(raw).map(|parsed| parsed.frontmatter) {
        Ok(YamlValue::Map(map)) => map.iter().map(|(key, _)| key.to_owned()).collect(),
        _ => Vec::new(),
    }
}

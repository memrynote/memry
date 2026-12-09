//! The writes of `vault_desktop_write` that are not file exports: Electron's `desktop.write`
//! (`tools/handles-adapter.ts:668-683`) after `prepareWrite` (`tools/write-tools.ts:804`). The
//! write gate has approved the call. Then, in Electron's order:
//!
//! 1. `withAgentChecklists` (`tools/agent-checklists.ts:89-106`): a write whose body the app builds
//!    gets `plainChecklists` from the owner's `convertAgentChecklistsToTasks` setting, replacing
//!    any the agent sent; with the setting off, a write carrying a body marks the checkbox lines
//!    it adds plain (`{check}`), leaving each line the body held before as it was.
//! 2. `desktopWriteFoldersToCreate` (`tools/created-folders.ts:56-70`): the folders the write
//!    would create, read before it runs.
//! 3. `writeAndReadBack` (`tools/desktop-api-readback.ts:221-239`): `properties.set` keeps a
//!    note's legacy `id`, `title`, `created` and `modified` keys, the write runs in the turn's
//!    window, and a reply with no record gets `stored`, the record a read returns after it
//!    ([`desktop_write_readback`]), or a warning when that read fails.
//! 4. `withCreatedFolders` (`:77-89`): `created_folders` names the predicted folders that now
//!    exist. The approval card names the operation only, as Electron's (`preview/desktop.rs`).
//! 5. `desktopNoteWrite` (`tools/write-tools.ts:806-809`): a `notes.create` or `notes.update`
//!    that sent a body replies with the body as stored in `note.content`, and with a warning
//!    when the save stored another body than the one sent after step 1.
//!
//! Electron runs step 1 again inside the write's invoke (`handles-adapter.ts:677`); a second
//! pass changes nothing, so it runs once here.

use std::path::Path;
use std::sync::Arc;

use memry_core::markdown::shared::checklist_plain::mark_added_checklist_lines_plain;
use memry_core::seams::secure_store::SecureStore;
use serde_json::{Map, Value, json};

use super::desktop_api::{reply_cap, shaped_call};
use super::desktop_export::TOOL;
use super::desktop_readback::desktop_write_readback;
use super::write_notes::{
    body_warnings, checklists_become_tasks, folder_exists, folders_to_create, stored_body,
    tool_folder, with_warnings,
};
use super::{DesktopToolHost, arg, internal, not_available};
use crate::agent::mcp::{ToolError, ToolReply};
use crate::journal::read_entry;
use crate::notes::read;
use crate::session::OpenVault;
use crate::templates::Templates;
use crate::vault::config::read_vault_config;

/// `LEGACY_PROPERTY_KEYS` (`desktop-api-readback.ts:182`).
const LEGACY_PROPERTY_KEYS: [&str; 4] = ["id", "title", "created", "modified"];

impl DesktopToolHost {
    pub(super) async fn desktop_api_write(
        &self,
        args: Value,
        window: Option<&str>,
    ) -> Result<ToolReply, ToolError> {
        let renderer = self.renderer.clone().ok_or_else(|| not_available(TOOL))?;
        let open = self.open_vault()?;
        let operation = arg(&args, "operation").unwrap_or_default().to_owned();
        let call_args = args["args"].as_array().cloned().unwrap_or_default();
        let (prepared, identity, name) =
            (open.clone(), Arc::clone(&self.identity), operation.clone());
        let call_args = tokio::task::spawn_blocking(move || {
            with_agent_checklists(&prepared, identity, &name, call_args)
        })
        .await
        .map_err(internal)??;
        self.assert_canvas_enabled(&open, &operation).await?;
        let (prepared, name) = (open.clone(), operation.clone());
        let (call_args, predicted) = tokio::task::spawn_blocking(move || {
            let predicted = desktop_write_folders_to_create(&prepared.path, &name, &call_args);
            let call_args = if name == "properties.set" {
                keep_legacy_property_keys(call_args, |id| note_file_frontmatter(&prepared, id))?
            } else {
                call_args
            };
            Ok::<_, ToolError>((call_args, predicted))
        })
        .await
        .map_err(internal)??;

        let request = json!({ "operation": operation, "args": call_args.clone() });
        let data = shaped_call(&*renderer, &open, window, &operation, request).await?;
        let value = match desktop_write_readback(&operation, &call_args, &data) {
            Some(readback) if data["success"] != false => {
                let mut reply = as_record(data);
                let request = json!({ "operation": readback.operation, "args": readback.args });
                match shaped_call(&*renderer, &open, window, readback.operation, request).await {
                    Ok(read) => reply.insert("stored".to_owned(), readback.select(&read)),
                    Err(error) => {
                        tracing::warn!(
                            scope = "AgentDesktopApi",
                            %operation,
                            read = readback.operation,
                            %error,
                            "a desktop write landed but its read-back failed"
                        );
                        reply.insert(
                            "warnings".to_owned(),
                            json!([read_back_failed_warning(&error.message)]),
                        )
                    }
                };
                Value::Object(reply)
            }
            _ => data,
        };
        let value = with_created_folders(value, &predicted, &open.path);
        let value = match desktop_note_write(&operation, &call_args, &value) {
            Some((id, sent)) => {
                let read = open.clone();
                let stored = tokio::task::spawn_blocking(move || stored_body(&read, &id))
                    .await
                    .map_err(internal)?;
                with_stored_body(value, &sent, stored)
            }
            None => value,
        };
        Ok(ToolReply {
            value,
            image: None,
            cap: Some(reply_cap(&operation)),
        })
    }
}

/// `readBackFailedWarning`: the write landed, so a failed read is no failure an agent would retry.
pub(super) fn read_back_failed_warning(reason: &str) -> String {
    format!(
        "The write landed, but reading it back failed ({reason}). \
         Read the record to see what was stored."
    )
}

/// `desktopNoteWrite` (`tools/write-replies.ts:64-79`): the note and the body a note write sent.
/// `notes.update` names the note in its input, `notes.create` in its reply.
fn desktop_note_write(operation: &str, args: &[Value], reply: &Value) -> Option<(String, String)> {
    let input = args.first()?.as_object()?;
    let sent = input.get("content")?.as_str()?;
    let id = match operation {
        "notes.update" => input.get("id")?.as_str()?,
        "notes.create" => reply.get("note")?.as_object()?.get("id")?.as_str()?,
        _ => return None,
    };
    Some((id.to_owned(), sent.to_owned()))
}

/// `withStoredNoteContent` and `withWarnings(.., bodyWarnings(..))` (`write-replies.ts:82-104`):
/// `note.content` is the body as stored, and a stored body other than the one sent adds a
/// warning after any the reply holds.
fn with_stored_body(mut reply: Value, sent: &str, stored: Option<String>) -> Value {
    let warnings = body_warnings(sent, stored.as_deref());
    if let (Some(stored), Some(note)) =
        (stored, reply.get_mut("note").and_then(Value::as_object_mut))
    {
        note.insert("content".to_owned(), Value::String(stored));
    }
    if warnings.is_empty() {
        return reply;
    }
    with_warnings(as_record(reply), warnings)
}

/// A reply as an object to add fields to; any other answer under `result`.
fn as_record(reply: Value) -> Map<String, Value> {
    match reply {
        Value::Object(record) => record,
        other => Map::from_iter([("result".to_owned(), other)]),
    }
}

/// `withAgentChecklists`: `args` with the owner's checkbox choice applied (module doc, step 1).
pub(super) fn with_agent_checklists(
    open: &OpenVault,
    identity: Arc<dyn SecureStore>,
    operation: &str,
    args: Vec<Value>,
) -> Result<Vec<Value>, ToolError> {
    let become_tasks = checklists_become_tasks(open, Arc::clone(&identity));
    if let Some(args) = with_built_body_option(operation, &args, !become_tasks) {
        return Ok(args);
    }
    let Some(Value::Object(input)) = args.first() else {
        return Ok(args);
    };
    let Some(content) = input.get("content").and_then(Value::as_str) else {
        return Ok(args);
    };
    if become_tasks {
        return Ok(args);
    }
    let Some(previous) = previous_body(open, identity, operation, input)? else {
        return Ok(args);
    };
    let mut input = input.clone();
    let content = mark_added_checklist_lines_plain(content, &previous);
    input.insert("content".to_owned(), json!(content));
    Ok(std::iter::once(Value::Object(input))
        .chain(args.into_iter().skip(1))
        .collect())
}

/// `DESKTOP_BUILT_BODIES`: the writes whose body the app builds from stored data, with
/// `plainChecklists` set where each takes its options. `None` for any other write.
fn with_built_body_option(operation: &str, args: &[Value], plain: bool) -> Option<Vec<Value>> {
    let option = json!({ "plainChecklists": plain });
    let at = |index: usize| args.get(index).cloned().unwrap_or(Value::Null);
    // `intoInput`: the option merged over the input, the other arguments kept.
    let into_input = |args: &[Value]| -> Vec<Value> {
        let mut input = args
            .first()
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        input.insert("plainChecklists".to_owned(), json!(plain));
        std::iter::once(Value::Object(input))
            .chain(args.iter().skip(1).cloned())
            .collect()
    };
    Some(match operation {
        "notes.create"
        | "notes.applyTemplate"
        | "inbox.file"
        | "inbox.bulkFile"
        | "tasks.importFilesToProject" => into_input(args),
        "inbox.convertToNote" => vec![at(0), option],
        "inbox.convertToReminder" => std::iter::once(at(0)).chain(into_input(&[at(1)])).collect(),
        "inbox.linkToNote" => vec![at(0), at(1), at(2), option],
        "notes.importFiles" => vec![at(0), at(1), option],
        _ => return None,
    })
}

/// `DESKTOP_BODY_WRITES`: the body a write carrying one replaces, `""` for a new record and for
/// a record with none; `None` for a write that carries no body.
fn previous_body(
    open: &OpenVault,
    identity: Arc<dyn SecureStore>,
    operation: &str,
    input: &Map<String, Value>,
) -> Result<Option<String>, ToolError> {
    let key = |name: &str| input.get(name).and_then(Value::as_str);
    let body = match operation {
        "journal.createEntry" | "templates.create" => String::new(),
        "notes.update" => match key("id") {
            Some(id) => read::get(open, id, None)
                .map_err(internal)?
                .map(|note| note.content)
                .unwrap_or_default(),
            None => String::new(),
        },
        "journal.updateEntry" => match key("date") {
            Some(date) => {
                let journal = open.vault.journal(identity).map_err(internal)?;
                read_entry(open, &journal, date)
                    .map_err(internal)?
                    .map(|(entry, _)| entry.content)
                    .unwrap_or_default()
            }
            None => String::new(),
        },
        "templates.update" => match key("id") {
            Some(id) => Templates::open(open, identity)
                .map_err(internal)?
                .get(id)
                .map_err(internal)?
                .map(|template| template.content)
                .unwrap_or_default(),
            None => String::new(),
        },
        _ => return Ok(None),
    };
    Ok(Some(body))
}

/// `noteFileFrontmatter` (`tools/stored-records.ts:86-93`): a markdown note's frontmatter, empty
/// for a journal day, a filed file or no note.
fn note_file_frontmatter(open: &OpenVault, id: &str) -> Result<Map<String, Value>, ToolError> {
    let markdown = open
        .vault
        .note_files()
        .listed_by_id(id)
        .map_err(internal)?
        .is_some_and(|row| row.file_type == "markdown");
    if !markdown {
        return Ok(Map::new());
    }
    Ok(read::get(open, id, None)
        .map_err(internal)?
        .map(|note| note.frontmatter)
        .unwrap_or_default())
}

/// `keepLegacyPropertyKeys`: `properties.set` replaces the whole record, so a legacy key the
/// call leaves out keeps its current value, and one it sets to `null` is deleted.
pub(super) fn keep_legacy_property_keys(
    args: Vec<Value>,
    current: impl FnOnce(&str) -> Result<Map<String, Value>, ToolError>,
) -> Result<Vec<Value>, ToolError> {
    let (Some(Value::String(id)), Some(Value::Object(next))) = (args.first(), args.get(1)) else {
        return Ok(args);
    };
    let current = current(id)?;
    let mut merged = next.clone();
    for key in LEGACY_PROPERTY_KEYS {
        match merged.get(key) {
            None => {
                if let Some(value) = current.get(key) {
                    merged.insert(key.to_owned(), value.clone());
                }
            }
            Some(Value::Null) => {
                merged.shift_remove(key);
            }
            Some(_) => {}
        }
    }
    let mut args = args;
    args[1] = Value::Object(merged);
    Ok(args)
}

/// `WRITE_FOLDERS` and `foldersToCreate`: the folders, shallowest first, the write would create.
/// A note or import without a folder goes to the default note folder, a move to `""` to the
/// root; an inbox filing is predicted only when it names a path.
pub(super) fn desktop_write_folders_to_create(
    root: &Path,
    operation: &str,
    args: &[Value],
) -> Vec<String> {
    let named = |value: &Value| {
        value
            .as_str()
            .filter(|text| !text.is_empty())
            .map(str::to_owned)
    };
    let default_folder = || read_vault_config(root).default_note_folder;
    let at = |index: usize| args.get(index).unwrap_or(&Value::Null);
    let folder = match operation {
        "notes.create" => named(&at(0)["folder"]).unwrap_or_else(default_folder),
        "notes.importFiles" => named(at(1)).unwrap_or_else(default_folder),
        "notes.move" => named(at(1)).unwrap_or_default(),
        "inbox.file" => named(&at(0)["destination"]["path"]).unwrap_or_default(),
        _ => String::new(),
    };
    if folder.is_empty() {
        return Vec::new();
    }
    folders_to_create(root, &tool_folder(&folder))
}

/// `withCreatedFolders`: `created_folders` names the predicted folders that now exist, since a
/// filing may ignore its destination path. A failed write names none.
pub(super) fn with_created_folders(reply: Value, predicted: &[String], root: &Path) -> Value {
    if predicted.is_empty() || reply["success"] == false {
        return reply;
    }
    let created: Vec<&String> = predicted
        .iter()
        .filter(|folder| folder_exists(&root.join(folder)))
        .collect();
    if created.is_empty() {
        return reply;
    }
    let mut reply = as_record(reply);
    reply.insert("created_folders".to_owned(), json!(created));
    Value::Object(reply)
}

#[cfg(test)]
#[path = "desktop_write_tests.rs"]
mod tests;

//! Project only a marked task header under the existing write-back lane and hash checks.
//! The guarded intent is durable before the file can replace its checked preimage.

use memry_core::api::errors::StorageError;
use memry_core::domain::note_status::file_debt::OwedStatus;
use memry_core::markdown::frontmatter::{YamlValue, parse_markdown_note, serialize_updated_note};
use serde_json::{Map, Value};

use super::Pass;
use crate::notes::properties::edit::{PropertyEdit, edited};
use crate::notes::properties::text_values;
use crate::vault::hash::content_hash;
use crate::vault::note_file::NoteFile;

pub(super) struct TaskProjection {
    pub(super) output: String,
    pub(super) owed: OwedStatus,
    pub(super) guarded: bool,
    values: Map<String, Value>,
}

impl Pass {
    /// Invoked with the lane and a file whose hash matches its row. Return no task projection
    /// when a lock, unreadable header or unproved file origin holds it back; unrelated body and
    /// sync write-back keep their normal behavior.
    pub(super) fn task_projection(
        &self,
        id: &str,
        path: &str,
        file: &NoteFile,
        output: &str,
        pending: Option<OwedStatus>,
    ) -> Result<Option<TaskProjection>, String> {
        let files = self.vault.note_files();
        let Some(owed) = pending else {
            return Ok(None);
        };
        // These are the same current per-open note and path guards as AppEdit::read_only.
        if files.conflicted_task_status(id).map_err(why)?.is_some()
            || self.vault.excluded().covers(path)
            || self
                .vault
                .locks()
                .is_note_locked(id, Some(path))
                .map_err(why)?
        {
            return Ok(None);
        }
        let types = self.property_types();
        let Some(before) = text_values(&file.raw, &types) else {
            return Ok(None);
        };
        let current = before.get(owed.name());
        let (status, text) = match owed.value.as_deref() {
            // The author removed/retyped the property. There is nothing to insert.
            None => (None, output.to_owned()),
            Some(value) => {
                if types.get(owed.name()).map(String::as_str) != Some("status") {
                    return Ok(None);
                }
                (Some(value), status_output(output, owed.name(), value)?)
            }
        };
        let Some(values) = text_values(&text, &types) else {
            return Ok(None);
        };
        let guarded = status.is_some_and(|value| current.and_then(Value::as_str) != Some(value));
        if guarded
            && !files
                .prepare_task_status(id, &owed, (&file.hash, &content_hash(&text)), current)
                .map_err(why)?
        {
            return Ok(None);
        }
        Ok(Some(TaskProjection {
            output: text,
            owed,
            guarded,
            values,
        }))
    }

    pub(super) fn task_projected(&self, id: &str, hash: &str, projection: &TaskProjection) {
        if let Err(error) = self.vault.note_files().task_status_landed(
            id,
            &projection.owed,
            hash,
            projection.values.clone(),
        ) {
            tracing::warn!(
                scope = "vault_writeback",
                note_id = id,
                "pending task status: {error}"
            );
        }
    }
}

fn why(error: StorageError) -> String {
    format!("pending task status: {error}")
}

fn status_output(output: &str, name: &str, value: &str) -> Result<String, String> {
    let raw = output.strip_prefix('\u{feff}').unwrap_or(output);
    let parsed = parse_markdown_note(raw).map_err(|error| error.to_string())?;
    let YamlValue::Map(held) = &parsed.frontmatter else {
        return Ok(output.to_owned());
    };
    let values = Map::from_iter([(name.to_owned(), Value::String(value.to_owned()))]);
    let next = edited(held, &PropertyEdit::Merge(values)).map_err(|error| error.to_string())?;
    if *held.as_ref() == next {
        return Ok(output.to_owned());
    }
    let body = parsed.content.clone();
    let old = held.as_ref().clone();
    let mut text = serialize_updated_note(parsed, &old, next, &body, true)
        .map_err(|error| error.to_string())?;
    if raw.len() != output.len() {
        text.insert(0, '\u{feff}');
    }
    Ok(text)
}

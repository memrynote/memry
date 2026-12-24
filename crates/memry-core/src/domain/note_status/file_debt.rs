//! Local task-to-file projection debt and an interrupted-rename intent. Neither syncs. The
//! task property and debt commit together; the guarded writer commits an intent before rename.

use rusqlite::{Connection, OptionalExtension as _, params};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::api::errors::StorageError;
use crate::domain::{notes, properties};
use crate::storage::nested_tx;

const PREFIX: &str = "vault.owed_task_status:";
const PREFIX_END: &str = "vault.owed_task_status;";
const INTENT: &str = "vault.task_status_write:";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Debt {
    name: String,
    generation: String,
}

/// State behind a single guarded file projection. The value is what the latest synced or
/// authored record holds when the pass owns the file lane, not what the original task picked.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OwedStatus {
    debt: Debt,
    pub value: Option<String>,
}

impl OwedStatus {
    pub fn name(&self) -> &str {
        &self.debt.name
    }
}

#[derive(Serialize, Deserialize)]
struct Intent {
    owed: OwedStatus,
    preimage: String,
    landed: String,
    #[serde(default)]
    conflicted: bool,
}

fn failed(error: impl ToString) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
    }
}

fn meta(conn: &Connection, key: &str) -> Result<Option<String>, StorageError> {
    conn.query_row("SELECT value FROM meta WHERE key = ?1", [key], |row| {
        row.get(0)
    })
    .optional()
    .map_err(failed)
}

fn intent(conn: &Connection, id: &str) -> Result<Option<Intent>, StorageError> {
    meta(conn, &format!("{INTENT}{id}"))?
        .map(|raw| serde_json::from_str(&raw).map_err(failed))
        .transpose()
}

/// No debt for iOS or an unfiled record, which has no local markdown file to repair.
pub(super) fn record(conn: &Connection, id: &str, name: &str) -> Result<(), StorageError> {
    conn.execute(
        "INSERT INTO meta (key, value)
         SELECT ?1, json_object('name', ?2, 'generation', lower(hex(randomblob(16))))
         FROM note_files WHERE note_id = ?3 AND file_type = 'markdown'
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![format!("{PREFIX}{id}"), name, id],
    )
    .map(drop)
    .map_err(failed)
}

pub fn list(conn: &Connection) -> Result<Vec<String>, StorageError> {
    let mut query = conn
        .prepare("SELECT substr(key, ?1) FROM meta WHERE key >= ?2 AND key < ?3 ORDER BY key")
        .map_err(failed)?;
    query
        .query_map(
            params![PREFIX.len() as i64 + 1, PREFIX, PREFIX_END],
            |row| row.get(0),
        )
        .map_err(failed)?
        .collect::<Result<_, _>>()
        .map_err(failed)
}

pub fn owes(conn: &Connection, id: &str) -> Result<bool, StorageError> {
    Ok(meta(conn, &format!("{PREFIX}{id}"))?.is_some())
}

pub fn read(conn: &Connection, id: &str) -> Result<Option<OwedStatus>, StorageError> {
    let Some(raw) = meta(conn, &format!("{PREFIX}{id}"))? else {
        return Ok(None);
    };
    let debt: Debt = serde_json::from_str(&raw).map_err(failed)?;
    let typed = conn
        .query_row(
            "SELECT 1 FROM property_definitions WHERE name = ?1 AND type = 'status'
         AND deleted_at IS NULL",
            [&debt.name],
            |_| Ok(()),
        )
        .optional()
        .map_err(failed)?
        .is_some();
    let value = if typed {
        properties::values(conn, notes::ITEM_TYPE, id)?
            .get(&debt.name)
            .and_then(Value::as_str)
            .map(str::to_owned)
    } else {
        None
    };
    Ok(Some(OwedStatus { debt, value }))
}

/// The exact file lane is held. Establish provenance against the observed file baseline, or
/// against an earlier unfinished rename whose exact landed hash proves the file is its output.
/// Recheck today's debt generation and record value before recording the intent.
pub fn prepare(
    conn: &Connection,
    id: &str,
    owed: &OwedStatus,
    (preimage, landed): (&str, &str),
    seen: Option<&Value>,
) -> Result<bool, StorageError> {
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let baseline = properties::file_baseline(&tx, id)?;
    let known = baseline
        .as_ref()
        .is_some_and(|map| map.get(owed.name()) == seen);
    let prior = intent(&tx, id)?;
    if prior.as_ref().is_some_and(|prior| prior.conflicted) {
        return Ok(false);
    }
    let replay = prior.is_some_and(|prior| {
        prior.landed == preimage
            && prior.owed.name() == owed.name()
            && prior.owed.value.as_deref() == seen.and_then(Value::as_str)
    });
    if (!known && !replay) || read(&tx, id)?.as_ref() != Some(owed) {
        return Ok(false);
    }
    let value = serde_json::to_string(&Intent {
        owed: owed.clone(),
        preimage: preimage.to_owned(),
        landed: landed.to_owned(),
        conflicted: false,
    })
    .map_err(failed)?;
    tx.execute(
        "INSERT INTO meta (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![format!("{INTENT}{id}"), value],
    )
    .map_err(failed)?;
    tx.commit().map_err(failed)?;
    Ok(true)
}

/// Without the file hash, a baseline reread cannot classify an interrupted intent safely.
pub(crate) fn has_intent(conn: &Connection, id: &str) -> Result<bool, StorageError> {
    Ok(meta(conn, &format!("{INTENT}{id}"))?.is_some())
}

/// A conflicting header must not be rewritten by either local or pulled file projection.
pub fn conflict(conn: &Connection, id: &str) -> Result<Option<String>, StorageError> {
    Ok(intent(conn, id)?
        .filter(|it| it.conflicted)
        .map(|it| it.owed.debt.name))
}

/// Rechecks the prepared generation and both hashes at the checked file commit.
#[cfg(feature = "markdown")]
pub fn still_prepared(
    conn: &Connection,
    id: &str,
    owed: &OwedStatus,
    (preimage, landed): (&str, &str),
) -> Result<bool, StorageError> {
    Ok(read(conn, id)?.as_ref() == Some(owed)
        && intent(conn, id)?.is_some_and(|it| {
            !it.conflicted && it.owed == *owed && it.preimage == preimage && it.landed == landed
        }))
}

/// Conflicting bytes may be an interrupted app projection followed by an unrelated edit,
/// or may be entirely authored. Keep the status on both sides and take only unrelated keys.
pub fn observe(
    conn: &Connection,
    id: &str,
    hash: &str,
    indexed: Option<Map<String, Value>>,
    after: Map<String, Value>,
    device: &str,
    now: i64,
) -> Result<bool, StorageError> {
    if !has_intent(conn, id)? {
        return properties::taken(conn, id, indexed, after, device, now);
    }
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let mut observed = intent(&tx, id)?;
    let mut omit = None;
    let mut resolved_by_author = false;
    if let Some(it) = observed.as_mut() {
        let name = it.owed.name();
        let projected = it.owed.value.as_deref();
        let on_disk = after.get(name).and_then(Value::as_str);
        let current = properties::values(&tx, notes::ITEM_TYPE, id)?;
        let current = current.get(name).and_then(Value::as_str);
        if hash == it.landed && hash != it.preimage {
            omit = Some(name.to_owned());
            it.conflicted = false;
        } else if projected.is_some()
            && on_disk == projected
            && (it.conflicted || (hash != it.preimage && current != projected))
        {
            omit = Some(name.to_owned());
            it.conflicted = true;
        } else if it.conflicted {
            // A different typed value or removal is a fresh author answer.
            resolved_by_author = true;
            it.conflicted = false;
        }
    }
    let found = match omit {
        Some(name) => {
            properties::taken_without_projection(&tx, id, indexed, after, device, now, &name)?
        }
        None => properties::taken(&tx, id, indexed, after, device, now)?,
    };
    match observed.filter(|it| it.conflicted) {
        Some(it) => {
            tx.execute(
                "UPDATE meta SET value = ?1 WHERE key = ?2",
                params![
                    serde_json::to_string(&it).map_err(failed)?,
                    format!("{INTENT}{id}")
                ],
            )
            .map_err(failed)?;
        }
        None if resolved_by_author => clear(&tx, id)?,
        None => clear_intent(&tx, id)?,
    }
    tx.commit().map_err(failed)?;
    Ok(found)
}

/// A changed status in a deliberate in-app frontmatter edit supersedes the conflict.
/// Unrelated property edits must not resolve it.
pub(crate) fn author_edit(
    conn: &Connection,
    id: &str,
    before: &Map<String, Value>,
    after: &Map<String, Value>,
) -> Result<(), StorageError> {
    if let Some(name) = conflict(conn, id)?
        && before.get(&name) != after.get(&name)
    {
        clear(conn, id)?;
    }
    Ok(())
}

/// Ack only the generation and value that actually landed. Record the file baseline but
/// never echo this local device projection to sync.
pub fn landed(
    conn: &Connection,
    id: &str,
    owed: &OwedStatus,
    hash: &str,
    values: Map<String, Value>,
) -> Result<bool, StorageError> {
    if owed
        .value
        .as_deref()
        .is_some_and(|expected| values.get(owed.name()).and_then(Value::as_str) != Some(expected))
    {
        return Ok(false);
    }
    let tx = nested_tx::begin(conn).map_err(failed)?;
    if conflict(&tx, id)?.is_some() {
        return Ok(false);
    }
    properties::file_written(&tx, id, values)?;
    let current = read(&tx, id)?;
    let paid = current.as_ref().is_none_or(|it| it == owed);
    if paid {
        // A reversal can pay the current debt without renaming the earlier proposal.
        clear(&tx, id)?;
    } else if intent(&tx, id)?.is_some_and(|it| it.owed == *owed && it.landed == hash) {
        clear_intent(&tx, id)?;
    }
    tx.commit().map_err(failed)?;
    Ok(paid)
}

fn clear_intent(conn: &Connection, id: &str) -> Result<(), StorageError> {
    conn.execute("DELETE FROM meta WHERE key = ?1", [format!("{INTENT}{id}")])
        .map(drop)
        .map_err(failed)
}

pub(crate) fn clear(conn: &Connection, id: &str) -> Result<(), StorageError> {
    conn.execute("DELETE FROM meta WHERE key = ?1", [format!("{PREFIX}{id}")])
        .map_err(failed)?;
    clear_intent(conn, id)
}

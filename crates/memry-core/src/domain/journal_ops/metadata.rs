//! Tag and property writes on a journal day, addressed by date (JP021).
//!
//! Each write resolves the day through [`journal::live_entry`] and, when the
//! day has no live entry, creates or revives it in the **same** transaction as
//! the write ([`journal::open_day_in`], D2). A write that would leave an absent
//! day empty (no tags, a cleared property) creates nothing.
//!
//! The payload keeps desktop's shape (D5, `JournalSyncPayloadSchema`): the
//! changed key is merged into the stored payload, so unknown keys survive, and
//! an update also writes `content: null`, the advanced document clock and
//! `modifiedAt`. A day created by the write keeps its create-time
//! `content: ""`. The `tags` and `properties` unit clocks (chapter 06 §6.12)
//! are restamped by `sync_items::apply_local_edit_in`, not here.
//!
//! The `date` property is reserved: a write naming it is refused, and the maps
//! returned here never contain it. A stored `date` property written by desktop
//! is kept in the payload untouched.
//!
//! Property order is the payload's key order and every write keeps it
//! (`storage/repositories/payload.rs`). No journal reorder is offered yet.

use rusqlite::Connection;
use serde_json::{Map, Value};

use crate::api::errors::StorageError;
use crate::domain::journal::{self, ITEM_TYPE};
use crate::domain::notes::{failed, iso, names, next_clock, require_payload};
use crate::domain::properties::{self, PropertyError};
use crate::domain::tags;
use crate::storage::nested_tx;
use crate::storage::repositories::schema::Object;
use crate::storage::repositories::{Change, sync_items};
use crate::sync::outbox;

/// The property name the journal payload reserves for the day itself.
pub const RESERVED_PROPERTY: &str = "date";

/// Replaces the day's tags, deduped case-insensitively as [`tags::set`] does
/// (first spelling wins, `pinnedTags` loses dropped tags only when present).
///
/// Returns the stored list. An empty list on an absent day creates nothing.
pub fn set_tags(
    conn: &Connection,
    date: &str,
    tags: &[String],
    device_id: &str,
    now_ms: i64,
) -> Result<Vec<String>, StorageError> {
    let creates = !tags::dedupe(tags.iter().cloned()).is_empty();
    write_day(conn, date, creates, device_id, now_ms, |object| {
        let (next, changes) = tags::set_changes(object, ITEM_TYPE, date, tags)?;
        Ok((changes, next))
    })
}

/// [`set_tags`] for a live day only: a day that is absent or deleted stays so, and the given
/// list is returned. For a mirror of a write the day's file already holds.
pub fn set_live_tags(
    conn: &Connection,
    date: &str,
    tags: &[String],
    device_id: &str,
    now_ms: i64,
) -> Result<Vec<String>, StorageError> {
    write_day(conn, date, false, device_id, now_ms, |object| {
        let (next, changes) = tags::set_changes(object, ITEM_TYPE, date, tags)?;
        Ok((changes, next))
    })
}

/// [`set_live_tags`] inside the caller's transaction, for a write that also records what the
/// day's file says (`notes::file_tags`).
#[cfg(feature = "markdown")]
pub(crate) fn set_live_tags_in(
    tx: &Connection,
    date: &str,
    tags: &[String],
    device_id: &str,
    now_ms: i64,
) -> Result<Vec<String>, StorageError> {
    let (next, _) = write_day_in(tx, date, false, device_id, now_ms, |object| {
        let (next, changes) = tags::set_changes(object, ITEM_TYPE, date, tags)?;
        Ok::<_, StorageError>((changes, next))
    })?;
    Ok(next)
}

/// Replaces the day's `aliases`, normalized as a note's are with the date as
/// the title (desktop `remoteAliases(data.aliases, date)`). An empty list is
/// written as `[]`, which clears on every receiver; `null` would keep theirs.
///
/// Returns the stored list. An empty list on an absent day creates nothing.
pub fn set_aliases(
    conn: &Connection,
    date: &str,
    aliases: &[String],
    device_id: &str,
    now_ms: i64,
) -> Result<Vec<String>, StorageError> {
    let next = names::normalize_aliases(date, aliases);
    write_aliases(conn, date, !next.is_empty(), next, device_id, now_ms)
}

/// [`set_aliases`] for a live day only: a day that is absent or deleted stays so. For a mirror
/// of a write the day's file already holds (`notes::take_file_aliases`).
pub fn set_live_aliases(
    conn: &Connection,
    date: &str,
    aliases: &[String],
    device_id: &str,
    now_ms: i64,
) -> Result<Vec<String>, StorageError> {
    let next = names::normalize_aliases(date, aliases);
    write_aliases(conn, date, false, next, device_id, now_ms)
}

fn write_aliases(
    conn: &Connection,
    date: &str,
    creates: bool,
    next: Vec<String>,
    device_id: &str,
    now_ms: i64,
) -> Result<Vec<String>, StorageError> {
    write_day(conn, date, creates, device_id, now_ms, |object| {
        let stored: Option<Vec<String>> = object
            .get("aliases")
            .and_then(|value| serde_json::from_value(value.clone()).ok());
        if stored.as_ref() == Some(&next) || (stored.is_none() && next.is_empty()) {
            return Ok((Vec::new(), next.clone()));
        }
        let values = next.iter().cloned().map(Value::String).collect();
        Ok((
            vec![("aliases", Change::Set(Value::Array(values)))],
            next.clone(),
        ))
    })
}

/// Writes one property value, keeping the type it already holds
/// ([`properties::refuse_retype`], [`PropertyError::Retyped`]).
///
/// `Value::Null` is the explicit clear; see [`clear_property`]. Returns the
/// day's properties without `date`.
pub fn set_property(
    conn: &Connection,
    date: &str,
    name: &str,
    value: Value,
    device_id: &str,
    now_ms: i64,
) -> Result<Map<String, Value>, PropertyError> {
    refuse_reserved(name)?;
    if value.is_null() && journal::live_entry(conn, date)?.is_none() {
        // Clearing on a day with no entry leaves it absent.
        return Ok(Map::new());
    }
    write_day(conn, date, true, device_id, now_ms, |object| {
        let mut values = properties::read_values(object, ITEM_TYPE, date)?;
        properties::refuse_retype(name, values.get(name), &value)?;
        if values.get(name) == Some(&value) {
            return Ok((Vec::new(), visible(values)));
        }
        values.insert(name.to_owned(), value.clone());
        Ok((properties_change(&values), visible(values)))
    })
}

/// Clears one property, leaving the key present and `null` (§13.4). An absent
/// day stays absent.
pub fn clear_property(
    conn: &Connection,
    date: &str,
    name: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<Map<String, Value>, PropertyError> {
    set_property(conn, date, name, Value::Null, device_id, now_ms)
}

/// Drops one property key. Removing a key the day does not carry writes
/// nothing.
pub fn remove_property(
    conn: &Connection,
    date: &str,
    name: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<Map<String, Value>, StorageError> {
    refuse_reserved(name)?;
    write_day(conn, date, false, device_id, now_ms, |object| {
        let mut values = properties::read_values(object, ITEM_TYPE, date)?;
        if values.remove(name).is_none() {
            return Ok((Vec::new(), visible(values)));
        }
        Ok((properties_change(&values), visible(values)))
    })
}

/// Renames one property, keeping its value, as desktop's `properties:rename`
/// does: a missing `from` is [`StorageError::NotFound`], an existing `to` is
/// [`StorageError::Invalid`], and `from == to` writes nothing.
pub fn rename_property(
    conn: &Connection,
    date: &str,
    from: &str,
    to: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<Map<String, Value>, StorageError> {
    refuse_reserved(from)?;
    refuse_reserved(to)?;
    write_day(conn, date, false, device_id, now_ms, |object| {
        let values = properties::read_values(object, ITEM_TYPE, date)?;
        if !values.contains_key(from) {
            return Err(StorageError::NotFound {
                what: format!("journal {date} has no property `{from}`"),
            });
        }
        if from == to {
            return Ok((Vec::new(), visible(values)));
        }
        if values.contains_key(to) {
            return Err(StorageError::Invalid {
                what: format!("journal {date} already has a property `{to}`"),
            });
        }
        let values = properties::renamed_in_place(values, from, to);
        Ok((properties_change(&values), visible(values)))
    })
}

/// A day opened by its first write on desktop (`createJournalEntry`): the record and what it
/// holds after the write.
#[derive(Debug, Clone, PartialEq)]
pub struct OpenedWith {
    pub id: String,
    /// This call created the entry, or revived a deleted one: a failed write after it takes the
    /// entry back.
    pub opened: bool,
    /// This call revived a deleted entry, whose document still holds the body it was deleted
    /// with.
    pub revived: bool,
    pub tags: Vec<String>,
    /// Without the reserved `date`.
    pub properties: Map<String, Value>,
}

/// Opens the day for `date` with `tags` and `properties`, in one transaction and one outbox row.
/// A day created or revived here takes both, a revived one in place of what it was deleted
/// with; a live entry keeps its own, and the answer is what it holds, so the file the caller
/// writes from the answer says what the record says. A `date` property is dropped, a stored
/// one kept. A revived day's record `content` is cleared: the caller replaces its body.
pub fn open_with(
    conn: &Connection,
    date: &str,
    tags: &[String],
    properties: &Map<String, Value>,
    device_id: &str,
    now_ms: i64,
) -> Result<OpenedWith, StorageError> {
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let opened = journal::open_day_in(&tx, date, device_id, now_ms)?;
    let stored = require_payload(&tx, ITEM_TYPE, &opened.id)?;
    let object = stored.object();
    let mut values = properties::read_values(object, ITEM_TYPE, date)?;
    if !(opened.created || opened.revived) {
        return Ok(OpenedWith {
            tags: tags::list(&tx, ITEM_TYPE, &opened.id)?,
            properties: visible(values),
            id: opened.id,
            opened: false,
            revived: false,
        });
    }
    let (next_tags, mut changes) = tags::set_changes(object, ITEM_TYPE, date, tags)?;
    values.retain(|name, _| name == RESERVED_PROPERTY);
    for (name, value) in properties {
        if name != RESERVED_PROPERTY {
            values.insert(name.clone(), value.clone());
        }
    }
    if properties::read_values(object, ITEM_TYPE, date)? != values {
        changes.extend(properties_change(&values));
    }
    // A revived day's stored `content` is the text it was deleted with: its upsert never
    // carries it, whether or not the fields changed.
    if opened.revived {
        changes.push(("content", Change::Set(Value::Null)));
    }
    if !changes.is_empty() {
        sync_items::apply_local_edit_in(&tx, ITEM_TYPE, &opened.id, &changes, now_ms)?;
        outbox::enqueue(&tx, &outbox::Change::upsert(ITEM_TYPE, &opened.id), now_ms)?;
    }
    tx.commit().map_err(failed)?;
    Ok(OpenedWith {
        id: opened.id,
        opened: true,
        revived: opened.revived,
        tags: next_tags,
        properties: visible(values),
    })
}

/// One metadata write on the day for `date`, in one transaction.
///
/// `plan` reads the stored payload and returns the changes to merge (empty
/// means unchanged) and the caller's result. `creates` says whether the write
/// may create or revive a day with no live entry; when it may not, `plan` runs
/// against an empty payload and nothing is written.
fn write_day<T, E>(
    conn: &Connection,
    date: &str,
    creates: bool,
    device_id: &str,
    now_ms: i64,
    plan: impl FnOnce(&Object) -> Result<(Vec<(&'static str, Change)>, T), E>,
) -> Result<T, E>
where
    E: From<StorageError>,
{
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let (out, wrote) = write_day_in(&tx, date, creates, device_id, now_ms, plan)?;
    // Dropping the transaction rolls back what wrote nothing.
    if wrote {
        tx.commit().map_err(failed)?;
    }
    Ok(out)
}

/// [`write_day`] inside the caller's transaction; `true` when it wrote (a revive alone is a
/// write).
fn write_day_in<T, E>(
    tx: &Connection,
    date: &str,
    creates: bool,
    device_id: &str,
    now_ms: i64,
    plan: impl FnOnce(&Object) -> Result<(Vec<(&'static str, Change)>, T), E>,
) -> Result<(T, bool), E>
where
    E: From<StorageError>,
{
    if journal::live_entry(tx, date)?.is_none() && !creates {
        return plan(&Object::new()).map(|(_, out)| (out, false));
    }
    let opened = journal::open_day_in(tx, date, device_id, now_ms)?;
    let stored = require_payload(tx, ITEM_TYPE, &opened.id)?;
    let (changes, out) = plan(stored.object())?;
    if changes.is_empty() {
        return Ok((out, opened.created || opened.revived));
    }
    edit_in(tx, &opened, stored.object(), changes, device_id, now_ms)?;
    Ok((out, true))
}

/// A found file's frontmatter onto the day the caller's transaction just made or revived for
/// it, in that day's one write, so a new day's `modifiedAt` stays its file's (#3547), as
/// Electron's indexer writes a found day (`syncNoteToCache`, `vault/note-sync.ts:416-463`, from
/// `vault/indexer.ts:340-372`). Desktop's only: the phone finds no files.
///
/// - Its declared `tags` (`declaredTags`, `vault/ingest-backfill.ts`), only when the record
///   holds none: a revived day keeps the tags it was pulled or deleted with, as Electron's
///   `initForNote` fills an empty tag list and never clears one.
/// - Its `aliases`, stored as [`set_live_aliases`] stores them: a revived day's list is the
///   file's, emptied when the file lists none but the day's date or has no `aliases` key, as
///   Electron writes the file's list (`extractAliases`) every time.
/// - Each property value the record lacks, none of the [`properties::RESERVED_DAY_KEYS`]; the
///   file's values become the day's baseline (`properties::file_written`), which a later
///   outside edit is measured against.
#[cfg(feature = "markdown")]
pub(crate) fn found_day_in(
    tx: &Connection,
    opened: &journal::OpenedDay,
    file: &crate::domain::notes::journal_day::FileDay<'_>,
    device_id: &str,
    now_ms: i64,
) -> Result<(), StorageError> {
    let stored = require_payload(tx, ITEM_TYPE, &opened.id)?;
    let object = stored.object();
    let mut changes = Vec::new();
    if tags::read_tags(object, "tags", ITEM_TYPE, &opened.id)?.is_empty() {
        changes.extend(tags::set_changes(object, ITEM_TYPE, &opened.date, file.tags)?.1);
    }
    let names = names::normalize_aliases(&opened.date, file.aliases.unwrap_or_default());
    let held: Option<Vec<String>> = object
        .get("aliases")
        .and_then(|value| serde_json::from_value(value.clone()).ok());
    if held.as_ref() != Some(&names) && (held.is_some() || !names.is_empty()) {
        let values = names.into_iter().map(Value::String).collect();
        changes.push(("aliases", Change::Set(Value::Array(values))));
    }
    if let Some(values) = file.properties {
        let current = properties::read_values(object, ITEM_TYPE, &opened.id)?;
        let mut next = current.clone();
        for (name, value) in values {
            if !properties::RESERVED_DAY_KEYS.contains(&name.as_str()) {
                next.entry(name.clone()).or_insert_with(|| value.clone());
            }
        }
        if next.len() != current.len() {
            changes.push(("properties", Change::Set(Value::Object(next))));
        }
        properties::file_written(tx, &opened.id, values.clone())?;
    }
    if changes.is_empty() {
        return Ok(());
    }
    edit_in(tx, opened, object, changes, device_id, now_ms)
}

/// `changes` written to the day `open_day_in` gave, and queued.
fn edit_in(
    tx: &Connection,
    opened: &journal::OpenedDay,
    stored: &Object,
    mut changes: Vec<(&'static str, Change)>,
    device_id: &str,
    now_ms: i64,
) -> Result<(), StorageError> {
    if !opened.created {
        changes.push(("content", Change::Set(Value::Null)));
    }
    if !(opened.created || opened.revived) {
        // `open_day_in` already stamped a created or revived day.
        changes.push(("clock", Change::Set(next_clock(stored, device_id)?)));
        changes.push(("modifiedAt", Change::set(iso(now_ms)?)));
    }
    sync_items::apply_local_edit_in(tx, ITEM_TYPE, &opened.id, &changes, now_ms)?;
    outbox::enqueue(tx, &outbox::Change::upsert(ITEM_TYPE, &opened.id), now_ms)?;
    Ok(())
}

fn refuse_reserved(name: &str) -> Result<(), StorageError> {
    if name == RESERVED_PROPERTY {
        return Err(StorageError::Invalid {
            what: format!("the `{RESERVED_PROPERTY}` property is reserved on a journal day"),
        });
    }
    Ok(())
}

fn properties_change(values: &Map<String, Value>) -> Vec<(&'static str, Change)> {
    vec![("properties", Change::Set(Value::Object(values.clone())))]
}

/// The property map a caller sees: everything but the reserved `date`, the rest in their order.
fn visible(mut values: Map<String, Value>) -> Map<String, Value> {
    values.shift_remove(RESERVED_PROPERTY);
    values
}

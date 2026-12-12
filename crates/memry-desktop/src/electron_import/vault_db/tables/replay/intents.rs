//! `sync_intents`: what a committed task or project change still owed the server when Electron
//! quit (#2301). Electron's runtime start drains them first (`drainSyncIntents`,
//! `sync-intents.ts:133-196`, from `recoverDirtyItems`, `dirty-recovery.ts:650-651`), each in
//! `seq` order through the task or project adapter, and its dirty sweep then skips every item
//! that had one (`intentOwned`, `:667-668`) until its next start. [`plan`] queues each as that adapter does:
//!
//! - `create` and `update` tick the record clock once under the device and the field clocks of
//!   every syncable field (create) or of `changedFields` (update, every field without it), after
//!   moving `_offline` ticks onto the device (`task-sync.ts:79-106`, `project-sync.ts:47-84`,
//!   `record-sync.ts:150-190`). Minting needs the previous app's device, so without one the
//!   import is refused ([`ImportError::ClockWithoutDevice`]). A row that is gone is a no-op
//!   (`load` returns nothing).
//! - `delete` carries the snapshot `commitLocalChange` also wrote to `sync_pending_deletes`
//!   (`:109-112`), so that row's replay ([`super::plan_deletes`]) queues it. A delete whose row
//!   exists again is stale: Electron drops it and its pending delete (`dropStaleDelete`,
//!   `:155-159,299-313`), and so does [`super::plan_deletes`] ([`stale_deletes`]).
//!
//! A row Electron cannot read (unknown type or op, args no JSON array) is left untouched by its
//! drain (`readIntent`, `:259-285`), so it is dropped and counted here.

use std::collections::btree_map::Entry;
use std::collections::{BTreeMap, HashSet};

use memry_core::storage::import::{ImportDeleted, ImportQueued, ImportWriter};
use memry_core::sync::clock::{self, VectorClock};
use memry_core::sync::field_merge::{
    PROJECT_SYNCABLE_FIELDS, TASK_SYNCABLE_FIELDS, init_all_field_clocks,
};
use memry_core::sync::outbox::RecordOp;
use rusqlite::{Connection, OptionalExtension};
use serde_json::Value;

use super::super::queue::{MAX_DELETE_PAYLOAD_BYTES, delete_body, vector_clock};
use super::super::records::{malformed, parse_clock, text};
use super::super::{SourceDb, TableStats};
use super::sweep::{Mint, push_minted};
use super::{RuntimeStart, delete_rule, for_each_row, with_incremented_clock};
use crate::electron_import::vault_db::source::source_error;
use crate::electron_import::vault_db::{ImportError, read_source_id};

const TABLE: &str = "sync_intents";
/// More changed fields than any task or project has, by far; a longer list is no domain event.
const MAX_CHANGED_FIELDS: usize = 256;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Op {
    Create,
    Update,
    Delete,
}

struct Intent {
    rowid: i64,
    item_type: &'static str,
    table: &'static str,
    fields: &'static [&'static str],
    item_id: String,
    op: Op,
    args: Vec<Value>,
}

/// The two types whose writes record intents (`tasksEventSyncIntents`), with their source table
/// and syncable fields.
fn owner(item_type: &str) -> Option<(&'static str, &'static str, &'static [&'static str])> {
    match item_type {
        "task" => Some(("task", "tasks", &TASK_SYNCABLE_FIELDS)),
        "project" => Some(("project", "projects", &PROJECT_SYNCABLE_FIELDS)),
        _ => None,
    }
}

/// The intents Electron's drain can read, in `seq` order, and the count of those it cannot.
fn read(source: &Connection) -> Result<(Vec<Intent>, u64), ImportError> {
    let mut intents = Vec::new();
    let mut unreadable = 0;
    for_each_row(
        source,
        "SELECT seq AS rowid, type, item_id, op, args FROM sync_intents ORDER BY seq",
        |row, rowid| {
            let item_type = read_source_id(row, SourceDb::Data, TABLE, "type")?;
            let item_id = read_source_id(row, SourceDb::Data, TABLE, "item_id")?;
            let op = match text(row, "op")?.as_deref() {
                Some("create") => Some(Op::Create),
                Some("update") => Some(Op::Update),
                Some("delete") => Some(Op::Delete),
                _ => None,
            };
            let args = text(row, "args")?.unwrap_or_default();
            if args.len() > MAX_DELETE_PAYLOAD_BYTES {
                return Err(malformed(TABLE, rowid, "args are over 8 MiB"));
            }
            let args = match serde_json::from_str::<Value>(&args) {
                Ok(Value::Array(args)) => Some(args),
                _ => None,
            };
            // `hasLocalSyncAdapter`: every sync type but `attachment` has one.
            let (Some(op), Some(args), true) = (op, args, delete_rule(&item_type).is_some()) else {
                unreadable += 1;
                return Ok(());
            };
            // Only the tasks domain writes intents; another type's would need its own adapter.
            let Some((item_type, table, fields)) = owner(&item_type) else {
                return Err(malformed(
                    TABLE,
                    rowid,
                    "only task and project changes record intents",
                ));
            };
            intents.push(Intent {
                rowid,
                item_type,
                table,
                fields,
                item_id,
                op,
                args,
            });
            Ok(())
        },
    )?;
    Ok((intents, unreadable))
}

/// `localRowExists` (`sync-intents.ts:287-292`).
fn row_exists(source: &Connection, item_type: &str, item_id: &str) -> Result<bool, ImportError> {
    let Some((_, table, _)) = owner(item_type) else {
        return Ok(false);
    };
    source
        .query_row(
            &format!("SELECT EXISTS(SELECT 1 FROM {table} WHERE id = ?1)"),
            [item_id],
            |row| row.get(0),
        )
        .map_err(|e| source_error(SourceDb::Data, e))
}

/// `(type, id)` of each delete intent whose row exists again: its pending delete is retired.
pub(super) fn stale_deletes(source: &Connection) -> Result<HashSet<(String, String)>, ImportError> {
    let mut stale = HashSet::new();
    for intent in read(source)?.0 {
        if intent.op == Op::Delete && row_exists(source, intent.item_type, &intent.item_id)? {
            stale.insert((intent.item_type.to_owned(), intent.item_id));
        }
    }
    Ok(stale)
}

/// The record and field clocks of `item_id`'s source row, as stored.
type Clocks = (VectorClock, Option<BTreeMap<String, VectorClock>>);

fn source_clocks(
    source: &Connection,
    table: &'static str,
    item_id: &str,
) -> Result<Clocks, ImportError> {
    let row: Option<(i64, Option<String>, Option<String>)> = source
        .query_row(
            &format!("SELECT rowid, clock, field_clocks FROM {table} WHERE id = ?1"),
            [item_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(|e| source_error(SourceDb::Data, e))?;
    let Some((rowid, clock, field_clocks)) = row else {
        return Ok((VectorClock::new(), None));
    };
    let clock = parse_clock(clock.as_deref(), table, rowid)?
        .map(|clock| vector_clock(clock, table, rowid))
        .transpose()?
        .unwrap_or_default();
    let field_clocks = parse_clock(field_clocks.as_deref(), table, rowid)?
        .map(|clocks| {
            serde_json::from_value::<BTreeMap<String, VectorClock>>(clocks)
                .map_err(|_| malformed(table, rowid, "field_clocks are no clocks"))
        })
        .transpose()?;
    Ok((clock, field_clocks))
}

/// `changedFields` of an update: `None` ticks every field.
fn changed_fields(intent: &Intent) -> Result<Option<Vec<String>>, ImportError> {
    if intent.op == Op::Create {
        return Ok(None);
    }
    let bad = || {
        malformed(
            TABLE,
            intent.rowid,
            "changedFields are no list of field names",
        )
    };
    match intent.args.first() {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Array(fields)) if fields.len() <= MAX_CHANGED_FIELDS => fields
            .iter()
            .map(|field| field.as_str().map(str::to_owned).ok_or_else(bad))
            .collect::<Result<_, _>>()
            .map(Some),
        Some(_) => Err(bad()),
    }
}

/// Queues every intent as Electron's start-up drain does. Returns the `(type, id)` of every
/// create or update it queued, which the dirty sweeps skip, and the table's counts. Electron's
/// sweep also skips an item whose intent queued nothing (a stale delete, a gone row) and sweeps it
/// at its next start, once the intent is gone; the import is that next start too, so the sweep
/// keeps it.
pub(super) fn plan(
    runtime: &mut RuntimeStart,
    source: &Connection,
    writer: &ImportWriter,
    device_id: Option<&str>,
    now_ms: i64,
) -> Result<(HashSet<(String, String)>, TableStats), ImportError> {
    let (intents, unreadable) = read(source)?;
    let mut stats = TableStats::default();
    let mut dropped =
        |reason: &'static str| match stats.dropped.iter_mut().find(|(r, _)| *r == reason) {
            Some((_, count)) => *count += 1,
            None => stats.dropped.push((reason, 1)),
        };
    for _ in 0..unreadable {
        dropped("unreadableSyncIntents");
    }
    let mut owned = HashSet::new();
    let mut written = 0;
    let mut clocks: BTreeMap<(&str, String), Clocks> = BTreeMap::new();
    for intent in intents {
        let exists = row_exists(source, intent.item_type, &intent.item_id)?;
        if intent.op == Op::Delete {
            if exists {
                dropped("staleDeleteIntents");
            } else if let Some(Value::String(snapshot)) = intent.args.first() {
                queue_delete(runtime, source, &intent, snapshot, device_id, now_ms)?;
                written += 1;
            } else {
                // The adapter's `if (!snapshotPayload) return`.
                dropped("syncIntentsWithoutRecord");
            }
            continue;
        }
        // A gone row is `load`'s no-op; a row a pending or queued delete made a tombstone is
        // deleted again by that delete, which Electron queues after this update.
        if !exists
            || writer
                .live_record_type(&intent.item_id, &[intent.item_type])?
                .is_none()
        {
            dropped("syncIntentsWithoutRecord");
            continue;
        }
        let changed = changed_fields(&intent)?;
        let device_id = device_id.ok_or(ImportError::ClockWithoutDevice)?;
        let fields = intent.fields;
        let (clock, field_clocks) = match clocks.entry((intent.item_type, intent.item_id.clone())) {
            Entry::Occupied(entry) => entry.into_mut(),
            Entry::Vacant(entry) => {
                entry.insert(source_clocks(source, intent.table, &intent.item_id)?)
            }
        };
        // `recoverPendingChange` (`rebindOfflineClockData`), then `applyLocalChange`.
        let base = clock::rebind_clock_device(clock, device_id);
        let mut next: BTreeMap<String, VectorClock> = match field_clocks.take() {
            Some(stored) => stored
                .iter()
                .map(|(field, c)| (field.clone(), clock::rebind_clock_device(c, device_id)))
                .collect(),
            None => init_all_field_clocks(&base, fields),
        };
        let ticked: Vec<String> =
            changed.unwrap_or_else(|| fields.iter().map(|f| (*f).to_owned()).collect());
        for field in ticked {
            let tick = clock::increment(&next.remove(&field).unwrap_or_default(), device_id);
            next.insert(field, tick);
        }
        *clock = clock::increment(&base, device_id);
        *field_clocks = Some(next.clone());
        owned.insert((intent.item_type.to_owned(), intent.item_id.clone()));
        let mint = Mint {
            base: clock.clone(),
            tick: false,
            fields,
            field_clocks: Some(next),
            op: match intent.op {
                Op::Create => RecordOp::Create,
                _ => RecordOp::Upsert,
            },
            provider_push: true,
        };
        push_minted(
            runtime,
            intent.item_type,
            intent.item_id,
            mint,
            device_id,
            writer,
            now_ms,
        )?;
        written += 1;
    }
    stats.written = written;
    Ok((owned, stats))
}

/// A delete intent's push. With its `sync_pending_deletes` row that row's replay queues it;
/// without one the drain records it again, at the drain's time, and queues it
/// (`enqueueDeleteOrDefer`, `local-mutations.ts:132-151`), the snapshot's clock ticked once
/// under the device.
fn queue_delete(
    runtime: &mut RuntimeStart,
    source: &Connection,
    intent: &Intent,
    snapshot: &str,
    device_id: Option<&str>,
    now_ms: i64,
) -> Result<(), ImportError> {
    let pending: bool = source
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sync_pending_deletes WHERE type = ?1 AND item_id = ?2)",
            [intent.item_type, intent.item_id.as_str()],
            |row| row.get(0),
        )
        .map_err(|e| source_error(SourceDb::Data, e))?;
    if pending {
        return Ok(());
    }
    let device_id = device_id.ok_or(ImportError::DeleteWithoutDevice)?;
    let (body, _) = with_incremented_clock(snapshot, device_id, TABLE, intent.rowid)?;
    let (payload, clock) =
        delete_body(&intent.item_id, &body, TABLE, intent.rowid, Some(device_id))?;
    runtime.queued.push(ImportQueued {
        item_type: intent.item_type.to_owned(),
        item_id: intent.item_id.clone(),
        op: RecordOp::Delete,
        tombstone: Some(ImportDeleted {
            payload,
            clock,
            deleted_at: now_ms,
        }),
        minted: None,
        enqueued_at: now_ms,
        provider_push: true,
    });
    Ok(())
}

/// The `sync_intents` row of `TABLE_MAP`: its counts, from a plan that queues nothing. The
/// pushes are queued with the other runtime-start replays ([`super::runtime_start`]).
pub fn sync_intents(
    ctx: &mut crate::electron_import::vault_db::TableCtx<'_>,
) -> Result<TableStats, ImportError> {
    let mut scratch = RuntimeStart::default();
    Ok(plan(
        &mut scratch,
        ctx.source,
        ctx.writer,
        ctx.electron_device_id,
        ctx.now_ms,
    )?
    .1)
}

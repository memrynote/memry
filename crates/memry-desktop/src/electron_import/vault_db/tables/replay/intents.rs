//! `sync_intents`: what a committed change still owed the server when Electron quit (#2301).
//! Electron's runtime start drains them first (`drainSyncIntents`, `sync-intents.ts:133-196`,
//! from `recoverDirtyItems`, `dirty-recovery.ts:650-651`), each in `seq` order through its type's
//! adapter, and its dirty sweep then skips every item that had one (`intentOwned`, `:667-668`)
//! until its next start. The tasks domain writes task and project intents; the TS CLI shipped in
//! Electron also writes tag definition, tag category and property definition intents
//! (`apps/cli/src/app-core/tag-schema.ts:122-128`), and project update intents
//! (`project-links.ts:222-233`). [`plan`] queues each as its adapter does:
//!
//! - `create` and `update` of a task or project tick the record clock once under the device and
//!   the field clocks of every syncable field (create) or of `changedFields` (update, every field
//!   without it), after moving `_offline` ticks onto the device (`task-sync.ts:79-106`,
//!   `project-sync.ts:47-84`, `record-sync.ts:150-190`). Without a device they tick `_offline`
//!   as `handleMissingDevice` does (`task-sync.ts:109-120`, `project-sync.ts:86-101`,
//!   `offline-clock.ts:183-243`); the core push moves those ticks onto the device it signs under.
//! - `create` and `update` of a tag definition, tag category or property definition tick the
//!   record clock once (`nextLocalClock` for the re-creatable two), under the device after its
//!   `_offline` ticks move onto it, or under `_offline` without one (`record-sync.ts:150-190`).
//! - A row that is gone is a no-op (`load` returns nothing).
//! - `delete` with a snapshot carries what `commitLocalChange` also wrote to
//!   `sync_pending_deletes` (`:109-112`), so that row's replay ([`super::plan_deletes`]) queues
//!   it. A task or project delete whose row exists again is stale: Electron drops it and its
//!   pending delete (`dropStaleDelete`, `:155-159,299-313`), and so does [`super::plan_deletes`]
//!   ([`stale_deletes`]). Without a snapshot a task or project delete is the adapter's no-op
//!   (`local-mutations.ts:330-333`); a tag category one is built from its row
//!   (`deleteFromLocalRow`, `tag-category-sync.ts:63-80`).
//!
//! A row Electron cannot read (unknown type or op, args no JSON array) is left untouched by its
//! drain (`readIntent`, `:259-285`), so it is dropped and counted here.

use std::collections::btree_map::Entry;
use std::collections::{BTreeMap, HashSet};

use memry_core::storage::import::ImportWriter;
use memry_core::sync::clock::{self, OFFLINE_CLOCK_DEVICE_ID, VectorClock};
use memry_core::sync::field_merge::{
    PROJECT_SYNCABLE_FIELDS, TASK_SYNCABLE_FIELDS, init_all_field_clocks,
};
use memry_core::sync::outbox::RecordOp;
use rusqlite::{Connection, OptionalExtension};
use serde_json::Value;

use super::super::queue::{MAX_DELETE_PAYLOAD_BYTES, vector_clock};
use super::super::records::{malformed, parse_clock, text};
use super::super::{SourceDb, TableStats};
use super::sweep::{Mint, push_minted};
use super::{RuntimeStart, delete_rule, for_each_row};
use crate::electron_import::vault_db::source::source_error;
use crate::electron_import::vault_db::{ImportError, read_source_id};

mod deletes;

use deletes::{delete_from_row, queue_delete};

const TABLE: &str = "sync_intents";
/// More changed fields than any task or project has, by far; a longer list is no domain event.
const MAX_CHANGED_FIELDS: usize = 256;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Op {
    Create,
    Update,
    Delete,
}

/// A type a shipped Electron writer records intents for.
struct Owner {
    item_type: &'static str,
    table: &'static str,
    /// The id column.
    key: &'static str,
    /// The syncable fields of a field-merged type; empty for a type with a record clock only.
    fields: &'static [&'static str],
    /// `localRowExists` (`sync-intents.ts:71,287-292`): only these types' delete intents go stale.
    stale_check: bool,
    /// `nextLocalClock` (`tombstone-clocks.ts:116-147`): a create, or a change to a clockless
    /// row, mints past the id's delete clock.
    recreatable: bool,
    /// `handleMissingDevice` of a create ticks every field (`project-sync.ts:92-93`), not none
    /// (`task-sync.ts:115-116`).
    offline_create_ticks_fields: bool,
}

const OWNERS: [Owner; 5] = [
    Owner {
        item_type: "task",
        table: "tasks",
        key: "id",
        fields: &TASK_SYNCABLE_FIELDS,
        stale_check: true,
        recreatable: false,
        offline_create_ticks_fields: false,
    },
    Owner {
        item_type: "project",
        table: "projects",
        key: "id",
        fields: &PROJECT_SYNCABLE_FIELDS,
        stale_check: true,
        recreatable: false,
        offline_create_ticks_fields: true,
    },
    Owner {
        item_type: "tag_definition",
        table: "tag_definitions",
        key: "name",
        fields: &[],
        stale_check: false,
        recreatable: true,
        offline_create_ticks_fields: false,
    },
    Owner {
        item_type: "tag_category",
        table: "tag_categories",
        key: "id",
        fields: &[],
        stale_check: false,
        recreatable: false,
        offline_create_ticks_fields: false,
    },
    Owner {
        item_type: "property_definition",
        table: "property_definitions",
        key: "name",
        fields: &[],
        stale_check: false,
        recreatable: true,
        offline_create_ticks_fields: false,
    },
];

fn owner(item_type: &str) -> Option<&'static Owner> {
    OWNERS.iter().find(|owner| owner.item_type == item_type)
}

struct Intent {
    rowid: i64,
    owner: &'static Owner,
    item_id: String,
    op: Op,
    args: Vec<Value>,
}

/// A row the replay drops: its count's name, its type and its id.
type Dropped = (&'static str, String, String);

/// The intents Electron's drain can read, in `seq` order, and the rows it cannot.
fn read(source: &Connection) -> Result<(Vec<Intent>, Vec<Dropped>), ImportError> {
    let mut intents = Vec::new();
    let mut unreadable = Vec::new();
    for_each_row(
        source,
        "SELECT seq AS rowid, type, item_id, op, length(CAST(args AS BLOB)) AS args_len, args \
         FROM sync_intents ORDER BY seq",
        |row, rowid| {
            let item_type = read_source_id(row, SourceDb::Data, TABLE, "type")?;
            let item_id = read_source_id(row, SourceDb::Data, TABLE, "item_id")?;
            let op = match text(row, "op")?.as_deref() {
                Some("create") => Some(Op::Create),
                Some("update") => Some(Op::Update),
                Some("delete") => Some(Op::Delete),
                _ => None,
            };
            // Bounded before the text is copied out of SQLite.
            let args_len: Option<i64> = row
                .get("args_len")
                .map_err(|e| source_error(SourceDb::Data, e))?;
            if args_len.unwrap_or(0) > MAX_DELETE_PAYLOAD_BYTES as i64 {
                return Err(malformed(TABLE, rowid, "args are over 8 MiB"));
            }
            let args = text(row, "args")?.unwrap_or_default();
            let args = match serde_json::from_str::<Value>(&args) {
                Ok(Value::Array(args)) => Some(args),
                _ => None,
            };
            // `hasLocalSyncAdapter`: every sync type but `attachment` has one.
            let (Some(op), Some(args), true) = (op, args, delete_rule(&item_type).is_some()) else {
                unreadable.push(("unreadableSyncIntents", item_type, item_id));
                return Ok(());
            };
            // No shipped writer records an intent of another type, so no replay of it is known.
            let Some(owner) = owner(&item_type) else {
                return Err(malformed(
                    TABLE,
                    rowid,
                    "no shipped writer records an intent of this type",
                ));
            };
            intents.push(Intent {
                rowid,
                owner,
                item_id,
                op,
                args,
            });
            Ok(())
        },
    )?;
    Ok((intents, unreadable))
}

fn row_exists(source: &Connection, owner: &Owner, item_id: &str) -> Result<bool, ImportError> {
    source
        .query_row(
            &format!(
                "SELECT EXISTS(SELECT 1 FROM {table} WHERE {key} = ?1)",
                table = owner.table,
                key = owner.key
            ),
            [item_id],
            |row| row.get(0),
        )
        .map_err(|e| source_error(SourceDb::Data, e))
}

/// `(type, id)` of each delete intent whose row exists again: its pending delete is retired.
pub(super) fn stale_deletes(source: &Connection) -> Result<HashSet<(String, String)>, ImportError> {
    let mut stale = HashSet::new();
    for intent in read(source)?.0 {
        if intent.op == Op::Delete
            && intent.owner.stale_check
            && row_exists(source, intent.owner, &intent.item_id)?
        {
            stale.insert((intent.owner.item_type.to_owned(), intent.item_id));
        }
    }
    Ok(stale)
}

/// The record and field clocks of `item_id`'s source row, as stored.
type Clocks = (VectorClock, Option<BTreeMap<String, VectorClock>>);

fn source_clocks(source: &Connection, owner: &Owner, item_id: &str) -> Result<Clocks, ImportError> {
    let table = owner.table;
    let row: Option<(i64, Option<String>, Option<String>)> = source
        .query_row(
            &format!(
                "SELECT rowid, clock, {field_clocks} AS field_clocks FROM {table} \
                 WHERE {key} = ?1",
                field_clocks = if owner.fields.is_empty() {
                    "NULL"
                } else {
                    "field_clocks"
                },
                key = owner.key,
            ),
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

/// What [`plan`] queued: the `(type, id)` of every create or update, which the dirty sweeps
/// skip, the table's counts, and each dropped row.
pub(super) struct Planned {
    pub(super) owned: HashSet<(String, String)>,
    stats: TableStats,
    drops: Vec<Dropped>,
}

/// Queues every intent as Electron's start-up drain does. Electron's sweep also skips an item
/// whose intent queued nothing (a stale delete, a gone row) and sweeps it at its next start, once
/// the intent is gone; the import is that next start too, so the sweep keeps it.
pub(super) fn plan(
    runtime: &mut RuntimeStart,
    source: &Connection,
    writer: &ImportWriter,
    device_id: Option<&str>,
    now_ms: i64,
) -> Result<Planned, ImportError> {
    let (intents, mut drops) = read(source)?;
    let mut owned = HashSet::new();
    let mut written = 0;
    let mut clocks: BTreeMap<(&str, String), Clocks> = BTreeMap::new();
    for intent in intents {
        let owner = intent.owner;
        let exists = row_exists(source, owner, &intent.item_id)?;
        let mut dropped =
            |reason| drops.push((reason, owner.item_type.to_owned(), intent.item_id.clone()));
        if intent.op == Op::Delete {
            if owner.stale_check && exists {
                dropped("staleDeleteIntents");
            } else if let Some(Value::String(snapshot)) = intent.args.first() {
                queue_delete(runtime, source, &intent, snapshot, device_id, now_ms)?;
                written += 1;
            } else if delete_from_row(runtime, source, &intent, exists, device_id, now_ms)? {
                written += 1;
            } else {
                dropped("syncIntentsWithoutRecord");
            }
            continue;
        }
        // A gone row is `load`'s no-op; a row a pending or queued delete made a tombstone is
        // deleted again by that delete, which Electron queues after this update.
        if !exists
            || writer
                .live_record_type(&intent.item_id, &[owner.item_type])?
                .is_none()
        {
            dropped("syncIntentsWithoutRecord");
            continue;
        }
        let changed = changed_fields(&intent)?;
        let (clock, field_clocks) = match clocks.entry((owner.item_type, intent.item_id.clone())) {
            Entry::Occupied(entry) => entry.into_mut(),
            Entry::Vacant(entry) => entry.insert(source_clocks(source, owner, &intent.item_id)?),
        };
        let op = match intent.op {
            Op::Create => RecordOp::Create,
            _ => RecordOp::Upsert,
        };
        let mint = match (owner.fields.is_empty(), device_id) {
            (true, _) => {
                // `recoverPendingChange` (`recoverOfflineDocClock`), then `applyLocalChange`.
                let device = device_id.unwrap_or(OFFLINE_CLOCK_DEVICE_ID);
                let mut base = match device_id {
                    Some(device_id) => clock::rebind_clock_device(clock, device_id),
                    None => clock.clone(),
                };
                if owner.recreatable
                    && (intent.op == Op::Create || base.is_empty())
                    && let Some(tombstone) =
                        writer.tombstone_clock(owner.item_type, &intent.item_id)?
                {
                    // `recreateBaseClock` (`record-sync.ts:239-252`).
                    for (device, tick) in tombstone {
                        let ours = base.entry(device).or_default();
                        *ours = (*ours).max(tick);
                    }
                }
                *clock = clock::increment(&base, device);
                None
            }
            (false, Some(device_id)) => {
                Some(mint_fields(clock, field_clocks, changed, owner, device_id))
            }
            (false, None) => Some(mint_offline(clock, field_clocks, changed, owner, intent.op)),
        };
        owned.insert((owner.item_type.to_owned(), intent.item_id.clone()));
        let mint = Mint {
            base: clock.clone(),
            tick: false,
            fields: owner.fields,
            field_clocks: mint,
            op,
            provider_push: true,
        };
        push_minted(
            runtime,
            owner.item_type,
            intent.item_id,
            mint,
            device_id.unwrap_or(OFFLINE_CLOCK_DEVICE_ID),
            writer,
            now_ms,
        )?;
        written += 1;
    }
    let mut stats = TableStats::default();
    for (reason, _, _) in &drops {
        match stats.dropped.iter_mut().find(|(r, _)| r == reason) {
            Some((_, count)) => *count += 1,
            None => stats.dropped.push((reason, 1)),
        }
    }
    stats.written = written;
    Ok(Planned {
        owned,
        stats,
        drops,
    })
}

/// `recoverPendingChange` (`rebindOfflineClockData`), then `applyLocalChange`: the record clock
/// and the field clocks of `changed` (every field when `None`) tick once under the device, field
/// clocks initialised from the record clock when the row has none. Returns the field clocks.
fn mint_fields(
    clock: &mut VectorClock,
    field_clocks: &mut Option<BTreeMap<String, VectorClock>>,
    changed: Option<Vec<String>>,
    owner: &Owner,
    device_id: &str,
) -> BTreeMap<String, VectorClock> {
    let base = clock::rebind_clock_device(clock, device_id);
    let mut next: BTreeMap<String, VectorClock> = match field_clocks.take() {
        Some(stored) => stored
            .iter()
            .map(|(field, c)| (field.clone(), clock::rebind_clock_device(c, device_id)))
            .collect(),
        None => init_all_field_clocks(&base, owner.fields),
    };
    let ticked = changed.unwrap_or_else(|| owner.fields.iter().map(|f| (*f).to_owned()).collect());
    for field in ticked {
        let tick = clock::increment(&next.remove(&field).unwrap_or_default(), device_id);
        next.insert(field, tick);
    }
    *clock = clock::increment(&base, device_id);
    *field_clocks = Some(next.clone());
    next
}

/// `handleMissingDevice` (`incrementTaskClocksOffline`, `incrementProjectClocksOffline`,
/// `offline-clock.ts:166-243`): the record clock ticks `_offline`, and of `changed` (every field
/// when `None`; a task create none) only the syncable fields tick it. No tick is rebound.
fn mint_offline(
    clock: &mut VectorClock,
    field_clocks: &mut Option<BTreeMap<String, VectorClock>>,
    changed: Option<Vec<String>>,
    owner: &Owner,
    op: Op,
) -> BTreeMap<String, VectorClock> {
    let mut next = field_clocks
        .take()
        .unwrap_or_else(|| init_all_field_clocks(clock, owner.fields));
    let ticked = match (op, changed) {
        (Op::Create, _) if !owner.offline_create_ticks_fields => Vec::new(),
        (_, Some(changed)) => changed,
        (_, None) => owner.fields.iter().map(|f| (*f).to_owned()).collect(),
    };
    for field in ticked {
        if owner.fields.contains(&field.as_str()) {
            let tick = clock::increment(
                &next.remove(&field).unwrap_or_default(),
                OFFLINE_CLOCK_DEVICE_ID,
            );
            next.insert(field, tick);
        }
    }
    *clock = clock::increment(clock, OFFLINE_CLOCK_DEVICE_ID);
    *field_clocks = Some(next.clone());
    next
}

/// The `sync_intents` row of `TABLE_MAP`: its counts, from a plan that queues nothing, and a
/// warning per dropped row (`readIntent`, `sync-intents.ts:265`; `dropStaleDelete`, `:300`). The
/// pushes are queued with the other runtime-start replays ([`super::runtime_start`]).
pub fn sync_intents(
    ctx: &mut crate::electron_import::vault_db::TableCtx<'_>,
) -> Result<TableStats, ImportError> {
    let mut scratch = RuntimeStart::default();
    let planned = plan(
        &mut scratch,
        ctx.source,
        ctx.writer,
        ctx.electron_device_id,
        ctx.now_ms,
    )?;
    for (reason, item_type, item_id) in &planned.drops {
        tracing::warn!(
            reason,
            item_type,
            item_id,
            "electron import dropped a sync intent"
        );
    }
    Ok(planned.stats)
}

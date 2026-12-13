//! What Electron would queue at its next sync runtime start (`recoverDirtyItems`,
//! `apps/desktop/src/main/sync/dirty-recovery.ts`):
//!
//! - the changes committed with no push yet (`sync_intents`, [`intents`]);
//! - the deletes it still owes the server (`sync_pending_deletes`, `flushPendingLocalDeletes` in
//!   `sync/local-mutations.ts`), and the re-create of a note whose delete that replay retires;
//! - the clocked rows edited since their last push (the dirty sweeps), `_offline`-clocked ones
//!   of a vault that never signed in included: Electron's sweep pushes those at sign-in.
//!
//! Each becomes the core outbox row Electron would queue, so no change it owes the server is lost
//! and no delete comes back. The rows that never had a clock are staged with none and no outbox
//! row: Electron seeds them in its full sync, after the pull, and so does the core's sync pass
//! ([`memry_core::domain::unclocked_seed`], [`memry_core::domain::tag_mint`], and
//! `memry_core::domain::projects::seed_unclocked`). Tasks and task activity are the exception: the
//! core seeds neither, so their unclocked rows get here the clock Electron's sweep or seed gives
//! them. The Inbox, calendar, bookmark, reminder, filter and canvas rows are the other exception
//! ([`never_synced`]): with a device their clocked rows are swept here and the unclocked ones
//! left to the core's seed; without one each is queued under `_offline`. A later stage adds its
//! dirty sweeps to [`sweep::KINDS`].

use std::collections::BTreeMap;

use memry_core::storage::import::{
    ImportDeleted, ImportQueued, ImportTombstoneClock, ImportWriter,
};
use memry_core::sync::clock::{self, VectorClock};
use memry_core::sync::hardening::purged::RECREATABLE_AFTER_PURGE_ITEM_TYPES;
use memry_core::sync::outbox::RecordOp;
use rusqlite::Connection;
use serde_json::{Value, json};

use super::calendar::{device_mirrors, eventkit};
use super::queue::{MAX_DELETE_PAYLOAD_BYTES, NOTE_TYPES, delete_body, seconds_ms, vector_clock};
use super::records::{malformed, parse_clock, text};
use super::{SourceDb, TableStats, js_json};
use crate::electron_import::vault_db::source::source_error;
use crate::electron_import::vault_db::{ImportError, TableCtx, read_source_id};

mod intents;
pub(super) mod never_synced;
mod sweep;

pub use intents::sync_intents;

use sweep::{KINDS, Mint, plan_dirty, push_minted};

const PENDING: &str = "sync_pending_deletes";

/// How Electron's `flushPendingLocalDeletes` replays a pending delete of a type.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeleteRule {
    /// Notes and journals: the body captured at delete time, as is (`enqueueRecoveredDelete`).
    Captured,
    /// The row snapshot with its clock ticked once under the device: the registry's
    /// `enqueueDelete` through `RecordSyncController.enqueueDelete` and `withIncrementedClock`.
    /// A snapshot or row that [`stays_on_device`] is not pushed.
    Snapshot,
    /// `canvas-sync.ts:71-84`: the tombstone is rebuilt from the `canvases` row, its clock ticked
    /// once; with no row Electron pushes nothing ([`canvas_delete`]).
    CanvasRow,
    /// Electron's replay pushes nothing: `task_activity`, `vault_lock` and `settings` deletes are
    /// no-ops (`local-mutations.ts:444-446,491-493,764-768`), and the agent types have no local
    /// adapter
    /// (`callLocalMutation`, `:883-905`).
    NotPushed,
}

/// The rule of every `LocalSyncType`; `None` for a type Electron does not have.
pub fn delete_rule(item_type: &str) -> Option<DeleteRule> {
    Some(match item_type {
        "note" | "journal" => DeleteRule::Captured,
        "folder_config"
        | "property_definition"
        | "tag_definition"
        | "tag_category"
        | "template"
        | "custom_icon"
        | "task"
        | "project"
        | "sticky_draft"
        | "canvas_folder"
        | "home_page"
        | "inbox"
        | "bookmark"
        | "calendar_event"
        | "calendar_source"
        | "calendar_binding"
        | "calendar_external_event"
        | "filter"
        | "reminder" => DeleteRule::Snapshot,
        "canvas" => DeleteRule::CanvasRow,
        "settings" | "vault_lock" | "task_activity" | "agent_conversation" | "agent_message" => {
            DeleteRule::NotPushed
        }
        _ => return None,
    })
}

/// The pending deletes as Electron replays them.
pub struct DeletePlan {
    pub queued: Vec<ImportQueued>,
    /// The ticked delete clocks Electron records again at the replay (`recordLocalDeleteClock`).
    pub tombstone_clocks: Vec<ImportTombstoneClock>,
    /// #2423: the id of a re-creatable type is live again, and the row is what the user has.
    pub stale: u64,
    /// Deletes of items that never leave the device ([`stays_on_device`]).
    pub local_only: u64,
    /// Deletes Electron's replay pushes nothing for ([`DeleteRule::NotPushed`], a canvas with no
    /// row).
    pub not_pushed: u64,
}

pub fn plan_deletes(
    source: &Connection,
    writer: &ImportWriter,
    device_id: Option<&str>,
    now_ms: i64,
) -> Result<DeletePlan, ImportError> {
    let mut plan = DeletePlan {
        queued: Vec::new(),
        tombstone_clocks: Vec::new(),
        stale: 0,
        local_only: 0,
        not_pushed: 0,
    };
    let mut stmt = source
        .prepare(
            "SELECT rowid, type, item_id, payload, created_at FROM sync_pending_deletes \
             ORDER BY rowid",
        )
        .map_err(|e| source_error(SourceDb::Data, e))?;
    let stale_intents = intents::stale_deletes(source)?;
    let mut rows = stmt
        .query([])
        .map_err(|e| source_error(SourceDb::Data, e))?;
    while let Some(row) = rows.next().map_err(|e| source_error(SourceDb::Data, e))? {
        let rowid: i64 = row
            .get("rowid")
            .map_err(|e| source_error(SourceDb::Data, e))?;
        let item_type = read_source_id(row, SourceDb::Data, PENDING, "type")?;
        let item_id = read_source_id(row, SourceDb::Data, PENDING, "item_id")?;
        let payload =
            text(row, "payload")?.ok_or_else(|| malformed(PENDING, rowid, "payload is null"))?;
        let deleted_at = seconds_ms(row, "created_at", PENDING, rowid)?;
        if payload.len() > MAX_DELETE_PAYLOAD_BYTES {
            return Err(malformed(PENDING, rowid, "a delete payload is over 8 MiB"));
        }
        // Electron has no adapter for it and drops it (`callLocalMutation`); the import refuses
        // a row it cannot place.
        let rule = delete_rule(&item_type)
            .ok_or_else(|| malformed(PENDING, rowid, "type is not a sync item type"))?;
        let family: Vec<&str> = if NOTE_TYPES.contains(&item_type.as_str()) {
            NOTE_TYPES.to_vec()
        } else {
            vec![item_type.as_str()]
        };
        // `dropStaleDelete` (`sync-intents.ts:299-313`) retires it before this replay runs.
        let stale_intent = stale_intents.contains(&(item_type.clone(), item_id.clone()));
        if stale_intent
            || RECREATABLE_AFTER_PURGE_ITEM_TYPES.contains(&item_type.as_str())
                && writer.live_record_type(&item_id, &family)?.is_some()
                && !soft_deleted_folder(source, &item_type, &item_id)?
        {
            plan.stale += 1;
            continue;
        }
        let body = match rule {
            DeleteRule::Captured => payload,
            DeleteRule::NotPushed => {
                plan.not_pushed += 1;
                continue;
            }
            DeleteRule::CanvasRow => match canvas_delete(source, &item_id, device_id)? {
                Some(body) => body,
                None => {
                    plan.not_pushed += 1;
                    continue;
                }
            },
            DeleteRule::Snapshot => {
                if stays_on_device(source, &item_type, &item_id, &payload)? {
                    plan.local_only += 1;
                    continue;
                }
                let device_id = device_id.ok_or(ImportError::DeleteWithoutDevice)?;
                let (body, ticked) = with_incremented_clock(&payload, device_id, PENDING, rowid)?;
                if let Some(ticked) = ticked
                    && RECREATABLE_AFTER_PURGE_ITEM_TYPES.contains(&item_type.as_str())
                {
                    plan.tombstone_clocks.push(ImportTombstoneClock {
                        item_type: item_type.clone(),
                        item_id: item_id.clone(),
                        clock: ticked,
                        updated_at: now_ms,
                    });
                }
                body
            }
        };
        let (payload, clock) = delete_body(&item_id, &body, PENDING, rowid, device_id)?;
        plan.queued.push(ImportQueued {
            item_type,
            item_id,
            op: RecordOp::Delete,
            tombstone: Some(ImportDeleted {
                payload,
                clock,
                deleted_at,
            }),
            minted: None,
            enqueued_at: now_ms,
            provider_push: true,
        });
    }
    Ok(plan)
}

/// The guards of the services whose items can stay on this device, for a delete whose row may
/// be gone: `RecordSyncController.enqueueDelete` skips a row `shouldSkip` holds local
/// (`record-sync.ts:76-77`), and each `buildDeletePayload` reads the snapshot the same way.
/// - `inbox`: `localOnly` truthy in the snapshot (`inbox-sync.ts:26-38,91`). A local-only row
///   still present refuses the whole import (`inbox.rs`), so only the snapshot is read.
/// - `calendar_source`: an EventKit source (`calendar-source-sync.ts:16-21,96-101`).
/// - `calendar_external_event`: an event of an ICS or EventKit source
///   (`calendar-external-event-sync.ts:58-66,114-119`); a gone source is let through.
fn stays_on_device(
    source: &Connection,
    item_type: &str,
    item_id: &str,
    payload: &str,
) -> Result<bool, ImportError> {
    let snapshot = match serde_json::from_str::<Value>(payload) {
        Ok(Value::Object(snapshot)) => snapshot,
        _ => serde_json::Map::new(),
    };
    let field = |key: &str| snapshot.get(key).cloned().unwrap_or(Value::Null);
    let text_of = |key: &str| match field(key) {
        Value::String(s) => Some(s),
        _ => None,
    };
    // `?1` the id, `?2` what the snapshot names.
    let (sql, named) = match item_type {
        // `Boolean(localOnly)`: JavaScript truthiness of the JSON value.
        "inbox" => {
            let truthy = match field("localOnly") {
                Value::Null | Value::Bool(false) => false,
                Value::Number(n) => n.as_f64().is_some_and(|n| n != 0.0),
                Value::String(s) => !s.is_empty(),
                _ => true,
            };
            return Ok(truthy);
        }
        "calendar_source" => (
            concat!(
                "SELECT coalesce(?2 = ",
                eventkit!(),
                ", 0) OR EXISTS(SELECT 1 FROM calendar_sources WHERE id = ?1 AND provider = ",
                eventkit!(),
                ")"
            ),
            text_of("provider"),
        ),
        "calendar_external_event" => (
            concat!(
                "SELECT EXISTS(SELECT 1 FROM calendar_sources WHERE provider IN ",
                device_mirrors!(),
                " AND (id = ?2 OR id = (SELECT source_id FROM calendar_external_events \
                 WHERE id = ?1)))"
            ),
            text_of("sourceId"),
        ),
        _ => return Ok(false),
    };
    source
        .query_row(sql, rusqlite::params![item_id, named], |row| {
            row.get::<_, bool>(0)
        })
        .map_err(|e| source_error(SourceDb::Data, e))
}

/// `LIVE_LOCAL_ROW.canvas_folder` (`pending-deletes.ts:243-249`): a folder delete keeps its row
/// with `deleted_at` set, which the import stages as a live record (`records::canvas_folders`),
/// so that row says nothing about a re-create.
fn soft_deleted_folder(
    source: &Connection,
    item_type: &str,
    item_id: &str,
) -> Result<bool, ImportError> {
    if item_type != "canvas_folder" {
        return Ok(false);
    }
    source
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM canvas_folders WHERE id = ?1 AND deleted_at IS NOT NULL)",
            [item_id],
            |row| row.get(0),
        )
        .map_err(|e| source_error(SourceDb::Data, e))
}

/// `CanvasSyncService.buildDeletePayload` (`canvas-sync.ts:71-84`) over the `canvases` row:
/// `{id, vaultId, clock, deletedAt}` with the row's clock ticked once. `None` without a row,
/// device or not.
fn canvas_delete(
    source: &Connection,
    item_id: &str,
    device_id: Option<&str>,
) -> Result<Option<String>, ImportError> {
    const TABLE: &str = "canvases";
    let mut stmt = source
        .prepare("SELECT rowid, vault_id, clock, deleted_at FROM canvases WHERE id = ?1")
        .map_err(|e| source_error(SourceDb::Data, e))?;
    let mut rows = stmt
        .query([item_id])
        .map_err(|e| source_error(SourceDb::Data, e))?;
    let Some(row) = rows.next().map_err(|e| source_error(SourceDb::Data, e))? else {
        return Ok(None);
    };
    let device_id = device_id.ok_or(ImportError::DeleteWithoutDevice)?;
    let rowid: i64 = row
        .get("rowid")
        .map_err(|e| source_error(SourceDb::Data, e))?;
    let clock = parse_clock(text(row, "clock")?.as_deref(), TABLE, rowid)?
        .map(|clock| vector_clock(clock, TABLE, rowid))
        .transpose()?
        .unwrap_or_default();
    let deleted_at: Option<i64> = row
        .get("deleted_at")
        .map_err(|e| source_error(SourceDb::Data, e))?;
    let mut body = serde_json::Map::new();
    body.insert("id".into(), json!(item_id));
    body.insert("vaultId".into(), json!(text(row, "vault_id")?));
    body.insert("clock".into(), json!(clock::increment(&clock, device_id)));
    body.insert("deletedAt".into(), json!(deleted_at));
    Ok(Some(js_json::stringify(&Value::Object(body))))
}

/// Electron's `withIncrementedClock` (`packages/sync-core/src/record-sync.ts`): a body that is a
/// JSON object gets its clock ticked once under `device_id`, in place; any other body is left as
/// is (the push then rebuilds it, [`delete_body`]). Returns the ticked clock when there is one.
fn with_incremented_clock(
    payload: &str,
    device_id: &str,
    table: &'static str,
    rowid: i64,
) -> Result<(String, Option<VectorClock>), ImportError> {
    let Ok(Value::Object(mut body)) = serde_json::from_str::<Value>(payload) else {
        return Ok((payload.to_owned(), None));
    };
    let current = match body.get("clock") {
        None | Some(Value::Null) => VectorClock::new(),
        Some(clock) => vector_clock(clock.clone(), table, rowid)?,
    };
    let ticked = clock::increment(&current, device_id);
    body.insert("clock".to_owned(), json!(ticked));
    Ok((js_json::stringify(&Value::Object(body)), Some(ticked)))
}

pub fn sync_pending_deletes(ctx: &mut TableCtx<'_>) -> Result<TableStats, ImportError> {
    let plan = plan_deletes(ctx.source, ctx.writer, ctx.electron_device_id, ctx.now_ms)?;
    ctx.writer.put_tombstone_clocks(&plan.tombstone_clocks)?;
    let mut stats = TableStats::default();
    for was_queued in ctx.writer.put_outbox(&plan.queued)? {
        if was_queued {
            stats.written += 1;
        } else {
            stats.dropped.push(("localOnlyPendingDeletes", 1));
        }
    }
    if plan.local_only > 0 {
        stats
            .dropped
            .push(("localOnlyPendingDeletes", plan.local_only));
    }
    if plan.stale > 0 {
        stats.dropped.push(("stalePendingDeletes", plan.stale));
    }
    if plan.not_pushed > 0 {
        stats
            .dropped
            .push(("unpushedPendingDeletes", plan.not_pushed));
    }
    Ok(stats)
}

/// The intents, the dirty sweeps, then the re-creates of the retired note
/// deletes, in Electron's order.
#[derive(Default)]
pub struct RuntimeStart {
    pub queued: Vec<ImportQueued>,
    /// The clock text each minted record carries, by `(type, id)`, for stage check 5.
    pub minted: BTreeMap<(String, String), String>,
    pub dirty: u64,
    pub recreated: u64,
    /// Rows of a vault that never signed in, queued for its first push ([`never_synced`]).
    pub never_synced: u64,
}

/// What Electron's runtime start (`recoverDirtyItems`) queues: the intents
/// first ([`intents`]), then the dirty sweeps, which skip every item that had one. Without a device Electron's
/// runtime starts at sign-in (`device-registration.ts` restarts it), and its sweep then pushes
/// the rows edited without a session, `_offline`-clocked; the core has no such sweep, so the
/// dirty rows are queued here either way. A note re-created after its delete needs a device to
/// mint its clock under ([`plan_recreates`]).
pub fn plan_runtime_start(
    source: &Connection,
    writer: &ImportWriter,
    device_id: Option<&str>,
    now_ms: i64,
) -> Result<RuntimeStart, ImportError> {
    if device_id.is_none() && !retired_note_deletes(source, writer)?.is_empty() {
        return Err(ImportError::ClockWithoutDevice);
    }
    let mut plan = RuntimeStart::default();
    let intent_owned = intents::plan(&mut plan, source, writer, device_id, now_ms)?.owned;
    for dirty in KINDS {
        plan_dirty(
            &mut plan,
            dirty,
            &intent_owned,
            source,
            writer,
            device_id,
            now_ms,
        )?;
    }
    match device_id {
        Some(device_id) => {
            never_synced::plan_signed_in(&mut plan, source, writer, device_id, now_ms)?;
            plan_recreates(&mut plan, source, writer, device_id, now_ms)?;
        }
        None => never_synced::plan(&mut plan, source, writer, now_ms)?,
    }
    Ok(plan)
}

/// Queues the plan; returns the counts the report names.
pub fn runtime_start(ctx: &mut TableCtx<'_>) -> Result<RuntimeStart, ImportError> {
    let plan = plan_runtime_start(ctx.source, ctx.writer, ctx.electron_device_id, ctx.now_ms)?;
    ctx.writer.put_outbox(&plan.queued)?;
    Ok(plan)
}

/// `pushClocklessContentRecreate`: a note or journal day re-created with no clock after this
/// device deleted it is pushed past its delete when the replay retires the delete. The seed holds
/// such a row back (`seedSkipsDeletedNote`, [`memry_core::domain::unclocked_seed`]), so this
/// create is its only push. A local-only note stays local.
fn plan_recreates(
    plan: &mut RuntimeStart,
    source: &Connection,
    writer: &ImportWriter,
    device_id: &str,
    now_ms: i64,
) -> Result<(), ImportError> {
    for (item_type, id) in retired_note_deletes(source, writer)? {
        if item_type == "note" && writer.is_local_only_note(&id)? {
            continue;
        }
        let base = writer.tombstone_clock(&item_type, &id)?.unwrap_or_default();
        plan.recreated += 1;
        let mint = Mint {
            base,
            tick: true,
            fields: &[],
            field_clocks: None,
            op: RecordOp::Create,
            provider_push: true,
        };
        push_minted(plan, &item_type, id, mint, device_id, writer, now_ms)?;
    }
    Ok(())
}

/// `(type, id)` of each unclocked note or journal day whose pending delete the replay retires
/// because the id is live again, in the pending deletes' order.
fn retired_note_deletes(
    source: &Connection,
    writer: &ImportWriter,
) -> Result<Vec<(String, String)>, ImportError> {
    let mut retired = Vec::new();
    for_each_row(
        source,
        "SELECT p.rowid, p.item_id FROM sync_pending_deletes p \
         JOIN note_metadata n ON n.id = p.item_id \
         WHERE p.type IN ('note', 'journal') AND n.clock IS NULL ORDER BY p.rowid",
        |row, _| {
            let id = read_source_id(row, SourceDb::Data, PENDING, "item_id")?;
            if let Some(item_type) = writer.live_record_type(&id, &NOTE_TYPES)?
                && !retired.iter().any(|(_, known)| *known == id)
            {
                retired.push((item_type, id));
            }
            Ok(())
        },
    )?;
    Ok(retired)
}

fn queued(
    item_type: &str,
    item_id: String,
    op: RecordOp,
    minted: Option<String>,
    now_ms: i64,
) -> ImportQueued {
    ImportQueued {
        item_type: item_type.to_owned(),
        item_id,
        op,
        tombstone: None,
        minted,
        enqueued_at: now_ms,
        provider_push: true,
    }
}

fn for_each_row(
    source: &Connection,
    sql: &str,
    mut each: impl FnMut(&rusqlite::Row<'_>, i64) -> Result<(), ImportError>,
) -> Result<(), ImportError> {
    let mut stmt = source
        .prepare(sql)
        .map_err(|e| source_error(SourceDb::Data, e))?;
    let mut rows = stmt
        .query([])
        .map_err(|e| source_error(SourceDb::Data, e))?;
    while let Some(row) = rows.next().map_err(|e| source_error(SourceDb::Data, e))? {
        let rowid: i64 = row
            .get("rowid")
            .map_err(|e| source_error(SourceDb::Data, e))?;
        each(row, rowid)?;
    }
    Ok(())
}

//! The dirty sweeps of `dirty-recovery.ts` ([`KINDS`]) and the clocks a queued push carries
//! when the replay mints or rebinds them ([`push_minted`]).

use std::collections::{BTreeMap, HashSet};

use memry_core::storage::import::ImportWriter;
use memry_core::storage::repositories::instants;
use memry_core::storage::repositories::projectors::tasks::TASK_ACTIVITY_RETENTION_DAYS;
use memry_core::sync::clock::{self, OFFLINE_CLOCK_DEVICE_ID, VectorClock};
use memry_core::sync::field_merge::{
    PROJECT_SYNCABLE_FIELDS, TASK_SYNCABLE_FIELDS, init_all_field_clocks,
};
use memry_core::sync::outbox::RecordOp;
use rusqlite::Connection;
use serde_json::{Map, Value, json};

use super::super::queue::vector_clock;
use super::super::records::{malformed, parse_clock, text};
use super::super::{SourceDb, js_json};
use super::{RuntimeStart, for_each_row, queued};
use crate::electron_import::vault_db::source::source_error;
use crate::electron_import::vault_db::{ImportError, read_source_id};

/// A dirty sweep of `dirty-recovery.ts`: clocked rows never pushed or `modified` since.
pub(super) struct Dirty {
    item_type: &'static str,
    table: &'static str,
    id: &'static str,
    rows: &'static str,
    modified: &'static str,
    /// `enqueueCreateOrRecoveredUpdate`: a never-synced row goes out as a create, which ticks its
    /// clock. A stamped outside journal edit ticks as an update instead.
    create_never_synced: bool,
    /// Rows with no clock are swept too, and minted their first clock: `recoverDirtyTasks` has no
    /// clock filter, and the core has no seed for these types to leave them to.
    unclocked: bool,
    /// The syncable fields of a field-merged type: a create ticks every field clock, and the sweep
    /// moves `_offline` field ticks to the device (`recoverPendingChange`).
    fields: &'static [&'static str],
    /// `taskActivityRetentionCutoff`: rows created before it are never pushed.
    retention: bool,
}

pub(super) const KINDS: &[Dirty] = &[
    Dirty {
        item_type: "note",
        table: "note_metadata",
        id: "id",
        rows: "journal_date IS NULL AND local_only IS NOT 1",
        modified: "modified_at",
        create_never_synced: false,
        unclocked: false,
        fields: &[],
        retention: false,
    },
    Dirty {
        item_type: "task",
        table: "tasks",
        id: "id",
        rows: "1",
        modified: "modified_at",
        create_never_synced: true,
        unclocked: true,
        fields: &TASK_SYNCABLE_FIELDS,
        retention: false,
    },
    Dirty {
        item_type: "project",
        table: "projects",
        id: "id",
        rows: "1",
        modified: "modified_at",
        create_never_synced: true,
        unclocked: false,
        fields: &PROJECT_SYNCABLE_FIELDS,
        retention: false,
    },
    Dirty {
        item_type: "journal",
        table: "note_metadata",
        id: "id",
        rows: "journal_date IS NOT NULL AND local_only IS NOT 1",
        modified: "modified_at",
        create_never_synced: false,
        unclocked: false,
        fields: &[],
        retention: false,
    },
    Dirty {
        item_type: "template",
        table: "templates",
        id: "id",
        rows: "1",
        modified: "modified_at",
        create_never_synced: true,
        unclocked: false,
        fields: &[],
        retention: false,
    },
    Dirty {
        item_type: "task_activity",
        table: "task_activity",
        id: "id",
        rows: "1",
        // `isDirty(syncedAt)`: rows are immutable, so only a never-synced row is dirty.
        modified: "NULL",
        create_never_synced: true,
        // Electron's `seedUnclocked` mints them after the pull; ids are unique and apply is
        // insert-if-absent, so minting before it orders nothing.
        unclocked: true,
        fields: &[],
        retention: true,
    },
    Dirty {
        item_type: "custom_icon",
        table: "custom_icons",
        id: "id",
        rows: "1",
        modified: "updated_at",
        create_never_synced: true,
        unclocked: false,
        fields: &[],
        retention: false,
    },
    // `recoverDirtyVaultLocks`, `dirty-recovery.ts:427-437`.
    Dirty {
        item_type: "vault_lock",
        table: "vault_locks",
        id: "id",
        rows: "1",
        modified: "updated_at",
        create_never_synced: true,
        unclocked: false,
        fields: &[],
        retention: false,
    },
    // `recoverDirtyStickyDrafts`, `:439-450`.
    Dirty {
        item_type: "sticky_draft",
        table: "sticky_drafts",
        id: "id",
        rows: "1",
        modified: "modified_at",
        create_never_synced: true,
        unclocked: false,
        fields: &[],
        retention: false,
    },
    // `recoverDirtyCanvasFolders`, `:471-490`: a soft-deleted folder re-pushed would resurrect
    // it; its delete is replayed from `sync_pending_deletes`.
    Dirty {
        item_type: "canvas_folder",
        table: "canvas_folders",
        id: "id",
        rows: "deleted_at IS NULL",
        modified: "updated_at",
        create_never_synced: true,
        unclocked: false,
        fields: &[],
        retention: false,
    },
    // `recoverDirtyFilters`, `:365-375`: no modification time, so only a never-synced row.
    Dirty {
        item_type: "filter",
        table: "saved_filters",
        id: "id",
        rows: "1",
        modified: "NULL",
        create_never_synced: true,
        unclocked: false,
        fields: &[],
        retention: false,
    },
    // `recoverDirtyReminders`, `:459-469`: a fire moves `modified_at` without a push, so a fired
    // reminder is re-pushed once at its stored clock, as Electron does.
    Dirty {
        item_type: "reminder",
        table: "reminders",
        id: "id",
        rows: "1",
        modified: "modified_at",
        create_never_synced: true,
        unclocked: false,
        fields: &[],
        retention: false,
    },
    // `recoverDirtyHomePages`, `:401-411`.
    Dirty {
        item_type: "home_page",
        table: "home_pages",
        id: "id",
        rows: "1",
        modified: "updated_at",
        create_never_synced: true,
        unclocked: false,
        fields: &[],
        retention: false,
    },
];

pub(super) fn plan_dirty(
    plan: &mut RuntimeStart,
    dirty: &Dirty,
    intent_owned: &HashSet<(String, String)>,
    source: &Connection,
    writer: &ImportWriter,
    device_id: Option<&str>,
    now_ms: i64,
) -> Result<(), ImportError> {
    // `taskActivityRetentionCutoff`, an ISO instant this code formats, never source text.
    let retained = match dirty.retention {
        true => instants::to_iso8601(now_ms - TASK_ACTIVITY_RETENTION_DAYS * 86_400_000)
            .map(|cutoff| format!("created_at >= '{cutoff}'"))
            .ok_or(ImportError::CheckFailed {
                check: 4,
                detail: "the task activity retention cutoff is no instant".into(),
            })?,
        false => "1".to_owned(),
    };
    // `recoverDirtyJournals`: the WHERE clause already requires a stamped row to have
    // changed since sync. Without a source era, no edit is known to postdate ack stamping.
    let reclock = if dirty.item_type == "journal" {
        "synced_at IS NOT NULL AND EXISTS (SELECT 1 FROM sync_state \
         WHERE key = 'journalClockEra' AND note_metadata.modified_at >= value)"
    } else {
        "0"
    };
    let sql = format!(
        "SELECT rowid, {id} AS id, clock, {field_clocks} AS field_clocks, \
         synced_at IS NULL AS never, {reclock} AS reclock FROM {table} WHERE {clocked} AND {rows} AND {retained} \
         AND (synced_at IS NULL OR {modified} > synced_at) ORDER BY rowid",
        id = dirty.id,
        table = dirty.table,
        clocked = if dirty.unclocked {
            "1"
        } else {
            "clock IS NOT NULL"
        },
        field_clocks = if dirty.fields.is_empty() {
            "NULL"
        } else {
            "field_clocks"
        },
        rows = dirty.rows,
        modified = dirty.modified,
    );
    for_each_row(source, &sql, |row, rowid| {
        let id = read_source_id(row, SourceDb::Data, dirty.table, "id")?;
        // `intentOwned`: its intent's replay queued it with the clock that intent owed.
        if intent_owned.contains(&(dirty.item_type.to_owned(), id.clone())) {
            return Ok(());
        }
        // A pending delete made it a tombstone, and Electron's later delete wins the fold.
        if writer.live_record_type(&id, &[dirty.item_type])?.is_none() {
            return Ok(());
        }
        let never: bool = row
            .get("never")
            .map_err(|e| source_error(SourceDb::Data, e))?;
        plan.dirty += 1;
        let create = dirty.create_never_synced && never;
        let stored = parse_clock(text(row, "clock")?.as_deref(), dirty.table, rowid)?
            .map(|clock| vector_clock(clock, dirty.table, rowid))
            .transpose()?;
        let op = if create {
            RecordOp::Create
        } else {
            RecordOp::Upsert
        };
        // Read from the source, never the staged payload: the checks plan the replay again over
        // the records this plan already minted.
        let field_clocks = parse_clock(text(row, "field_clocks")?.as_deref(), dirty.table, rowid)?
            .map(|clocks| {
                serde_json::from_value::<BTreeMap<String, VectorClock>>(clocks)
                    .map_err(|_| malformed(dirty.table, rowid, "field_clocks are no clocks"))
            })
            .transpose()?;
        // `payloadCarriesOfflineClock` (`offline-clock.ts:127-138`): the key, at any tick.
        let names_offline = |clock: &VectorClock| clock.contains_key(OFFLINE_CLOCK_DEVICE_ID);
        let offline_fields = !dirty.fields.is_empty()
            && field_clocks
                .iter()
                .flat_map(BTreeMap::values)
                .any(names_offline);
        let reclock: bool = row
            .get("reclock")
            .map_err(|e| source_error(SourceDb::Data, e))?;
        // JSON null passes SQL's IS NOT NULL. An offline edit needs a clock to advance.
        if device_id.is_none() && stored.is_none() {
            return Err(ImportError::ClockWithoutDevice);
        }
        let Some(device_id) = device_id.or(reclock.then_some(OFFLINE_CLOCK_DEVICE_ID)) else {
            // Queued at the stored clocks, `_offline` ticks and all, as Electron wrote them: the
            // core push moves them onto the device it signs under (`sync/push/offline.rs`), as
            // Electron's registration does (`offline-queue-rebind.ts:82-89`). A never-synced
            // create skips Electron's extra tick, which orders nothing, as the server holds no
            // version of an id never synced.
            plan.queued
                .push(queued(dirty.item_type, id, op, None, now_ms));
            return Ok(());
        };
        let rebind = !dirty.fields.is_empty()
            && (stored.as_ref().is_some_and(names_offline) || offline_fields);
        let tick = create || stored.is_none() || reclock;
        let stored = stored.unwrap_or_default();
        let mint = Mint {
            base: if device_id == OFFLINE_CLOCK_DEVICE_ID {
                stored
            } else {
                clock::rebind_clock_device(&stored, device_id)
            },
            tick,
            fields: dirty.fields,
            field_clocks,
            op,
            provider_push: true,
        };
        if mint.tick || rebind {
            push_minted(plan, dirty.item_type, id, mint, device_id, writer, now_ms)
        } else {
            // `enqueueRecoveredUpdate` at the stored clock.
            plan.queued
                .push(queued(dirty.item_type, id, op, None, now_ms));
            Ok(())
        }
    })
}

/// The clocks a queued push carries in place of the staged ones.
pub(super) struct Mint {
    /// The stored record clock, `_offline` ticks rebound to the device.
    pub(super) base: VectorClock,
    /// `applyLocalChange`: the record clock and every field clock of `fields` tick once.
    pub(super) tick: bool,
    /// [`Dirty::fields`].
    pub(super) fields: &'static [&'static str],
    /// The source row's field clocks, as stored.
    pub(super) field_clocks: Option<BTreeMap<String, VectorClock>>,
    pub(super) op: RecordOp,
    /// [`memry_core::storage::import::ImportQueued::provider_push`].
    pub(super) provider_push: bool,
}

fn check_4(item_type: &str, what: impl std::fmt::Display) -> ImportError {
    ImportError::CheckFailed {
        check: 4,
        detail: format!("{item_type}: {what}"),
    }
}

/// The row's field clocks (each rebound), or every field seeded from `base` where the row has
/// none (`initAllFieldClocks`), each field of `fields` ticked when `tick`. A `{_offline: 0}`
/// entry, which a rebind leaves (`offline-clock.ts:51-59`), is removed as the core push removes
/// it from the record clock (`seal.rs` `wire_clock`). Ticks minted under `_offline`
/// ([`super::never_synced`], [`super::intents`]) stay for the core push to rebind: rebinding
/// `_offline` onto itself would double them.
fn field_clocks(mint: &Mint, device_id: &str) -> BTreeMap<String, VectorClock> {
    let mut clocks: BTreeMap<String, VectorClock> = match &mint.field_clocks {
        None => init_all_field_clocks(&mint.base, mint.fields),
        Some(stored) if device_id == OFFLINE_CLOCK_DEVICE_ID => stored.clone(),
        Some(stored) => stored
            .iter()
            .map(|(field, clock)| (field.clone(), clock::rebind_clock_device(clock, device_id)))
            .collect(),
    };
    // `applyLocalChange`: a create, and an update without `changedFields`, tick every field.
    if mint.tick {
        for field in mint.fields {
            let ticked = clock::increment(&clocks.remove(*field).unwrap_or_default(), device_id);
            clocks.insert((*field).to_owned(), ticked);
        }
    }
    for clock in clocks.values_mut() {
        if clock.get(OFFLINE_CLOCK_DEVICE_ID) == Some(&0) {
            clock.remove(OFFLINE_CLOCK_DEVICE_ID);
        }
    }
    clocks
}

/// A push carrying the minted clocks: the payload Electron's push rebuilds from the row once it
/// holds them (`resolvePushPayload`). The staged payload is that builder's output, so the clock
/// takes the builder's slot: a `clock` key is replaced in place (`clock: null` of templates and
/// icons), else the clock goes before `createdAt`, where every builder that leaves out an unset
/// clock (`clock ?? undefined`) writes it. A field-merged type's `fieldClocks` key is replaced in
/// place.
pub(super) fn push_minted(
    plan: &mut RuntimeStart,
    item_type: &str,
    id: String,
    mint: Mint,
    device_id: &str,
    writer: &ImportWriter,
    now_ms: i64,
) -> Result<(), ImportError> {
    let stored = writer.record_payload(item_type, &id)?.unwrap_or_default();
    let mut payload: Map<String, Value> = match serde_json::from_str(&stored) {
        Ok(Value::Object(payload)) => payload,
        _ => return Err(check_4(item_type, "a staged record is no JSON object")),
    };
    if !mint.fields.is_empty() {
        payload.insert(
            "fieldClocks".to_owned(),
            json!(field_clocks(&mint, device_id)),
        );
    }
    let minted = match mint.tick {
        true => clock::increment(&mint.base, device_id),
        false => mint.base,
    };
    let text = serde_json::to_string(&minted)
        .map_err(|e| check_4(item_type, format!("a minted clock will not serialise: {e}")))?;
    let had_clock = payload.contains_key("clock");
    let mut placed = Map::with_capacity(payload.len() + 1);
    for (key, value) in payload {
        if !had_clock && key == "createdAt" {
            placed.insert("clock".to_owned(), json!(minted));
        }
        placed.insert(key, value);
    }
    // A payload with neither key (none of these types builds one) takes it last.
    placed
        .entry("clock")
        .and_modify(|clock| *clock = json!(minted))
        .or_insert_with(|| json!(minted));
    plan.minted.insert((item_type.to_owned(), id.clone()), text);
    let mut item = queued(
        item_type,
        id,
        mint.op,
        Some(js_json::stringify(&Value::Object(placed))),
        now_ms,
    );
    item.provider_push = mint.provider_push;
    plan.queued.push(item);
    Ok(())
}

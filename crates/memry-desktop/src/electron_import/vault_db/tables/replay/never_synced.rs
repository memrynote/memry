//! The rows of the Inbox, the calendar, bookmarks, reminders, saved filters and canvases that
//! Electron pushes at its next signed-in start: its dirty sweeps (`recoverDirtyInbox`,
//! `dirty-recovery.ts:224-248`; `recoverDirtyBookmarks`, `:377-387`) and each handler's
//! `seedUnclocked` (`inbox-handler.ts:176-193`, `calendar-event-handler.ts:247-266`, and
//! `calendar-source-handler.ts`, `calendar-binding-handler.ts`,
//! `calendar-external-event-handler.ts`, `bookmark-handler.ts`, `reminder-handler.ts` and
//! `filter-handler.ts` under `packages/sync-client/src/item-handlers/`, and
//! `canvas-handler.ts:457-480`). The clocked reminders and filters still owed go through the
//! dirty sweep ([`super::sweep::KINDS`]).
//!
//! With a sync device the import cannot replay them: Electron seeds after a pull, which a version
//! another device pushed first wins, so such a vault is refused ([`refuse_if_owed`]). Without one
//! the profile never signed in, or signed out (`session-teardown.ts:120` clears `sync.deviceId`)
//! and may have pushed some of these ids before (#7249, Kaan's decision). Each row is queued here
//! as a local create, or an update for an Inbox capture edited after its last push, its clock
//! ticked under `_offline`. The core push moves those ticks onto the device it signs under before
//! it seals the row (`memry_core::sync::push` `offline::rebind`), so the first sign-in sends
//! `increment(clock, device)`, the clock Electron's seed or sweep would have minted. A clocked
//! Inbox row never pushed goes out as a create where `recoverDirtyInbox` sends an update
//! (`dirty-recovery.ts:224-248`): the server holds no row for the id, so both insert it.
//!
//! None of them queues a calendar provider push: Electron's seed and sweep queue only the
//! memrynote push, and it writes to Google only on a local edit (`runtime-effects.ts:8-16`).

use memry_core::domain::calendar_items::merge::EVENT_SYNCABLE_FIELDS;
use memry_core::storage::import::ImportWriter;
use memry_core::sync::clock::OFFLINE_CLOCK_DEVICE_ID;
use memry_core::sync::outbox::RecordOp;
use rusqlite::Connection;

use super::super::calendar::{device_mirrors, eventkit};
use super::super::canvas::held_from_sync;
use super::super::queue::vector_clock;
use super::super::records::{parse_clock, text};
use super::super::{SourceDb, TableCtx};
use super::sweep::{Mint, push_minted};
use super::{RuntimeStart, for_each_row};
use crate::electron_import::vault_db::source::source_error;
use crate::electron_import::vault_db::{ImportError, read_source_id};

/// One type's rows Electron still owes the server.
pub(in crate::electron_import::vault_db::tables) struct Owed {
    item_type: &'static str,
    table: &'static str,
    /// Electron's predicate, as SQL over `table`.
    rows: &'static str,
    /// Whether a clocked row never reached the server, as SQL over `table`.
    never: &'static str,
    /// The syncable fields whose clocks a create seeds (`initAllFieldClocks`).
    fields: &'static [&'static str],
}

pub(in crate::electron_import::vault_db::tables) const INBOX: Owed = Owed {
    item_type: "inbox",
    table: "inbox_items",
    rows: "local_only IS NOT 1 AND (clock IS NULL OR synced_at IS NULL OR modified_at > synced_at)",
    never: "synced_at IS NULL",
    fields: &[],
};

pub(in crate::electron_import::vault_db::tables) const CALENDAR_SOURCES: Owed = Owed {
    item_type: "calendar_source",
    table: "calendar_sources",
    rows: concat!("clock IS NULL AND provider IS NOT ", eventkit!()),
    never: "synced_at IS NULL",
    fields: &[],
};

pub(in crate::electron_import::vault_db::tables) const CALENDAR_EVENTS: Owed = Owed {
    item_type: "calendar_event",
    table: "calendar_events",
    rows: "clock IS NULL",
    never: "synced_at IS NULL",
    fields: &EVENT_SYNCABLE_FIELDS,
};

pub(in crate::electron_import::vault_db::tables) const CALENDAR_BINDINGS: Owed = Owed {
    item_type: "calendar_binding",
    table: "calendar_bindings",
    rows: "clock IS NULL",
    never: "synced_at IS NULL",
    fields: &[],
};

/// A device-local mirror's events stay on the device, unclocked.
pub(in crate::electron_import::vault_db::tables) const CALENDAR_EXTERNAL_EVENTS: Owed = Owed {
    item_type: "calendar_external_event",
    table: "calendar_external_events",
    rows: concat!(
        "clock IS NULL AND source_id NOT IN \
         (SELECT id FROM calendar_sources WHERE provider IN ",
        device_mirrors!(),
        ")"
    ),
    never: "synced_at IS NULL",
    fields: &[],
};

/// The sweep re-pushes a clocked bookmark never synced, the seed an unclocked one.
pub(in crate::electron_import::vault_db::tables) const BOOKMARKS: Owed = Owed {
    item_type: "bookmark",
    table: "bookmarks",
    rows: "clock IS NULL OR synced_at IS NULL",
    never: "synced_at IS NULL",
    fields: &[],
};

/// `reminder-handler.ts:224-251`: an anchored date-pill reminder still `pending` or `triggered`
/// is derived on each device from the note, and stays unclocked.
pub(in crate::electron_import::vault_db::tables) const REMINDERS: Owed = Owed {
    item_type: "reminder",
    table: "reminders",
    rows: "clock IS NULL AND (target_type IS NOT 'note_date' OR anchor_id IS NULL \
           OR status NOT IN ('pending', 'triggered'))",
    never: "synced_at IS NULL",
    fields: &[],
};

/// `filter-handler.ts:111-125`.
pub(in crate::electron_import::vault_db::tables) const SAVED_FILTERS: Owed = Owed {
    item_type: "filter",
    table: "saved_filters",
    rows: "clock IS NULL",
    never: "synced_at IS NULL",
    fields: &[],
};

/// `canvas-handler.ts:457-480`: a live unclocked canvas. Its document is read at the push, so
/// [`super::super::canvas`] refuses only the canvases Electron could push.
const CANVASES: Owed = Owed {
    item_type: "canvas",
    table: "canvases",
    rows: "clock IS NULL AND deleted_at IS NULL",
    never: "1",
    fields: &[],
};

const OWED: [&Owed; 9] = [
    &INBOX,
    &CALENDAR_SOURCES,
    &CALENDAR_EVENTS,
    &CALENDAR_BINDINGS,
    &CALENDAR_EXTERNAL_EVENTS,
    &BOOKMARKS,
    &REMINDERS,
    &SAVED_FILTERS,
    &CANVASES,
];

/// Refuses a vault with a sync device that holds a row of `owed` Electron still owes the
/// server. Without a device the rows are queued by [`plan`].
pub(in crate::electron_import::vault_db::tables) fn refuse_if_owed(
    ctx: &TableCtx<'_>,
    owed: &Owed,
) -> Result<(), ImportError> {
    if ctx.electron_device_id.is_none() {
        return Ok(());
    }
    let Owed { table, rows, .. } = *owed;
    let any: bool = ctx
        .source
        .query_row(
            &format!("SELECT EXISTS(SELECT 1 FROM {table} WHERE {rows})"),
            [],
            |row| row.get(0),
        )
        .map_err(|e| source_error(SourceDb::Data, e))?;
    if !any {
        return Ok(());
    }
    tracing::warn!(
        table,
        "electron import refused: rows the previous app has not synced yet"
    );
    Err(ImportError::UnsyncedChanges { table })
}

/// Queues every owed row of a vault that never signed in, as described in the module docs.
pub(super) fn plan(
    plan: &mut RuntimeStart,
    source: &Connection,
    writer: &ImportWriter,
    now_ms: i64,
) -> Result<(), ImportError> {
    for owed in OWED {
        let sql = format!(
            "SELECT rowid, id, clock, {never} AS never FROM {table} WHERE {rows} ORDER BY rowid",
            table = owed.table,
            rows = owed.rows,
            never = owed.never,
        );
        for_each_row(source, &sql, |row, rowid| {
            let id = read_source_id(row, SourceDb::Data, owed.table, "id")?;
            if writer.live_record_type(&id, &[owed.item_type])?.is_none()
                || held_from_sync(writer, owed.item_type, &id)?
            {
                return Ok(());
            }
            let never: bool = row
                .get("never")
                .map_err(|e| source_error(SourceDb::Data, e))?;
            let stored = parse_clock(text(row, "clock")?.as_deref(), owed.table, rowid)?
                .map(|clock| vector_clock(clock, owed.table, rowid))
                .transpose()?;
            let op = match never || stored.is_none() {
                true => RecordOp::Create,
                false => RecordOp::Upsert,
            };
            // `nextLocalClock(.., 'create')`: a first clock is past the id's delete clock.
            let base = match stored {
                Some(clock) => clock,
                None => writer
                    .tombstone_clock(owed.item_type, &id)?
                    .unwrap_or_default(),
            };
            let mint = Mint {
                base,
                tick: true,
                fields: owed.fields,
                field_clocks: None,
                op,
                provider_push: false,
            };
            plan.never_synced += 1;
            push_minted(
                plan,
                owed.item_type,
                id,
                mint,
                OFFLINE_CLOCK_DEVICE_ID,
                writer,
                now_ms,
            )
        })?;
    }
    Ok(())
}

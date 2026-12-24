//! Electron's `seedUnclocked` (`runInitialSeed`, `apps/desktop/src/main/sync/initial-seed.ts`)
//! for the records an Electron vault import stages with no clock (Step 36, #3553). Electron gives
//! such a row its first clock and queues it as a `create` in its full sync, after the pull, so a
//! version another device pushed first lands on the unclocked row and wins
//! (`resolveUpsertClock(null, remote)`), and the seed then passes it by. The import stages these
//! rows with no clock and no outbox row, and the sync pass runs this seed after a pull that reached
//! the feed head ([`UnclockedSeed`], [`crate::sync::engine::PassSeed`]).
//!
//! A core write commits its clock and its outbox row together, so a vault the core made has no
//! such row and this seed finds nothing. `tag_definition` is [`super::tag_mint`]'s: its seed
//! matches spellings without case.

use rusqlite::Connection;
use serde_json::Value;

use super::calendar_items::merge::EVENT_SYNCABLE_FIELDS;
use super::canvas::{SyncHold, sync_hold};
use super::notes::{failed, next_clock};
use super::recreate::recreate_clock;
use crate::api::errors::StorageError;
use crate::api::tasks_write::now_ms;
use crate::domain::note_files::is_local_only;
use crate::storage::import::enqueue_without_provider_push;
use crate::storage::repositories::schema::Object;
use crate::storage::repositories::{Change, StoredPayload, sync_items};
use crate::storage::{Db, nested_tx};
use crate::sync::clock::VectorClock;
use crate::sync::engine::PassSeed;
use crate::sync::field_merge::init_all_field_clocks;
use crate::sync::hardening::purged::RECREATABLE_AFTER_PURGE_ITEM_TYPES;
use crate::sync::{outbox, store};

/// The types whose handlers seed unclocked rows, less `tag_definition` ([`super::tag_mint`]).
/// From `inbox` on, the rows a signed-in Electron vault still owed the server (#3554): Electron's
/// `seedUnclocked` in `inbox-handler.ts:176-193`, `calendar-event-handler.ts:247-266`, and the
/// source, binding, external event, bookmark, reminder and filter handlers under
/// `packages/sync-client/src/item-handlers/`, and `canvas-handler.ts:457-480`.
pub const SEEDED_TYPES: [&str; 16] = [
    "folder_config",
    "property_definition",
    "tag_category",
    "template",
    "custom_icon",
    "note",
    "journal",
    "inbox",
    "calendar_source",
    "calendar_event",
    "calendar_binding",
    "calendar_external_event",
    "bookmark",
    "reminder",
    "filter",
    "canvas",
];

/// Gives each live unclocked record of [`SEEDED_TYPES`] that no pull touched its first clock under
/// `device_id` and queues it as a `create`, in one transaction, as each Electron handler's
/// `seedUnclocked` does:
///
/// - a re-creatable type's clock is past the id's delete clock (`nextLocalClock(.., 'create')`),
///   the others' is `increment({}, deviceId)`;
/// - a `relation` property definition stays local (`isPersistableDefinitionType`);
/// - a local-only note stays local;
/// - a note or journal day with a delete clock is a leftover of the delete and is held back
///   (`seedSkipsDeletedNote`);
/// - an anchored date-pill reminder still `pending` or `triggered` stays local
///   (`reminder-handler.ts:224-238`): each device derives its own;
/// - a deleted canvas is held back, as a create would resurrect it, and so is one whose scene
///   the sync cap holds ([`sync_hold`]), as the core holds its own saves;
/// - a calendar event's field clocks are seeded from its first clock (`initAllFieldClocks`);
/// - no calendar provider push is queued: Electron's seed queues the memrynote push only.
///
/// Idempotent: a seeded record has a clock. Returns the seeded `(type, id)`s.
pub fn seed(
    conn: &Connection,
    device_id: &str,
    now_ms: i64,
) -> Result<Vec<(String, String)>, StorageError> {
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let mut seeded = Vec::new();
    for (item_type, item_id) in unclocked(&tx)? {
        let Some(stored) = sync_items::load(&tx, &item_type, &item_id)?
            .and_then(|row| row.payload)
            .map(|raw| StoredPayload::parse(&raw))
            .transpose()
            .map_err(|error| StorageError::Failed {
                what: format!("unclocked record {item_type}/{item_id} is unreadable: {error}"),
            })?
        else {
            continue;
        };
        let held = match item_type.as_str() {
            "property_definition" => {
                stored.object().get("type").and_then(|v| v.as_str()) == Some("relation")
            }
            "note" => {
                is_local_only(&tx, &item_id)?
                    || store::tombstone_clock(&tx, &item_type, &item_id)?.is_some()
            }
            "journal" => store::tombstone_clock(&tx, &item_type, &item_id)?.is_some(),
            "reminder" => anchored_date_pill(stored.object()),
            "canvas" => {
                let object = stored.object();
                !object.get("deletedAt").is_none_or(Value::is_null)
                    || object
                        .get("scene")
                        .and_then(Value::as_str)
                        .is_none_or(|scene| sync_hold(scene) != SyncHold::Queued)
            }
            _ => false,
        };
        if held {
            continue;
        }
        let clock = if RECREATABLE_AFTER_PURGE_ITEM_TYPES.contains(&item_type.as_str()) {
            recreate_clock(&tx, &item_type, &item_id, stored.object(), None, device_id)?
        } else {
            next_clock(stored.object(), device_id)?
        };
        let mut changes = Vec::with_capacity(2);
        if item_type == "calendar_event" {
            let first: VectorClock =
                serde_json::from_value(clock.clone()).map_err(|error| StorageError::Failed {
                    what: format!("a minted clock is no vector clock: {error}"),
                })?;
            let fields = init_all_field_clocks(&first, &EVENT_SYNCABLE_FIELDS);
            let fields = serde_json::to_value(fields).map_err(|error| StorageError::Failed {
                what: format!("field clocks will not serialise: {error}"),
            })?;
            changes.push(("fieldClocks", Change::Set(fields)));
        }
        changes.push(("clock", Change::Set(clock)));
        sync_items::apply_local_edit_in(&tx, &item_type, &item_id, &changes, now_ms)?;
        enqueue_without_provider_push(&tx, &outbox::Change::create(&item_type, &item_id), now_ms)?;
        seeded.push((item_type, item_id));
    }
    tx.commit().map_err(failed)?;
    Ok(seeded)
}

/// `reminder-handler.ts:224-238`: a `note_date` reminder with an anchor, still `pending` or
/// `triggered`, is derived on each device from its note and never seeded.
fn anchored_date_pill(reminder: &Object) -> bool {
    reminder.get("targetType").and_then(Value::as_str) == Some("note_date")
        && reminder
            .get("anchorId")
            .is_some_and(|anchor| !anchor.is_null())
        && matches!(
            reminder.get("status").and_then(Value::as_str),
            Some("pending" | "triggered")
        )
}

/// The live records of [`SEEDED_TYPES`] this device holds with no clock, which no pull touched.
fn unclocked(conn: &Connection) -> Result<Vec<(String, String)>, StorageError> {
    let types = SEEDED_TYPES.map(|t| format!("'{t}'")).join(", ");
    let mut statement = conn
        .prepare(&format!(
            "SELECT item_type, item_id FROM sync_items
              WHERE item_type IN ({types}) AND clock IS NULL AND server_cursor IS NULL
                AND signer_device_id IS NULL AND deleted_at IS NULL AND payload IS NOT NULL
                AND corrupt_at IS NULL
              ORDER BY rowid"
        ))
        .map_err(failed)?;
    let rows = statement
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(failed)?
        .collect::<Result<_, _>>()
        .map_err(failed)?;
    Ok(rows)
}

/// [`seed`] as the sync pass's [`PassSeed`], under the vault's device id. The sync driver
/// registers it for every open vault.
pub struct UnclockedSeed {
    db: Db,
    device_id: String,
}

impl UnclockedSeed {
    pub fn new(db: Db, device_id: String) -> Self {
        Self { db, device_id }
    }
}

#[async_trait::async_trait]
impl PassSeed for UnclockedSeed {
    async fn seed(&self) -> Result<(), StorageError> {
        let device_id = self.device_id.clone();
        self.db
            .call(move |conn| seed(conn, &device_id, now_ms()))
            .await?;
        Ok(())
    }
}

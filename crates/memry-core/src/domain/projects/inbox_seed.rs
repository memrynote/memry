//! Whether the Inbox is still the one [`super::ensure_inbox`] seeds, which every open writes and
//! so holds nothing the user made.

use rusqlite::{Connection, params};
use serde_json::Value;

use crate::api::errors::StorageError;
use crate::storage::repositories::schema::Object;
use crate::storage::repositories::sync_items;
use crate::sync::outbox::OP_CREATE;

use super::super::notes::failed;
use super::write::{INBOX_SEED, Names, new_payload};
use super::{INBOX_ID, ITEM_TYPE};

/// Whether the vault's Inbox is live and still [`INBOX_SEED`]: its name, description, colour,
/// icon, links and statuses (each status's every field, in order) as the seed writes them, and
/// no queued outbox row other than the seed's own create (`seed_unclocked`). A rename, a
/// recolour, an added, removed or renamed status, or any edit's outbox row is the user's.
/// A vault with no Inbox record has none to be the seed.
pub fn inbox_is_seed(conn: &Connection) -> Result<bool, StorageError> {
    let edit_queued: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM outbox
              WHERE item_type = ?1 AND item_id = ?2 AND op <> ?3)",
            params![ITEM_TYPE, INBOX_ID, OP_CREATE],
            |row| row.get(0),
        )
        .map_err(failed)?;
    let Some(row) = sync_items::load(conn, ITEM_TYPE, INBOX_ID)? else {
        return Ok(false);
    };
    let (Some(stored), None, false) = (row.payload, row.deleted_at, edit_queued) else {
        return Ok(false);
    };
    let Ok(stored) = serde_json::from_str::<Object>(&stored) else {
        return Ok(false);
    };
    let seed = new_payload(&INBOX_SEED, INBOX_ID, true, Names::Checked, 0)?;
    Ok(user_fields(stored) == user_fields(seed))
}

/// A project payload less what its writers set on their own: its timestamps, its place among
/// the projects, and the clocks `seed_unclocked` gives the seed.
fn user_fields(mut payload: Object) -> Object {
    for key in [
        "createdAt",
        "modifiedAt",
        "position",
        "clock",
        "fieldClocks",
    ] {
        payload.remove(key);
    }
    if let Some(Value::Array(statuses)) = payload.get_mut("statuses") {
        for status in statuses.iter_mut().filter_map(Value::as_object_mut) {
            status.remove("createdAt");
        }
    }
    payload
}

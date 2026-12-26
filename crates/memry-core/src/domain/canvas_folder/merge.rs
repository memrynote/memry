//! The inbound half of `canvas_folder`: Electron's
//! `CanvasFolderHandler.applyUpsert`
//! (`apps/desktop/src/main/sync/item-handlers/canvas-folder-handler.ts:53-135`),
//! rule for rule.
//!
//! - **Desktop's schema refuses first** (chapter 13): a live remote it
//!   rejects is [`Inbound::Refused`] before any rule below reads the local row.
//! - **A create needs a non-empty `vaultId` and `path`** (`:106-114`).
//! - **§6.3.1's gate decides**; a concurrent clock is last-writer-wins under the
//!   merged clock (`:65-73`).
//! - **Over a local folder** (`:75-90`), deleted ones included because Electron
//!   soft-deletes: an absent `path` keeps the local path and a `null` one
//!   skips the record, as desktop's schema rejects it
//!   ([`desktop_records::Kept`]); an absent
//!   `icon` keeps the local icon and `null` clears it, and `vaultId` stays
//!   local unless the remote states the bound server id
//!   ([`server_vault::merged_vault_id`], #5669). `deletedAt` is the remote's:
//!   absent or `null` revives the folder.
//! - **A restamp contests only `vaultId`** ([`server_vault::restamp`], which
//!   Electron's handler does not know): a remote restamp whose base this live
//!   folder is strictly after leaves its path, icon and `deletedAt` as they
//!   are under the merged clock, re-queued.
//!
//! A delete is the tombstone path unchanged ([`crate::domain::desktop_records`]).

use rusqlite::Connection;
use serde_json::Value;

use crate::api::errors::StorageError;
use crate::domain::desktop_records::{self, Kept};
use crate::domain::notes::clock_in;
use crate::domain::task_merge;
use crate::domain::tasks::Inbound;
use crate::storage::repositories::schema::Object;
use crate::storage::repositories::sync_items::InboundRecord;
use crate::storage::repositories::{Change, StoredPayload};
use crate::sync::server_vault;

use super::ITEM_TYPE;

pub(crate) const KEPT: Kept = Kept {
    not_null: &["id", "vaultId", "path", "clock"],
    coalesce: &["path"],
    when_absent: &["icon"],
    // `vaultId` is [`server_vault::merged_vault_id`]'s, and `iconColor` is kept only while the
    // resulting folder still has an icon; both are passed as extra changes.
    local: &[],
};

/// Applies one inbound `canvas_folder` record.
pub fn apply_remote(
    conn: &Connection,
    record: &InboundRecord,
    now_ms: i64,
) -> Result<Inbound, StorageError> {
    let remote = match StoredPayload::parse(&record.payload_json) {
        Ok(remote) if record.deleted_at.is_none() => remote,
        Ok(_) => return task_merge::wholesale(conn, record, now_ms),
        Err(_) => return desktop_records::unreadable(conn, record, now_ms),
    };
    if desktop_records::fails_desktop_schema(ITEM_TYPE, remote.object(), KEPT.not_null) {
        return Ok(Inbound::Refused);
    }
    let local = desktop_records::stored(conn, ITEM_TYPE, &record.item_id, false)?;
    let stated = |key: &str| {
        remote
            .object()
            .get(key)
            .and_then(Value::as_str)
            .is_some_and(|value| !value.is_empty())
    };
    if local.is_none() && !(stated("vaultId") && stated("path")) {
        return Ok(Inbound::Skipped);
    }
    let vault_id = |winner: &StoredPayload| -> Result<Vec<(&'static str, Change)>, StorageError> {
        let Some(local) = &local else {
            return Ok(Vec::new());
        };
        Ok(
            server_vault::merged_vault_id(conn, local.object(), remote.object())?
                .filter(|id| winner.object().get("vaultId") != Some(id))
                .map(|id| ("vaultId", Change::Set(id)))
                .into_iter()
                .collect(),
        )
    };
    if let Some(live) = desktop_records::stored(conn, ITEM_TYPE, &record.item_id, true)?
        && server_vault::restamp_superseded(remote.object(), &clock_in(live.object())?)
    {
        let extra = vault_id(&live)?;
        return desktop_records::apply_kept(conn, record, &live, Some(&live), extra, now_ms);
    }
    let mut extra = vault_id(&remote)?;
    if let Some(local) = &local
        && let Some(color) = kept_icon_color(local.object(), remote.object())
    {
        extra.push(("iconColor", Change::Set(color)));
    }
    desktop_records::apply_kept(conn, record, &remote, local.as_ref(), extra, now_ms)
}

/// §13.4: an absent `iconColor` keeps the local color only when the resulting folder still has an
/// icon; an older peer clearing `icon: null` without sending `iconColor` clears the color too.
fn kept_icon_color(local: &Object, remote: &Object) -> Option<Value> {
    if remote.contains_key("iconColor") {
        return None;
    }
    let effective_icon = match remote.get("icon") {
        Some(value) => value.as_str().filter(|icon| !icon.is_empty()),
        None => local
            .get("icon")
            .and_then(Value::as_str)
            .filter(|icon| !icon.is_empty()),
    };
    effective_icon?;
    local
        .get("iconColor")
        .filter(|value| !value.is_null())
        .cloned()
}

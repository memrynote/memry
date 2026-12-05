//! Server items this device will never apply, Electron's `declinedSyncRefs`
//! (`packages/sync-client/src/declined-refs.ts`): a calendar source whose
//! `(provider, kind, remote id)` an Electron device already held under another
//! id (`calendar-source-handler.ts:78-99`). The manifest check skips them, or
//! each would count as server-only and be pulled at every check
//! (`manifest-check.ts:184-185,262`), and a check that listed every row, every
//! page to the last, drops the ones the server no longer lists (`:288`), so an
//! id listed again later is pulled again. A listing a stalled cursor cut short
//! drops nothing: the core declines nothing at apply, so a ref dropped there
//! would pull a duplicate source at the next check.
//!
//! The core declines nothing at apply; the Electron import carries the set
//! (`storage::import::sync_state`). Stored in `meta` under [`META_DECLINED_REFS`]
//! in Electron's format, a JSON array of `{"type", "id"}`: an older core build
//! ignores the key, so no migration is needed. An unreadable value reads as
//! empty, as Electron's `listDeclinedRefs` does.

use std::collections::BTreeSet;

use rusqlite::Connection;
use serde_json::{Value as Json, json};

use crate::api::errors::StorageError;
use crate::sync::first_sync_store::{read_meta, write_meta};

pub const META_DECLINED_REFS: &str = "sync.declined_refs";

/// `(type, id)` pairs.
pub type Refs = BTreeSet<(String, String)>;

/// The set; entries that are not `{"type": string, "id": string}` are left out
/// (`isDeclinedRef`).
pub fn read(conn: &Connection) -> Result<Refs, StorageError> {
    let Some(value) = read_meta(conn, META_DECLINED_REFS)? else {
        return Ok(Refs::new());
    };
    let Ok(Json::Array(entries)) = serde_json::from_str::<Json>(&value) else {
        eprintln!("memry-core: the declined sync refs are unreadable; none is skipped");
        return Ok(Refs::new());
    };
    Ok(entries
        .iter()
        .filter_map(|entry| {
            let field = |name: &str| entry.get(name).and_then(Json::as_str).map(str::to_owned);
            Some((field("type")?, field("id")?))
        })
        .collect())
}

pub fn write(conn: &Connection, refs: &Refs) -> Result<(), StorageError> {
    let entries: Vec<Json> = refs
        .iter()
        .map(|(item_type, id)| json!({ "type": item_type, "id": id }))
        .collect();
    write_meta(conn, META_DECLINED_REFS, &Json::Array(entries).to_string())
}

/// Drops the refs `listed` does not name (`retainDeclinedRefs`); `listed` is
/// every live row the server holds, every page read.
pub(super) fn retain_listed(
    conn: &Connection,
    declined: &Refs,
    listed: &BTreeSet<(String, String)>,
) -> Result<(), StorageError> {
    let kept: Refs = declined.intersection(listed).cloned().collect();
    if kept.len() == declined.len() {
        return Ok(());
    }
    write(conn, &kept)
}

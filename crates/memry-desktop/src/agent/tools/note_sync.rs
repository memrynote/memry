//! `withNoteSync` of Electron's `tools/note-sync-reply.ts`: each note item of a reply carries
//! its sync state as `sync`.

use serde_json::{Map, Value, json};

use crate::session::OpenVault;
use crate::sync::ops::{NoteSyncState, note_sync_state};
use crate::telemetry::time::iso;

/// `toNoteSyncReply`: the state, and each time the state has as an ISO instant.
fn reply(state: NoteSyncState) -> Value {
    let mut reply = Map::new();
    reply.insert("state".to_owned(), json!(state.state));
    let times = [
        ("waiting_since", state.waiting_since),
        ("last_sent_at", state.last_sent_at),
        ("body_confirmed_at", state.body_confirmed_at),
        ("last_failed_at", state.last_failed_at),
        ("last_rejected_at", state.last_rejected_at),
    ];
    for (key, at) in times {
        if let Some(at) = at {
            let at = u64::try_from(at).unwrap_or_default();
            reply.insert(key.to_owned(), Value::String(iso(at)));
        }
    }
    Value::Object(reply)
}

/// Adds `sync` to each item `is_note` keeps whose id has a live note. A read never fails because
/// a sync state did not read: the items come back without `sync`, and the failure is logged.
pub fn with_note_sync(
    open: &OpenVault,
    sync_eligible: bool,
    items: &mut [Value],
    is_note: impl Fn(&Value) -> bool,
) {
    let mut states = Vec::new();
    for (index, item) in items.iter().enumerate() {
        let Some(id) = item
            .get("id")
            .and_then(Value::as_str)
            .filter(|_| is_note(item))
        else {
            continue;
        };
        match note_sync_state(Some(open), id.to_owned(), sync_eligible) {
            Ok(Some(state)) => states.push((index, reply(state))),
            Ok(None) => {}
            Err(error) => {
                tracing::warn!(
                    scope = "AgentNoteSync",
                    count = items.len(),
                    "Could not read note sync states for an agent reply: {error}"
                );
                return;
            }
        }
    }
    for (index, sync) in states {
        if let Some(item) = items[index].as_object_mut() {
            item.insert("sync".to_owned(), sync);
        }
    }
}

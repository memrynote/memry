//! `withNoteSync` of Electron's `tools/note-sync-reply.ts`: each note item of a reply carries
//! its sync state as `sync`.

use serde_json::{Map, Value, json};

use crate::session::OpenVault;
use crate::sync::ops::{NoteSyncState, note_sync_states};
use crate::telemetry::time::iso;

/// `toNoteSyncReply`: the state, and each time the state has as an ISO instant.
fn reply(state: &NoteSyncState) -> Value {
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
    let targets: Vec<(usize, String)> = items
        .iter()
        .enumerate()
        .filter_map(|(index, item)| {
            item.get("id")
                .and_then(Value::as_str)
                .filter(|_| is_note(item))
                .map(|id| (index, id.to_owned()))
        })
        .collect();
    if targets.is_empty() {
        return;
    }
    let ids: Vec<String> = targets.iter().map(|(_, id)| id.clone()).collect();
    let states = match note_sync_states(Some(open), ids, sync_eligible) {
        Ok(states) => states,
        Err(error) => {
            tracing::warn!(
                scope = "AgentNoteSync",
                count = items.len(),
                "Could not read note sync states for an agent reply: {error}"
            );
            return;
        }
    };
    for (index, id) in targets {
        if let Some(state) = states.get(&id)
            && let Some(item) = items[index].as_object_mut()
        {
            item.insert("sync".to_owned(), reply(state));
        }
    }
}

//! A note's date pills arm their `note_date` reminders through the note index, over a real
//! session, tier, watcher and index task: Electron's `syncNoteDateReminders` runs on every note
//! write (`notes-crud.ts`) and pulled body (`crdt-writeback.ts`), and here every new text of a
//! note reaches the index pass, an outside edit's included.
//!
//! | Test                                                  | Rule                                |
//! | ----------------------------------------------------- | ----------------------------------- |
//! | the open's pass arms a pill, an edit moves then drops | create, move, delete by anchor      |

#[allow(unused_imports)]
use crate::index_support;
#[allow(unused_imports)]
use crate::vault_env;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD_NO_PAD;
use index_support::until;
use memry_core::domain::reminders::{self, Reminder};
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::index::NoteIndex;
use serde_json::json;
use vault_env::{Env, env, indexed};

/// `serializeDateMentionToken` of a timed pill, whose fire time reads the same in every zone.
fn pill(date_iso: &str, remind: &str) -> String {
    let data = json!({
        "anchorId": "dm_1",
        "dateISO": date_iso,
        "hasTime": true,
        "dateFormat": "relative",
        "remind": remind,
        "timeFormat": "system",
    });
    let encoded = STANDARD_NO_PAD
        .encode(data.to_string())
        .replace('+', ",")
        .replace('/', ";");
    format!("Meeting ((date:{encoded}))\n")
}

fn opened(text: &str) -> (Env, String) {
    let mut e = env(|s| Some(NotesIdentity::new(s)));
    e.write("plan.md", text);
    NoteIndex::new(e.tier.clone(), |_| {}, |_| {}, |_| {}).register(&e.session);
    e.open();
    e.facts_until(indexed);
    until("every file read", || index_support::all_indexed(&e));
    let (id, _) = e
        .rows()
        .into_iter()
        .find(|(_, path)| path == "plan.md")
        .unwrap();
    (e, id)
}

fn reminders_of(e: &Env, note_id: &str) -> Vec<Reminder> {
    let note_id = note_id.to_owned();
    e.core()
        .db_handle()
        .read_blocking(move |conn| reminders::for_target(conn, "note_date", &note_id, false))
        .unwrap()
}

fn fire_time(e: &Env, note_id: &str) -> Option<String> {
    reminders_of(e, note_id)
        .pop()
        .map(|reminder| reminder.remind_at)
}

#[test]
fn the_opens_pass_arms_a_pill_and_an_outside_edit_moves_then_drops_it() {
    let (e, id) = opened(&pill("2099-06-20T09:00:00.000Z", "1h"));
    until("the pill armed", || fire_time(&e, &id).is_some());
    let [armed] = reminders_of(&e, &id).try_into().unwrap();
    assert_eq!(armed.id, format!("rem_nd_{id}_dm_1"));
    assert_eq!(armed.remind_at, "2099-06-20T08:00:00.000Z");

    e.write("plan.md", &pill("2099-06-21T09:00:00.000Z", "1h"));
    until("the reminder moved", || {
        fire_time(&e, &id).as_deref() == Some("2099-06-21T08:00:00.000Z")
    });

    e.write("plan.md", "Meeting, no date\n");
    until("the reminder dropped", || reminders_of(&e, &id).is_empty());
}

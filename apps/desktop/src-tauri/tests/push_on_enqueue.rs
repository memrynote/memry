//! #7126: a note and a journal day created through the IPC a renderer calls ask sync for a push
//! once their outbox rows committed, as Electron's queue asks on each row it enqueues
//! (`runtime.ts:899`), instead of waiting for the 60 s tick. The outbox's database handle asks
//! (`memry_core::storage::outbox_writes`); neither command does.

use serde_json::json;
use tauri::test::MockRuntime;
use tauri_specta::{ErrorHandlingMode, collect_commands};

use crate::inbox::counted_passes;
use crate::support::Mocked;
use crate::task_push::pushed;

/// Red without the supervisor's outbox observer: neither command asked, and no pass ran before
/// the tick.
#[test]
fn a_note_create_and_a_journal_create_each_push_without_waiting_for_the_tick() {
    let commands = tauri_specta::Builder::<MockRuntime>::new()
        .error_handling(ErrorHandlingMode::Throw)
        .commands(collect_commands![
            memry_tauri::commands::notes::notes_create::<MockRuntime>,
            memry_tauri::commands::journal::journal_create_entry::<MockRuntime>,
        ]);
    let mocked = Mocked::open(&[], commands);
    // The start pass only; the tick is 60 s away, past every wait below.
    let passes = counted_passes(&mocked);

    mocked
        .invoke(
            "notes_create",
            json!({ "input": { "title": "Plan", "content": "First line.\n" } }),
        )
        .unwrap();
    let created = pushed(&passes, 1, "the note create");

    mocked
        .invoke(
            "journal_create_entry",
            json!({ "input": { "date": "2025-03-10", "content": "Rain all day." } }),
        )
        .unwrap();
    pushed(&passes, created, "the journal create");
}

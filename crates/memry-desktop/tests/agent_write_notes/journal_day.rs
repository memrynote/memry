//! `vault_delete_note` on a journal day's id: the day goes as Electron's `journal:deleteEntry`
//! takes it (`ipc/journal-handlers.ts:139-168`): its file, then a `journal` tombstone, then its
//! row. A note tombstone names no sync item for a day, so a delete that queued one trashed the
//! file and failed with the row and the live day behind.

use memry_core::domain::vault_locks::TargetKind;
use memry_desktop::journal::write::NewDay;

use super::*;
use crate::journal_folder::outbox;
use crate::lock_service::lock;

const DATE: &str = "2024-05-01";
const DAY_FILE: &str = "journal/2024-05-01.md";

/// The app with the day of [`DATE`] written, and its id.
fn with_day() -> (App, String) {
    let app = app();
    let open = app.e.session.current().unwrap();
    let day = NewDay {
        date: DATE.into(),
        content: "Morning pages.".into(),
        ..NewDay::default()
    };
    let notes = NotesService::new(app.e.tier.clone(), app.store.clone());
    let id = notes.create_day(&open, day).unwrap().id;
    assert!(app.exists(DAY_FILE));
    (app, id)
}

/// Whether the day still stands: its live record, its file's row, its listing.
fn day_state(app: &App, id: &str) -> (bool, bool, bool) {
    let open = app.e.session.current().unwrap();
    let journal = open.vault.journal(app.store.clone()).unwrap();
    let live = journal.stamp(DATE).unwrap().is_some();
    let files = open.vault.note_files();
    let row = files.by_id(id).unwrap().is_some();
    let listed = files.entry_by_id(id).unwrap().is_some();
    (live, row, listed)
}

#[tokio::test]
async fn deleting_a_journal_day_by_its_id_removes_the_file_row_and_day_and_queues_its_tombstone() {
    let (mut app, id) = with_day();

    let (kind, deleted) = app.approved("vault_delete_note", json!({ "id": id })).await;

    assert_eq!(kind, PreviewKind::Loss);
    assert_eq!(deleted, json!({ "id": id }));
    assert!(!app.exists(DAY_FILE));
    assert_eq!(day_state(&app, &id), (false, false, false));
    assert_eq!(
        outbox(&app.e, &id).last().map(String::as_str),
        Some("delete")
    );
    let kinds = |e: &Env, id: &str| {
        let id = id.to_owned();
        e.core()
            .db_handle()
            .call_blocking(move |conn| {
                let mut stmt = conn
                    .prepare("SELECT DISTINCT item_type FROM outbox WHERE item_id = ?1")
                    .unwrap();
                let kinds = stmt.query_map([id], |r| r.get::<_, String>(0)).unwrap();
                Ok(kinds.map(Result::unwrap).collect::<Vec<_>>())
            })
            .unwrap()
    };
    assert_eq!(kinds(&app.e, &id), ["journal"], "no note item for a day");
}

/// A delete refused before it starts keeps the day whole: no file trashed with its row behind.
#[tokio::test]
async fn a_locked_day_refuses_the_delete_and_keeps_its_file_row_and_record() {
    let (mut app, id) = with_day();
    lock(&app.e, TargetKind::Note, &id);

    let (_, refused) = app
        .answered(
            "vault_delete_note",
            json!({ "id": id }),
            ApproveToolDecision::Allow,
        )
        .await;

    assert!(refused.is_err(), "{refused:?}");
    assert!(app.exists(DAY_FILE));
    assert_eq!(day_state(&app, &id), (true, true, true));
}

/// A day an earlier build left half deleted (its file gone, its row and live record kept) is
/// finished by the next delete.
#[tokio::test]
async fn a_day_left_with_its_file_gone_is_finished_by_the_next_delete() {
    let (mut app, id) = with_day();
    std::fs::remove_file(app.e.vault.join(DAY_FILE)).unwrap();

    let (_, deleted) = app.approved("vault_delete_note", json!({ "id": id })).await;

    assert_eq!(deleted, json!({ "id": id }));
    assert_eq!(day_state(&app, &id), (false, false, false));
}

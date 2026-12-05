//! `sync_download_note_files` (`sync:download-note-files`, `sync-attachment-handlers.ts:566-591`)
//! through the IPC a renderer calls, on a mock app over a real vault with no sync running. With
//! auto-download off, a note that misses a file answers that the file waits for sync; a file the
//! server lost is reported whatever the setting; a note that misses nothing answers at once.
//! The download itself: `crates/memry-desktop/tests/attachments_harness/on_demand.rs`.

use memry_desktop::settings::SettingsService;
use serde_json::{Value, json};
use tauri::Manager;

use super::{Mocked, mocked, note_id, session};

fn sql(mocked: &Mocked, sql: String) {
    session(mocked)
        .current()
        .unwrap()
        .vault
        .db_handle()
        .call_blocking(move |conn| {
            conn.execute_batch(&sql).unwrap();
            Ok(())
        })
        .unwrap();
}

/// `note` names `ids`, as a pull of a note embedding them leaves it.
fn references(mocked: &Mocked, note: &str, ids: &[&str]) {
    let ids = serde_json::to_string(ids).unwrap();
    sql(
        mocked,
        format!("UPDATE notes SET attachment_references = '{ids}' WHERE id = '{note}'"),
    );
}

fn auto_download(mocked: &Mocked, on: bool) {
    let open = session(mocked).current().unwrap();
    mocked
        .webview
        .state::<SettingsService>()
        .write_path(Some(&open), "sync.attachmentAutoDownload", json!(on))
        .unwrap();
}

fn ask(mocked: &Mocked, note: &str) -> Value {
    mocked
        .invoke(
            "sync_download_note_files",
            json!({"input": {"noteId": note}}),
        )
        .unwrap()
}

fn success() -> Value {
    json!({"success": true})
}

/// Red without the command's owed-file read: the open answered success, and the notice never said
/// the file waits for sync.
#[test]
fn with_auto_download_off_a_missing_file_waits_for_sync() {
    let mocked = mocked(&[("Photo.md", "A photo.\n")]);
    let note = note_id(&mocked, "Photo.md");
    references(&mocked, &note, &["att-photo"]);

    auto_download(&mocked, false);
    assert_eq!(
        ask(&mocked, &note),
        json!({
            "success": false,
            "error": "errors:attachment.downloadNeedsSync",
            "retry": "whenSyncRuns"
        })
    );
    // On: the pull asked for it in the background, so the open asks for nothing.
    auto_download(&mocked, true);
    assert_eq!(ask(&mocked, &note), success());
}

#[test]
fn a_file_the_server_lost_is_reported_whatever_the_setting() {
    let mocked = mocked(&[("Photo.md", "A photo.\n")]);
    let note = note_id(&mocked, "Photo.md");
    references(&mocked, &note, &["att-photo"]);
    // The server answered 404 on `MISSING_PROBE_LIMIT` days: no retry left.
    sql(
        &mocked,
        format!(
            "INSERT INTO attachment_download_failures
               (id, owner_id, attachment_id, reason, attempts, next_attempt_at, updated_at)
             VALUES ('{note}::att-photo', '{note}', 'att-photo', 'missing', 3, NULL, 1)"
        ),
    );
    let gone = json!({
        "success": false,
        "error": "errors:attachment.downloadGone",
        "retry": "none"
    });
    for on in [true, false] {
        auto_download(&mocked, on);
        assert_eq!(ask(&mocked, &note), gone, "auto-download {on}");
    }
}

#[test]
fn a_note_that_misses_nothing_answers_at_once() {
    let mocked = mocked(&[
        ("Plain.md", "Text only.\n"),
        ("Recorded.md", "A photo.\n"),
        ("attachments/held.png", "png"),
        ("Embeds.md", "![photo](embedded.png)\n"),
        ("embedded.png", "png"),
    ]);
    auto_download(&mocked, false);

    assert_eq!(ask(&mocked, &note_id(&mocked, "Plain.md")), success());

    // This device holds the file a record names.
    let recorded = note_id(&mocked, "Recorded.md");
    references(&mocked, &recorded, &["att-held"]);
    sql(
        &mocked,
        format!(
            "INSERT INTO attachment_files (note_id, path, attachment_id, recorded_at)
             VALUES ('{recorded}', 'attachments/held.png', 'att-held', 1)"
        ),
    );
    assert_eq!(ask(&mocked, &recorded), success());

    // No record (a note from before the record), and sync off: every file the body embeds is on
    // disk, so the notice says nothing.
    let embeds = note_id(&mocked, "Embeds.md");
    references(&mocked, &embeds, &["att-embedded"]);
    assert_eq!(ask(&mocked, &embeds), success());

    assert_eq!(ask(&mocked, "no-such-note"), success());
    let refused = mocked
        .invoke("sync_download_note_files", json!({"input": {"noteId": ""}}))
        .unwrap_err();
    assert_eq!(refused["code"], "invalid_input");
}

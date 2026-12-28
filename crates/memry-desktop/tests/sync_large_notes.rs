//! End-to-end desktop regression test for `sync::ops::large_notes` and
//! `sync::ops::large_notes_uncached`: an existing small note (< 1 KiB) whose
//! file later grows externally past `NOTE_SYNC_MAX_BYTES` keeps its small
//! `note_files.file_size` because `FeedOutcome::LargeFile` skips `lane.put`,
//! yet `ops::large_notes` still detects it via `note_large_files`.

#[allow(unused_imports)]
use crate::vault_env;

use memry_core::domain::note_files;
use memry_core::protocol::envelope::NOTE_SYNC_MAX_BYTES;
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::sync::ops::{self, LargeNoteStatus};
use vault_env::{env, indexed};

#[test]
fn externally_grown_small_note_is_detected_via_note_large_files_and_headless_scan() {
    let mut e = env(|s| Some(NotesIdentity::new(s)));
    e.write("Small.md", "Initial short body.\n");
    e.write("OfflineGrown.md", "Short before offline edit.\n");
    e.open();
    e.facts_until(indexed);

    let open = e.session.current().unwrap();
    let small_row = open
        .vault
        .note_files()
        .by_path("Small.md")
        .unwrap()
        .expect("Small.md indexed");
    assert!(
        small_row.file_size.is_some_and(|size| size < 1024),
        "expected Small.md to settle under 1 KiB, got {:?}",
        small_row.file_size
    );
    assert!(ops::large_notes(Some(&open)).unwrap().notes.is_empty());
    drop(open);
    e.close();

    // Grow `Small.md` externally past `NOTE_SYNC_MAX_BYTES` while the vault is closed,
    // then reopen so the vault walk / consumer processes the oversized file.
    let big_len = NOTE_SYNC_MAX_BYTES + 128;
    let big_body = "a".repeat(big_len);
    e.write("Small.md", &big_body);
    e.open();
    e.facts_until(indexed);

    let open = e.session.current().unwrap();
    let after_row = open
        .vault
        .note_files()
        .by_id(&small_row.note_id)
        .unwrap()
        .expect("Small.md row still present");
    assert!(
        after_row.file_size.is_some_and(|size| size < 1024),
        "FeedOutcome::LargeFile should leave note_files.file_size at the last taken CRDT size, got {:?}",
        after_row.file_size
    );
    let is_marked_large = open
        .vault
        .db_handle()
        .read_blocking({
            let id = small_row.note_id.clone();
            move |conn| note_files::is_large_file(conn, &id)
        })
        .unwrap();
    assert!(is_marked_large, "consumer must record note_large_files");

    let reported = ops::large_notes(Some(&open)).unwrap();
    assert_eq!(reported.notes.len(), 1);
    assert_eq!(reported.notes[0].id, small_row.note_id);
    assert_eq!(reported.notes[0].path, "Small.md");
    assert_eq!(reported.notes[0].size_bytes, big_len as u64);
    assert_eq!(reported.notes[0].status, LargeNoteStatus::Over);

    // Grow `OfflineGrown.md` on disk WITHOUT running a walk/watcher pass and verify
    // the headless CLI reader (`large_notes_uncached`) detects both notes.
    let offline_len = NOTE_SYNC_MAX_BYTES + 256;
    e.write("OfflineGrown.md", &"b".repeat(offline_len));
    let uncached = ops::large_notes_uncached(Some(&open)).unwrap();
    let paths: Vec<(&str, u64, LargeNoteStatus)> = uncached
        .notes
        .iter()
        .map(|n| (n.path.as_str(), n.size_bytes, n.status))
        .collect();
    assert_eq!(
        paths,
        vec![
            ("OfflineGrown.md", offline_len as u64, LargeNoteStatus::Over),
            ("Small.md", big_len as u64, LargeNoteStatus::Over),
        ]
    );

    drop(open);
    e.close();
}

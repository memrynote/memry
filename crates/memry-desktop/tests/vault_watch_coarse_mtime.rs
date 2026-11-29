//! A same-size outside edit inside a file's mtime tick (#5925). HFS+ keeps whole seconds, FAT
//! and exFAT two, and so do some network shares: there the edit keeps the file's size and
//! mtime, and only its bytes tell it apart. Simulated on any disk by forcing the old mtime back.

#[allow(unused_imports)]
use crate::vault_env;

use std::fs;
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, UNIX_EPOCH};

use memry_core::api::vault::Vault;
use memry_core::domain::note_files::NoteFileStat;
use memry_core::storage::OpenOptions;
use memry_desktop::vault::consumer::Applied;
use memry_desktop::vault::watch::reconcile::Reconciler;
use memry_desktop::vault::watch::{EchoGuard, EventSink, VaultEvent};
use vault_env::{QUIET, creates, env, indexed};

/// A whole second, as a coarse-mtime disk stamps every write inside it.
const TICK_S: u64 = 1_700_000_000;

fn write_in_tick(path: &Path, bytes: &str) {
    fs::write(path, bytes).unwrap();
    fs::File::options()
        .write(true)
        .open(path)
        .unwrap()
        .set_modified(UNIX_EPOCH + Duration::from_secs(TICK_S))
        .unwrap();
}

#[test]
fn a_same_size_edit_of_an_attachment_inside_its_mtime_tick_reaches_the_note() {
    let mut e = env(|store| Some(creates(store)));
    e.open();
    e.facts_until(indexed);
    e.watcher_live();
    write_in_tick(&e.vault.join("doc.pdf"), "first bytes");
    let facts = e.facts_until(|f| matches!(f, Applied::Added { path, .. } if path == "doc.pdf"));
    let Some(Applied::Added { note_id, .. }) = facts.last() else {
        unreachable!("facts_until ends on the fact it waits for")
    };
    let id = note_id.clone();
    // The add's own trailing events (the mtime set after the write) settle first.
    std::thread::sleep(QUIET);
    e.drain();

    write_in_tick(&e.vault.join("doc.pdf"), "other bytes");
    e.facts_until(|f| matches!(f, Applied::Changed { note_id, .. } if *note_id == id));

    // A touch that keeps the bytes is no change.
    std::thread::sleep(QUIET);
    e.drain();
    write_in_tick(&e.vault.join("doc.pdf"), "other bytes");
    std::thread::sleep(QUIET);
    let again: Vec<Applied> = e
        .drain()
        .into_iter()
        .filter(|f| matches!(f, Applied::Changed { note_id, .. } if *note_id == id))
        .collect();
    assert!(again.is_empty(), "{again:?}");
}

#[test]
fn a_rescan_finds_a_same_size_edit_inside_the_tick_its_row_was_taken_in() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    let core = root.join(".memry/core");
    fs::create_dir_all(&core).unwrap();
    let vault =
        Vault::open_with(core.to_string_lossy().into_owned(), OpenOptions::default()).unwrap();
    write_in_tick(&root.join("doc.pdf"), "other bytes");
    // The row was taken half a second into the tick, before the edit inside it.
    vault
        .note_files()
        .upsert_stat(NoteFileStat {
            note_id: "n1".into(),
            path: "doc.pdf".into(),
            file_type: "pdf".into(),
            mime_type: None,
            file_size: Some(11),
            file_hash: None,
            content_hash: None,
            indexed_at: i64::try_from(TICK_S).unwrap() * 1000 + 500,
        })
        .unwrap();
    let log: Arc<Mutex<Vec<VaultEvent>>> = Arc::default();
    let sink: EventSink = {
        let log = log.clone();
        Arc::new(move |event| log.lock().unwrap().push(event))
    };
    let mut r = Reconciler::new(
        root,
        vec![],
        vault.note_files(),
        Arc::new(EchoGuard::default()),
        sink,
    );
    assert!(
        r.rescan(true, Instant::now(), &AtomicBool::new(false))
            .unwrap()
    );
    let events = log.lock().unwrap().clone();
    assert!(
        events
            .iter()
            .any(|e| matches!(e, VaultEvent::Changed { note_id, .. } if note_id == "n1")),
        "{events:?}"
    );
}

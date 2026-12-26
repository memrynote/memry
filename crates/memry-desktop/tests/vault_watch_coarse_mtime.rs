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

use crate::on_warning::logged;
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
    write_in_tick_mkdir(&root, "doc.pdf", "other bytes");
    let (_vault, mut r, log) = reconciler(&root, "doc.pdf", 11);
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

#[test]
fn an_edit_inside_the_tick_while_the_app_was_closed_is_found_by_the_open_walk() {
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
    std::thread::sleep(QUIET);
    // Stamp the row inside the file's coarse tick (racy-clean window, matching `rescan.rs`),
    // as a real write + index inside that tick produces on a coarse-mtime disk.
    let row = e
        .core
        .as_ref()
        .unwrap()
        .note_files()
        .by_id(&id)
        .unwrap()
        .unwrap();
    e.core
        .as_ref()
        .unwrap()
        .note_files()
        .upsert_stat(NoteFileStat {
            note_id: row.note_id,
            path: row.path,
            file_type: row.file_type,
            mime_type: row.mime_type,
            file_size: row.file_size,
            content_hash: row.content_hash,
            file_hash: row.file_hash,
            indexed_at: i64::try_from(TICK_S).unwrap() * 1000 + 500,
        })
        .unwrap();
    e.close();
    e.drain();

    write_in_tick(&e.vault.join("doc.pdf"), "other bytes");
    e.open();
    let walked = e.facts_until(indexed);
    assert!(
        walked
            .iter()
            .any(|f| matches!(f, Applied::Changed { note_id, .. } if *note_id == id)),
        "{walked:?}"
    );
}

/// A deleted attachment is never a moved note: only markdown pairs, and an empty `.png` and
/// an empty `.md` share their bytes.
#[test]
fn a_deleted_attachment_does_not_pair_with_a_new_note_of_its_bytes() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    write_in_tick_mkdir(&root, "blank.png", "");
    let (_vault, mut r, log) = reconciler(&root, "blank.png", 0);
    let now = Instant::now();
    // Its stat is the row's, so its bytes are compared.
    r.batch(vec!["blank.png".into()], now);
    fs::rename(root.join("blank.png"), root.join("blank.md")).unwrap();
    r.batch(vec!["blank.png".into(), "blank.md".into()], now);
    r.settle_expired(now + Duration::from_secs(60));
    let events = log.lock().unwrap().clone();
    assert!(
        !events
            .iter()
            .any(|e| matches!(e, VaultEvent::Renamed { .. })),
        "{events:?}"
    );
    assert!(
        events
            .iter()
            .any(|e| matches!(e, VaultEvent::Removed { note_id, .. } if note_id == "n1")),
        "{events:?}"
    );
    assert!(
        events
            .iter()
            .any(|e| matches!(e, VaultEvent::Added { path, .. } if path == "blank.md")),
        "{events:?}"
    );
}

/// A file whose size or mtime changed has changed: its bytes are not read, which on a long
/// copy would be every event. Read attempts show as the refusal of a hard-linked file.
#[test]
fn a_whole_second_file_whose_stat_changed_is_not_read() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    write_in_tick_mkdir(&root, "doc.pdf", "bytes");
    fs::hard_link(root.join("doc.pdf"), dir.path().join("link.pdf")).unwrap();
    let (_vault, mut r, log) = reconciler(&root, "doc.pdf", 5);
    write_in_tick(&root.join("doc.pdf"), "longer bytes");
    let ((), lines) = logged(PRESENT, || {
        r.batch(vec!["doc.pdf".into()], Instant::now());
    });
    assert!(lines.is_empty(), "{lines:?}");
    let events = log.lock().unwrap().clone();
    assert!(
        events
            .iter()
            .any(|e| matches!(e, VaultEvent::Changed { note_id, .. } if note_id == "n1")),
        "{events:?}"
    );
}

/// A case-only rename keeps the content baseline: the same bytes under the new spelling are
/// no change.
#[test]
fn a_respelled_whole_second_file_with_its_bytes_is_no_change() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    write_in_tick_mkdir(&root, "doc.pdf", "bytes");
    let (_vault, mut r, log) = reconciler(&root, "doc.pdf", 5);
    let now = Instant::now();
    r.batch(vec!["doc.pdf".into()], now);
    log.lock().unwrap().clear();
    fs::rename(root.join("doc.pdf"), root.join("DOC.pdf")).unwrap();
    r.batch(vec!["doc.pdf".into(), "DOC.pdf".into()], now);
    r.settle_expired(now + Duration::from_secs(60));
    let events = log.lock().unwrap().clone();
    assert!(
        matches!(
            events.as_slice(),
            [VaultEvent::Renamed { note_id, new_path, .. }] if note_id == "n1" && new_path == "DOC.pdf"
        ),
        "{events:?}"
    );
}

const PRESENT: &str = "memry_desktop_kernel::vault::watch::present";

fn write_in_tick_mkdir(root: &Path, rel: &str, bytes: &str) {
    fs::create_dir_all(root.join(".memry/core")).unwrap();
    write_in_tick(&root.join(rel), bytes);
}

/// A reconciler over `root`, whose one row `n1` names `rel` at `size`, taken half a second
/// into the tick.
fn reconciler(
    root: &Path,
    rel: &str,
    size: i64,
) -> (Vault, Reconciler, Arc<Mutex<Vec<VaultEvent>>>) {
    let core = root.join(".memry/core");
    let vault =
        Vault::open_with(core.to_string_lossy().into_owned(), OpenOptions::default()).unwrap();
    vault
        .note_files()
        .upsert_stat(NoteFileStat {
            note_id: "n1".into(),
            path: rel.into(),
            file_type: "file".into(),
            mime_type: None,
            file_size: Some(size),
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
    let r = Reconciler::new(
        root.to_owned(),
        vec![],
        vault.note_files(),
        Arc::new(EchoGuard::default()),
        sink,
    );
    (vault, r, log)
}

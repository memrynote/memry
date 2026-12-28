//! Regression tests for the unchanged reopen walk: O(1) SQL reads (bulk-loaded `note_files`
//! snapshot instead of per-file `lane_of`/`PRAGMA data_version`), git's racy-clean rule for
//! whole-second binary files (`COARSE_TICK_MS`), and full parity for offline edits, adds, and
//! deletes.

use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, UNIX_EPOCH};

use memry_core::domain::note_files::NoteFileStat;
use rusqlite::trace::{TraceEvent, TraceEventCodes};

use super::*;
use crate::vault::consumer::run::{Consumer, inbox};
use crate::vault::watch::reconcile::COARSE_TICK_MS;
use crate::vault::watch::{EventSink, NewFiles, VaultWatcher};

/// A whole-second timestamp well in the past.
const TICK_S: u64 = 1_700_000_000;
const TICK_MS: i64 = (TICK_S as i64) * 1000;

fn set_mtime_secs(path: &Path, secs: u64) {
    fs::File::options()
        .write(true)
        .open(path)
        .unwrap()
        .set_modified(UNIX_EPOCH + Duration::from_secs(secs))
        .unwrap();
}

fn write_at_tick(f: &Fixture, rel: &str, bytes: &[u8], secs: u64) {
    let full = f.root.join(rel);
    fs::create_dir_all(full.parent().unwrap()).unwrap();
    fs::write(&full, bytes).unwrap();
    set_mtime_secs(&full, secs);
}

fn run_open_walk(f: &mut Fixture, forward_reopen_events: bool) -> Vec<Applied> {
    let (sink, inbox) = inbox(1 << 16);
    // Initial reopen `rescan(false)` emits `Added`, `Removed`, and `Rescanned` (never `Changed`);
    // offline edits are detected by the open walk. Filtering out live OS `Changed` events keeps
    // delayed Windows NTFS `ReadDirectoryChangesW` directory notifications from test setup out of
    // the reopen walk assertions.
    let sink: EventSink = Arc::new(move |event| {
        let forward = if forward_reopen_events {
            matches!(
                event,
                VaultEvent::Added { .. }
                    | VaultEvent::Removed { .. }
                    | VaultEvent::Rescanned { .. }
            )
        } else {
            matches!(event, VaultEvent::Rescanned { .. })
        };
        if forward {
            sink(event);
        }
    });
    let watcher = VaultWatcher::start(
        f.root.clone(),
        vec![],
        f.vault.note_files(),
        Arc::default(),
        sink,
        NewFiles::Report,
    )
    .unwrap();
    let applier = applier(&f.root, &f.vault, &f.store, &f.rows, f.identity.clone());
    let mut consumer = Consumer::start(
        applier,
        inbox,
        watcher.handle(),
        vec![],
        Box::new(|_, _| {}),
    )
    .unwrap();
    let mut facts = Vec::new();
    f.collect_until(&mut facts, |_, seen| {
        seen.iter().any(|f| matches!(f, Applied::Indexed { .. }))
    });
    watcher.stop_and_drop();
    consumer.stop();
    facts
}

/// An unchanged reopen walk over N markdown and whole-second binary files executes O(1)
/// `PRAGMA data_version` calls (never O(N)) and hashes 0 unchanged binaries.
#[test]
fn unchanged_reopen_walk_uses_o1_pragma_data_version_and_zero_binary_hashes() {
    const MD_COUNT: usize = 40;
    const BIN_COUNT: usize = 40;
    let mut f = fixture();
    for i in 0..MD_COUNT {
        let rel = format!("notes/n{i:03}.md");
        write_at_tick(
            &f,
            &rel,
            format!("# Note {i}\n\nBody {i}.\n").as_bytes(),
            TICK_S,
        );
        assert_eq!(f.walked(&rel), Step::Done);
    }
    for i in 0..BIN_COUNT {
        let rel = format!("assets/pic-{i:03}.png");
        write_at_tick(&f, &rel, format!("png-bytes-{i:04}").as_bytes(), TICK_S);
        assert_eq!(f.walked(&rel), Step::Done);
        // First adoption leaves `file_hash = None`; an unchanged reopen older than
        // `COARSE_TICK_MS` must skip the file without opening or hashing it.
        assert_eq!(f.row(&rel).expect("binary row").file_hash, None);
    }
    f.facts();

    // Count every `PRAGMA data_version` executed on the writer during the full open walk.
    static DATA_VERSIONS: AtomicUsize = AtomicUsize::new(0);
    fn count_data_version(event: TraceEvent<'_>) {
        if let TraceEvent::Stmt(_, sql) = event
            && sql.trim().eq_ignore_ascii_case("PRAGMA data_version")
        {
            DATA_VERSIONS.fetch_add(1, Ordering::Relaxed);
        }
    }
    DATA_VERSIONS.store(0, Ordering::Relaxed);
    f.vault
        .db_handle()
        .call_blocking(|conn| {
            conn.trace_v2(TraceEventCodes::SQLITE_TRACE_STMT, Some(count_data_version));
            Ok(())
        })
        .unwrap();

    let facts = run_open_walk(&mut f, false);

    f.vault
        .db_handle()
        .call_blocking(|conn| {
            conn.trace_v2(TraceEventCodes::empty(), None::<fn(TraceEvent<'_>)>);
            Ok(())
        })
        .unwrap();

    let dv = DATA_VERSIONS.load(Ordering::Relaxed);
    // Walk uses 1 lane for `mark_walked`, 1 for `walk_snapshot`, 1 for walk end (<= 6 total),
    // never O(MD_COUNT + BIN_COUNT) = 80+.
    assert!(
        dv <= 8,
        "expected O(1) PRAGMA data_version calls for {} unchanged files, got {dv}",
        MD_COUNT + BIN_COUNT
    );
    let changed: Vec<_> = facts
        .iter()
        .filter(|fact| matches!(fact, Applied::Changed { .. }))
        .collect();
    assert!(changed.is_empty(), "unexpected changes: {changed:?}");
    for i in 0..BIN_COUNT {
        let rel = format!("assets/pic-{i:03}.png");
        assert_eq!(
            f.row(&rel).expect("binary row").file_hash,
            None,
            "{rel} was hashed on an unchanged reopen"
        );
    }
}

/// Whole-second binary older than `COARSE_TICK_MS` is skipped; inside `COARSE_TICK_MS` (racy-clean
/// window), a same-size edit at the same whole-second mtime IS hashed and detected.
#[test]
fn coarse_binary_respects_racy_clean_window_and_skips_older_unchanged() {
    let mut f = fixture();

    // 1. Binary whose mtime is older than `COARSE_TICK_MS` before `indexed_at`: skipped cleanly.
    write_at_tick(&f, "assets/old.png", b"old-payload!", TICK_S);
    assert_eq!(f.walked("assets/old.png"), Step::Done);
    let old_row = f.row("assets/old.png").expect("old row");
    f.vault
        .note_files()
        .upsert_stat(NoteFileStat {
            note_id: old_row.note_id.clone(),
            path: old_row.path.clone(),
            file_type: old_row.file_type.clone(),
            mime_type: old_row.mime_type.clone(),
            file_size: old_row.file_size,
            content_hash: old_row.content_hash.clone(),
            file_hash: None,
            indexed_at: TICK_MS + COARSE_TICK_MS,
        })
        .unwrap();
    f.facts();

    let mut snapshot = f.applier.walk_snapshot();
    let meta = fs::symlink_metadata(f.root.join("assets/old.png")).unwrap();
    let mut scan = ScanActivity::default();
    assert!(matches!(
        f.applier
            .walked_with("assets/old.png", &meta, Some(&mut snapshot), &mut scan),
        Walked::Applied(Step::Done)
    ));
    assert_eq!(scan.known, 1);
    assert!(f.facts().is_empty());
    assert_eq!(f.row("assets/old.png").unwrap().file_hash, None);

    // 2. Binary whose `indexed_at` sits inside `COARSE_TICK_MS` (500 ms after whole-second mtime):
    // a same-size edit with the same whole-second mtime MUST still be hashed and reported.
    write_at_tick(&f, "assets/racy.png", b"first-bytes!", TICK_S);
    assert_eq!(f.walked("assets/racy.png"), Step::Done);
    let racy_row = f.row("assets/racy.png").expect("racy row");
    f.vault
        .note_files()
        .upsert_stat(NoteFileStat {
            note_id: racy_row.note_id.clone(),
            path: racy_row.path.clone(),
            file_type: racy_row.file_type.clone(),
            mime_type: racy_row.mime_type.clone(),
            file_size: racy_row.file_size,
            content_hash: racy_row.content_hash.clone(),
            file_hash: None,
            indexed_at: TICK_MS + 500,
        })
        .unwrap();
    f.facts();

    write_at_tick(&f, "assets/racy.png", b"other-bytes!", TICK_S);
    let mut snapshot = f.applier.walk_snapshot();
    let meta = fs::symlink_metadata(f.root.join("assets/racy.png")).unwrap();
    let mut scan = ScanActivity::default();
    assert!(matches!(
        f.applier
            .walked_with("assets/racy.png", &meta, Some(&mut snapshot), &mut scan),
        Walked::Applied(Step::Done)
    ));
    let facts = f.facts();
    assert!(
        facts.iter().any(|fact| matches!(
            fact,
            Applied::Changed { note_id, path, .. }
                if *note_id == racy_row.note_id && path == "assets/racy.png"
        )),
        "racy-clean binary edit was missed: {facts:?}"
    );
    assert!(
        f.row("assets/racy.png").unwrap().file_hash.is_some(),
        "racy-clean binary edit must record its new baseline hash"
    );
}

/// Offline-modified (size or mtime), newly added, and deleted `.md` and binary files are all
/// detected with the bulk snapshot active.
#[test]
fn offline_modified_added_and_deleted_md_and_binary_files_are_detected() {
    let mut f = fixture();
    write_at_tick(&f, "notes/keep.md", b"# Keep\n\nUnchanged.\n", TICK_S);
    write_at_tick(&f, "notes/edit.md", b"# Edit\n\nBefore.\n", TICK_S);
    write_at_tick(&f, "assets/keep.png", b"unchanged-bin", TICK_S);
    write_at_tick(&f, "assets/edit_size.png", b"short", TICK_S);
    write_at_tick(&f, "assets/edit_mtime.png", b"same1", TICK_S);

    write_at_tick(&f, "notes/delete_me.md", b"# Gone\n\nBye.\n", TICK_S);
    write_at_tick(&f, "assets/delete_me.png", b"gone-bin", TICK_S);

    for rel in [
        "notes/keep.md",
        "notes/edit.md",
        "notes/delete_me.md",
        "assets/keep.png",
        "assets/edit_size.png",
        "assets/edit_mtime.png",
        "assets/delete_me.png",
    ] {
        assert_eq!(f.walked(rel), Step::Done);
    }
    let keep_md_id = only_note(&f, "notes/keep.md");
    let edit_md_id = only_note(&f, "notes/edit.md");
    let delete_md_id = only_note(&f, "notes/delete_me.md");
    let keep_bin_id = only_note(&f, "assets/keep.png");
    let edit_size_id = only_note(&f, "assets/edit_size.png");
    let edit_mtime_id = only_note(&f, "assets/edit_mtime.png");
    let delete_bin_id = only_note(&f, "assets/delete_me.png");
    f.facts();

    // Offline mutations while closed:
    // Derive a timestamp strictly newer than the rows' recorded `indexed_at` (never hardcoded).
    let max_indexed_ms = f
        .row("notes/edit.md")
        .unwrap()
        .indexed_at
        .max(f.row("assets/edit_mtime.png").unwrap().indexed_at);
    let newer_s = u64::try_from(max_indexed_ms / 1000).unwrap() + 60;
    // 1. Modified markdown (newer mtime + different content)
    write_at_tick(
        &f,
        "notes/edit.md",
        b"# Edit\n\nAfter offline edit.\n",
        newer_s,
    );
    // 2. Modified binary (different size, same old mtime)
    write_at_tick(&f, "assets/edit_size.png", b"much-longer-bytes", TICK_S);
    // 3. Modified binary (same size, newer mtime past indexed_at)
    write_at_tick(&f, "assets/edit_mtime.png", b"same2", newer_s);
    // 4. Newly added markdown and binary
    write_at_tick(&f, "notes/added.md", b"# Added\n\nBrand new.\n", TICK_S);
    write_at_tick(&f, "assets/added.png", b"brand-new-bin", TICK_S);
    // 5. Deleted markdown and binary
    fs::remove_file(f.root.join("notes/delete_me.md")).unwrap();
    fs::remove_file(f.root.join("assets/delete_me.png")).unwrap();

    let facts = run_open_walk(&mut f, true);

    assert!(
        facts.iter().any(|fact| matches!(
            fact,
            Applied::Changed {
                note_id,
                source: ChangeSource::Walk,
                ..
            } if *note_id == edit_md_id
        )),
        "offline md edit missed by walk: {facts:?}"
    );
    assert!(
        facts.iter().any(|fact| matches!(
            fact,
            Applied::Changed {
                note_id,
                source: ChangeSource::Walk,
                ..
            } if *note_id == edit_size_id
        )),
        "offline binary size edit missed by walk: {facts:?}"
    );
    assert!(
        facts.iter().any(|fact| matches!(
            fact,
            Applied::Changed {
                note_id,
                source: ChangeSource::Walk,
                ..
            } if *note_id == edit_mtime_id
        )),
        "offline binary mtime edit missed by walk: {facts:?}"
    );
    assert!(
        facts
            .iter()
            .any(|fact| matches!(fact, Applied::Added { path, .. } if path == "notes/added.md")),
        "offline added md missed: {facts:?}"
    );
    assert!(
        facts
            .iter()
            .any(|fact| matches!(fact, Applied::Added { path, .. } if path == "assets/added.png")),
        "offline added binary missed: {facts:?}"
    );
    assert!(
        facts.iter().any(
            |fact| matches!(fact, Applied::Removed { note_id, .. } if *note_id == delete_md_id)
        ),
        "offline deleted md missed: {facts:?}"
    );
    assert!(
        facts.iter().any(
            |fact| matches!(fact, Applied::Removed { note_id, .. } if *note_id == delete_bin_id)
        ),
        "offline deleted binary missed: {facts:?}"
    );
    assert!(
        !facts.iter().any(|fact| matches!(
            fact,
            Applied::Changed { note_id, .. } if *note_id == keep_md_id || *note_id == keep_bin_id
        )),
        "unchanged files emitted Changed: {facts:?}"
    );
    assert_eq!(f.body(&edit_md_id), "# Edit\n\nAfter offline edit.");
    assert_eq!(f.row("assets/edit_size.png").unwrap().file_size, Some(17));
}

/// An in-process `RowOwner` write (which suppresses watcher events via `EchoGuard`) bumps the
/// generation counter and invalidates an in-flight `WalkSnapshot` so `walked_with` re-reads
/// SQLite under the lane instead of trusting stale snapshot entries.
#[test]
fn in_process_row_owner_mutation_invalidates_walk_snapshot() {
    let mut f = fixture();
    write_at_tick(&f, "notes/live.md", b"# Live\n\nInitial.\n", TICK_S);
    assert_eq!(f.walked("notes/live.md"), Step::Done);
    let id = only_note(&f, "notes/live.md");
    f.facts();

    let mut snapshot = f.applier.walk_snapshot();
    // Simulate a concurrent in-process row removal (e.g. `notes::delete` / `notes::moves`) that
    // bypasses the watcher inbox.
    let session = f.rows.session_for(&f.vault).unwrap();
    assert!(f.rows.remove(session, &id).unwrap());
    f.facts();

    let meta = fs::symlink_metadata(f.root.join("notes/live.md")).unwrap();
    let mut scan = ScanActivity::default();
    let walked = f
        .applier
        .walked_with("notes/live.md", &meta, Some(&mut snapshot), &mut scan);
    assert!(
        matches!(walked, Walked::New(found) if found.path == "notes/live.md"),
        "expected snapshot invalidation to fall back to SQLite and see the removed row as New"
    );
}

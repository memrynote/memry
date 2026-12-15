use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use memry_core::markdown::frontmatter::split_frontmatter_block;
use memry_core::sync::body_debt;
use memry_core::sync::driver::progress::SilentInitialSync;
use memry_core::sync::driver::{DriverConfig, SyncDriver};
use memry_core::sync::state::SyncState;
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::sync::disk::DiskObserver;
use memry_desktop::sync::note_body_flush::NoteBodyFlush;
use serde_json::Value;
use sha2::{Digest, Sha256};

use super::{Device, Server, VAULT, pass, push_all, vault_env};

const NOTES: usize = 1000;

// Direct ignored-test invocations must not feed arbitrary files either. Hold
// exactly the verified bytes, not paths that will be reopened during seeding.
pub(super) fn checked_seed() -> Vec<(PathBuf, String)> {
    let root = scratch().join("seed");
    assert_eq!(
        root,
        PathBuf::from(std::env::var_os("MEMRY_BENCH_VAULT").unwrap())
    );
    assert!(root.symlink_metadata().unwrap().is_dir());
    let root = root.canonicalize().unwrap();
    let golden: Value =
        serde_json::from_str(include_str!("../../../xtask/tests/golden/bulk-notes.json")).unwrap();
    let case = golden["cases"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["seed"] == 42 && c["count"] == NOTES && c["first"] == NOTES)
        .unwrap();
    let files = case["files"].as_array().unwrap();
    assert_eq!(files.len(), NOTES);
    files
        .iter()
        .map(|line| {
            let (hash, relative) = line.as_str().unwrap().split_once("  ").unwrap();
            let path = root.join(relative);
            assert_eq!(path.canonicalize().unwrap(), path);
            let meta = path.metadata().unwrap();
            assert!(meta.is_file() && meta.len() <= 1024 * 1024);
            let bytes = std::fs::read(path).unwrap();
            assert_eq!(hex::encode(Sha256::digest(&bytes)), hash, "not seed1k");
            (PathBuf::from(relative), String::from_utf8(bytes).unwrap())
        })
        .collect()
}

async fn snapshots(driver: &SyncDriver) -> usize {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(600);
    let round = tokio::time::timeout_at(deadline, driver.final_snapshots(deadline))
        .await
        .expect("snapshot deadline");
    assert_eq!(round.dropped, 0, "{round:?}");
    assert_eq!(round.requeued, 0, "{round:?}");
    round.pushed
}

fn scratch() -> PathBuf {
    PathBuf::from(std::env::var_os("MEMRY_PERF_SYNC_DIR").expect("run-sync-pass.mjs"))
}

fn device_dir() -> tempfile::TempDir {
    tempfile::tempdir_in(scratch()).unwrap()
}

#[test]
fn interrupted_devices_stay_in_wrapper_scratch() {
    if std::env::var_os("MEMRY_SYNC_SCRATCH_CHILD").is_some() {
        let sender = device_dir();
        let receiver = vault_env::env_in_dir(device_dir(), "vault", |_| None);
        std::fs::write(sender.path().join("sender"), []).unwrap();
        receiver.write("receiver.md", "receiver");
        // Simulate interruption: neither TempDir destructor runs.
        std::process::exit(17);
    }
    let root = tempfile::tempdir().unwrap();
    let scratch = tempfile::tempdir_in(root.path()).unwrap();
    let cargo = tempfile::tempdir_in(root.path()).unwrap();
    let status = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "first::interrupted_devices_stay_in_wrapper_scratch",
        ])
        .env("MEMRY_SYNC_SCRATCH_CHILD", "1")
        .env("MEMRY_PERF_SYNC_DIR", scratch.path())
        .env("TMPDIR", cargo.path())
        .env("TMP", cargo.path())
        .env("TEMP", cargo.path())
        .status()
        .unwrap();
    assert_eq!(status.code(), Some(17));
    let devices: Vec<_> = scratch
        .path()
        .read_dir()
        .unwrap()
        .map(|e| e.unwrap().path())
        .collect();
    assert!(devices.iter().any(|dir| dir.join("sender").is_file()));
    assert!(
        devices
            .iter()
            .any(|dir| dir.join("vault/receiver.md").is_file())
    );
    scratch.close().unwrap();
    assert_eq!(cargo.path().read_dir().unwrap().count(), 0);
}

async fn populate(
    server: &mut Server,
    files: &[(PathBuf, String)],
) -> BTreeMap<String, (String, String)> {
    let dir = device_dir();
    let a = Device::new(server, 0, dir.path());
    assert_eq!(a.seed(files), NOTES);
    let driver = a.driver().await;
    push_all(&a, &driver).await;
    assert_eq!(snapshots(&driver).await, NOTES);
    assert_eq!(a.outbox(), 0);
    assert_eq!(
        a.count(
            "SELECT COUNT(*) FROM sync_items i JOIN note_body_sync b ON i.item_id = b.note_id
             WHERE i.item_type = 'note' AND i.deleted_at IS NULL AND b.last_rejected_at IS NULL
               AND b.last_snapshot_at IS NOT NULL AND b.last_confirmed_at >= b.last_snapshot_at
               AND b.last_confirmed_at >= MAX(COALESCE(b.last_sent_at, 0), COALESCE(b.last_failed_at, 0))"
        ),
        NOTES as i64
    );
    let source = a.contents();
    assert_eq!(source.len(), NOTES);
    assert_eq!(
        server.snapshotted_notes(VAULT),
        source.keys().cloned().collect::<Vec<_>>()
    );
    source
}

async fn receive(b: &Device, disk: &vault_env::Env) -> (SyncDriver, usize) {
    let observer = DiskObserver::new(disk.tier.clone(), disk.vault.clone(), b.core.clone());
    let config = DriverConfig {
        vault_root: Some(disk.vault.clone()),
        own_writes: Some(disk.tier.own_files()),
        crdt_flush: Some(NoteBodyFlush::new(tokio::runtime::Handle::current())),
        ..DriverConfig::desktop()
    };
    let driver = b
        .core
        .sync_driver(
            b.session.clone(),
            Arc::new(super::Online),
            config,
            b.seeds(),
            vec![Arc::new(observer)],
        )
        .await
        .unwrap();
    assert!(driver.needs_first_sync().await.unwrap());
    let hold = disk.session.current().unwrap().first_sync.hold();
    let first = driver
        .first_sync(Arc::new(SilentInitialSync))
        .await
        .unwrap()
        .expect("not paused");
    drop(hold);
    assert!(!driver.needs_first_sync().await.unwrap());
    assert!(first.first_sync.elevated, "bootstrap session unavailable");
    assert_eq!(first.first_sync.metadata_corrupt, 0);
    assert!(first.first_sync.bodies.stopped.is_empty());
    let mut passes = first.passes.into_iter().peekable();
    for n in 1..=500 {
        let report = match passes.next() {
            Some(report) => report,
            None => pass(&driver).await,
        };
        assert_eq!(report.error(), None, "{report:?}");
        assert_eq!(report.final_state, SyncState::Idle);
        assert_eq!(report.pull.corrupt, 0);
        if passes.peek().is_some() || report.pull.has_more || report.bodies_left {
            continue;
        }
        assert!(disk.tier.flush(Duration::from_secs(120)));
        let owed = b
            .core
            .db_handle()
            .call_blocking(|conn| body_debt::owed(conn))
            .unwrap();
        if owed.is_empty() && b.outbox() == 0 && snapshots(&driver).await == 0 {
            assert!(disk.tier.pending_writebacks().is_empty());
            assert!(b.core.note_files().owed_file_bodies().unwrap().is_empty());
            assert_eq!(b.notes(), NOTES as i64);
            return (driver, n);
        }
    }
    panic!("receiver never settled")
}

pub(super) async fn sample(files: &[(PathBuf, String)], run: usize) -> Value {
    let scratch = scratch();
    let mut server = Server::start_with_env(&[
        ("MEMRY_PERF_SYNC", "1"),
        ("DEVICES", "2"),
        ("TMPDIR", scratch.to_str().unwrap()),
    ]);
    let source = populate(&mut server, files).await;
    let mut disk = vault_env::env_in_dir(device_dir(), "vault", |store| {
        Device::sign_in(&server, 1, &store);
        Some(NotesIdentity::new(store))
    });
    disk.open();
    disk.facts_until(vault_env::indexed);
    let b = Device::on(
        &server,
        1,
        disk.vault.clone(),
        disk.core(),
        disk.tier.store(),
    );
    assert!(disk.rows().is_empty());

    let started = Instant::now();
    let (_driver, passes) = receive(&b, &disk).await;
    let pass_ms = started.elapsed().as_secs_f64() * 1000.0;

    assert!(
        b.contents() == source,
        "note identity, path or body mismatch"
    );
    let rows = disk.rows();
    assert_eq!(rows.len(), NOTES);
    for (id, path) in rows {
        let (expected, _) = &source[&id];
        assert_eq!(&path, expected);
        assert!(
            !split_frontmatter_block(&disk.read(&path))
                .body
                .trim()
                .is_empty()
        );
    }
    println!("B's first sync, run {run}: {NOTES} notes in {pass_ms:.0} ms over {passes} passes");
    serde_json::json!({ "passMs": pass_ms.round(), "notesPresent": source.len() })
}

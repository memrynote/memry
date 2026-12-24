//! A lock or an unlock pulled from another device while a write-back writes the note's file
//! (#5924): the pulled reconcile waits for the pass to write and stamp the file, as a lock change
//! of this device does (`consumer/tests/lock_window.rs`), so once both are done the file's mode
//! and baseline match the lock. Through the sync observer, as a committed page reaches it.

use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use memry_core::domain::vault_locks::TargetKind;
use memry_core::sync::driver::{AppliedOutcome, AppliedRecord, ApplyObserver};

use super::{Fixture, Keep, Outcome, Pass, fixture};
use crate::locks::Locks;
use crate::sync::disk::DiskObserver;
use crate::vault::consumer::VaultTier;

const FILE: &str = "Plan.md";
const PULLED: &str = "From the other device.";

fn read_only(f: &Fixture) -> bool {
    std::fs::metadata(f.root.join(FILE))
        .unwrap()
        .permissions()
        .readonly()
}

/// The tier the vault's sync observer holds, its rows open on the fixture's vault, and a pass
/// over those rows, as the open vault runs them.
fn tier_and_pass(f: &Fixture) -> (Arc<VaultTier>, Pass) {
    let tier = VaultTier::new(f.store.clone());
    let rows = tier.rows();
    let session = rows.open(&f.root, f.vault.clone()).unwrap();
    let pass = Pass::new(
        f.root.clone(),
        f.vault.clone(),
        rows,
        session,
        f.echo.clone(),
        f.vault.app_settings(f.store.clone()).ok(),
        f.own_files.clone(),
        f.store.clone(),
    );
    (tier, pass)
}

/// Another device's lock change as a pull applies it, on the driver's thread: the row, then the
/// observer told of the committed page.
fn pull_lock(f: &Fixture, tier: &Arc<VaultTier>, id: &str, locked: bool) -> JoinHandle<()> {
    let observer = DiskObserver::new(tier.clone(), f.root.clone(), f.vault.clone());
    let (vault, id) = (f.vault.clone(), id.to_owned());
    std::thread::spawn(move || {
        vault
            .locks()
            .set(TargetKind::Note, &id, locked, "device-b")
            .unwrap();
        observer.records_applied(&[AppliedRecord {
            item_type: "vault_lock".into(),
            item_id: id,
            outcome: AppliedOutcome::Updated,
            conflicts: Vec::new(),
            title_before: None,
        }]);
    })
}

/// Runs the pass with the pull inside its write: started after the new file is written aside,
/// and let run until it is done or waits for the rows' lane.
fn pass_with_pull(f: &Fixture, tier: &Arc<VaultTier>, pass: &Pass, id: &str, locked: bool) {
    let rows = tier.rows();
    let mut pulled = None;
    let outcome = pass.run_checked(id, &mut || {
        let handle = pull_lock(f, tier, id, locked);
        while !handle.is_finished() && rows.waiting() == 0 {
            std::thread::yield_now();
        }
        pulled = Some(handle);
    });
    pulled.expect("the pass wrote").join().unwrap();
    assert!(matches!(outcome, Outcome::Wrote { .. }), "{outcome:?}");
    assert!(f.read(FILE).contains(PULLED), "{}", f.read(FILE));
}

/// Trace 1 of #5924: the pass sees the note locked and clears the file's read-only bit; the
/// pulled unlock frees the file and drops its baseline; the pass then made the file read-only
/// again and recorded a baseline for a note no lock covers.
#[test]
fn a_pulled_unlock_during_a_write_back_leaves_the_file_free() {
    let mut f = fixture();
    let id = f.adopt(FILE, "Locked text.\n");
    f.vault
        .locks()
        .set(TargetKind::Note, &id, true, "device-b")
        .unwrap();
    Locks::new(&f.root, &f.vault).reconcile().unwrap();
    assert!(read_only(&f));
    let (tier, pass) = tier_and_pass(&f);
    f.paragraph_from_sync(&id, PULLED);

    pass_with_pull(&f, &tier, &pass, &id, false);

    let locks = f.vault.locks();
    assert!(!locks.is_note_locked(&id, None).unwrap());
    assert!(!read_only(&f), "the unlocked file was made read-only again");
    assert!(locks.baseline(&id).unwrap().is_none(), "a stale baseline");
    assert!(locks.file_modes().unwrap().is_empty());
}

/// Trace 2 of #5924: the pass sees the note unlocked and writes a new file; the pulled lock
/// protected the file the write was about to replace and took its text as the baseline, so the
/// new file stayed writable and an outside edit would be reverted to the replaced text.
#[test]
fn a_pulled_lock_during_a_write_back_protects_the_written_file() {
    let mut f = fixture();
    let id = f.adopt(FILE, "Free text.\n");
    let (tier, pass) = tier_and_pass(&f);
    f.paragraph_from_sync(&id, PULLED);

    pass_with_pull(&f, &tier, &pass, &id, true);

    let written = f.read(FILE);
    assert!(read_only(&f), "the written file is not protected");
    let baseline = f.vault.locks().baseline(&id).unwrap().expect("a baseline");
    assert_eq!(baseline.content, written);
}

#[test]
fn a_pulled_lock_after_staging_blocks_the_task_status_rename() {
    let (f, id, _, _) = super::task_status::pending();
    let original = f.read(FILE);
    let (tier, pass) = tier_and_pass(&f);
    let rows = tier.rows();
    let mut pulled = None;
    let outcome = pass.run_checked(&id, &mut || {
        let handle = pull_lock(&f, &tier, &id, true);
        let deadline = Instant::now() + Duration::from_secs(5);
        while rows.waiting() == 0 {
            assert!(
                !handle.is_finished() && Instant::now() < deadline,
                "the sync observer did not wait on the write-back lane"
            );
            std::thread::yield_now();
        }
        pulled = Some(handle);
    });
    pulled.expect("a staged write").join().unwrap();
    assert_eq!(outcome, Outcome::Kept(Keep::FileChanged));
    assert_eq!(f.read(FILE), original);
    assert!(read_only(&f));
    assert_eq!(
        f.vault.locks().baseline(&id).unwrap().unwrap().content,
        original
    );
    assert!(f.vault.note_files().owes_task_status(&id).unwrap());
    pull_lock(&f, &tier, &id, false).join().unwrap();
    assert!(matches!(pass.run(&id), Outcome::Wrote { .. }));
    assert_eq!(f.read(FILE), original.replace("Not started", "In Progress"));
    assert!(!f.vault.note_files().owes_task_status(&id).unwrap());
}

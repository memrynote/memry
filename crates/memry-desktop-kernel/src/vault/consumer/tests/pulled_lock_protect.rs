//! A file a lock covers, protected while another device lifts the lock (#5924, REVIEW-6038,
//! #6041): the pulled reconcile waits for the consumer's protect, so a lock lifted between the
//! protect's lock read and its chmod never leaves the file read-only (Electron #5910, "a protect
//! in flight when the lock lifts leaves the file writable").

use std::sync::{Arc, Mutex};

use memry_core::domain::vault_locks::TargetKind;
use memry_core::sync::driver::{AppliedOutcome, AppliedRecord, ApplyObserver};

use super::*;
use crate::locks::{LOCK_READ, Locks};
use crate::sync::disk::DiskObserver;
use crate::vault::consumer::VaultTier;
use crate::vault::file_types::FileType;

/// Applies `event` while another device's unlock of `target` is pulled from inside its protect,
/// between the lock read and the chmod; the step, once the pull is done.
fn pulled_off_during(f: &Fixture, kind: TargetKind, target: &str, event: VaultEvent) -> Step {
    let tier = VaultTier::new(f.store.clone());
    let rows = tier.rows();
    let session = rows.open(&f.root, f.vault.clone()).unwrap();
    let applier = applier(&f.root, &f.vault, &f.store, &rows, f.identity.clone());
    Locks::new(&f.root, &f.vault)
        .set(&rows, session, kind, target, true, "device-a")
        .unwrap();

    // Another device's unlock as a pull applies it: the row, then the observer told of the page.
    let observer = DiskObserver::new(tier.clone(), f.root.clone(), f.vault.clone());
    let (vault, target) = (f.vault.clone(), target.to_owned());
    let mut pull = Some(move || {
        vault.locks().set(kind, &target, false, "device-b").unwrap();
        observer.records_applied(&[AppliedRecord {
            item_type: "vault_lock".into(),
            item_id: target,
            outcome: AppliedOutcome::Updated,
            conflicts: Vec::new(),
            title_before: None,
        }]);
    });
    let pulled = Arc::new(Mutex::new(None));
    let (held, waiting) = (pulled.clone(), rows.clone());
    LOCK_READ.set(Some(Box::new(move || {
        let Some(pull) = pull.take() else {
            return;
        };
        let handle = std::thread::spawn(pull);
        while !handle.is_finished() && waiting.waiting() == 0 {
            std::thread::yield_now();
        }
        *held.lock().unwrap() = Some(handle);
    })));

    let step = applier.apply(event);
    LOCK_READ.set(None);
    let handle = pulled.lock().unwrap().take();
    handle.expect("the protect read the lock").join().unwrap();
    assert!(f.vault.locks().list().unwrap().folders.is_empty());
    assert!(f.vault.locks().list().unwrap().notes.is_empty());
    step
}

fn writable(f: &Fixture, rel: &str) -> bool {
    !std::fs::metadata(f.root.join(rel))
        .unwrap()
        .permissions()
        .readonly()
}

fn image(rel: &str, f: &Fixture) -> VaultEvent {
    VaultEvent::Added {
        path: rel.into(),
        file_type: FileType::Image,
        size: std::fs::metadata(f.root.join(rel)).unwrap().len(),
        modified_ms: 0,
        content_hash: None,
    }
}

#[test]
fn a_lock_pulled_off_during_an_attachments_protect_leaves_it_writable() {
    let f = fixture();
    let id = f.note();
    let photo = format!("attachments/{id}/photo.png");
    f.write(&photo, "bytes");

    let event = VaultEvent::AttachmentFound {
        path: photo.clone(),
    };
    let step = pulled_off_during(&f, TargetKind::Note, &id, event);

    assert_eq!(step, Step::Done);
    assert!(
        writable(&f, &photo),
        "the unlocked note's attachment stays read-only"
    );
    assert!(f.vault.locks().file_modes().unwrap().is_empty());
}

#[test]
fn a_folder_lock_pulled_off_during_a_dropped_files_protect_leaves_it_writable() {
    let f = fixture();
    f.write("Archive/img.png", "bytes");

    let step = pulled_off_during(
        &f,
        TargetKind::Folder,
        "Archive",
        image("Archive/img.png", &f),
    );

    assert_eq!(step, Step::Done);
    assert!(
        writable(&f, "Archive/img.png"),
        "the unlocked folder's file stays read-only"
    );
    assert!(f.vault.locks().file_modes().unwrap().is_empty());
}

/// A change lets go of the lane to wait for typing, and protects under the one it takes again.
#[test]
fn a_folder_lock_pulled_off_during_a_replaced_files_protect_leaves_it_writable() {
    let f = fixture();
    f.write("Archive/img.png", "bytes");
    assert_eq!(f.applier.apply(image("Archive/img.png", &f)), Step::Done);
    let id = f.row("Archive/img.png").expect("a row").note_id;
    // Replaced outside: a new file renamed over the one the row names.
    let staged = f.root.join("img.tmp");
    std::fs::write(&staged, "replaced bytes").unwrap();
    std::fs::rename(&staged, f.root.join("Archive/img.png")).unwrap();

    let event = VaultEvent::Changed {
        note_id: id,
        path: "Archive/img.png".into(),
        content_hash: None,
        size: 14,
        modified_ms: i64::MAX,
    };
    let step = pulled_off_during(&f, TargetKind::Folder, "Archive", event);

    assert_eq!(step, Step::Done);
    assert!(
        writable(&f, "Archive/img.png"),
        "the unlocked folder's file stays read-only"
    );
    assert!(f.vault.locks().file_modes().unwrap().is_empty());
}

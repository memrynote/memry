//! A file in a locked note's attachments, protected while another device lifts the lock (#5924,
//! REVIEW-6038): the pulled reconcile waits for the consumer's protect, so a lock lifted between
//! the protect's lock read and its chmod never leaves the file read-only (Electron #5910, "a
//! protect in flight when the lock lifts leaves the file writable").

use std::sync::{Arc, Mutex};

use memry_core::domain::vault_locks::TargetKind;
use memry_core::sync::driver::{AppliedOutcome, AppliedRecord, ApplyObserver};

use super::*;
use crate::locks::{LOCK_READ, Locks};
use crate::sync::disk::DiskObserver;
use crate::vault::consumer::VaultTier;

#[test]
fn a_lock_pulled_off_during_an_attachments_protect_leaves_it_writable() {
    let f = fixture();
    let tier = VaultTier::new(f.store.clone());
    let rows = tier.rows();
    let session = rows.open(&f.root, f.vault.clone()).unwrap();
    let applier = applier(&f.root, &f.vault, &f.store, &rows, f.identity.clone());
    let id = f.note();
    Locks::new(&f.root, &f.vault)
        .set(&rows, session, TargetKind::Note, &id, true, "device-a")
        .unwrap();
    let photo = format!("attachments/{id}/photo.png");
    f.write(&photo, "bytes");

    // Another device's unlock as a pull applies it: the row, then the observer told of the page.
    let observer = DiskObserver::new(tier.clone(), f.root.clone(), f.vault.clone());
    let (vault, note) = (f.vault.clone(), id.clone());
    let mut pull = Some(move || {
        vault
            .locks()
            .set(TargetKind::Note, &note, false, "device-b")
            .unwrap();
        observer.records_applied(&[AppliedRecord {
            item_type: "vault_lock".into(),
            item_id: note,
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

    let step = applier.apply(VaultEvent::AttachmentFound {
        path: photo.clone(),
    });
    LOCK_READ.set(None);
    let handle = pulled.lock().unwrap().take();
    handle.expect("the protect read the lock").join().unwrap();

    assert_eq!(step, Step::Done);
    assert!(!f.vault.locks().is_note_locked(&id, None).unwrap());
    let read_only = std::fs::metadata(f.root.join(&photo))
        .unwrap()
        .permissions()
        .readonly();
    assert!(!read_only, "the unlocked note's attachment stays read-only");
    assert!(f.vault.locks().file_modes().unwrap().is_empty());
}

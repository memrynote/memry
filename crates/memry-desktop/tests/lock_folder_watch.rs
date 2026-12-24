//! A file added, replaced or moved in outside the app under a locked folder is read-only at once,
//! as Electron's watcher makes every add and change it did not cause (`watcher.ts`
//! `handleFileAdd`/`handleFileChange`, `protectLockedFile`), over a real session, tier, watcher,
//! `data.db` and vault files. Notes are no exception: Electron protects a locked folder's
//! markdown files as it does any other.

use std::fs;

use memry_core::domain::vault_locks::TargetKind;

use crate::lock_attachment_watch::{replace_outside, write};
use crate::lock_outside_edits::until;
use crate::lock_service::{NOTE, guarded, lock, read_only, reopen};
use crate::vault_env::Env;

/// An open vault with the folder `Archive` locked and `Free` not.
fn opened() -> Env {
    let (mut e, _) = guarded(&[("Archive/Old.md", NOTE), ("Free/Plan.md", NOTE)]);
    lock(&e, TargetKind::Folder, "Archive");
    reopen(&mut e);
    e
}

#[test]
fn a_file_dropped_into_a_locked_folder_is_read_only_at_once() {
    let e = opened();

    for rel in [
        "Free/img.png",
        "Archive/img.png",
        "Archive/New.md",
        "Archive/data.xyz",
    ] {
        write(&e, rel);
    }

    for rel in ["Archive/img.png", "Archive/New.md", "Archive/data.xyz"] {
        until(&format!("{rel} is read-only"), || read_only(&e, rel));
    }
    assert!(
        !read_only(&e, "Free/img.png"),
        "an unlocked folder's file was protected"
    );
}

#[test]
fn a_file_in_a_locked_folder_replaced_outside_is_read_only_again() {
    let mut e = opened();
    write(&e, "Archive/img.png");
    reopen(&mut e);
    assert!(read_only(&e, "Archive/img.png"), "the open protects it");

    replace_outside(&e, "Archive/img.png");

    until("the replaced file is read-only", || {
        read_only(&e, "Archive/img.png")
    });
}

#[test]
fn a_file_moved_into_a_locked_folder_is_read_only_at_once() {
    let mut e = opened();
    write(&e, "Free/img.png");
    reopen(&mut e);
    assert!(!read_only(&e, "Free/img.png"));

    fs::rename(
        e.vault.join("Free/img.png"),
        e.vault.join("Archive/img.png"),
    )
    .unwrap();

    until("the moved-in file is read-only", || {
        read_only(&e, "Archive/img.png")
    });
}

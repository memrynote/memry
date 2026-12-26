//! A file added or replaced outside the app in a locked note's attachments folder is read-only
//! at once, as Electron's locked attachments watch makes it (`vault-locks/attachment-watch.ts`,
//! #2815, #5910), over a real session, tier, watcher, `data.db` and vault files. The vault
//! watcher indexes nothing under `attachments/`, so only the lock owner looks at it.

use std::fs;

use memry_core::domain::vault_locks::TargetKind;

use crate::lock_outside_edits::until;
use crate::lock_service::{NOTE, guarded, lock, read_only, reopen};
use crate::notes_link_rewrite::id_at;
use crate::vault_env::Env;

/// An open vault with `Plan.md` locked and `Free.md` not; their ids.
fn opened() -> (Env, String, String) {
    let (mut e, _) = guarded(&[("Plan.md", NOTE), ("Free.md", NOTE)]);
    let locked = id_at(&e, "Plan.md");
    let free = id_at(&e, "Free.md");
    lock(&e, TargetKind::Note, &locked);
    reopen(&mut e);
    (e, locked, free)
}

pub(crate) fn write(e: &Env, rel: &str) {
    let path = e.vault.join(rel);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, b"bytes").unwrap();
}

#[test]
fn a_file_dropped_into_a_locked_notes_attachments_is_read_only_at_once() {
    let (e, locked, free) = opened();
    let photo = format!("attachments/{locked}/photo.png");
    let other = format!("attachments/{free}/photo.png");

    write(&e, &other);
    write(&e, &photo);

    until("the dropped file is read-only", || read_only(&e, &photo));
    assert!(
        !read_only(&e, &other),
        "an unlocked note's file was protected"
    );
}

#[test]
fn a_locked_attachment_replaced_outside_is_read_only_again() {
    let (mut e, locked, _) = opened();
    let photo = format!("attachments/{locked}/photo.png");
    write(&e, &photo);
    reopen(&mut e);
    assert!(read_only(&e, &photo), "the open protects it");

    replace_outside(&e, &photo);

    until("the replaced file is read-only", || read_only(&e, &photo));
}

/// A folder moved in whole reports itself, not its files.
#[test]
fn the_files_of_a_locked_notes_attachments_folder_moved_in_are_read_only() {
    let (e, locked, _) = opened();
    let outside = e.vault.parent().unwrap().join("staging");
    fs::create_dir_all(&outside).unwrap();
    fs::write(outside.join("scan.pdf"), b"bytes").unwrap();
    fs::create_dir_all(e.vault.join("attachments")).unwrap();

    fs::rename(&outside, e.vault.join(format!("attachments/{locked}"))).unwrap();

    let scan = format!("attachments/{locked}/scan.pdf");
    until("the moved-in file is read-only", || read_only(&e, &scan));
}

/// A tool that replaces the read-only file at `rel`: a new one written beside it, renamed over
/// it.
pub(crate) fn replace_outside(e: &Env, rel: &str) {
    let staged = e.vault.parent().unwrap().join("replaced.tmp");
    let target = e.vault.join(rel);
    fs::write(&staged, b"replaced").unwrap();
    assert!(!fs::metadata(&staged).unwrap().permissions().readonly());

    // Windows refuses a rename over a read-only file, so there the lock holds. A tool that
    // forces it clears the attribute first; the watch may protect the file again before the
    // rename lands, so the tool tries again.
    #[cfg(windows)]
    {
        let refused = fs::rename(&staged, &target).unwrap_err();
        assert_eq!(refused.kind(), std::io::ErrorKind::PermissionDenied);
        assert_eq!(fs::read(&target).unwrap(), b"bytes");
    }
    until("the tool replaces the file", || {
        #[cfg(windows)]
        {
            let mut permissions = fs::metadata(&target).unwrap().permissions();
            #[allow(clippy::permissions_set_readonly_false)]
            permissions.set_readonly(false);
            fs::set_permissions(&target, permissions).unwrap();
        }
        fs::rename(&staged, &target).is_ok()
    });
    assert_eq!(fs::read(&target).unwrap(), b"replaced");
}

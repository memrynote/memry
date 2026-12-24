//! Stage B folder recovery confirmation, settlement, kept-note preservation, stale-marker
//! exclusion, and Linux no-trash mount proofs (#3813).

#![cfg(any(target_os = "linux", target_os = "macos"))]

#[allow(unused_imports)]
use crate::vault_env;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use memry_core::domain::notes::app_move::BeginError;
use memry_core::seams::secure_store::SecureStore;
use memry_desktop::notes::error::NotesError;
use memry_desktop::notes::folder_delete::{FolderDeleteOutcome, FolderRecoveryOutcome};
use memry_desktop::vault::consumer::{Applied, ChangeSource};
use vault_env::indexed;

use crate::notes_folder_move::{
    Work, armed, live_folder_records, row_facts, rows, slots, work_with,
};

fn no_bin(_: &Path) -> Result<(), String> {
    Err("no bin".to_owned())
}

fn pending_deletes(e: &vault_env::Env, store: &Arc<dyn SecureStore>) -> usize {
    let writer = e.core().notes_writer(store.clone()).unwrap();
    writer.pending_folder_deletes().unwrap().len()
}

fn removed(id: &str, path: &str) -> Applied {
    Applied::Removed {
        note_id: id.to_owned(),
        path: path.to_owned(),
        source: ChangeSource::App,
    }
}

#[test]
fn cancel_drops_receipt_and_replay_or_vault_close_expires_token() {
    let Work {
        mut e,
        notes,
        store,
        ..
    } = work_with(no_bin);
    notes.register(&e.session);
    let open = e.session.current().unwrap();
    fs::write(e.vault.join("Work/unindexed.bin"), b"keep me").unwrap();

    let offer = notes.delete_folder_with_recovery(&open, "Work").unwrap();
    let FolderDeleteOutcome::NeedsRecovery {
        token,
        folder,
        recovery_root,
    } = offer
    else {
        panic!("expected NeedsRecovery, got {offer:?}");
    };
    assert_eq!(folder, "Work");
    assert_eq!(recovery_root, ".memry/folder-recovery");
    assert!(!e.vault.join(".memry/folder-recovery").exists());
    assert_eq!(pending_deletes(&e, &store), 0);

    notes.cancel_folder_recovery(&token);
    assert!(e.vault.join("Work/Sub/Deep.md").is_file());
    assert_eq!(
        fs::read(e.vault.join("Work/unindexed.bin")).unwrap(),
        b"keep me"
    );
    assert!(!e.vault.join(".memry/folder-recovery").exists());
    assert!(matches!(
        notes.confirm_folder_recovery(&open, &token),
        Err(NotesError::FolderRecoveryExpired)
    ));

    // A second offer is cleared when the vault closes.
    let FolderDeleteOutcome::NeedsRecovery { token: token2, .. } =
        notes.delete_folder_with_recovery(&open, "Work").unwrap()
    else {
        panic!("expected second NeedsRecovery");
    };
    drop(open);
    e.close();
    e.open();
    e.facts_until(indexed);
    armed(&mut e);
    let open2 = e.session.current().unwrap();
    assert!(matches!(
        notes.confirm_folder_recovery(&open2, &token2),
        Err(NotesError::FolderRecoveryExpired)
    ));
}

#[test]
fn confirm_moves_tree_settles_db_and_survives_restart_unindexed() {
    let Work {
        mut e,
        notes,
        store,
        plan,
        deep,
        doc,
    } = work_with(no_bin);
    let open = e.session.current().unwrap();
    fs::write(e.vault.join("Work/Sub/unindexed.bin"), b"outside index").unwrap();

    let FolderDeleteOutcome::NeedsRecovery { token, .. } =
        notes.delete_folder_with_recovery(&open, "Work").unwrap()
    else {
        panic!("expected NeedsRecovery");
    };
    e.drain();

    let outcome = notes.confirm_folder_recovery(&open, &token).unwrap();
    let FolderRecoveryOutcome::Moved { path } = outcome else {
        panic!("expected Moved, got {outcome:?}");
    };
    let retained = PathBuf::from(&path);
    assert!(!e.vault.join("Work").exists());
    assert!(retained.starts_with(e.vault.join(".memry/folder-recovery")));
    assert_eq!(
        fs::read(retained.join("Sub/unindexed.bin")).unwrap(),
        b"outside index"
    );
    assert!(retained.join("Sub/Deep.md").is_file());
    assert!(retained.join(".folder.md").is_file());

    assert_eq!(rows(&e), []);
    assert_eq!(live_folder_records(&e), []);
    assert_eq!(slots(&e), []);
    assert_eq!(pending_deletes(&e, &store), 0);

    let mut expected = vec![
        removed(&plan, "Work/Plan.md"),
        removed(&deep, "Work/Sub/Deep.md"),
        removed(&doc, "Work/Doc.pdf"),
    ];
    expected.sort_by_key(|fact| format!("{fact:?}"));
    assert_eq!(row_facts(&mut e), expected);

    // One-use token cannot be replayed.
    assert!(matches!(
        notes.confirm_folder_recovery(&open, &token),
        Err(NotesError::FolderRecoveryExpired)
    ));

    // Reopen vault: recovered folder stays intact and unindexed.
    drop(open);
    e.close();
    e.open();
    e.facts_until(indexed);
    armed(&mut e);
    assert!(rows(&e).is_empty());
    assert!(live_folder_records(&e).is_empty());
    assert!(retained.join("Sub/Deep.md").is_file());
    assert_eq!(
        fs::read(retained.join("Sub/unindexed.bin")).unwrap(),
        b"outside index"
    );
}

#[test]
fn stale_os_trash_markers_block_confirm_before_touching_disk() {
    // v1 marker blocks confirm with Unsettled.
    {
        let Work {
            e, notes, store, ..
        } = work_with(no_bin);
        let open = e.session.current().unwrap();
        let FolderDeleteOutcome::NeedsRecovery { token, .. } =
            notes.delete_folder_with_recovery(&open, "Work").unwrap()
        else {
            panic!("expected NeedsRecovery");
        };
        let writer = e.core().notes_writer(store.clone()).unwrap();
        writer.begin_folder_delete("Work", &[]).unwrap();

        let refused = notes.confirm_folder_recovery(&open, &token);
        assert!(
            matches!(refused, Err(NotesError::MovePending(BeginError::Unsettled))),
            "{refused:?}"
        );
        assert!(e.vault.join("Work/Plan.md").is_file());
        assert!(!e.vault.join(".memry/folder-recovery").exists());
    }

    // Unreadable v2 marker blocks confirm with Unreadable.
    {
        let Work { e, notes, .. } = work_with(no_bin);
        let open = e.session.current().unwrap();
        let FolderDeleteOutcome::NeedsRecovery { token, .. } =
            notes.delete_folder_with_recovery(&open, "Work").unwrap()
        else {
            panic!("expected NeedsRecovery");
        };
        e.core()
            .db_handle()
            .call_blocking(|conn| {
                conn.execute(
                    "INSERT INTO meta (key, value) VALUES (?1, ?2)",
                    ("notes.folder_delete.v1:Work", r#"{"version": 2}"#),
                )
                .unwrap();
                Ok(())
            })
            .unwrap();

        let refused = notes.confirm_folder_recovery(&open, &token);
        assert!(
            matches!(
                refused,
                Err(NotesError::MovePending(BeginError::Unreadable(_)))
            ),
            "{refused:?}"
        );
        assert!(e.vault.join("Work/Plan.md").is_file());
        assert!(!e.vault.join(".memry/folder-recovery").exists());
    }
}

#[test]
fn kept_note_bodies_are_written_into_retained_folder_and_settled() {
    let Work {
        mut e,
        notes,
        store,
        plan,
        ..
    } = work_with(no_bin);
    let open = e.session.current().unwrap();

    // Turn Work/Plan.md into a kept note: remove its disk file and clear content_hash while
    // keeping its CRDT body in the database.
    fs::remove_file(e.vault.join("Work/Plan.md")).unwrap();
    e.core()
        .db_handle()
        .call_blocking({
            let plan = plan.clone();
            move |conn| {
                conn.execute(
                    "UPDATE note_files SET content_hash = NULL WHERE note_id = ?1",
                    [&plan],
                )
                .unwrap();
                Ok(())
            }
        })
        .unwrap();

    let FolderDeleteOutcome::NeedsRecovery { token, .. } =
        notes.delete_folder_with_recovery(&open, "Work").unwrap()
    else {
        panic!("expected NeedsRecovery");
    };
    let FolderRecoveryOutcome::Moved { path } =
        notes.confirm_folder_recovery(&open, &token).unwrap()
    else {
        panic!("expected Moved");
    };
    let retained = PathBuf::from(&path);
    assert!(!e.vault.join("Work").exists());
    assert!(
        retained.join("Plan.md").is_file(),
        "kept note body must be materialized in retained folder"
    );
    assert_eq!(rows(&e), []);
    assert_eq!(pending_deletes(&e, &store), 0);

    drop(open);
    e.close();
    e.open();
    e.facts_until(indexed);
    armed(&mut e);
    assert!(rows(&e).is_empty());
    assert!(retained.join("Plan.md").is_file());
}

#[test]
fn unsafe_and_protected_folders_never_offer_or_confirm_recovery() {
    use std::os::unix::fs::symlink;

    // 1. Symlink inside folder suppresses recovery offer.
    {
        let Work { e, notes, .. } = work_with(no_bin);
        let open = e.session.current().unwrap();
        symlink(e.vault.join("Work/Plan.md"), e.vault.join("Work/link.md")).unwrap();
        let refused = notes.delete_folder_with_recovery(&open, "Work");
        assert!(
            matches!(refused, Err(NotesError::TrashUnavailable(_))),
            "{refused:?}"
        );
        assert!(!e.vault.join(".memry/folder-recovery").exists());
    }

    // 2. Outside edit between refusal and confirm refuses without moving.
    {
        let Work {
            e, notes, store, ..
        } = work_with(no_bin);
        let open = e.session.current().unwrap();
        let FolderDeleteOutcome::NeedsRecovery { token, .. } =
            notes.delete_folder_with_recovery(&open, "Work").unwrap()
        else {
            panic!("expected NeedsRecovery");
        };
        fs::write(e.vault.join("Work/late.txt"), b"edited after refusal").unwrap();
        assert!(notes.confirm_folder_recovery(&open, &token).is_err());
        assert!(e.vault.join("Work/Plan.md").is_file());
        assert_eq!(pending_deletes(&e, &store), 0);
        assert!(!e.vault.join(".memry/folder-recovery").exists());
    }

    // 3. Partial trash (went > 0) suppresses recovery offer.
    {
        fn part_bin(path: &Path) -> Result<(), String> {
            let plan = path.join("Plan.md");
            fs::rename(
                &plan,
                path.parent()
                    .unwrap()
                    .parent()
                    .unwrap()
                    .join("trash-partial-Plan.md"),
            )
            .map_err(|error| error.to_string())?;
            Err("partial".to_owned())
        }
        let Work { e, notes, .. } = work_with(part_bin);
        let open = e.session.current().unwrap();
        let refused = notes.delete_folder_with_recovery(&open, "Work");
        assert!(
            matches!(refused, Err(NotesError::TrashUnavailable(_))),
            "{refused:?}"
        );
        assert!(!e.vault.join(".memry/folder-recovery").exists());
    }
}

/// Real Linux `move_to_trash` proofs when no usable `.Trash-<uid>` / `$XDG_DATA_HOME/Trash` is
/// available: cancel, confirm, protected content (symlink + FIFO + outside edit), and individual
/// note permanent-delete fallback on the exact same no-trash environment.
#[cfg(target_os = "linux")]
mod linux_no_trash_mount {
    use super::*;
    use memry_desktop::vault::trash::move_to_trash;
    use std::ffi::CString;
    use std::sync::Mutex;

    static ENV_LOCK: Mutex<()> = Mutex::new(());

    struct NoTrashGuard {
        prev: Option<std::ffi::OsString>,
        _file: tempfile::NamedTempFile,
    }

    impl NoTrashGuard {
        fn activate() -> Self {
            // Point XDG_DATA_HOME to a regular file so freedesktop trash cannot create
            // `$XDG_DATA_HOME/Trash` and real `move_to_trash` genuinely refuses.
            let file = tempfile::NamedTempFile::new().unwrap();
            let prev = std::env::var_os("XDG_DATA_HOME");
            unsafe {
                std::env::set_var("XDG_DATA_HOME", file.path());
            }
            Self { prev, _file: file }
        }
    }

    impl Drop for NoTrashGuard {
        fn drop(&mut self) {
            unsafe {
                match &self.prev {
                    Some(v) => std::env::set_var("XDG_DATA_HOME", v),
                    None => std::env::remove_var("XDG_DATA_HOME"),
                }
            }
        }
    }

    #[test]
    fn linux_real_trash_refusal_cancel_confirm_protected_and_note_fallback() {
        let _lock = ENV_LOCK.lock().unwrap();
        let _no_trash = NoTrashGuard::activate();

        // 1. Cancel on real no-trash Linux path.
        {
            let Work { e, notes, .. } = work_with(move_to_trash);
            let open = e.session.current().unwrap();
            fs::write(e.vault.join("Work/unindexed.bin"), b"stay").unwrap();

            let FolderDeleteOutcome::NeedsRecovery { token, .. } =
                notes.delete_folder_with_recovery(&open, "Work").unwrap()
            else {
                panic!("expected NeedsRecovery from real move_to_trash");
            };
            notes.cancel_folder_recovery(&token);
            assert!(e.vault.join("Work/Sub/Deep.md").is_file());
            assert_eq!(
                fs::read(e.vault.join("Work/unindexed.bin")).unwrap(),
                b"stay"
            );
            assert!(!e.vault.join(".memry/folder-recovery").exists());
        }

        // 2. Confirm on real no-trash Linux path.
        {
            let Work {
                mut e,
                notes,
                store,
                ..
            } = work_with(move_to_trash);
            let open = e.session.current().unwrap();
            fs::write(e.vault.join("Work/unindexed.bin"), b"recover").unwrap();

            let FolderDeleteOutcome::NeedsRecovery { token, .. } =
                notes.delete_folder_with_recovery(&open, "Work").unwrap()
            else {
                panic!("expected NeedsRecovery from real move_to_trash");
            };
            let FolderRecoveryOutcome::Moved { path } =
                notes.confirm_folder_recovery(&open, &token).unwrap()
            else {
                panic!("expected Moved");
            };
            let retained = PathBuf::from(&path);
            assert!(!e.vault.join("Work").exists());
            assert_eq!(
                fs::read(retained.join("unindexed.bin")).unwrap(),
                b"recover"
            );
            assert_eq!(rows(&e), []);
            assert_eq!(pending_deletes(&e, &store), 0);

            drop(open);
            e.close();
            e.open();
            e.facts_until(indexed);
            armed(&mut e);
            assert!(rows(&e).is_empty());
            assert!(retained.join("Sub/Deep.md").is_file());
        }

        // 3. Protected content (FIFO special file) refused on real no-trash Linux path.
        {
            let Work { e, notes, .. } = work_with(move_to_trash);
            let open = e.session.current().unwrap();
            let fifo = e.vault.join("Work/pipe");
            let c_path = CString::new(fifo.to_str().unwrap()).unwrap();
            let rc = unsafe { libc::mkfifo(c_path.as_ptr(), 0o600) };
            assert_eq!(rc, 0, "mkfifo failed");

            let refused = notes.delete_folder_with_recovery(&open, "Work");
            assert!(
                matches!(refused, Err(NotesError::TrashUnavailable(_))),
                "{refused:?}"
            );
            assert!(e.vault.join("Work/Plan.md").is_file());
            assert!(!e.vault.join(".memry/folder-recovery").exists());
        }

        // 4. Individual note fallback (>1 MiB note) on the exact same no-trash Linux path.
        {
            let Work { e, notes, plan, .. } = work_with(move_to_trash);
            let open = e.session.current().unwrap();
            // Write >1 MiB outside edit so note delete requires trash or permanent confirmation.
            let big = "x".repeat(1_200_000);
            fs::write(e.vault.join("Work/Plan.md"), &big).unwrap();

            let refused = notes.delete(&open, &plan, false);
            assert!(
                matches!(refused, Err(NotesError::TrashUnavailable(_))),
                "{refused:?}"
            );
            assert!(e.vault.join("Work/Plan.md").is_file());

            notes.delete(&open, &plan, true).unwrap();
            assert!(!e.vault.join("Work/Plan.md").exists());
        }
    }
}

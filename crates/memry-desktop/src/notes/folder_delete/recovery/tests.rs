use std::fs;

use super::*;

fn fixture() -> (tempfile::TempDir, FolderRecovery) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().canonicalize().unwrap();
    fs::create_dir(root.join(".memry")).unwrap();
    fs::create_dir_all(root.join("Projects/Work")).unwrap();
    fs::write(root.join("Projects/Work/data.bin"), b"original").unwrap();
    let vault_root = vault_root(&root).unwrap();
    let parent = directory(&vault_root, "Projects").unwrap();
    let source = directory(&parent, "Work").unwrap();
    let tree = Tree::read(&source, mount(&vault_root).unwrap()).unwrap();
    (
        tmp,
        FolderRecovery {
            root,
            folder: "Projects/Work".to_owned(),
            vault_root,
            parent,
            source,
            tree,
        },
    )
}

#[test]
fn source_swapped_after_preflight_is_never_confirmed_or_blindly_restored() {
    let (_tmp, receipt) = fixture();
    let ready = receipt.prepare().unwrap();
    let original = receipt.root.join(&receipt.folder);
    let parked = receipt.root.join("Original");
    fs::rename(&original, &parked).unwrap();
    fs::create_dir(&original).unwrap();
    fs::write(original.join("data.bin"), b"not authorized").unwrap();

    let result = ready.rename().and_then(|staged| {
        let checked = staged.verify_contents();
        staged.finish(checked)
    });
    let Err(FolderRecoveryError::Displaced { path }) = result else {
        panic!("report the displaced entry without authorizing or restoring it: {result:?}");
    };
    assert!(!original.exists());
    assert_eq!(fs::read(path.join("data.bin")).unwrap(), b"not authorized");
    assert_eq!(fs::read(parked.join("data.bin")).unwrap(), b"original");
}

#[test]
fn child_written_after_recovery_hashing_invalidates_confirmation() {
    use std::io::Write;

    let (_tmp, receipt) = fixture();
    let original = receipt.root.join(&receipt.folder);
    let mut child = fs::OpenOptions::new()
        .write(true)
        .open(original.join("data.bin"))
        .unwrap();
    let staged = receipt.stage().unwrap();
    let checked = staged.verify_contents();
    assert!(checked.is_ok());
    child.write_all(b"new bytes, still retained").unwrap();
    child.sync_all().unwrap();

    assert!(matches!(
        staged.finish(checked),
        Err(FolderRecoveryError::Refused(_))
    ));
    assert_eq!(
        fs::read(original.join("data.bin")).unwrap(),
        b"new bytes, still retained"
    );
}

#[test]
fn rollback_does_not_restore_into_a_parent_that_moved() {
    let (_tmp, receipt) = fixture();
    let staged = receipt.stage().unwrap();
    fs::rename(receipt.root.join("Projects"), receipt.root.join("Moved")).unwrap();
    let checked = staged.verify_contents();
    let Err(FolderRecoveryError::Retained { path, .. }) = staged.finish(checked) else {
        panic!("a rollback to a different pathname is not restoration");
    };
    assert_eq!(fs::read(path.join("data.bin")).unwrap(), b"original");
    assert!(!receipt.root.join("Moved/Work").exists());
}

#[test]
fn blocked_rollback_never_claims_a_stale_recovery_path() {
    let (_tmp, receipt) = fixture();
    let staged = receipt.stage().unwrap();
    fs::rename(
        receipt.root.join(".memry/folder-recovery"),
        receipt.root.join(".parked"),
    )
    .unwrap();
    fs::create_dir(receipt.root.join(&receipt.folder)).unwrap();
    fs::write(
        receipt.root.join(&receipt.folder).join("data.bin"),
        b"replacement",
    )
    .unwrap();
    let id = staged.id.clone();
    let checked = staged.verify_contents();
    let Err(FolderRecoveryError::Unresolved { id: unresolved, .. }) = staged.finish(checked) else {
        panic!("neither path names the original tree");
    };
    assert_eq!(unresolved, id);
    assert_eq!(
        fs::read(receipt.root.join(".parked").join(id).join("Work/data.bin")).unwrap(),
        b"original"
    );
    assert_eq!(
        fs::read(receipt.root.join(&receipt.folder).join("data.bin")).unwrap(),
        b"replacement"
    );
}

#[test]
fn recovery_parent_moved_after_hashing_rolls_back() {
    let (_tmp, receipt) = fixture();
    let staged = receipt.stage().unwrap();
    let checked = staged.verify_contents();
    assert!(checked.is_ok());
    fs::rename(
        receipt.root.join(".memry/folder-recovery"),
        receipt.root.join(".parked"),
    )
    .unwrap();
    assert!(matches!(
        staged.finish(checked),
        Err(FolderRecoveryError::Refused(_))
    ));
    assert_eq!(
        fs::read(receipt.root.join(&receipt.folder).join("data.bin")).unwrap(),
        b"original"
    );
}

#[test]
fn source_recreated_after_hashing_stays_and_recovery_is_reported() {
    let (_tmp, receipt) = fixture();
    let staged = receipt.stage().unwrap();
    let checked = staged.verify_contents();
    assert!(checked.is_ok());
    let source = receipt.root.join(&receipt.folder);
    fs::create_dir(&source).unwrap();
    fs::write(source.join("data.bin"), b"replacement").unwrap();
    let Err(FolderRecoveryError::Retained { path, .. }) = staged.finish(checked) else {
        panic!("a replacement at the source must block success and rollback");
    };
    assert_eq!(fs::read(source.join("data.bin")).unwrap(), b"replacement");
    assert_eq!(fs::read(path.join("data.bin")).unwrap(), b"original");
}

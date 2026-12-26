//! A folder and its notes deleted on another device leave this device's disk while the vault
//! is open (#7147), over the harness of `sync_disk_harness`. Electron's `note-handler.ts:975`
//! removes a pulled-deleted note's file as the page commits and `:979` prunes its folder.

use super::*;

const FOLDER: &str = "LFD Folder";

/// Waits until `done` holds.
fn until(what: &str, done: impl Fn() -> bool) {
    let deadline = Instant::now() + WAIT;
    while !done() {
        assert!(Instant::now() < deadline, "{what}");
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
}

fn removal(fact: &Applied, id: &str) -> bool {
    matches!(fact, Applied::Removed { note_id, .. } if note_id == id)
}

/// A deletes a folder with two notes; B, open all along, pulls it: both files leave B's disk
/// (to the trash), their rows go with a removal fact each (the shell's `notes:deleted`), and
/// the emptied folder is pruned. Red without `sync::disk`'s deletes: the files, the rows and
/// the folder stay until the next open.
#[tokio::test(flavor = "multi_thread")]
async fn a_folder_deleted_on_a_leaves_bs_disk_while_b_is_open() {
    let server = Server::start();
    let mut b = Disk::new(&server).await;
    b.sync().await;
    let a = Peer::new(&server).await;
    let writer = a.core.notes_writer(a.store.clone()).unwrap();
    writer.create_folder(FOLDER.into(), None).unwrap();
    let one = a.create("LFD note one", Some(FOLDER), "one");
    let two = a.create("LFD note two", Some(FOLDER), "two");
    a.sync().await;
    for _ in 0..2 {
        b.sync().await;
    }
    let (one_path, two_path) = (
        format!("{FOLDER}/LFD note one.md"),
        format!("{FOLDER}/LFD note two.md"),
    );
    until_holds(&b.env, &one_path, "one");
    until_holds(&b.env, &two_path, "two");
    filed(&b.env, &one, &one_path);
    filed(&b.env, &two, &two_path);
    b.env.drain();

    writer.delete(one.clone()).unwrap();
    writer.delete(two.clone()).unwrap();
    writer.delete_folder(FOLDER.into()).unwrap();
    a.sync().await;
    for _ in 0..2 {
        b.sync().await;
    }

    // The trash goes by path: `one`, then `two`.
    let seen = b.env.facts_until(|fact| removal(fact, &two));
    assert!(seen.iter().any(|fact| removal(fact, &one)), "{seen:?}");
    let files = b.env.core().note_files();
    for (id, rel) in [(&one, &one_path), (&two, &two_path)] {
        assert!(!b.env.vault.join(rel).exists(), "{rel} left the disk");
        assert!(files.by_id(id).unwrap().is_none(), "{rel}'s row is gone");
    }
    let folder = b.env.vault.join(FOLDER);
    until("the emptied folder is pruned", || !folder.exists());
    assert!(b.path().exists(), "B's own note stays");
}

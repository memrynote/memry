//! A folder on disk with no `folder_config` record gets one at vault open, after
//! `backfillFolderConfigs` and `syncFolderConfigDiscovered` (`notes/folder-config-effects.ts`), so
//! an empty folder reaches the other devices. On a real vault under the running tier.
//!
//! | Test                                                      | Rule                                        |
//! | --------------------------------------------------------- | ------------------------------------------- |
//! | an open records and queues the folders that have none     | `backfillFolderConfigs`, the file's icon    |
//! | a second open writes nothing but the folder made between  | idempotent: a recorded folder keeps its clock |
//! | a deleted folder still on disk is not recorded again      | departure: Electron kept no tombstone       |
//! | a record in another case or Unicode form names the folder | departure: Electron compared exact paths    |
//! | an unfinished folder move holds the backfill              | the move's target record stays free         |

#[allow(unused_imports)]
use crate::device_key;
#[allow(unused_imports)]
use crate::vault_env;

use std::fs;
use std::sync::Arc;
use std::time::{Duration, Instant};

use memry_core::seams::secure_store::SecureStore;
use memry_desktop::notes::folders::record_found_folders;
use memry_desktop::notes::identity::NotesIdentity;
use vault_env::{Env, env, indexed};

/// A timeout guard for the background hook, not a timing claim.
const WAIT: Duration = Duration::from_secs(60);

fn opened() -> (Env, Arc<dyn SecureStore>) {
    let mut kept: Option<Arc<dyn SecureStore>> = None;
    let mut e = env(|store| {
        kept = Some(store.clone());
        Some(NotesIdentity::new(store))
    });
    seed(&e);
    e.open();
    e.facts_until(indexed);
    (e, kept.expect("the store"))
}

/// `Empty/Nested` holds nothing; `Empty` has a settings file with an icon; `attachments` and
/// `.hidden` are folders the tree hides.
fn seed(e: &Env) {
    fs::create_dir_all(e.vault.join("Empty/Nested")).unwrap();
    fs::write(
        e.vault.join("Empty/.folder.md"),
        "---\nicon: 'emoji:⭐'\n---\n\n",
    )
    .unwrap();
    fs::create_dir_all(e.vault.join("attachments/inner")).unwrap();
    fs::create_dir_all(e.vault.join(".hidden")).unwrap();
}

/// Every live record as `(path, icon, clock, modified_at)`.
fn records(e: &Env) -> Vec<(String, Option<String>, Option<String>, Option<i64>)> {
    e.core()
        .db_handle()
        .call_blocking(|conn| {
            let mut stmt = conn
                .prepare(
                    "SELECT path, icon, clock, modified_at FROM folders \
                     WHERE deleted_at IS NULL ORDER BY path",
                )
                .unwrap();
            let rows = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
                .unwrap();
            Ok(rows.map(Result::unwrap).collect())
        })
        .unwrap()
}

fn paths(e: &Env) -> Vec<String> {
    records(e).into_iter().map(|r| r.0).collect()
}

/// The `folder_config` sync operations queued, as `(item_id, op)`.
fn queued(e: &Env) -> Vec<(String, String)> {
    e.core()
        .db_handle()
        .call_blocking(|conn| {
            let mut stmt = conn
                .prepare(
                    "SELECT item_id, op FROM outbox WHERE item_type = 'folder_config' \
                     ORDER BY item_id, id",
                )
                .unwrap();
            let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
            Ok(rows.map(Result::unwrap).collect())
        })
        .unwrap()
}

fn until_recorded(e: &Env, path: &str) {
    let deadline = Instant::now() + WAIT;
    while !paths(e).iter().any(|p| p == path) {
        assert!(
            Instant::now() < deadline,
            "{path} never recorded: {:?}",
            paths(e)
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn names(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| (*s).to_owned()).collect()
}

#[test]
fn an_open_records_and_queues_the_folders_that_have_none() {
    let (e, _) = opened();
    until_recorded(&e, "Empty/Nested");
    let found = records(&e);
    assert_eq!(paths(&e), names(&["Empty", "Empty/Nested"]));
    assert_eq!(found[0].1.as_deref(), Some("emoji:⭐"));
    assert_eq!(found[1].1, None);
    let items: Vec<String> = queued(&e).into_iter().map(|q| q.0).collect();
    assert_eq!(items, names(&["Empty", "Empty/Nested"]));
}

#[test]
fn a_second_open_writes_nothing_but_the_folder_made_between() {
    let (e, _) = opened();
    until_recorded(&e, "Empty/Nested");
    let (before, queued_before) = (records(&e), queued(&e));
    fs::create_dir_all(e.vault.join("Later")).unwrap();
    let mut e = e.restart(|store| Some(NotesIdentity::new(store)));
    e.open();
    until_recorded(&e, "Later");
    let after = records(&e);
    assert_eq!(
        after[..2],
        before[..],
        "a recorded folder was written again"
    );
    let (later, rest): (Vec<_>, Vec<_>) = queued(&e).into_iter().partition(|q| q.0 == "Later");
    assert_eq!(rest, queued_before, "a recorded folder was queued again");
    assert_eq!(later.len(), 1, "{later:?}");
}

#[test]
fn a_deleted_folder_still_on_disk_is_not_recorded_again() {
    let (e, store) = opened();
    until_recorded(&e, "Empty/Nested");
    let writer = e.core().notes_writer(store).unwrap();
    writer.delete_folder("Empty/Nested".to_owned()).unwrap();
    assert!(e.vault.join("Empty/Nested").is_dir());
    fs::create_dir_all(e.vault.join("Later")).unwrap();
    let mut e = e.restart(|store| Some(NotesIdentity::new(store)));
    e.open();
    until_recorded(&e, "Later");
    assert_eq!(paths(&e), names(&["Empty", "Later"]));
}

#[test]
fn a_record_in_another_case_or_unicode_form_names_the_folder() {
    let (e, store) = opened();
    until_recorded(&e, "Empty/Nested");
    let writer = e.core().notes_writer(store).unwrap();
    writer.create_folder("work".to_owned(), None).unwrap();
    writer.create_folder("Caf\u{e9}".to_owned(), None).unwrap();
    fs::create_dir_all(e.vault.join("Work")).unwrap();
    fs::create_dir_all(e.vault.join("Cafe\u{301}")).unwrap();
    fs::create_dir_all(e.vault.join("Later")).unwrap();
    let mut e = e.restart(|store| Some(NotesIdentity::new(store)));
    e.open();
    until_recorded(&e, "Later");
    let mut found = paths(&e);
    found.sort();
    let mut expected = names(&["Caf\u{e9}", "Empty", "Empty/Nested", "Later", "work"]);
    expected.sort();
    assert_eq!(found, expected);
}

#[test]
fn an_unfinished_folder_move_holds_the_backfill() {
    let (e, store) = opened();
    until_recorded(&e, "Empty/Nested");
    let writer = e.core().notes_writer(store).unwrap();
    writer.begin_folder_move("Empty", "Moved", &[]).unwrap();
    fs::create_dir_all(e.vault.join("Moved")).unwrap();
    let open = e.session.current().unwrap();
    assert_eq!(record_found_folders(&open, &writer, &|| false).unwrap(), 0);
    assert_eq!(paths(&e), names(&["Empty", "Empty/Nested"]));
}

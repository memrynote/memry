//! A folder on disk with no `folder_config` record gets one at vault open, after
//! `backfillFolderConfigs` (`notes/folder-config-effects.ts:146-168`), so an empty folder made
//! while the app was closed reaches the other devices. On a real vault under the running tier;
//! the open's background backfill writes in the tree's order, so a test waits for the last
//! folder it lists.
//!
//! | Test                                                        | Rule                                         |
//! | ----------------------------------------------------------- | -------------------------------------------- |
//! | an open records and queues the folders that have none       | `backfillFolderConfigs`, the file's icon     |
//! | a second open writes nothing but the folder made between   | idempotent: a recorded folder keeps its clock |
//! | a deleted folder still on disk is not recorded again        | departure: Electron kept no tombstone        |
//! | a folder deleted in another case is not recorded again      | the core's folded tombstone lookup           |
//! | a record in another case or form names a folder it resolves | the found-folder rule of the watcher         |
//! | an unfinished folder move holds the backfill                | the move's target record stays free          |
//! | an Electron vault records its folders only once imported    | no user row before the import (#6138)        |

use std::fs;
use std::sync::Arc;
use std::time::{Duration, Instant};

use memry_core::domain::notes::identity::ELECTRON_IMPORT_META_KEY;
use memry_core::seams::secure_store::SecureStore;
use memry_desktop::notes::identity::{NotesIdentity, record_unrecorded_folders};

use crate::vault_env::{Env, env, indexed};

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

/// Closes the vault, makes `made` while no watcher runs, and opens it again.
fn reopened(mut e: Env, made: &[&str]) -> Env {
    e.close();
    for folder in made {
        fs::create_dir_all(e.vault.join(folder)).unwrap();
    }
    let mut e = e.restart(|store| Some(NotesIdentity::new(store)));
    e.open();
    e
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

/// A live record as `(path, icon, clock, modified_at)`.
type Record = (String, Option<String>, Option<String>, Option<i64>);

/// Every live record.
fn records(e: &Env) -> Vec<Record> {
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
    let mut names: Vec<String> = list.iter().map(|s| (*s).to_owned()).collect();
    names.sort();
    names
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
    let e = reopened(e, &["Later"]);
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

/// Accepted by Kaan on 3 Dec: an empty folder at a path whose delete this device holds gets no
/// record, so the delete is not undone and pushed back.
#[test]
fn a_deleted_folder_still_on_disk_is_not_recorded_again() {
    let (e, store) = opened();
    until_recorded(&e, "Empty/Nested");
    let writer = e.core().notes_writer(store).unwrap();
    writer.delete_folder("Empty/Nested".to_owned()).unwrap();
    assert!(e.vault.join("Empty/Nested").is_dir());
    let e = reopened(e, &["Later"]);
    until_recorded(&e, "Later");
    assert_eq!(paths(&e), names(&["Empty", "Later"]));
}

/// `Work` was deleted (here, or pulled); the disk holds `work`. The delete names the folder in
/// any case, as the watcher's found-folder check holds it.
#[test]
fn a_folder_deleted_in_another_case_is_not_recorded_again() {
    let (e, store) = opened();
    until_recorded(&e, "Empty/Nested");
    let writer = e.core().notes_writer(store).unwrap();
    writer.create_folder("Work".to_owned(), None).unwrap();
    writer.delete_folder("Work".to_owned()).unwrap();
    let e = reopened(e, &["work", "zz"]);
    until_recorded(&e, "zz");
    assert_eq!(paths(&e), names(&["Empty", "Empty/Nested", "zz"]));
}

/// Records `work` and `Café` (NFC); the disk holds `Work` and `Café` (NFD). A volume that folds
/// names holds one folder for each, which its record names; a volume that does not holds two,
/// and the folder on disk gets its own record.
#[test]
fn a_record_in_another_case_or_form_names_a_folder_it_resolves() {
    let (e, store) = opened();
    until_recorded(&e, "Empty/Nested");
    let writer = e.core().notes_writer(store).unwrap();
    writer.create_folder("work".to_owned(), None).unwrap();
    writer.create_folder("Caf\u{e9}".to_owned(), None).unwrap();
    let e = reopened(e, &["Work", "Cafe\u{301}", "zz"]);
    let folds_case = e.vault.join("work").is_dir();
    let folds_form = e.vault.join("Caf\u{e9}").is_dir();
    until_recorded(&e, "zz");
    let mut expected = vec!["Caf\u{e9}", "Empty", "Empty/Nested", "work", "zz"];
    if !folds_case {
        expected.push("Work");
    }
    if !folds_form {
        expected.push("Cafe\u{301}");
    }
    assert_eq!(
        paths(&e),
        names(&expected),
        "folds case: {folds_case}, folds form: {folds_form}"
    );
}

#[test]
fn an_unfinished_folder_move_holds_the_backfill() {
    let (e, store) = opened();
    until_recorded(&e, "Empty/Nested");
    let writer = e.core().notes_writer(store).unwrap();
    writer.begin_folder_move("Empty", "Moved", &[]).unwrap();
    fs::create_dir_all(e.vault.join("Moved")).unwrap();
    let open = e.session.current().unwrap();
    let written = record_unrecorded_folders(&open, &e.tier.rows(), &writer, &|| false).unwrap();
    assert_eq!(written, 0);
    assert_eq!(paths(&e), names(&["Empty", "Empty/Nested"]));
}

/// An Electron vault whose notes were not imported (Electron's `data.db` beside the core, the
/// core created over it, no import marker) gets no folder record: one would make the empty core
/// hold the user's rows, so the re-import is no longer offered. Once the import marked the core,
/// the backfill records the folders.
#[test]
fn an_electron_vault_records_its_folders_only_once_its_notes_were_imported() {
    let mut kept: Option<Arc<dyn SecureStore>> = None;
    let mut e = env(|store| {
        kept = Some(store.clone());
        Some(NotesIdentity::new(store))
    });
    seed(&e);
    e.write(".memry/data.db", "");
    e.open();
    e.facts_until(indexed);
    let writer = e.core().notes_writer(kept.expect("the store")).unwrap();
    let open = e.session.current().unwrap();
    let written = record_unrecorded_folders(&open, &e.tier.rows(), &writer, &|| false).unwrap();
    assert_eq!(written, 0);
    assert_eq!(paths(&e), Vec::<String>::new());
    assert_eq!(queued(&e), Vec::new());

    e.core()
        .db_handle()
        .call_blocking(|conn| {
            conn.execute(
                "INSERT INTO meta (key, value) VALUES (?1, '{\"version\":1}')",
                [ELECTRON_IMPORT_META_KEY],
            )
            .unwrap();
            Ok(())
        })
        .unwrap();
    let written = record_unrecorded_folders(&open, &e.tier.rows(), &writer, &|| false).unwrap();
    assert_eq!(written, 2);
    assert_eq!(paths(&e), names(&["Empty", "Empty/Nested"]));
}

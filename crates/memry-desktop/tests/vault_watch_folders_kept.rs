//! Folder facts whose answer matters, under the running tier with the shipped identity and OS
//! watcher. The identity is the app's, with each folder fact's answer logged, so a test waits
//! for the fact itself rather than for a time.
//!
//! | Test                                                              | Rule                                |
//! | ----------------------------------------------------------------- | ----------------------------------- |
//! | a folder whose note the removal kept keeps its records, no retry  | the note is still in that folder    |
//! | a folder found while its pulled delete applies gets no record     | `scheduleDeletedFolderPrune`, #2512 |
//! | a folder its pulled delete kept for a note gets no record found   | the delete, not a window            |
//! | a folder made in an Electron vault not imported gets no record    | no user row before the import       |

#[allow(unused_imports)]
use crate::index_support;
#[allow(unused_imports)]
use crate::vault_env;

use std::fs;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use index_support::until;
use memry_core::seams::secure_store::SecureStore;
use memry_core::storage::repositories::projectors;
use memry_core::sync::store::mark_deleted;
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::service::NotesService;
use memry_desktop::vault::consumer::Applied;
use memry_desktop::vault::consumer::identity::{
    Adoption, Candidate, IdentityCtx, IdentityError, NewFile, NoteIdentity, Removal, Rename,
    Settled,
};
use memry_desktop::vault::empty_folder::Quiet;
use memry_desktop::vault::note_file::NoteFile;
use memry_desktop::vault::notices::VaultNotices;
use memry_desktop::vault::trash::move_to_trash;
use vault_env::{Env, env, indexed};

use crate::notes_folder_move::{armed, file_note, live_folder_records};
use crate::vault_watch_folders::queued;

/// Each folder fact the identity answered: `"found"` or `"gone"`, the path, and whether it
/// answered `Ok`.
type Answers = Arc<Mutex<Vec<(&'static str, String, bool)>>>;

/// A file whose first adoption fails, so the consumer retries it.
const RETRIED: &str = "retried.md";

/// The app's identity, logging each `folder_found` and `folder_gone` answer. The first adoption
/// of [`RETRIED`] fails.
struct LogsFolders {
    inner: Arc<NotesIdentity>,
    answers: Answers,
    retried: AtomicBool,
}

fn opened_logged() -> (Env, Arc<NotesService>, Arc<dyn SecureStore>, Answers) {
    let answers = Answers::default();
    let logged = answers.clone();
    let mut kept: Option<Arc<dyn SecureStore>> = None;
    let mut e = env(|store| {
        kept = Some(store.clone());
        Some(Arc::new(LogsFolders {
            inner: NotesIdentity::new(store),
            answers: logged,
            retried: AtomicBool::new(false),
        }))
    });
    e.open();
    e.facts_until(indexed);
    armed(&mut e);
    let store = kept.expect("the store");
    let notes = NotesService::with_trash(e.tier.clone(), store.clone(), move_to_trash);
    (e, notes, store, answers)
}

/// The answers to the `fact` facts of `path`, in order.
fn answered(answers: &Answers, fact: &str, path: &str) -> Vec<bool> {
    (answers.lock().unwrap().iter())
        .filter(|(kind, at, _)| *kind == fact && at == path)
        .map(|(_, _, ok)| *ok)
        .collect()
}

fn records(e: &Env) -> Vec<String> {
    (live_folder_records(e).into_iter())
        .map(|(path, _)| path)
        .collect()
}

/// As a pull applies a delete that carries no clock (`apply_tombstone`): the record marked
/// deleted, its projection deleted and its queued push dropped, no tombstone clock kept.
fn pull_clockless_delete(e: &Env, path: &'static str) {
    (e.core().db_handle())
        .call_blocking(move |conn| {
            mark_deleted(conn, "folder_config", path, 1, None, 1)?;
            projectors::delete(conn, "folder_config", path, 1)?;
            let sql = "DELETE FROM outbox WHERE item_type = 'folder_config' AND item_id = ?1";
            conn.execute(sql, [path]).unwrap();
            Ok(())
        })
        .unwrap();
}

/// A folder made in a file manager while the vault is an Electron vault whose notes were not
/// imported gets no record, as the open's backfill writes none: one would make the empty core
/// hold the user's rows, so the re-import is no longer offered (#6138).
#[test]
fn a_folder_made_in_an_electron_vault_not_imported_gets_no_record() {
    let answers = Answers::default();
    let logged = answers.clone();
    let mut e = env(|store| {
        Some(Arc::new(LogsFolders {
            inner: NotesIdentity::new(store),
            answers: logged,
            retried: AtomicBool::new(false),
        }))
    });
    e.write(".memry/data.db", "");
    e.open();
    e.facts_until(indexed);
    fs::create_dir_all(e.vault.join("Made/Inner")).unwrap();
    until("the found folder's fact", || {
        !answered(&answers, "found", "Made").is_empty()
    });
    let facts = answered(&answers, "found", "Made");
    assert!(facts.iter().all(|ok| *ok), "applied: {facts:?}");
    assert_eq!(records(&e), Vec::<String>::new());
    assert_eq!(queued(&e, "Made"), None);
    assert_eq!(queued(&e, "Made/Inner"), None);
}

#[test]
fn a_folder_whose_note_the_removal_kept_keeps_its_records_without_a_retry() {
    let (mut e, notes, store, answers) = opened_logged();
    let open = e.session.current().unwrap();
    notes.create_folder(&open, "Kept").unwrap();
    drop(open);
    file_note(&mut e, &store, "Kept/Doc.pdf");
    assert!(e.tier.rows().walked(&e.core()), "the walk was complete");

    fs::remove_dir_all(e.vault.join("Kept")).unwrap();
    until("the removed folder's fact", || {
        !answered(&answers, "gone", "Kept").is_empty()
    });
    let kept = answered(&answers, "gone", "Kept");
    assert_eq!(kept, [true], "answered, so not retried");
    assert_eq!(records(&e), ["Kept"]);

    // Whether the walk is complete is worked out again only when a retried path is applied:
    // a file that fails once, then a file after it, whose fact comes once that is done.
    e.write(RETRIED, "r\n");
    e.facts_until(|f| matches!(f, Applied::Added { path, .. } if path == RETRIED));
    e.write("after.md", "a\n");
    e.facts_until(|f| matches!(f, Applied::Added { path, .. } if path == "after.md"));
    assert!(
        e.tier.rows().walked(&e.core()),
        "the walk is still complete"
    );
}

/// A pulled delete with no clock, of a folder with no record here, leaves no tombstone: the
/// watcher finding the folder while the delete applies must not record it, or the prune takes it
/// for made again and keeps it, and the record pushes it back over the delete.
#[test]
fn a_folder_found_while_its_pulled_delete_applies_gets_no_record_and_goes() {
    let (mut e, notes, _store, answers) = opened_logged();
    let open = e.session.current().unwrap();
    notes.create_folder(&open, "Old").unwrap();
    armed(&mut e);
    answers.lock().unwrap().clear();
    pull_clockless_delete(&e, "Old");
    let quiet = Quiet {
        window: Duration::ZERO,
        timeout: Duration::from_secs(1),
    };
    // Between the prune's wait and its check, the watcher finds the folder and is answered.
    let mut found = |_: &str| {
        fs::remove_dir(e.vault.join("Old")).unwrap();
        fs::create_dir(e.vault.join("Old")).unwrap();
        until("the found folder's fact", || {
            !answered(&answers, "found", "Old").is_empty()
        });
    };
    let removed = notes
        .prune_deleted_folders_checked(&open, "Old", true, quiet, &mut found)
        .unwrap();
    let facts = answered(&answers, "found", "Old");
    assert!(
        !facts.is_empty() && facts.iter().all(|ok| *ok),
        "applied: {facts:?}"
    );
    assert_eq!(removed, ["Old"]);
    assert!(!e.vault.join("Old").exists());
    assert_eq!(records(&e), Vec::<String>::new());
    assert_eq!(queued(&e, "Old"), None, "nothing pushed back");
}

/// The usual order (`deleted-folder-prune.ts`): a pulled delete with no clock lands while the
/// folder still holds a note, so the prune keeps the folder. A later touch of the folder (any
/// change in it, on Windows) reports it found: it gets no record, which would push it back over
/// the delete to every device.
#[test]
fn a_folder_its_pulled_delete_kept_for_a_note_gets_no_record_when_found() {
    let (mut e, notes, _store, answers) = opened_logged();
    let open = e.session.current().unwrap();
    notes.create_folder(&open, "Old").unwrap();
    e.write("Old/n.md", "n\n");
    e.facts_until(|f| matches!(f, Applied::Added { path, .. } if path == "Old/n.md"));
    armed(&mut e);
    answers.lock().unwrap().clear();
    pull_clockless_delete(&e, "Old");
    let removed = notes.prune_deleted_folders(&open, "Old", true).unwrap();
    assert_eq!(removed, Vec::<String>::new(), "kept for its note");

    // A change of the folder itself, which the watcher reports on every platform.
    let folder = e.vault.join("Old");
    let before = fs::metadata(&folder).unwrap().permissions();
    let mut read_only = before.clone();
    read_only.set_readonly(true);
    fs::set_permissions(&folder, read_only).unwrap();
    fs::set_permissions(&folder, before).unwrap();
    until("the found folder's fact", || {
        !answered(&answers, "found", "Old").is_empty()
    });
    assert!(answered(&answers, "found", "Old").iter().all(|ok| *ok));
    assert!(folder.join("n.md").exists());
    assert_eq!(records(&e), Vec::<String>::new());
    assert_eq!(queued(&e, "Old"), None, "nothing pushed back");
}

impl NoteIdentity for LogsFolders {
    fn folder_gone(&self, ctx: &IdentityCtx<'_>, path: &str) -> Result<bool, IdentityError> {
        let answer = self.inner.folder_gone(ctx, path);
        let entry = ("gone", path.to_owned(), answer.is_ok());
        self.answers.lock().unwrap().push(entry);
        answer
    }

    fn folder_found(&self, ctx: &IdentityCtx<'_>, path: &str) -> Result<bool, IdentityError> {
        let answer = self.inner.folder_found(ctx, path);
        let entry = ("found", path.to_owned(), answer.is_ok());
        self.answers.lock().unwrap().push(entry);
        answer
    }

    fn reconcile_folders(
        &self,
        ctx: &IdentityCtx<'_>,
        removals_withheld: bool,
    ) -> Result<Vec<String>, IdentityError> {
        self.inner.reconcile_folders(ctx, removals_withheld)
    }

    fn refresh_observed_folders(
        &self,
        ctx: &IdentityCtx<'_>,
    ) -> Result<Vec<String>, IdentityError> {
        self.inner.refresh_observed_folders(ctx)
    }

    fn leaves_vault(&self, ctx: &IdentityCtx<'_>) -> bool {
        self.inner.leaves_vault(ctx)
    }

    fn opened(&self, ctx: &IdentityCtx<'_>) {
        self.inner.opened(ctx);
    }

    fn watch_limited(&self, ctx: &IdentityCtx<'_>) {
        self.inner.watch_limited(ctx);
    }

    fn file_returned(&self, ctx: &IdentityCtx<'_>, note_id: &str) {
        self.inner.file_returned(ctx, note_id);
    }

    fn notices(&self) -> Option<Arc<VaultNotices>> {
        self.inner.notices()
    }

    fn adopt_or_create(
        &self,
        ctx: &IdentityCtx<'_>,
        file: &Candidate<'_>,
    ) -> Result<Adoption, IdentityError> {
        if file.path == RETRIED && !self.retried.swap(true, Ordering::SeqCst) {
            return Err(IdentityError::Other("not yet".into()));
        }
        self.inner.adopt_or_create(ctx, file)
    }

    fn may_be_new(&self, ctx: &IdentityCtx<'_>, files: &[Candidate<'_>]) -> Vec<bool> {
        self.inner.may_be_new(ctx, files)
    }

    fn adopt_new_files(
        &self,
        ctx: &IdentityCtx<'_>,
        files: &[NewFile<'_>],
    ) -> Result<Vec<bool>, IdentityError> {
        self.inner.adopt_new_files(ctx, files)
    }

    fn on_removed(
        &self,
        ctx: &IdentityCtx<'_>,
        note_id: &str,
        path: &str,
    ) -> Result<Removal, IdentityError> {
        self.inner.on_removed(ctx, note_id, path)
    }

    fn on_renamed(
        &self,
        ctx: &IdentityCtx<'_>,
        note_id: &str,
        old_path: &str,
        new_path: &str,
    ) -> Result<Rename, IdentityError> {
        self.inner.on_renamed(ctx, note_id, old_path, new_path)
    }

    fn follow_held(&self, ctx: &IdentityCtx<'_>) -> bool {
        self.inner.follow_held(ctx)
    }

    fn cross_renamed_day(
        &self,
        ctx: &IdentityCtx<'_>,
        note_id: &str,
        path: &str,
    ) -> Result<bool, IdentityError> {
        self.inner.cross_renamed_day(ctx, note_id, path)
    }

    fn settle_crossings(&self, ctx: &IdentityCtx<'_>) -> Settled {
        self.inner.settle_crossings(ctx)
    }

    fn on_changed(
        &self,
        ctx: &IdentityCtx<'_>,
        note_id: &str,
        previous: &str,
        file: &NoteFile,
    ) -> Result<(), IdentityError> {
        self.inner.on_changed(ctx, note_id, previous, file)
    }

    fn left_large_class(
        &self,
        ctx: &IdentityCtx<'_>,
        note_id: &str,
        file: &NoteFile,
        modified_ms: i64,
    ) -> Result<bool, IdentityError> {
        self.inner.left_large_class(ctx, note_id, file, modified_ms)
    }

    fn keeps_kind(
        &self,
        ctx: &IdentityCtx<'_>,
        note_id: &str,
        new_path: &str,
    ) -> Result<bool, IdentityError> {
        self.inner.keeps_kind(ctx, note_id, new_path)
    }

    fn keeps_kinds(
        &self,
        ctx: &IdentityCtx<'_>,
        moves: &[(&str, &str, Option<&str>)],
    ) -> Result<Vec<bool>, IdentityError> {
        self.inner.keeps_kinds(ctx, moves)
    }
}

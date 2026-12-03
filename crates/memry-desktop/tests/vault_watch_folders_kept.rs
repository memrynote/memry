//! A folder removed outside the app whose note the removal kept (a file note with no bytes to
//! pair a move on) keeps its records, under the running tier with the shipped identity and OS
//! watcher. The identity answers the fact, so it is not retried, and the walk stays complete.
//! The identity is the app's, with each folder fact's answer logged, so the test waits for the
//! fact itself rather than for a time.

#[allow(unused_imports)]
use crate::index_support;
#[allow(unused_imports)]
use crate::vault_env;

use std::fs;
use std::sync::{Arc, Mutex};

use index_support::until;
use memry_core::seams::secure_store::SecureStore;
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::service::NotesService;
use memry_desktop::vault::consumer::identity::{
    Adoption, Candidate, IdentityCtx, IdentityError, NewFile, NoteIdentity, Removal, Rename,
    Settled,
};
use memry_desktop::vault::note_file::NoteFile;
use memry_desktop::vault::notices::VaultNotices;
use memry_desktop::vault::trash::move_to_trash;
use vault_env::{Env, env, indexed};

use crate::notes_folder_move::{armed, file_note, live_folder_records};

/// Each `folder_gone` the identity answered: the path, and whether it answered `Ok`.
type Gone = Arc<Mutex<Vec<(String, bool)>>>;

/// The app's identity, logging each `folder_gone` answer.
struct LogsGone {
    inner: Arc<NotesIdentity>,
    gone: Gone,
}

fn opened_logged() -> (Env, Arc<NotesService>, Arc<dyn SecureStore>, Gone) {
    let gone = Gone::default();
    let logged = gone.clone();
    let mut kept: Option<Arc<dyn SecureStore>> = None;
    let mut e = env(|store| {
        kept = Some(store.clone());
        Some(Arc::new(LogsGone {
            inner: NotesIdentity::new(store),
            gone: logged,
        }))
    });
    e.open();
    e.facts_until(indexed);
    armed(&mut e);
    let store = kept.expect("the store");
    let notes = NotesService::with_trash(e.tier.clone(), store.clone(), move_to_trash);
    (e, notes, store, gone)
}

#[test]
fn a_folder_whose_note_the_removal_kept_keeps_its_records_without_a_retry() {
    let (mut e, notes, store, gone) = opened_logged();
    let open = e.session.current().unwrap();
    notes.create_folder(&open, "Kept").unwrap();
    drop(open);
    file_note(&mut e, &store, "Kept/Doc.pdf");
    assert!(e.tier.rows().walked(&e.core()), "the walk was complete");

    fs::remove_dir_all(e.vault.join("Kept")).unwrap();
    until("the removed folder's fact", || {
        gone.lock().unwrap().iter().any(|(path, _)| path == "Kept")
    });
    let answers: Vec<bool> = (gone.lock().unwrap().iter())
        .filter(|(path, _)| path == "Kept")
        .map(|(_, ok)| *ok)
        .collect();
    assert_eq!(answers, [true], "answered, so not retried");
    let records: Vec<String> = (live_folder_records(&e).into_iter())
        .map(|(path, _)| path)
        .collect();
    assert_eq!(records, ["Kept"]);
    assert!(
        e.tier.rows().walked(&e.core()),
        "the walk is still complete"
    );
}

impl NoteIdentity for LogsGone {
    fn folder_gone(&self, ctx: &IdentityCtx<'_>, path: &str) -> Result<(), IdentityError> {
        let answer = self.inner.folder_gone(ctx, path);
        (self.gone.lock().unwrap()).push((path.to_owned(), answer.is_ok()));
        answer
    }

    fn folder_found(&self, ctx: &IdentityCtx<'_>, path: &str) -> Result<(), IdentityError> {
        self.inner.folder_found(ctx, path)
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
}

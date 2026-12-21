//! `NotesService`: the app's own note operations (Step 13f, #3530), ordering the vault file and
//! the core's records. The core owns the records, the vault tier's lane owns the `note_files`
//! rows, the file helpers move bytes; this decides the order:
//!
//! - **Create** ([`super::create`]): record, then row, then file, then the body seeded from
//!   the file. A failure once the file is on disk takes the file, the row and the record back.
//! - **Delete** ([`super::delete`]): file, then record, then row. A file that cannot go leaves
//!   the note whole; the row goes last, so a local-only note's delete is still withheld from
//!   sync when the record goes.
//!
//! The reads need neither and are free functions ([`super::read`]).
//!
//! Every method blocks: the shell calls it in `spawn_blocking`. The app's writes of a note go
//! one at a time ([`WriteOrder`]); every write tells the tier's own-write record first, so the
//! watcher never reports it back as an outside edit or an outside delete.

use std::path::Path;
#[cfg(feature = "test-hooks")]
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};

use memry_core::api::journal::Journal;
use memry_core::domain::body_tags;
use memry_core::seams::secure_store::SecureStore;

use super::error::{NotesError, SCOPE};
use super::folder_delete::PendingRecoveries;
use super::option_rename::{UnfinishedSink, Written};
use super::properties::task_status::StatusQueue;
use super::tag_template::Undos;
use super::write_order::WriteOrder;
use crate::session::OpenVault;
use crate::vault::app_edit::{AppEdit, AppEditError, OwnFiles};
use crate::vault::consumer::VaultTier;
use crate::vault::consumer::rows::RowOwner;
use crate::vault::trash::move_to_trash;

/// Moves a file to the OS trash.
pub type Trash = fn(&Path) -> Result<(), String>;

/// Test hook: the error a note's option rename fails with ([`NotesService::fail_in_option_rename`]).
#[cfg(feature = "test-hooks")]
pub type NoteFailure = fn() -> NotesError;

pub struct NotesService {
    pub(crate) tier: Arc<VaultTier>,
    pub(crate) store: Arc<dyn SecureStore>,
    pub(crate) order: WriteOrder,
    /// One config write per folder at a time (`notes::folders`), so concurrent
    /// icon + iconColor updates never interleave stale `recorded_appearance` reads.
    pub(crate) folder_order: WriteOrder,
    pub(crate) trash: Trash,
    /// The files this run wrote for its notes, which a save replaces with no version: set by a
    /// create ([`super::create`]), kept by the saves ([`super::update`]).
    pub(crate) own_files: Arc<OwnFiles>,
    /// The tag templates' fills that can still be taken back ([`super::tag_template`]).
    pub(crate) undos: Undos,
    /// Held while a tag rename runs (`notes::tag_rename`): one at a time.
    pub(crate) renaming: Mutex<()>,
    /// Held while a field rename runs (`tags::schema::rename`): one at a time.
    pub(crate) field_renaming: Mutex<()>,
    /// Held while the option renames run (`notes::option_rename`): one run at a time, with the
    /// notes they wrote.
    pub(crate) option_renaming: Mutex<Written>,
    /// Told of an option rename cleared with notes still holding the old option
    /// ([`Self::on_option_rename_unfinished`]).
    pub(crate) option_rename_unfinished: OnceLock<UnfinishedSink>,
    /// The notes task writes reached, until their files take the header status
    /// ([`Self::register_task_status`]).
    pub(crate) task_status: StatusQueue,
    /// Test hook: runs once inside the next journal save, after the day's new file is written
    /// aside and before it lands ([`Self::before_next_day_file_lands`]).
    pub(crate) day_file_lands: Mutex<Option<Box<dyn FnOnce() + Send>>>,
    /// The rows of new files whose syncs wait for a batch ([`super::held_rows`]).
    pub(crate) held_rows: Mutex<Vec<super::held_rows::HeldRow>>,
    /// One-use receipts for folders whose OS trash refused and that wait for user confirmation
    /// ([`super::folder_delete`]).
    pub(crate) folder_recoveries: PendingRecoveries,
    /// Test hook: runs once inside the next tag rename's edit of a file, after its new text is
    /// written aside and before it lands ([`Self::before_next_rename_lands`]).
    #[cfg(feature = "test-hooks")]
    pub(crate) rename_lands: Mutex<Option<Box<dyn FnOnce() + Send>>>,
    /// Test hook: the next tag rename stops after a note's file is written and before its
    /// record is ([`Self::crash_after_next_rename_write`]).
    #[cfg(feature = "test-hooks")]
    pub(crate) crash_after_rename_write: AtomicBool,
    /// Test hook: the next tag rename's next file edit fails
    /// ([`Self::fail_next_rename_edit`]).
    #[cfg(feature = "test-hooks")]
    pub(crate) fail_rename_edit: AtomicBool,
    /// Test hook: the next tag rename's next body-tag cache write fails
    /// ([`Self::fail_next_rename_body_cache`]).
    #[cfg(feature = "test-hooks")]
    pub(crate) fail_rename_body_cache: AtomicBool,
    /// Test hook: the field rename keeps this note every time, as for an edit its file has and
    /// its document has not read yet ([`Self::keep_in_field_rename`]).
    #[cfg(feature = "test-hooks")]
    pub(crate) field_rename_keeps: Mutex<Option<String>>,
    /// Test hook: the option rename fails this note with the error on every try
    /// ([`Self::fail_in_option_rename`]).
    #[cfg(feature = "test-hooks")]
    pub(crate) option_rename_fails: Mutex<Option<(String, NoteFailure)>>,
    /// Test hook: the next moved note's refs edit fails its feed (`AppEdit::fail_next_feed`).
    #[cfg(feature = "test-hooks")]
    pub(crate) fail_next_ref_feed: AtomicBool,
    /// Test hook: the next save's edit fails its feed.
    #[cfg(feature = "test-hooks")]
    fail_next_save_feed: AtomicBool,
}

impl NotesService {
    pub fn new(tier: Arc<VaultTier>, store: Arc<dyn SecureStore>) -> Arc<Self> {
        Self::with_trash(tier, store, move_to_trash)
    }

    /// The tier's note rows, which an attachment delete asks whether the walk gave every file a
    /// row ([`crate::attachments::delete`]).
    pub fn rows(&self) -> Arc<RowOwner> {
        self.tier.rows()
    }

    /// Where this service's deletes move a file.
    pub fn trash(&self) -> Trash {
        self.trash
    }

    /// [`Self::new`] with another trash, for a test that cannot use the OS trash.
    #[doc(hidden)]
    pub fn with_trash(
        tier: Arc<VaultTier>,
        store: Arc<dyn SecureStore>,
        trash: Trash,
    ) -> Arc<Self> {
        let own_files = tier.own_files();
        Arc::new(Self {
            tier,
            store,
            order: WriteOrder::default(),
            folder_order: WriteOrder::default(),
            trash,
            own_files,
            undos: Undos::default(),
            renaming: Mutex::new(()),
            field_renaming: Mutex::new(()),
            option_renaming: Mutex::default(),
            option_rename_unfinished: OnceLock::new(),
            task_status: StatusQueue::default(),
            day_file_lands: Mutex::new(None),
            held_rows: Mutex::new(Vec::new()),
            folder_recoveries: PendingRecoveries::default(),
            #[cfg(feature = "test-hooks")]
            rename_lands: Mutex::new(None),
            #[cfg(feature = "test-hooks")]
            crash_after_rename_write: AtomicBool::new(false),
            #[cfg(feature = "test-hooks")]
            fail_rename_edit: AtomicBool::new(false),
            #[cfg(feature = "test-hooks")]
            fail_rename_body_cache: AtomicBool::new(false),
            #[cfg(feature = "test-hooks")]
            field_rename_keeps: Mutex::new(None),
            #[cfg(feature = "test-hooks")]
            option_rename_fails: Mutex::new(None),
            #[cfg(feature = "test-hooks")]
            fail_next_ref_feed: AtomicBool::new(false),
            #[cfg(feature = "test-hooks")]
            fail_next_save_feed: AtomicBool::new(false),
        })
    }

    /// The journal of the open vault, for its reads (`journal::calendar`).
    pub fn journal(&self, open: &OpenVault) -> Result<Arc<Journal>, NotesError> {
        Ok(self.tier.device().journal(&open.vault)?)
    }

    /// Electron's `ensureTagDefinitions` after `createNote` and `updateNote` (#4732): a
    /// definition for each of `header`, then each `#tag` of `body`, that has no record
    /// ([`memry_core::domain::tag_mint::define_used`]), before the command sends
    /// `notes:tags-changed`. The tag lists read the note's tags once it is written, and a tag
    /// with no definition reads its name's default colour, which the index pass's mint then
    /// replaced. Create passes no body: its body tags are not indexed yet, so the pass that
    /// indexes them mints them and sends `TagsDefined`. The note is written either way: a
    /// failure is logged and that pass mints it.
    pub(crate) fn define_tags(&self, open: &OpenVault, header: &[String], body: &str) {
        let mut tags = header.to_vec();
        tags.extend(body_tags::extract_markdown(body));
        if tags.is_empty() {
            return;
        }
        let minted = match self.tier.device().tag_hub(&open.vault) {
            Ok(hub) => hub.define_used(&tags).map_err(|error| error.to_string()),
            Err(error) => Err(format!("no device identity: {error}")),
        };
        if let Err(error) = minted {
            tracing::warn!(
                scope = SCOPE,
                "tags not defined, the index pass retries: {error}"
            );
        }
    }

    /// Test hook: `hook` runs inside the next journal save, between its file write and the
    /// record's mirror, as a pull or an outside edit can.
    #[doc(hidden)]
    pub fn before_next_day_file_lands(&self, hook: Box<dyn FnOnce() + Send>) {
        *self
            .day_file_lands
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = Some(hook);
    }

    /// Test hook: `hook` runs inside the next tag rename's edit of a file, between the write of
    /// its new text aside and its rename over the file, as an outside edit can.
    #[cfg(feature = "test-hooks")]
    #[doc(hidden)]
    pub fn before_next_rename_lands(&self, hook: Box<dyn FnOnce() + Send>) {
        *self
            .rename_lands
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = Some(hook);
    }

    /// The next tag rename stops as a crash would, after a note's file is written and before
    /// its record takes the new name.
    #[cfg(feature = "test-hooks")]
    #[doc(hidden)]
    pub fn crash_after_next_rename_write(&self) {
        self.crash_after_rename_write.store(true, Ordering::Relaxed);
    }

    /// Holds the tag rename lock, as a rename running (or a refused one, a moment) holds it.
    #[cfg(feature = "test-hooks")]
    #[doc(hidden)]
    pub fn hold_tag_rename(&self) -> std::sync::MutexGuard<'_, ()> {
        self.renaming.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The next tag rename's next file edit fails, as a note it cannot write does.
    #[cfg(feature = "test-hooks")]
    #[doc(hidden)]
    pub fn fail_next_rename_edit(&self) {
        self.fail_rename_edit.store(true, Ordering::Relaxed);
    }

    /// The next tag rename's next body-tag cache write fails.
    #[cfg(feature = "test-hooks")]
    #[doc(hidden)]
    pub fn fail_next_rename_body_cache(&self) {
        self.fail_rename_body_cache.store(true, Ordering::Relaxed);
    }

    /// The field rename keeps `note_id` (`None`: none) on every try, as Electron's keeps a locked
    /// note.
    #[cfg(feature = "test-hooks")]
    #[doc(hidden)]
    pub fn keep_in_field_rename(&self, note_id: Option<&str>) {
        *self
            .field_rename_keeps
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = note_id.map(str::to_owned);
    }

    /// The option renames tell `sink` of a job they cleared with notes still holding the old
    /// option (`notes::option_rename`). Set once, by the shell; a second sink is ignored.
    pub fn on_option_rename_unfinished(&self, sink: UnfinishedSink) {
        if self.option_rename_unfinished.set(sink).is_err() {
            tracing::warn!(scope = SCOPE, "an option rename sink was already set");
        }
    }

    /// The option rename fails `note` (`None`: none) with `error()` on every try.
    #[cfg(feature = "test-hooks")]
    #[doc(hidden)]
    pub fn fail_in_option_rename(&self, note: Option<(&str, NoteFailure)>) {
        *self
            .option_rename_fails
            .lock()
            .unwrap_or_else(PoisonError::into_inner) =
            note.map(|(id, error)| (id.to_owned(), error));
    }

    /// The edit a note's or a day's save runs through.
    pub(crate) fn save_edit(&self, open: &OpenVault) -> Result<AppEdit, AppEditError> {
        let edit = AppEdit::new(&self.tier, open)?;
        #[cfg(feature = "test-hooks")]
        if self.fail_next_save_feed.swap(false, Ordering::Relaxed) {
            edit.fail_next_feed();
        }
        Ok(edit)
    }

    /// Test hook: the next save's feed fails, as for a document that does not load, so its
    /// file is written and the watcher brings it in.
    #[cfg(feature = "test-hooks")]
    #[doc(hidden)]
    pub fn fail_next_save_feed(&self) {
        self.fail_next_save_feed.store(true, Ordering::Relaxed);
    }

    /// Test hook: the next moved note's refs edit fails its feed, as for a document that does
    /// not load, so its file is written and the watcher brings it in.
    #[cfg(feature = "test-hooks")]
    #[doc(hidden)]
    pub fn fail_next_ref_feed(&self) {
        self.fail_next_ref_feed.store(true, Ordering::Relaxed);
    }
}

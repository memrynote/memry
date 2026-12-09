//! `Editor`: the note and journal documents editor windows type into (desktop
//! Step 14, #3531). Reached from [`crate::api::vault::Vault::editor`]. Not
//! exported over UniFFI: iOS edits bodies through its own path.
//!
//! One owner per vault holds every resident document ([`Resident`]). A window
//! opens a document and receives its whole state; each edit it sends comes back
//! here as a Yjs update, and [`Editor::apply_update`] stores it, queues it for
//! the other devices and applies it to the resident document, then hands it to
//! every listener of that document with its [`Origin`], so the other windows
//! catch up.
//!
//! **Every other writer of the body log reaches the resident documents** (14c-1):
//! a sync merge, a delete's purge, an outside edit fed from the file, a note or
//! journal command. The editor observes its vault's database
//! ([`crate::crdt::body_writes`]); after any write closure that wrote a resident
//! or held document's log, it reads the rows that closure wrote back from the
//! committed log by key, applies them and hands each that added something to
//! the listeners with the writer's [`Origin`] (`catch_up.rs`). A write that
//! rolled back adds nothing. A log that moved to a new epoch was purged: the
//! document goes, its holders are stale until they open it again, and the
//! listeners hear [`Notice::Purged`] ([`Editor::purge`]). The editor's own
//! writes run untold: it fans them out itself, and it holds the resident set
//! while it writes.
//!
//! **Durable before acknowledged** (FR-030, data-model §A.2): the update row and
//! its outbox row commit in one transaction, and [`Applied`] and the fan-out
//! exist only after that commit. The update is applied to the resident document
//! first, so an update `yrs` refuses writes nothing, and one that changes
//! nothing (a resend, a sync-step-2 diff with nothing new) is neither stored,
//! queued nor fanned out, as Electron's `Y.applyUpdate` fires no update for it.
//! When the rows or the commit then fail, the resident document is dropped and
//! the next access replays it from the log. The bytes are stored exactly as
//! received (chapter 12 §12.5.0), and a local-only note gets its log row and no
//! outbox row ([`crate::sync::outbox::enqueue`] decides that).
//!
//! **A read-only note takes no window edit.** [`Opened::read_only`] says why: its
//! file is large-file class as its last read measured it (the app shows it in
//! the large-file viewer), the vault's database is read-only, it is locked, or
//! its server body is owed and has not landed ([`ReadOnly::BodyNotPulled`]).
//! [`Editor::apply_update`] checks on the writer and refuses before the update is
//! applied, stored, queued or fanned out.
//!
//! **Every `yrs` transaction on a resident document runs under the resident
//! lock**, reads included ([`Editor::with_document`]). `yrs` does not wait for a
//! busy document, it refuses (`DocumentBusy`): a read outside the lock made a
//! concurrent edit fail, and the window's later edits, which depend on it, then
//! waited forever in the document's pending set. Holding the lock through the
//! commit also keeps a reader from seeing an edit whose commit then fails.
//!
//! A resident document authors its own writes only under the writer right after
//! its replay, so they follow every committed update: the deletion of exact-copy
//! roots (#5375, `exact_copies.rs`), then the repair of blocks without an id
//! (`repairEmptyBlockIds`), each stored with its outbox row (`Editor::load`).
//!
//! The host has no threads and no clock of its own: the shell calls
//! [`Editor::sweep`] on its timer, and [`Editor::compact`] for each document
//! [`Editor::compaction_due`] names (`compaction.rs`). Every method blocks on the vault's writer
//! connection; the shell runs them in `spawn_blocking`. Locks are taken in one
//! order, the resident set and then the writer, and no lock is held while a
//! listener runs, but one: [`Editor::apply_update`] tells the rows it caught up of
//! another writer, and a load's repair, with the resident set held, so that writer,
//! whose own catch-up takes the set, returns only once its rows reached the
//! listeners. A listener therefore never takes the resident set (an editor call).
//! A listener that panics is caught and reported on stderr, so the caller still
//! gets its answer for a durable edit and the other listeners
//! still run. Listeners run on the caller's thread: [`Editor::apply_update`]'s,
//! any core writer's after its writer is released, and [`Editor::open`]'s,
//! [`Editor::state_vector`]'s and [`Editor::state_diff`]'s when a load repaired
//! the document. A shell never holds a lock a listener takes across these.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};

use rusqlite::Connection;
use yrs::updates::decoder::Decode as _;
use yrs::{ReadTxn as _, StateVector};

use crate::api::errors::{AuthError, StorageError};
use crate::api::excluded_paths::ExcludedPaths;
use crate::api::tasks_write::now_ms;
use crate::crdt::editor_resident::{EDITOR_LIFECYCLE, Resident};
use crate::crdt::errors::CrdtError;
use crate::crdt::markdown_seed::body_is_empty;
use crate::crdt::registry::{Document, UpdateSink};
use crate::crdt::{BODY_FRAGMENT, epoch};
use crate::crypto::keys;
use crate::domain::body_write::append_in;
use crate::domain::notes::journal_day::body_owner;
use crate::markdown::convert::api::Converter;
use crate::markdown::schema::callout_types::CalloutTypes;
use crate::seams::secure_store::{SecureStore, SecureStoreKey};
use crate::storage::Db;
use crate::storage::nested_tx;
use crate::sync::body_debt;

use crate::crdt::body_writes::BodyWrite;
pub use crate::crdt::body_writes::Origin;
pub use crate::crdt::compact::Folded;
pub use compaction::COMPACTION_GROWTH_BYTES;
pub use listeners::{Listener, ListenerId, Notice};
pub use read_only::ReadOnly;

use edit::{Edit, Landed};
use listeners::Listeners;
use read_only::{body_not_pulled, read_only};

mod catch_up;
mod compaction;
mod edit;
mod exact_copies;
mod fork;
mod holders;
mod listeners;
mod read_only;

/// What a window receives when it opens a document.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Opened {
    /// The whole document as one v1 update, every root included, the ones this
    /// build does not know as well (chapter 12 §12.5.1).
    pub state: Vec<u8>,
    pub state_vector: Vec<u8>,
    /// The body is empty and no server body is owed: the shell may seed it from
    /// the note's file. A note owed its server body is never seeded here: a seed
    /// shares no Yjs items with that body, and the merge would hold both (#2536).
    pub needs_seed: bool,
    /// Why the window must not edit it, when it must not.
    pub read_only: Option<ReadOnly>,
}

/// A stored edit.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Applied {
    /// Its sequence in the document's local namespace.
    pub seq: i64,
    /// Its outbox row; `None` for a local-only note.
    pub outbox_id: Option<i64>,
}

/// Whether the documents' edits reach disk.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Health {
    /// False when the vault's database opened read-only: every edit is then
    /// refused ([`Editor::apply_update`] fails), so it lives only in the window
    /// that typed it, and no other window or device sees it.
    pub persistent: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum EditorError {
    /// No live note or journal day has this id. Nothing was written.
    #[error("no live note or journal day {note_id}")]
    NotFound { note_id: String },
    /// The document's log does not replay. It does not open for editing until
    /// the app restarts; its text stays readable, and nothing was removed.
    #[error("the body of {note_id} cannot be replayed")]
    Unreadable { note_id: String },
    /// The note is locked: the edit was refused before anything was written. The text is
    /// Electron's `VAULT_LOCKED_NOTE_MESSAGE` (`packages/contracts/src/vault-locks-api.ts`):
    /// agents relay it verbatim and the renderer shows it localized.
    #[error("The owner made this note read-only.")]
    Locked { note_id: String },
    /// The note's file is excluded ([`ExcludedPaths`]): the edit was refused before anything
    /// was written.
    #[error("This note is in an excluded folder.")]
    Excluded { note_id: String },
    /// The note's file is large-file class: the edit was refused before
    /// anything was written. Electron has no text for it (its renderer never
    /// mounts an editor on a large file); this one is shown to the user.
    #[error("This note is too large to edit. It opens read-only.")]
    LargeFile { note_id: String },
    /// The vault's database is read-only on this device ([`ReadOnly::Database`]): the edit was
    /// refused before anything was applied.
    #[error("This device can't save changes: its database is read-only.")]
    DatabaseReadOnly { note_id: String },
    /// The note waits for its server body ([`ReadOnly::BodyNotPulled`]): the edit was refused
    /// before anything was applied.
    #[error("This note's synced contents have not arrived yet. It is read-only until they do.")]
    BodyNotPulled { note_id: String },
    /// The window's copy is of a document since purged (a delete applied): it
    /// opens the document again before it edits. Nothing was written.
    #[error("{note_id} was deleted since this window opened it")]
    Purged { note_id: String },
    /// The edit deleted the first root of a fork, and was dropped behind the merge stored ahead
    /// of it (`fork.rs`): the window opens the document again before it edits.
    #[error("{note_id} merged its forked roots and dropped this window's edit")]
    Dropped { note_id: String },
    #[error(transparent)]
    Crdt(#[from] CrdtError),
}

impl From<StorageError> for EditorError {
    fn from(source: StorageError) -> Self {
        Self::Crdt(CrdtError::Storage { source })
    }
}

pub struct Editor {
    db: Db,
    device_id: String,
    resident: Mutex<Resident>,
    listeners: Mutex<Listeners>,
    /// Bytes each document's log took since its last compaction.
    grown: Mutex<HashMap<String, usize>>,
    /// Writes committed and not yet told
    /// ([`crate::crdt::body_writes::BodyObserver::bodies_committing`]).
    committing: Mutex<Vec<BodyWrite>>,
    /// The writer's read-only state, read once: it holds for the connection's
    /// life.
    read_only: OnceLock<bool>,
    /// The vault's, read on every open and edit.
    excluded: ExcludedPaths,
}

impl Editor {
    /// Built by [`crate::api::vault::Vault::editor`]. The device identity is the
    /// one core-authored writes go under, as for
    /// [`crate::api::external_feed::ExternalFeed`].
    pub(crate) fn over(
        db: Db,
        store: &Arc<dyn SecureStore>,
        excluded: ExcludedPaths,
    ) -> Result<Self, AuthError> {
        let secret =
            store
                .get(SecureStoreKey::DeviceSigningKey)?
                .ok_or(AuthError::MalformedToken {
                    what: "this device has no signing key, so it has no identity to write under"
                        .to_string(),
                })?;
        let public = secret.get(32..64).ok_or(AuthError::MalformedToken {
            what: "device signing key is not 64 bytes".to_string(),
        })?;
        Ok(Self {
            db,
            device_id: keys::local_device_id_hex(public)?,
            resident: Mutex::new(Resident::new(EDITOR_LIFECYCLE)),
            listeners: Mutex::new(Listeners::default()),
            grown: Mutex::default(),
            committing: Mutex::default(),
            read_only: OnceLock::new(),
            excluded,
        })
    }

    /// `holder` opens `note_id` and receives its state. A holder holds a
    /// document once however often it opens it.
    pub fn open(&self, note_id: &str, holder: &str) -> Result<Opened, EditorError> {
        let now = now_ms();
        let mut repaired = Vec::new();
        let mut resident = self.resident();
        let opened = self.on_writer(|conn| {
            if body_owner(conn, note_id)?.is_none() {
                return Err(not_found(note_id));
            }
            let held = resident
                .hold(note_id, holder, now, || {
                    self.load(conn, note_id, &mut repaired)
                })?
                .ok_or_else(|| unreadable(note_id))?;
            let document = &held.document;
            let opened = (|| {
                let read_only = match read_only(conn, note_id, &self.excluded)? {
                    None if body_not_pulled(conn, note_id, document)? => {
                        Some(ReadOnly::BodyNotPulled)
                    }
                    why => why,
                };
                Ok(Opened {
                    state: document.encode_state()?,
                    state_vector: document.state_vector()?,
                    // A large file's text never seeds a document (`external_feed`).
                    needs_seed: read_only != Some(ReadOnly::LargeFile)
                        && body_is_empty(document)?
                        && !body_debt::is_owed(conn, note_id)?,
                    read_only,
                })
            })();
            match &opened {
                Ok(_) => resident.reopened(note_id, holder),
                Err(_) if held.added => {
                    resident.release(note_id, holder, now);
                }
                Err(_) => {}
            }
            opened
        });
        drop(resident);
        self.tell_repair(note_id, repaired);
        opened
    }

    /// Stores `update`, a window's edit, queues it for the other devices,
    /// applies it to the resident document and hands it to the listeners as
    /// [`Origin::Local`] of `holder`. `None`: the update changed nothing, and
    /// nothing was stored or sent. A note that opens read-only refuses it
    /// ([`EditorError::LargeFile`], [`EditorError::DatabaseReadOnly`], [`EditorError::Locked`],
    /// [`EditorError::Excluded`], [`EditorError::BodyNotPulled`]) before anything is written or
    /// applied. The edit of a forked body lands behind its merge (`fork.rs`), which the
    /// listeners hear first as [`Origin::System`]; an edit the merge drops fences `holder`
    /// ([`EditorError::Dropped`]). See the module doc for the order.
    pub fn apply_update(
        &self,
        note_id: &str,
        update: &[u8],
        holder: &str,
    ) -> Result<Option<Applied>, EditorError> {
        let mut repaired = Vec::new();
        let mut caught = Vec::new();
        let applied = {
            let mut resident = self.resident();
            if resident.is_stale(note_id, holder) {
                return Err(EditorError::Purged {
                    note_id: note_id.to_owned(),
                });
            }
            let applied = self.on_writer(|conn| {
                // #5849: stamped inside the hold that writes the update row.
                let now = now_ms();
                let owner = body_owner(conn, note_id)?.ok_or_else(|| not_found(note_id))?;
                if let Some(why) = read_only(conn, note_id, &self.excluded)? {
                    let note_id = note_id.to_owned();
                    return Err(match why {
                        ReadOnly::LargeFile => EditorError::LargeFile { note_id },
                        ReadOnly::Locked => EditorError::Locked { note_id },
                        ReadOnly::Excluded => EditorError::Excluded { note_id },
                        ReadOnly::Database => EditorError::DatabaseReadOnly { note_id },
                        ReadOnly::BodyNotPulled => EditorError::BodyNotPulled { note_id },
                    });
                }
                let document = resident
                    .borrow(note_id, now, || self.load(conn, note_id, &mut repaired))?
                    .ok_or_else(|| unreadable(note_id))?;
                // A purge that committed while this edit waited for the writer,
                // before its observer fenced the holders: the edit is of the
                // deleted body (chapter 07 §7.15).
                if document.client_id() != epoch::client_id(conn, &self.device_id, note_id)? {
                    resident.purge(note_id);
                    return Err(EditorError::Purged {
                        note_id: note_id.to_owned(),
                    });
                }
                // A writer that committed while this edit waited for the writer has
                // not told yet: the edit goes on the body it made.
                caught = self
                    .catch_up_committed(conn, &document, note_id)
                    .inspect_err(|_| resident.invalidate(note_id))?;
                // After the catch-up: a pulled body that committed meanwhile lifts the wait. A
                // forked body waits for all of its log, which its merge copies (`fork.rs`).
                if body_not_pulled(conn, note_id, &document)?
                    || fork::incomplete(conn, note_id, &document)?
                {
                    return Err(EditorError::BodyNotPulled {
                        note_id: note_id.to_owned(),
                    });
                }
                let landed = edit::land(conn, &document, owner.item_type, note_id, update, now)
                    .inspect_err(|_| resident.invalidate(note_id))?;
                if landed.edit == Edit::Dropped {
                    resident.fence(note_id, holder);
                }
                Ok(landed)
            });
            // Before the documents are let go: the writer of the rows caught up returns only
            // once its own catch-up got them, and a shell takes that return to mean the windows
            // have its frames (the typing barrier's release follows the outside edit's frame).
            self.tell_repair(note_id, repaired);
            for (row, origin) in &caught {
                self.fan_out(note_id, Notice::Update(row, origin));
            }
            if let Ok(Landed {
                merge: Some((merge, _)),
                edit,
            }) = &applied
            {
                // The window whose edit was dropped is fenced and opens the document again.
                let origin = match edit {
                    Edit::Dropped => Origin::Local(holder.to_owned()),
                    _ => Origin::System,
                };
                self.fan_out(note_id, Notice::Update(merge, &origin));
            }
            applied
        };
        let Landed { merge, edit } = applied?;
        match edit {
            Edit::Stored(applied) => {
                let origin = Origin::Local(holder.to_owned());
                self.fan_out(note_id, Notice::Update(update, &origin));
                Ok(Some(applied))
            }
            Edit::Unchanged => Ok(merge.map(|(_, applied)| applied)),
            Edit::Dropped => Err(EditorError::Dropped {
                note_id: note_id.to_owned(),
            }),
        }
    }

    /// `note_id`'s body was purged (a delete applied, chapter 07 §7.15): the
    /// resident copy goes, a log that did not replay may be tried again, and
    /// the listeners hear [`Notice::Purged`], once until a holder opens it again
    /// ([`Resident::purge_told`]). A day deleted and written again is
    /// a new document under the old id, which the next open replays. Until a
    /// holder opens it again, [`Editor::apply_update`] refuses its edits
    /// ([`EditorError::Purged`]): they are edits of the deleted body.
    pub fn purge(&self, note_id: &str) {
        if self.resident().purge_told(note_id) {
            self.fan_out(note_id, Notice::Purged);
        } else {
            self.count_growth(note_id, Notice::Purged);
        }
    }

    /// The document's state vector, for the sync-step handshake.
    pub fn state_vector(&self, note_id: &str) -> Result<Vec<u8>, EditorError> {
        self.with_document(note_id, Document::state_vector)
    }

    /// What the document holds beyond `state_vector`: a window's sync step 1.
    pub fn state_diff(&self, note_id: &str, state_vector: &[u8]) -> Result<Vec<u8>, EditorError> {
        let theirs =
            StateVector::decode_v1(state_vector).map_err(|err| CrdtError::Undecodable {
                doc_id: note_id.to_owned(),
                what: err.to_string(),
            })?;
        self.with_document(note_id, |document| {
            document.read(|txn| txn.encode_diff_v1(&theirs))
        })
    }

    /// Whether the edits this host takes are stored (`crdt:get-health`).
    /// Waits for the writer on its first call only.
    pub fn health(&self) -> Result<Health, EditorError> {
        let read_only = match self.read_only.get() {
            Some(read_only) => *read_only,
            None => {
                let read_only =
                    self.on_writer(|conn| conn.is_readonly(rusqlite::MAIN_DB).map_err(storage))?;
                *self.read_only.get_or_init(|| read_only)
            }
        };
        Ok(Health {
            persistent: !read_only,
        })
    }

    /// Runs `read` on `note_id`'s document with the resident lock held, so no
    /// edit can find the document busy (see the module doc).
    fn with_document<T>(
        &self,
        note_id: &str,
        read: impl FnOnce(&Document) -> Result<T, CrdtError>,
    ) -> Result<T, EditorError> {
        let now = now_ms();
        let mut repaired = Vec::new();
        let mut resident = self.resident();
        let document = self.on_writer(|conn| {
            resident
                .borrow(note_id, now, || self.load(conn, note_id, &mut repaired))?
                .ok_or_else(|| unreadable(note_id))
        });
        // The writer is free again; the resident lock is still held.
        let read = document.and_then(|document| Ok(read(&document)?));
        drop(resident);
        self.tell_repair(note_id, repaired);
        read
    }

    /// `note_id` replayed from its log, its exact-copy roots deleted
    /// (`exact_copies.rs`) and its blocks without an id repaired
    /// (`repairEmptyBlockIds`: the editor crashes on mount without one). Each
    /// repair is stored with its outbox row before the document is kept, and
    /// handed back in `repaired`, in order, for the listeners. A read-only
    /// database keeps its block-id repair in memory only, unstored and untold, as
    /// Electron's does when its store fails (`crdt-provider.ts:1436-1449`), so the
    /// note still opens (#7173). It skips the root deletion, which it could not
    /// store, and so does an owed body ([`body_debt`]): its log may hold only the first rows of the
    /// server's, two seeds whose later edits have not landed, and the deletion
    /// would take those edits with the root, on every device. They run under the writer
    /// right after the replay, so its clock follows every committed update of
    /// this device. Nothing else authors through a resident document.
    ///
    /// A locked note is repaired too, as Electron repairs it
    /// (`crdt-provider.ts:933-940`): block ids are not the owner's text. Electron
    /// keeps its repair on the device (its update listener attaches after it);
    /// this one is queued, on purpose (#3531 14e-2): two devices repairing apart
    /// mint two ids for one block, and only the queued repair lets them settle on
    /// one, which a peer takes as it takes any remote edit of a locked note.
    fn load(
        &self,
        conn: &Connection,
        note_id: &str,
        repaired: &mut Vec<Vec<u8>>,
    ) -> Result<Arc<Document>, CrdtError> {
        // One-shot: taken after the repair, so a later authored write would
        // be reported, never collected and silently left unstored.
        let authored: Arc<Mutex<Option<Vec<Vec<u8>>>>> = Arc::new(Mutex::new(Some(Vec::new())));
        let sink: UpdateSink = {
            let authored = Arc::clone(&authored);
            Arc::new(move |doc_id, bytes: &[u8]| {
                let mut authored = authored.lock().unwrap_or_else(PoisonError::into_inner);
                match authored.as_mut() {
                    Some(updates) => updates.push(bytes.to_vec()),
                    None => {
                        debug_assert!(false, "a resident document authored past its load");
                        eprintln!("memry editor: {doc_id} authored past its load; not stored");
                    }
                }
            })
        };
        // The replay and its repair's append in one write-locked transaction
        // (#5734).
        let tx = nested_tx::begin(conn).map_err(storage_crdt)?;
        let document = epoch::open_for_write(&tx, &self.device_id, note_id, sink)?;
        self.count_loaded(&tx, note_id)?;
        let read_only = tx.is_readonly(rusqlite::MAIN_DB).map_err(storage_crdt)?;
        if !read_only && !body_debt::is_owed(&tx, note_id)? {
            let copies = exact_copies::collapse(&document);
            if copies > 0 {
                eprintln!("memry editor: {note_id} deleted {copies} exact-copy root(s) on load");
            }
        }
        Converter::new(CalloutTypes::default()).repair_empty_block_ids(&document, BODY_FRAGMENT);
        let updates = authored
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take()
            .unwrap_or_default();
        if updates.is_empty() || read_only {
            if !updates.is_empty() {
                eprintln!(
                    "memry editor: {note_id} repaired its block ids in memory only: the database is read-only"
                );
            }
            tx.commit().map_err(storage_crdt)?;
            return Ok(document);
        }
        let owner = body_owner(&tx, note_id)?.ok_or_else(|| CrdtError::Storage {
            source: StorageError::Failed {
                what: format!("no live note or journal day {note_id} to repair"),
            },
        })?;
        let now = now_ms();
        for update in &updates {
            append_in(&tx, owner.item_type, note_id, update, now)?;
        }
        tx.commit().map_err(storage_crdt)?;
        *repaired = updates;
        Ok(document)
    }

    /// Hands the repairs made while loading `note_id` to its listeners, in order.
    fn tell_repair(&self, note_id: &str, repaired: Vec<Vec<u8>>) {
        for update in &repaired {
            self.fan_out(note_id, Notice::Update(update, &Origin::System));
        }
    }

    /// The writer, untold: the editor fans its own writes out, and it holds
    /// the resident set here, which hearing of a write takes.
    fn on_writer<T>(
        &self,
        f: impl FnOnce(&mut Connection) -> Result<T, EditorError>,
    ) -> Result<T, EditorError> {
        self.db.call_blocking_untold(|conn| Ok(f(conn)))?
    }

    fn resident(&self) -> MutexGuard<'_, Resident> {
        self.resident.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

fn not_found(note_id: &str) -> EditorError {
    EditorError::NotFound {
        note_id: note_id.to_owned(),
    }
}

fn unreadable(note_id: &str) -> EditorError {
    EditorError::Unreadable {
        note_id: note_id.to_owned(),
    }
}

fn storage_error(error: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
    }
}

fn storage_crdt(error: rusqlite::Error) -> CrdtError {
    storage_error(error).into()
}

fn storage(error: rusqlite::Error) -> EditorError {
    storage_crdt(error).into()
}

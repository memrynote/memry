//! [`EditorHost`]: the open vault's editor, served to windows.
//!
//! **Subscribed before opened.** A window's subscriber and the document's listener are in place
//! before core opens the document for it, so an update committed while the open runs reaches
//! the window: either inside the state it receives or on its channel, and Yjs ignores the one it
//! gets twice. The renderer's sync step 1 after the open heals the same gap a second way.
//!
//! **Built on first use.** The open vault is recorded when it opens; its `Editor` is taken from
//! `Vault::editor` (built once, then cached) by each call. The editor needs the device identity,
//! so a keychain that is locked while the vault opens fails the calls made while it stays
//! locked, with its own error, and not the rest of the session.
//!
//! **Lock order.** Core calls a listener on the thread of any write of the document, after the
//! writer was released and with none of its locks held but its resident set (a window's edit
//! telling the rows it caught up), and the listener takes only the subscriber map. The map is a leaf: it is held around map changes and core's subscribe or
//! unsubscribe (which take only core's listener list), never while anything writes to core.

use std::collections::HashMap;
use std::collections::hash_map::Entry;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

use memry_core::api::editor::{Editor, EditorError, ListenerId, Notice, Opened, Origin, ReadOnly};
use memry_core::api::vault::Vault;
use memry_core::seams::secure_store::SecureStore;

use super::compaction::{COMPACT_EVERY, compact_due};
use super::typing::Barriers;
use super::{Deliver, EditorHostError, Subscriber, frame};
use crate::session::projection::CancelToken;
use crate::session::{OpenStage, OpenVault, Session, canonical, lock};

/// How often unheld documents past their grace period are unloaded.
const SWEEP_EVERY: Duration = Duration::from_secs(15);
const SWEEP_TICK: Duration = Duration::from_millis(100);

/// The editor's lifecycle, for the windows (`crdt:provider-reset`, `crdt:provider-ready`), and
/// the window edits the note file must follow.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HostEvent {
    /// The vault closed: every window's binding is dead. Windows wait for `Ready` to reopen.
    Reset,
    /// The vault at `vault_path` serves `open` again.
    Ready { vault_path: String },
    /// A window's edit of `note_id` is stored, or dropped behind the merge of a forked body
    /// stored ahead of it ([`EditorError::Dropped`]): its file is written from the body once the
    /// note is quiet (`VaultTier::schedule`, Electron's `scheduleWriteback` for an IPC origin).
    Edited { note_id: String },
    /// A window opened `note_id` read-only because its server body has not landed
    /// ([`ReadOnly::BodyNotPulled`]): the shell asks for a sync pass, whose body step pulls the
    /// owed bodies. Desktop sync has no pull of one note's body.
    BodyOwed { note_id: String },
}

/// `crdt:get-health`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EditorHealth {
    pub persistent: bool,
    /// Launches in a row, this one included, whose edits were not stored. The streak across
    /// launches is not kept yet, so it counts this launch only.
    pub in_memory_sessions: u32,
}

struct Doc {
    listener: ListenerId,
    subscribers: Vec<Subscriber>,
}

type Docs = Mutex<HashMap<String, Doc>>;

/// When each document a window opened in this vault last took a server update. Bounded by the
/// documents opened while the vault stays open; it goes with the vault.
type RemoteUpdates = Mutex<HashMap<String, Instant>>;

/// The open vault, recorded by its open hook.
#[derive(Clone)]
struct Served {
    vault: Weak<Vault>,
    path: PathBuf,
    docs: Arc<Docs>,
    remote: Arc<RemoteUpdates>,
}

/// The open vault's editor for one call.
struct Live {
    editor: Arc<Editor>,
    path: PathBuf,
    docs: Arc<Docs>,
    remote: Arc<RemoteUpdates>,
}

pub struct EditorHost {
    store: Arc<dyn SecureStore>,
    notify: Box<dyn Fn(HostEvent) + Send + Sync>,
    served: Mutex<Option<Served>>,
    pub(super) barriers: Barriers,
}

impl EditorHost {
    pub fn new(
        store: Arc<dyn SecureStore>,
        notify: impl Fn(HostEvent) + Send + Sync + 'static,
    ) -> Arc<Self> {
        Arc::new(Self {
            store,
            notify: Box::new(notify),
            served: Mutex::new(None),
            barriers: Barriers::default(),
        })
    }

    /// Serves each vault from its open until its close, says so to the windows, sweeps its
    /// unheld documents on [`SWEEP_EVERY`] and compacts the documents that grew on
    /// [`COMPACT_EVERY`].
    pub fn register(self: &Arc<Self>, session: &Session) {
        let host = Arc::clone(self);
        session.on_open(
            "editor-host",
            OpenStage::Defaults,
            Arc::new(move |view| {
                *lock(&host.served) = Some(Served {
                    vault: Arc::downgrade(&view.vault),
                    path: canonical(&view.path),
                    docs: Arc::default(),
                    remote: Arc::default(),
                });
                Ok(())
            }),
        );
        let host = Arc::clone(self);
        session.on_open(
            "editor-ready",
            OpenStage::SyncStart,
            Arc::new(move |view| {
                if host.serves(view) {
                    (host.notify)(HostEvent::Ready {
                        vault_path: view.path.to_string_lossy().into_owned(),
                    });
                }
                Ok(())
            }),
        );
        let host = Arc::clone(self);
        session.on_background(
            "editor-sweep",
            Arc::new(move |view, cancel| {
                while waited(SWEEP_EVERY, cancel) {
                    if host.serves(view)
                        && let Ok(live) = host.live()
                    {
                        live.editor.sweep(now_ms());
                    }
                }
                Ok(())
            }),
        );
        let host = Arc::clone(self);
        session.on_background(
            "editor-compaction",
            Arc::new(move |view, cancel| {
                while waited(COMPACT_EVERY, cancel) {
                    if host.serves(view)
                        && let Ok(live) = host.live()
                    {
                        compact_due(&live.editor, cancel);
                    }
                }
                Ok(())
            }),
        );
        let host = Arc::clone(self);
        session.on_close("editor-host", Arc::new(move |view| host.stop(view)));
    }

    /// `view` closed: its windows' subscriptions go with the record (its listeners find no
    /// subscriber), and every window hears the reset. A late close of an earlier vault leaves
    /// the open one served and its windows bound.
    pub fn stop(&self, view: &OpenVault) {
        {
            let mut served = lock(&self.served);
            let ours = served
                .as_ref()
                .is_some_and(|s| Weak::ptr_eq(&s.vault, &Arc::downgrade(&view.vault)));
            if !ours {
                return;
            }
            *served = None;
        }
        (self.notify)(HostEvent::Reset);
    }

    /// `subscriber`'s window opens `note_id` and receives its state; from now on every update
    /// another window or writer commits reaches its channel. `vault_path` is the vault the
    /// window's editor belongs to, when it says.
    pub fn open(
        &self,
        note_id: &str,
        vault_path: Option<&Path>,
        subscriber: Subscriber,
    ) -> Result<Opened, EditorHostError> {
        let live = self.live()?;
        if vault_path.is_some_and(|path| canonical(path) != live.path) {
            return Err(EditorHostError::OtherVault);
        }
        let label = subscriber.window_label.clone();
        let channel = Arc::clone(&subscriber.channel);
        let replaced = live.subscribe(note_id, subscriber);
        let opened = live.editor.open(note_id, &label).map_err(|error| {
            // A window that had the document open keeps it, as core keeps its hold.
            if !replaced {
                live.drop_channel(note_id, &channel);
            }
            EditorHostError::from(error)
        })?;
        if opened.read_only == Some(ReadOnly::BodyNotPulled) {
            (self.notify)(HostEvent::BodyOwed {
                note_id: note_id.to_owned(),
            });
        }
        Ok(opened)
    }

    /// A window's edit: stored, queued and sent to the other windows. Refused unless the window
    /// opened the document in this vault.
    pub fn apply_update(
        &self,
        note_id: &str,
        update: &[u8],
        window_label: &str,
    ) -> Result<(), EditorHostError> {
        let live = self.live()?;
        live.require_open(note_id, window_label)?;
        let applied = live.editor.apply_update(note_id, update, window_label);
        if matches!(applied, Ok(Some(_)) | Err(EditorError::Dropped { .. })) {
            (self.notify)(HostEvent::Edited {
                note_id: note_id.to_owned(),
            });
        }
        applied?;
        Ok(())
    }

    /// Sync step 1: what the document holds beyond the window's `state_vector`, and the
    /// document's own state vector. Refused unless the window opened the document in this vault.
    pub fn sync_step_1(
        &self,
        note_id: &str,
        state_vector: &[u8],
        window_label: &str,
    ) -> Result<(Vec<u8>, Vec<u8>), EditorHostError> {
        let live = self.live()?;
        live.require_open(note_id, window_label)?;
        let diff = live.editor.state_diff(note_id, state_vector)?;
        Ok((diff, live.editor.state_vector(note_id)?))
    }

    /// The whole state of `note_id`'s document while a window holds it open, `None` while none
    /// does: Electron answered `getCrdtDocMarkdown` only for a document an editor had loaded and
    /// not yet closed (`apps/desktop/src/main/test-hooks.ts:552`). e2e reads only.
    #[cfg(feature = "e2e")]
    pub fn open_state(&self, note_id: &str) -> Result<Option<Vec<u8>>, EditorHostError> {
        // The v1 encoding of the empty state vector (no clients): the diff is everything.
        const EMPTY_STATE_VECTOR: [u8; 1] = [0];
        let live = self.live()?;
        if !live.editor.is_open(note_id) {
            return Ok(None);
        }
        Ok(Some(live.editor.state_diff(note_id, &EMPTY_STATE_VECTOR)?))
    }

    /// The window closed its editor of `note_id`.
    pub fn close(&self, note_id: &str, window_label: &str) {
        if let Ok(live) = self.live() {
            live.editor.release(note_id, window_label);
            live.drop_window(note_id, window_label);
        }
    }

    /// The window is gone (closed, or its page died or was replaced): it lets go of every
    /// document it held, and nothing is sent to it any more.
    pub fn forget_window(&self, window_label: &str) {
        let Ok(live) = self.live() else { return };
        live.editor.release_holder(window_label);
        let mut docs = lock(&live.docs);
        docs.retain(|_, doc| {
            doc.subscribers.retain(|s| s.window_label != window_label);
            if doc.subscribers.is_empty() {
                live.editor.unsubscribe(doc.listener);
            }
            !doc.subscribers.is_empty()
        });
    }

    pub fn health(&self) -> Result<EditorHealth, EditorHostError> {
        // With no vault open nothing is held in memory: Electron answers from the last launch's
        // verdict, which is persistent unless its store failed.
        let Ok(live) = self.live() else {
            return Ok(EditorHealth {
                persistent: true,
                in_memory_sessions: 0,
            });
        };
        let persistent = live.editor.health()?.persistent;
        Ok(EditorHealth {
            persistent,
            in_memory_sessions: u32::from(!persistent),
        })
    }

    /// Readwise leaves a note of `vault_path` alone while it is busy (`note-writer.ts:223`
    /// `isBusy`): a window has it open or closed it within the editor's grace period (its last
    /// save may still be on the way), or it took a server update less than `within` ago. Busy
    /// too when `vault_path` is not the vault served (a run that outlived its vault writes
    /// nothing).
    pub fn is_busy(&self, vault_path: &Path, note_id: &str, within: Duration) -> bool {
        self.serving(vault_path).is_none_or(|live| {
            live.editor.held_lately(note_id) || recent(&live.remote, note_id, within)
        })
    }

    /// Whether a document of `vault_path` a window opened took a server update less than
    /// `within` ago (`wasRecentNetworkUpdate`); true when `vault_path` is not the vault served.
    /// Departure: Electron's user-started writes (re-import, reset) skip both checks
    /// (`note-writer.ts:244-245`); here a user-started command still checks this one, so it never
    /// writes over a server update the note file has not caught up with.
    pub fn took_remote_update(&self, vault_path: &Path, note_id: &str, within: Duration) -> bool {
        self.serving(vault_path)
            .is_none_or(|live| recent(&live.remote, note_id, within))
    }

    /// The served vault's editor, if `vault_path` is that vault.
    fn serving(&self, vault_path: &Path) -> Option<Live> {
        self.live()
            .ok()
            .filter(|live| canonical(vault_path) == live.path)
    }

    fn live(&self) -> Result<Live, EditorHostError> {
        let served = lock(&self.served)
            .clone()
            .ok_or(EditorHostError::NotServing)?;
        let vault = served.vault.upgrade().ok_or(EditorHostError::NotServing)?;
        let editor = vault
            .editor(Arc::clone(&self.store))
            .map_err(EditorHostError::Identity)?;
        Ok(Live {
            editor,
            path: served.path,
            docs: served.docs,
            remote: served.remote,
        })
    }

    /// The windows that have `note_id` open in the vault served now.
    pub(super) fn subscribers(&self, note_id: &str) -> Vec<Subscriber> {
        let Some(docs) = lock(&self.served).as_ref().map(|s| Arc::clone(&s.docs)) else {
            return Vec::new();
        };
        lock(&docs)
            .get(note_id)
            .map(|doc| doc.subscribers.clone())
            .unwrap_or_default()
    }

    fn serves(&self, view: &OpenVault) -> bool {
        lock(&self.served)
            .as_ref()
            .is_some_and(|s| Weak::ptr_eq(&s.vault, &Arc::downgrade(&view.vault)))
    }
}

impl Live {
    /// Adds `subscriber`, or replaces its window's earlier one (a reopen brings a new channel).
    /// True when it replaced one.
    fn subscribe(&self, note_id: &str, subscriber: Subscriber) -> bool {
        let mut docs = lock(&self.docs);
        let doc = match docs.entry(note_id.to_owned()) {
            Entry::Occupied(entry) => entry.into_mut(),
            Entry::Vacant(entry) => {
                let listener = self.editor.subscribe(
                    note_id,
                    fan_out(
                        Arc::downgrade(&self.docs),
                        Arc::downgrade(&self.remote),
                        Arc::downgrade(&self.editor),
                        note_id,
                    ),
                );
                entry.insert(Doc {
                    listener,
                    subscribers: Vec::new(),
                })
            }
        };
        let label = &subscriber.window_label;
        match doc
            .subscribers
            .iter_mut()
            .find(|s| &s.window_label == label)
        {
            Some(earlier) => {
                *earlier = subscriber;
                true
            }
            None => {
                doc.subscribers.push(subscriber);
                false
            }
        }
    }

    fn require_open(&self, note_id: &str, window_label: &str) -> Result<(), EditorHostError> {
        let open = lock(&self.docs).get(note_id).is_some_and(|doc| {
            doc.subscribers
                .iter()
                .any(|s| s.window_label == window_label)
        });
        if open {
            Ok(())
        } else {
            Err(EditorHostError::NotOpen {
                note_id: note_id.to_owned(),
            })
        }
    }

    fn drop_window(&self, note_id: &str, window_label: &str) {
        self.drop_where(note_id, |s| s.window_label == window_label);
    }

    /// Drops the subscriber holding `channel`, and no later one of its window.
    fn drop_channel(&self, note_id: &str, channel: &Deliver) {
        self.drop_where(note_id, |s| Arc::ptr_eq(&s.channel, channel));
    }

    fn drop_where(&self, note_id: &str, gone: impl Fn(&Subscriber) -> bool) {
        let mut docs = lock(&self.docs);
        let Some(doc) = docs.get_mut(note_id) else {
            return;
        };
        doc.subscribers.retain(|s| !gone(s));
        if doc.subscribers.is_empty() {
            self.editor.unsubscribe(doc.listener);
            docs.remove(note_id);
        }
    }
}

/// The listener of one document: each notice goes to every subscriber but the window that sent
/// the update. A channel that cannot receive any more is dropped (its window is gone), and with
/// the last one the listener; the window's close releases its hold. Core runs it on the thread
/// of any write of the document, so it takes only the subscriber map, which no caller holds
/// while it writes. A server update is also stamped in `remote`, a leaf of its own.
fn fan_out(
    docs: Weak<Docs>,
    remote: Weak<RemoteUpdates>,
    editor: Weak<Editor>,
    note_id: &str,
) -> impl Fn(Notice<'_>) + Send + Sync + 'static {
    let note_id = note_id.to_owned();
    move |notice| {
        if let (Notice::Update(_, Origin::Remote), Some(remote)) = (notice, remote.upgrade()) {
            lock(&remote).insert(note_id.clone(), Instant::now());
        }
        let Some(docs) = docs.upgrade() else { return };
        let sender = match notice {
            Notice::Update(_, Origin::Local(holder)) => Some(holder.as_str()),
            _ => None,
        };
        let targets: Vec<Deliver> = lock(&docs)
            .get(&note_id)
            .map(|doc| {
                doc.subscribers
                    .iter()
                    .filter(|s| Some(s.window_label.as_str()) != sender)
                    .map(|s| Arc::clone(&s.channel))
                    .collect()
            })
            .unwrap_or_default();
        if targets.is_empty() {
            return;
        }
        let message = frame(notice);
        let gone: Vec<Deliver> = targets
            .into_iter()
            .filter(|channel| !channel(message.clone()))
            .collect();
        if gone.is_empty() {
            return;
        }
        let emptied = {
            let mut docs = lock(&docs);
            let Some(doc) = docs.get_mut(&note_id) else {
                return;
            };
            doc.subscribers
                .retain(|s| !gone.iter().any(|g| Arc::ptr_eq(g, &s.channel)));
            let listener = doc.listener;
            doc.subscribers
                .is_empty()
                .then(|| docs.remove(&note_id).map(|_| listener))
                .flatten()
        };
        if let (Some(listener), Some(editor)) = (emptied, editor.upgrade()) {
            editor.unsubscribe(listener);
        }
    }
}

fn recent(remote: &RemoteUpdates, note_id: &str, within: Duration) -> bool {
    lock(remote)
        .get(note_id)
        .is_some_and(|at| at.elapsed() < within)
}

/// Waits `period` in short ticks; false once `cancel` is set (the vault closed).
fn waited(period: Duration, cancel: &CancelToken) -> bool {
    let mut waited = Duration::ZERO;
    while waited < period {
        if cancel.is_cancelled() {
            return false;
        }
        std::thread::sleep(SWEEP_TICK);
        waited += SWEEP_TICK;
    }
    true
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |elapsed| {
            i64::try_from(elapsed.as_millis()).unwrap_or(i64::MAX)
        })
}

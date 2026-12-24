//! Attachment sync of the open vault (#3535, Step 18 S6): the shell around core's runners
//! (`memry_core::sync::attachments`), ported from Electron's `attachment-upload-redriver.ts`,
//! `attachment-download-redriver.ts`, `deleted-asset-release-runner.ts` and the
//! `onDownloadNeeded` handler (`ipc/sync-attachment-handlers.ts:642`).
//!
//! [`AttachmentSync`] lives as long as the vault's sync backend. Its [`ApplyObserver`] hears
//! every pulled page from the driver's open on; [`AttachmentSync::start`] hands it the driver's
//! transfer and starts the drivers, [`AttachmentSync::stop`] ends them when the driver closes.
//! Every runner settles its rows in the database before it moves on, so a stop or a crash
//! anywhere converges on the next start.
//!
//! An opened note's files download on demand, ahead of the background downloads
//! ([`download_note_files`], `ipc/sync-attachment-handlers.ts:566-591`).

mod failures;
mod inbox;
mod note_files;
mod own_file;
mod placement;
mod progress;
mod runners;
pub mod vault_files;

pub use note_files::{DownloadNoteFilesResult, NoteFilesRetry, download_note_files};
pub(crate) use placement::place_after_write;
#[cfg(test)]
pub(crate) use placement::place_linked_downloads;
pub use progress::progress_events;

use std::collections::HashSet;
use std::fmt::Display;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock, PoisonError, Weak};

use memry_core::api::auth::AuthSession;
use memry_core::api::sync::VaultSync;
use memry_core::seams::reachability::{Reachability, ReachabilityObserver, Reachable};
use memry_core::storage::Db;
use memry_core::sync::attachments::backfill::queue_note_files;
use memry_core::sync::attachments::queue::{DownloadFn, DownloadQueue, DownloadSource, VaultFiles};
use memry_core::sync::attachments::release::CanvasAssets;
use memry_core::sync::attachments::revival;
use memry_core::sync::attachments::store::download_failures;
use memry_core::sync::attachments::transfer::AttachmentTransfer;
use memry_core::sync::attachments::upload::OnProgress;
use memry_core::sync::driver::{AppliedRecord, ApplyObserver, AttachmentDownload};
use memry_core::sync::engine::PassReport;
use memry_core::sync::state::SyncState;
use tokio::sync::Notify;
use tokio::sync::broadcast::{self, error::RecvError};
use tokio::task::JoinHandle;

use crate::sync::events::{OnSyncEvent, SyncEvent};
use crate::vault::consumer::{Applied, ChangeSource};
use crate::vault::file_types::{FileType, extension, file_type_of_extension};

/// Whether background downloads run (`sync.attachmentAutoDownload`); on-demand downloads always
/// do.
pub type AutoDownload = Arc<dyn Fn() -> bool + Send + Sync>;

/// Records the row of a pulled file note that has none (the vault tier's
/// `place_file_note`), on a blocking thread; called with the note's id.
pub type FileNoteRows = Arc<dyn Fn(&str) + Send + Sync>;

/// Every attachment sync built and still alive, newest last ([`AttachmentSync::of_vault`]).
static BUILT: Mutex<Vec<Weak<Inner>>> = Mutex::new(Vec::new());

/// The open vault's attachment drivers and pull observer.
#[derive(Clone)]
pub struct AttachmentSync {
    inner: Arc<Inner>,
}

struct Inner {
    db: Db,
    vault: Arc<dyn VaultFiles>,
    auto_download: AutoDownload,
    /// Tells the renderer what a transfer did.
    on_event: OnSyncEvent,
    runtime: tokio::runtime::Handle,
    /// The last pass pulled to the feed head (`lastRunCaughtUp`); a pause or going offline
    /// clears it.
    caught_up: AtomicBool,
    paused: AtomicBool,
    online: AtomicBool,
    /// What the network is now, for the Inbox pass's download policy.
    reachable: Mutex<Reachable>,
    running: Mutex<Option<Running>>,
    /// Queues the files each note write embeds ([`AttachmentSync::watch_notes`]).
    notes_watch: Mutex<Option<JoinHandle<()>>>,
    /// Asked before a file note's own file is downloaded: a note pulled on a fresh device has
    /// no row naming its file, and the download needs one to land on (#6139).
    file_note_rows: OnceLock<FileNoteRows>,
    /// The vault's canvas asset rows and store files, for the 30-day deleted-asset release.
    canvas_assets: OnceLock<Arc<dyn CanvasAssets>>,
}

/// What the drivers of one open driver share.
#[derive(Clone)]
struct Live {
    transfer: Arc<AttachmentTransfer>,
    device_id: Arc<str>,
    /// Gates the upload re-drive on a token and a device that is not revoked.
    session: Arc<AuthSession>,
    /// Tells the renderer each upload's steps.
    upload_progress: OnProgress,
    queue: Arc<DownloadQueue>,
    /// Wakes an upload re-drive (a revived note).
    uploads: Arc<Notify>,
    /// Wakes both re-drives (the network came back).
    reconnect: Arc<Notify>,
    /// Wakes the release (the first pass that caught up).
    release: Arc<Notify>,
    /// `owner::attachment` landed this session (`markDownloadSucceeded`'s session set).
    landed: Arc<Mutex<HashSet<String>>>,
    /// `owner::attachment` an opened note is downloading (`claimRequestedDownload`'s claims).
    requested: Arc<Mutex<HashSet<String>>>,
    /// The Inbox pass over the vault folder; `None` for a backend without one.
    inbox: Option<Arc<VaultSync>>,
    /// Wakes the Inbox pass (a pass that pushed, a pulled capture).
    inbox_due: Arc<Notify>,
}

/// [`AttachmentSync::owner_files`].
#[derive(Clone)]
pub struct OwnerFiles {
    pub transfer: Arc<AttachmentTransfer>,
    pub session: Arc<AuthSession>,
}

struct Running {
    live: Live,
    task: JoinHandle<()>,
}

impl AttachmentSync {
    /// `reachability` wakes the re-drives on a reconnect and resets the download backoff on Wifi.
    pub fn new(
        db: Db,
        vault: Arc<dyn VaultFiles>,
        auto_download: AutoDownload,
        on_event: OnSyncEvent,
        reachability: &dyn Reachability,
        runtime: tokio::runtime::Handle,
    ) -> Self {
        let reachable = reachability.current();
        let inner = Arc::new(Inner {
            db,
            vault,
            auto_download,
            on_event,
            runtime,
            caught_up: AtomicBool::new(false),
            paused: AtomicBool::new(false),
            online: AtomicBool::new(reachable != Reachable::Offline),
            reachable: Mutex::new(reachable),
            running: Mutex::new(None),
            file_note_rows: OnceLock::new(),
            canvas_assets: OnceLock::new(),
            notes_watch: Mutex::new(None),
        });
        // Weak: the reachability source keeps its observers for good.
        reachability.observe(Arc::new(Network(Arc::downgrade(&inner))));
        let mut built = lock(&BUILT);
        built.retain(|built| built.strong_count() > 0);
        built.push(Arc::downgrade(&inner));
        Self { inner }
    }

    /// The attachment sync of the vault at `root`, the latest built: the sync wiring builds one
    /// per open inside the vault's sync backend, and a command asking for a note's files holds no
    /// handle to it. `None` when none was built (signed out, a local-only vault).
    pub fn of_vault(root: &Path) -> Option<Self> {
        lock(&BUILT)
            .iter()
            .rev()
            .filter_map(Weak::upgrade)
            .find(|inner| inner.vault.root() == root)
            .map(|inner| Self { inner })
    }

    /// Names the file of a pulled file note before its own file is downloaded (#6139).
    pub fn with_file_note_rows(self, rows: FileNoteRows) -> Self {
        if self.inner.file_note_rows.set(rows).is_err() {
            tracing::warn!("attachment sync: the file note rows were set twice; the first stays");
        }
        self
    }

    /// Supplies the vault's canvas asset rows and files to the deleted-asset release runner.
    pub fn with_canvas_assets(self, canvases: Arc<dyn CanvasAssets>) -> Self {
        if self.inner.canvas_assets.set(canvases).is_err() {
            tracing::warn!(
                "attachment sync: the canvas asset source was set twice; the first stays"
            );
        }
        self
    }

    /// Queues the files a note write embeds and wakes the upload re-drive, as Electron's note
    /// commands and watcher call `queueEmbeddedVaultFiles` on each write (`notes/domain.ts:46,85`,
    /// `vault/watcher.ts:1454`), so they upload with the write instead of at the next re-drive.
    /// The open walk and a write-back's `Sync` change queue nothing here: the re-drive's backfill
    /// covers what the walk found. A pulled body the write-back publishes as `App`
    /// (`writeback/pass.rs:300`, `writeback/unfiled.rs`) does queue, as it cannot be told from
    /// an app write; the plan dedupes against the note's records and skips download partials.
    /// The rows wait while the drivers are stopped.
    pub fn watch_notes(&self, mut facts: broadcast::Receiver<Applied>) {
        let inner = Arc::downgrade(&self.inner);
        let task = self.inner.runtime.spawn(async move {
            loop {
                let note_id = match facts.recv().await {
                    Ok(
                        Applied::Added {
                            note_id, source, ..
                        }
                        | Applied::Changed {
                            note_id, source, ..
                        },
                    ) if !matches!(source, ChangeSource::Walk | ChangeSource::Sync) => note_id,
                    Ok(_) => continue,
                    Err(RecvError::Lagged(missed)) => {
                        tracing::warn!(
                            missed,
                            "note writes went unheard; the next upload re-drive queues their files"
                        );
                        continue;
                    }
                    Err(RecvError::Closed) => return,
                };
                let Some(inner) = inner.upgrade() else { return };
                inner.note_written(&note_id).await;
            }
        });
        if let Some(earlier) = lock(&self.inner.notes_watch).replace(task) {
            earlier.abort();
        }
    }

    /// Wakes the upload re-drive for each file note the vault tier adds from a file found on
    /// disk (`applied`, the tier's facts), as Electron's watcher queues the new file's upload at
    /// once (`attachmentEvents.emitSaved`, `vault/watcher.ts:1306`): the re-drive's backfill
    /// offers the note's own file and drains it, rather than at its five-minute tick. A pulled
    /// file note's row (`ChangeSource::App`) uploads nothing. Ends with the tier's facts or this
    /// sync.
    pub fn watch_file_notes(&self, mut applied: broadcast::Receiver<Applied>) {
        let inner = Arc::downgrade(&self.inner);
        self.inner.runtime.spawn(async move {
            loop {
                let due = match applied.recv().await {
                    Ok(Applied::Added {
                        path,
                        created: true,
                        source: ChangeSource::Watcher | ChangeSource::Walk,
                        ..
                    }) => file_type_of_extension(&extension(&path))
                        .is_some_and(|kind| kind != FileType::Markdown),
                    Ok(_) => false,
                    // A missed fact may have been a file note's.
                    Err(RecvError::Lagged(_)) => true,
                    Err(RecvError::Closed) => return,
                };
                let Some(inner) = inner.upgrade() else { return };
                if let (true, Some(live)) = (due, inner.live()) {
                    live.uploads.notify_one();
                }
            }
        });
    }

    /// The running transfer and the session it signs in with, for the files a canvas or a board
    /// owns: Electron's `getCanvasAssetIO` (`ipc/sync-attachment-handlers.ts:349-389`). `None`
    /// while the drivers are stopped: signed out, or an open whose transfer was not built.
    pub fn owner_files(&self) -> Option<OwnerFiles> {
        self.inner.live().map(|live| OwnerFiles {
            transfer: live.transfer,
            session: live.session,
        })
    }

    /// The pull observer, registered with the driver from its open on.
    pub fn observer(&self) -> Arc<dyn ApplyObserver> {
        Arc::new(Observer(Arc::downgrade(&self.inner)))
    }

    /// Starts the drivers over `transfer`; `device_id` stamps the reference writes, and `session`
    /// gates the uploads. The first
    /// round runs at once: the upload re-drive, then the Inbox pass over `inbox`
    /// (`runtime.ts:999`), then the download re-drive, then the release (`runtime.ts:892-921`).
    pub fn start(
        &self,
        transfer: AttachmentTransfer,
        device_id: &str,
        session: Arc<AuthSession>,
        inbox: Option<Arc<VaultSync>>,
    ) {
        self.stop();
        let transfer = Arc::new(transfer);
        let on_event = &self.inner.on_event;
        // Only a download a user waits on is told, as Electron's on-demand command alone passes
        // its broadcaster (`sync-attachment-handlers.ts:527`).
        let vault = &self.inner.vault;
        let download_progress = progress_events(
            Arc::clone(on_event),
            SyncEvent::DownloadProgress,
            Arc::clone(vault),
        );
        let download: DownloadFn = {
            let (transfer, inner) = (Arc::clone(&transfer), Arc::downgrade(&self.inner));
            Arc::new(move |request| {
                let (transfer, inner) = (Arc::clone(&transfer), inner.clone());
                let told = (request.source == DownloadSource::Interactive)
                    .then(|| Arc::clone(&download_progress));
                Box::pin(async move {
                    let (id, target) = (request.attachment_id.clone(), request.target.clone());
                    let lands = || own_file::landing(inner, request);
                    transfer.download_landing(&id, target, lands, told).await
                })
            })
        };
        let live = Live {
            transfer,
            device_id: device_id.into(),
            session,
            upload_progress: progress_events(
                Arc::clone(on_event),
                SyncEvent::UploadProgress,
                Arc::clone(vault),
            ),
            queue: Arc::new(DownloadQueue::new(download)),
            uploads: Arc::default(),
            reconnect: Arc::default(),
            release: Arc::default(),
            landed: Arc::default(),
            requested: Arc::default(),
            inbox,
            inbox_due: Arc::default(),
        };
        live.inbox_due.notify_one();
        let task = self
            .inner
            .runtime
            .spawn(runners::drive(Arc::downgrade(&self.inner), live.clone()));
        *lock(&self.inner.running) = Some(Running { live, task });
    }

    /// Ends the drivers and clears the download queue; its waiters record nothing.
    pub fn stop(&self) {
        self.inner.caught_up.store(false, Ordering::SeqCst);
        if let Some(running) = lock(&self.inner.running).take() {
            running.task.abort();
            running.live.queue.clear();
        }
    }

    /// A pass pulled to the feed head: the release may trust the local view now. The first one
    /// runs the release a start round skipped, rather than an hour later.
    /// The open's transfer could not be built: the drivers stop, so the observer requests no
    /// download until a later open starts them (Electron releases the claim when it has no
    /// download queue, `sync-attachment-handlers.ts:666`).
    pub fn not_started(&self, error: &dyn Display) {
        tracing::error!(%error, "attachment sync not started; downloads wait for the next open");
        self.stop();
    }

    /// Sync paused or resumed. A pause forgets the last pass's catch-up: only a later pass that
    /// pulls to the feed head says it again.
    pub fn set_paused(&self, paused: bool) {
        if paused {
            self.inner.caught_up.store(false, Ordering::SeqCst);
        }
        self.inner.paused.store(paused, Ordering::SeqCst);
    }

    /// `isCaughtUpWithServer` (`engine.ts:632`): the last pass pulled to the feed head and sync is
    /// neither paused nor offline. Only then does the local view reflect what peers did.
    pub fn caught_up_with_server(&self) -> bool {
        self.inner.caught_up_with_server()
    }

    /// What a pass did (`lastRunCaughtUp`, `full-sync-runner.ts:438,509,514`): caught up only when
    /// it pulled to the feed head with no error or refusal. A skipped pass (`None`) or an offline
    /// one is not. The first catch-up runs the release a start round skipped, not an hour later.
    pub fn heard(&self, pass: Option<&PassReport>) {
        let caught_up = pass.is_some_and(|pass| {
            pass.transitions.contains(&SyncState::Pulling)
                && pass.pull_error.is_none()
                && !pass.pull.has_more
                && !pass.pull.refused
        });
        // A capture requests a push: the pass that pushed it runs the Inbox pass, as Electron
        // reconciles after a capture (`inbox/capture.ts:320`).
        if pass.is_some_and(|pass| pass.pushed_items > 0)
            && let Some(live) = self.inner.live()
        {
            live.inbox_due.notify_one();
        }
        if !self.inner.caught_up.swap(caught_up, Ordering::SeqCst)
            && caught_up
            && let Some(live) = self.inner.live()
        {
            live.release.notify_one();
        }
    }
}

impl Drop for Inner {
    fn drop(&mut self) {
        if let Some(watch) = lock(&self.notes_watch).take() {
            watch.abort();
        }
        if let Some(running) = lock(&self.running).take() {
            running.task.abort();
            running.live.queue.clear();
        }
    }
}

impl Inner {
    fn caught_up_with_server(&self) -> bool {
        self.caught_up.load(Ordering::SeqCst)
            && !self.paused.load(Ordering::SeqCst)
            && self.online.load(Ordering::SeqCst)
    }

    async fn note_written(&self, note_id: &str) {
        match queue_note_files(&self.db, Arc::clone(&self.vault), note_id).await {
            Ok(0) => {}
            Ok(queued) => {
                tracing::info!(note_id, queued, "a note write queued the files it embeds");
                if let Some(live) = self.live() {
                    live.uploads.notify_one();
                }
            }
            Err(error) => {
                tracing::warn!(note_id, %error, "could not queue the files a note write embeds");
            }
        }
    }

    fn live(&self) -> Option<Live> {
        lock(&self.running)
            .as_ref()
            .map(|running| running.live.clone())
    }
}

struct Observer(Weak<Inner>);

impl ApplyObserver for Observer {
    fn name(&self) -> &str {
        "attachments"
    }

    /// A pulled capture may name a file this device lacks (`inbox-handler.ts:24`).
    fn records_applied(&self, batch: &[AppliedRecord]) {
        if batch.iter().any(|record| record.item_type == "inbox")
            && let Some(live) = self.0.upgrade().and_then(|inner| inner.live())
        {
            live.inbox_due.notify_one();
        }
    }

    /// Durable before anything else (`revival::mark_revived`); the next upload re-drive checks
    /// the note, deferred so it never runs inside the page.
    fn note_revived(&self, note_id: &str) {
        let Some(inner) = self.0.upgrade() else {
            return;
        };
        let id = note_id.to_owned();
        let marked = inner
            .db
            .call_blocking(move |conn| revival::mark_revived(conn, &id, runners::now_ms()));
        if let Err(error) = marked {
            tracing::error!(note_id, %error, "could not record a revived note's attachment check");
        }
        if let Some(live) = inner.live() {
            live.uploads.notify_one();
        }
    }

    fn attachment_download_needed(&self, download: &AttachmentDownload) {
        let Some(inner) = self.0.upgrade() else {
            return;
        };
        let Some(live) = inner.live() else { return };
        let key = download_failures::key(&download.owner_id, &download.attachment_id);
        if !(inner.auto_download)() || lock(&live.landed).contains(&key) {
            return;
        }
        let download = download.clone();
        inner
            .runtime
            .clone()
            .spawn(async move { runners::eager_download(&inner, &live, download).await });
    }
}

struct Network(Weak<Inner>);

impl ReachabilityObserver for Network {
    fn on_change(&self, reachable: Reachable) {
        let Some(inner) = self.0.upgrade() else {
            return;
        };
        let online = reachable != Reachable::Offline;
        let was = inner.online.swap(online, Ordering::SeqCst);
        *lock(&inner.reachable) = reachable;
        if !online {
            inner.caught_up.store(false, Ordering::SeqCst);
        }
        let Some(live) = inner.live() else {
            return;
        };
        if reachable == Reachable::Wifi {
            live.queue.network_restored();
        }
        if online && !was {
            live.reconnect.notify_one();
        }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

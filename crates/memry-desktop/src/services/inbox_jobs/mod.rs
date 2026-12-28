//! The Inbox's background jobs (`apps/desktop/src/main/inbox/jobs.ts`): a link's metadata and
//! its readable article, fetched and written back onto the capture, and a voice memo's
//! transcription through the shell's [`Transcribe`] (Step 27, #3544).
//!
//! Core owns the queue (`Inbox::{claim_next_job_of, finish_job, fail_job, ..}`, local only); this
//! service owns time and the work. Each open (an open hook) resumes interrupted jobs and queues
//! links an older build left unfetched before it returns. Then one runner thread per open vault
//! (a session background task) claims the next due job, runs it and finishes or fails that run,
//! and sleeps until the next one is due or [`InboxJobs::enqueue`] wakes it. Jobs run one at a
//! time.
//!
//! A vault close or [`InboxJobs::stop`] (the `stop-schedulers` quit step) stops the runner
//! within [`POLL`]: a fetch is dropped, and a parse in flight is left to finish on its own
//! thread with nothing written. The interrupted job stays `running` and the next open resumes
//! it (`Inbox::resume_pending_jobs`). A parse that runs past [`PARSE_DEADLINE`] is left the same
//! way and fails its job, and the extractors' requests on its thread are refused from then on.
//!
//! Every write the runner makes reaches the projectors (`InboxUpserted`), asks the sync
//! supervisor for a push (so peers stop showing the capture as fetching, #4155), and is
//! announced to the shell as an [`InboxJobNotice`].

mod article;
mod metadata;
mod run;
mod transcription;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::Duration;

use memry_core::api::errors::{AuthError, StorageError};
use memry_core::api::inbox_records::InboxItemRecord;
use memry_core::domain::inbox::jobs::InboxJob;
pub use memry_core::domain::inbox::jobs::InboxJobType;
use memry_core::seams::secure_store::SecureStore;
use tokio::runtime::Handle;

pub use self::transcription::{Transcribe, TranscribeMemo};
use crate::services::web_fetch::{UrlMetadata, WebFetch};
use crate::session::{OpenStage, OpenVault, Session, lock};

/// How often a waiting or working runner checks whether it must stop.
pub const POLL: Duration = Duration::from_millis(100);

/// The longest one page parse may run before its job fails: one hostile page must not stall
/// the serial queue (1,000 nested `<div>` take about 25 s in a debug build).
pub const PARSE_DEADLINE: Duration = Duration::from_secs(60);

/// The error of a job whose page parse ran past its deadline.
pub const PARSE_TIMED_OUT: &str = "The page parse timed out";

/// What a job changed, for the shell's renderer events (`inbox:*` channels of `jobs.ts`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InboxJobNotice {
    /// `inbox:updated`: the fields of the capture the job wrote. `calendar` marks a write that
    /// went through `syncInboxUpdate` (the metadata job's preview and its last failure,
    /// `jobs.ts:268,309`): the shell also sends its calendar effects. The article's enrichment
    /// has none (`ingest.ts:72`).
    Updated {
        item_id: String,
        changes: ItemChanges,
        calendar: bool,
    },
    /// `inbox:metadata-complete`, after the link preview is stored.
    MetadataComplete {
        item_id: String,
        title: Option<String>,
        description: Option<String>,
        image: Option<String>,
        thumbnail_path: Option<String>,
    },
    /// `inbox:processing-error`, after a job's last attempt failed. `operation` is `metadata`.
    ProcessingError {
        item_id: String,
        operation: &'static str,
        error: String,
    },
}

/// The changed fields `jobs.ts`, `ingest.ts` and `inbox/crud.ts` send with `inbox:updated`.
/// `None` is a field the write did not touch; `Some(None)` is a field it cleared (`null`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ItemChanges {
    pub processing_status: Option<String>,
    pub processing_error: Option<String>,
    pub thumbnail_path: Option<String>,
    pub content: Option<String>,
    pub title: Option<String>,
    pub modified_at: Option<String>,
    pub viewed_at: Option<String>,
    pub archived_at: Option<Option<String>>,
    pub filed_at: Option<Option<String>>,
    pub filed_to: Option<Option<String>>,
    pub filed_action: Option<Option<String>>,
}

#[derive(Debug, thiserror::Error)]
pub enum InboxJobsError {
    #[error(transparent)]
    Auth(#[from] AuthError),
    #[error(transparent)]
    Storage(#[from] StorageError),
}

pub type Notify = Box<dyn Fn(InboxJobNotice) + Send + Sync>;

/// The Inbox job runner of every vault this app opens. Built once, registered on the session.
pub struct InboxJobs {
    web: WebFetch,
    runtime: Handle,
    store: Arc<dyn SecureStore>,
    notify: Notify,
    /// Set by [`InboxJobs::enqueue`] and [`InboxJobs::stop`]; the waiting runner clears it.
    woken: Mutex<bool>,
    wake: Condvar,
    /// The app is quitting: no runner claims another job.
    stopped: AtomicBool,
    /// [`PARSE_DEADLINE`] outside tests.
    parse_deadline: Duration,
    /// Set once by the shell; until then transcription jobs are not claimed.
    transcribe: OnceLock<Transcribe>,
}

impl InboxJobs {
    /// `runtime` runs the fetches; the runner thread blocks on it, so it must not be the
    /// runtime of the caller's thread. `store` holds the device key the Inbox writes under.
    pub fn new(
        web: WebFetch,
        runtime: Handle,
        store: Arc<dyn SecureStore>,
        notify: Notify,
    ) -> Arc<Self> {
        Self::with_parse_deadline(web, runtime, store, notify, PARSE_DEADLINE)
    }

    /// [`InboxJobs::new`] with a page parse failing its job after `parse_deadline`.
    pub fn with_parse_deadline(
        web: WebFetch,
        runtime: Handle,
        store: Arc<dyn SecureStore>,
        notify: Notify,
        parse_deadline: Duration,
    ) -> Arc<Self> {
        Arc::new(Self {
            web,
            runtime,
            store,
            notify,
            woken: Mutex::new(false),
            wake: Condvar::new(),
            stopped: AtomicBool::new(false),
            parse_deadline,
            transcribe: OnceLock::new(),
        })
    }

    /// Lets the runner claim transcription jobs, which `transcribe` runs. Call it before the
    /// first open: a runner already running keeps the job types it started with. Only the
    /// first call counts.
    pub fn set_transcriber(&self, transcribe: Transcribe) {
        if self.transcribe.set(transcribe).is_err() {
            tracing::warn!(scope = "Inbox:Jobs", "the transcriber was already set");
        }
    }

    /// Resumes and queues jobs inside every open (`resumeInboxJobs` at vault open), then runs
    /// the job runner in its background.
    pub fn register(self: &Arc<Self>, session: &Session) {
        let starting = Arc::clone(self);
        session.on_open(
            "inbox-jobs",
            OpenStage::Defaults,
            Arc::new(move |open| run::start(&starting, open)),
        );
        let jobs = Arc::clone(self);
        let owner = session.clone();
        session.on_background(
            "inbox-jobs",
            Arc::new(move |open, cancel| run::run(&jobs, &owner, open, cancel)),
        );
        let closing = Arc::clone(self);
        session.on_close("inbox-jobs", Arc::new(move |_| closing.wake_runner()));
    }

    /// `queueInbox*Job`: the capture's job of `job_type`, due now, and the runner woken. The
    /// entry point of the capture commands.
    pub fn enqueue(
        &self,
        open: &OpenVault,
        item_id: &str,
        job_type: InboxJobType,
    ) -> Result<InboxJob, InboxJobsError> {
        let job = open
            .vault
            .inbox(self.store.clone())?
            .enqueue_job(item_id.to_owned(), job_type)?;
        self.wake_runner();
        Ok(job)
    }

    /// `retryMetadata`: link `item_id` is `pending` again and its metadata job queued, attempts
    /// reset, in one write; the runner is woken.
    pub fn requeue_link(
        &self,
        open: &OpenVault,
        item_id: &str,
    ) -> Result<InboxItemRecord, InboxJobsError> {
        let item = open
            .vault
            .inbox(self.store.clone())?
            .requeue_link(item_id.to_owned())?;
        self.wake_runner();
        Ok(item)
    }

    /// `fetchUrlMetadata` for `inbox:preview-link`: the metadata job's fetch and scrape, with
    /// the page parse bounded by the jobs' parse deadline. Writes nothing.
    pub async fn url_metadata(&self, url: &str) -> Result<UrlMetadata, String> {
        metadata::fetch_preview(&self.web, url, self.parse_deadline).await
    }

    /// `teardownInboxJobScheduler` (`stop-schedulers`): the runner claims nothing more and
    /// stops within [`POLL`]. Final for this app session.
    pub fn stop(&self) {
        self.stopped.store(true, Ordering::SeqCst);
        self.wake_runner();
    }

    fn wake_runner(&self) {
        *lock(&self.woken) = true;
        self.wake.notify_all();
    }
}

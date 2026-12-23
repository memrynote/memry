//! The first-sync sub-sequence, data-model §C.3 and FR-028.
//!
//! > refs to the end, then metadata newest first, then bodies for the recent
//! > window, with determinate progress. App open is never blocked on any of
//! > it.
//!
//! **Whole vault, not a window (#5233).** With packs, the body pack phase
//! settles or owes every live document, so a vault the packs fully cover
//! takes every body from packs and owes nothing. The recent window below is
//! the path for partial coverage only: the first sync pulls the owed documents
//! inside it, and the shell then drains the rest in the foreground
//! ([`crate::sync::body_drain`]) until none is owed. FR-028's "older content
//! on demand" still holds for a note opened before the drain reaches it.
//!
//! **It is a sub-sequence, not a state.** Nothing here appears in §C.3's
//! diagram; the engine's states are unchanged and a first sync is three
//! ordered passes over the ordinary routes.
//!
//! ## Why windowing, and not a bootstrap session
//!
//! Chapter 10 §10.6.1 is explicit: SC-007 is met by **windowing** and by
//! raising `/sync/changes` to `limit=500`, **not** by the elevated session. A
//! session is one cheap call with a silent fallback and this module opens one
//! when it is handed a client, but a `501` — §10.12's unconfigured deployment
//! — changes nothing except how long the run takes.
//!
//! The steady-state arithmetic for a 10 000-item vault, which is the budget
//! this file is sized against:
//!
//! | Pass     | Calls                              | Unelevated ceiling | Time   |
//! | -------- | ---------------------------------- | ------------------ | ------ |
//! | refs     | 20 at `limit=500`                  | 60/min             | ~20 s  |
//! | deleted  | `ceil(d / 100)` for `d` deleted ids | 120/min            | d/200 s |
//! | metadata | 100 at 100 ids each                | 120/min            | ~50 s  |
//! | bodies   | [`RECENT_BODY_LIMIT`] documents    | 600/min            | ~50 s  |
//!
//! ## Why a kill resumes
//!
//! **Every pass's progress is durable in the data itself**, so there is no
//! separate checkpoint to fall out of step with:
//!
//! - the refs pass advances the one record cursor **after** the page's ref
//!   rows are recorded and its `deleted` ids queued, in the same
//!   transaction (chapter 05 §5.11); a pulled id leaves the queue;
//! - the metadata pass's work list is literally
//!   `payload_state = 'metadata-only'` — the partial index data-model §A.2
//!   calls "the query the windowed first sync drives" — so an applied row
//!   removes itself from the list;
//! - the bodies pass advances a per-document `crdt:<docId>` cursor with each
//!   update it stores (chapter 07 §7.9).
//!
//! A process killed anywhere in the run therefore resumes at the last thing
//! it actually wrote. It re-pulls nothing that landed and skips nothing that
//! did not. The only durable bookkeeping is `first_sync.window_start`, which
//! exists so a **resumed** run uses the window the original run chose rather
//! than a window that slid forward while the app was dead, and
//! `first_sync.completed`.

use std::sync::Arc;

use serde_json::Value as Json;

use crate::api::errors::StorageError;
use crate::protocol::http::SYNC_TYPES_HEADER;
use crate::seams::diagnostics::DiagnosticPhase;
use crate::storage::{Db, nested_tx};

use super::body_pull::{BodyPull, BodyPullError, BodyPullReport};
use super::bootstrap::BootstrapClient;
use super::diagnostics::RunDiagnostics;
use super::feed_restart;
use super::first_sync_store::{
    metadata_left_behind, pending_metadata_ids, read_meta, record_ref, write_meta,
};
use super::note_body_feed;
use super::pack_bootstrap::{BodyPackReport, PackBootstrap, RecordPackReport};

mod body_pass;
mod deleted_ids;
mod open_session;
mod progress;
mod reconcile;
mod record_packs;
mod refs;
mod window;

pub(crate) use progress::read_body_counts;

use open_session::OpenSession;
use refs::read_refs_page;

use super::pull::{PULL_PAGE_LIMIT, PullError, PullLoop};
use super::store::{self, RECORD_CURSOR_SCOPE};
pub use body_pass::{BODY_CONCURRENCY_ELEVATED, BODY_CONCURRENCY_STEADY};

/// `meta` keys, data-model §A.2's reserved list.
pub const META_FIRST_SYNC_COMPLETED: &str = "first_sync.completed";
pub const META_FIRST_SYNC_WINDOW_START: &str = "first_sync.window_start";
/// Set once the record pack phase ended: `1` when record packs were applied,
/// so the manifest reconcile is due, `0` when none were.
pub const META_FIRST_SYNC_RECORD_PACKS: &str = "first_sync.record_packs";
/// Set once the body pack phase ended: `1` when it settled or owed every
/// live document, `0` when the bodies were left to the item-granular pass.
pub const META_FIRST_SYNC_BODY_PACKS: &str = "first_sync.body_packs";
pub use reconcile::META_FIRST_SYNC_RECONCILED;

/// How far back "recent" reaches, in milliseconds. Thirty days.
///
/// **No chapter states this number.** §10.6.1 mandates windowing and leaves
/// the window to the client, so this is the core's answer and it is stated
/// here rather than buried: thirty days is the span in which a returning
/// user's own writing lives, and it is persisted at
/// [`META_FIRST_SYNC_WINDOW_START`] so a resumed run does not quietly choose
/// a different one.
pub const RECENT_WINDOW_MS: i64 = 30 * 24 * 60 * 60 * 1_000;

/// The ceiling on bodies the first sync pulls item by item before declaring
/// itself done, when packs did not cover the vault.
///
/// The window alone is not a bound: a vault whose whole history landed last
/// week has every document inside thirty days, and pulling ten thousand
/// bodies is seventeen minutes unelevated (§10.6.1) against SC-007's two.
/// Everything past this stays owed, and the shell's foreground drain pulls it
/// next (#5233); a note opened first loads on demand (FR-028).
pub const RECENT_BODY_LIMIT: usize = 500;

/// How much of the vault the bodies pass pulls.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FirstSyncLimits {
    /// How far back "recent" reaches, in milliseconds; `None` reaches every
    /// live document, whatever its age.
    pub recent_window_ms: Option<i64>,
    /// The ceiling on bodies pulled; `None` pulls every one in the window.
    pub recent_body_limit: Option<usize>,
}

impl FirstSyncLimits {
    /// The phone's window: [`RECENT_WINDOW_MS`] and [`RECENT_BODY_LIMIT`].
    pub const RECENT: Self = Self {
        recent_window_ms: Some(RECENT_WINDOW_MS),
        recent_body_limit: Some(RECENT_BODY_LIMIT),
    };

    /// Every note and journal body, Electron's first sync (#3534): a desktop
    /// holds the whole vault on disk, so it has no "load on demand".
    pub const ALL: Self = Self {
        recent_window_ms: None,
        recent_body_limit: None,
    };
}

/// How many ids one metadata call asks for. Chapter 05 §5.10: `POST
/// /sync/pull` takes at most 100.
pub const METADATA_CHUNK: usize = 100;

/// Which part of the vault is arriving.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FirstSyncPhase {
    /// Note records: record packs, the feed, the reconcile, the metadata pass.
    Records,
    /// Note bodies: body packs, then the owed documents.
    Bodies,
    Done,
}

/// FR-028's determinate progress, in live notes and journals (#5233).
///
/// `total` is never below `completed`, so a shell can render a fraction
/// without guarding against one above 1. It is `None` while the vault's total
/// is not yet known (records before the feed's end). §10.11: every count is
/// read from this device's tables, never a server cursor (a per-user sequence
/// over every vault and edit, `apps/sync-server/migrations/0001_baseline.sql:189-192`).
/// A bootstrap session does not affect them, so the numbers survive Q10.2's
/// mid-run fallback unchanged.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FirstSyncProgress {
    pub phase: FirstSyncPhase,
    pub completed: u64,
    pub total: Option<u64>,
}

/// Where progress goes. Synchronous, because a shell's progress bar is not
/// worth an await and a sink that blocked would stall the pass reporting it.
pub trait ProgressSink: Send + Sync {
    fn progress(&self, progress: FirstSyncProgress);

    /// The pack bootstrap starts (`None`) and ends (`Some(report)`). A no-op
    /// by default: [`FirstSyncPhase`] and the FFI's `SyncPhase` have no packs
    /// pass, and only the desktop driver reports one (Electron's `packs`).
    fn packs(&self, _report: Option<&BodyPackReport>) {}
}

/// A sink that drops everything, for a caller that does not want progress.
pub struct SilentProgress;

impl ProgressSink for SilentProgress {
    fn progress(&self, _progress: FirstSyncProgress) {}
}

/// What the run did, per pass.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FirstSyncReport {
    pub refs_pages: u32,
    pub refs_recorded: usize,
    pub tombstones: usize,
    pub metadata_applied: usize,
    pub metadata_corrupt: usize,
    /// Records taken from `record` packs (chapter 08 §8.4.2).
    pub record_packs: RecordPackReport,
    /// Items the manifest reconcile pulled by id (§8.10).
    pub reconcile_pulled: usize,
    /// Pack-held rows the reconcile found deleted on the server and removed.
    pub reconcile_removed: usize,
    /// Stale rows the reconcile kept live: no verified delete or attested
    /// marker (§5.12.1, #5406).
    pub reconcile_kept: usize,
    /// Requests the reconcile sent: the manifest plus its pulls.
    pub reconcile_requests: usize,
    /// Bodies from `crdt_snapshot` and `crdt_update` packs (§8.4.3, §8.10).
    pub body_packs: BodyPackReport,
    pub bodies: BodyPullReport,
    /// Live documents still owed a body when the run ended.
    pub bodies_owed: usize,
    /// The window boundary this run used, epoch milliseconds.
    pub window_start: i64,
    /// Whether the session was elevated (§10.7). Informational: the run is
    /// byte-for-byte identical either way.
    pub elevated: bool,
}

#[derive(Debug, thiserror::Error)]
pub enum FirstSyncError {
    #[error("{source}")]
    Pull {
        #[from]
        source: PullError,
    },
    #[error("{source}")]
    Body {
        #[from]
        source: BodyPullError,
    },
    #[error("{source}")]
    Storage {
        #[from]
        source: StorageError,
    },
}

/// The first sync. Built once per vault and run on a background task.
///
/// **Nothing here runs at construction**, which is half of FR-028's "app open
/// never blocked on the network": building this makes no request and takes no
/// lock, and [`FirstSync::is_complete`] is a single local read. The other
/// half is that every surface reads `sync_items` and the projections, which
/// are populated incrementally as the passes land, so content is browsable
/// while the run is still going.
pub struct FirstSync {
    pull: Arc<PullLoop>,
    bodies: Arc<BodyPull>,
    db: Db,
    bootstrap: Option<Arc<BootstrapClient>>,
    packs: Option<Arc<PackBootstrap>>,
    progress: Arc<dyn ProgressSink>,
    limits: FirstSyncLimits,
    diagnostics: Arc<RunDiagnostics>,
}

impl FirstSync {
    pub fn new(pull: Arc<PullLoop>, bodies: Arc<BodyPull>, db: Db) -> Self {
        Self {
            pull,
            bodies,
            db,
            bootstrap: None,
            packs: None,
            progress: Arc::new(SilentProgress),
            limits: FirstSyncLimits::RECENT,
            diagnostics: RunDiagnostics::silent(),
        }
    }

    /// The bodies pass's window and cap; [`FirstSyncLimits::RECENT`] unless set.
    pub fn with_limits(mut self, limits: FirstSyncLimits) -> Self {
        self.limits = limits;
        self
    }

    /// §10.6: a client SHOULD open a session, and every failure is silent.
    pub fn with_bootstrap(mut self, bootstrap: Arc<BootstrapClient>) -> Self {
        self.bootstrap = Some(bootstrap);
        self
    }

    /// Takes records and bodies from packs (chapter 08). Every pack failure
    /// falls back to the item-granular passes.
    pub fn with_packs(mut self, packs: Arc<PackBootstrap>) -> Self {
        self.packs = Some(packs);
        self
    }

    pub fn with_progress(mut self, progress: Arc<dyn ProgressSink>) -> Self {
        self.progress = progress;
        self
    }

    /// Reports each phase's request statistics (#5215). The recorder must be
    /// the one the run's HTTP clients were derived with, or no request is
    /// counted.
    pub fn with_diagnostics(mut self, diagnostics: Arc<RunDiagnostics>) -> Self {
        self.diagnostics = diagnostics;
        self
    }

    /// Whether this device has already finished a first sync for this vault.
    pub async fn is_complete(&self) -> Result<bool, FirstSyncError> {
        Ok(self
            .db
            .call(|conn| read_meta(conn, META_FIRST_SYNC_COMPLETED))
            .await?
            .is_some())
    }

    /// The whole sub-sequence: refs, metadata, bodies, in that order.
    ///
    /// Ordered, not interleaved, because each pass is the next one's work
    /// list: metadata is the rows refs recorded, bodies are the documents
    /// metadata typed and dated.
    pub async fn run(&self, now_ms: i64) -> Result<FirstSyncReport, FirstSyncError> {
        let mut report = FirstSyncReport::default();

        // §10.5: this cannot fail in any way a caller must handle.
        if let Some(bootstrap) = &self.bootstrap {
            let opened = bootstrap.open(now_ms / 1_000).await;
            report.elevated = opened.elevated();
            // §10.5: the reason is a log line, never shown and never retried.
            if let Some(reason) = opened.fallback_reason {
                eprintln!("memry-core: first sync runs unelevated: {reason}");
            }
        }

        // Close on every exit after the open, so a failed or cancelled run
        // frees its slot (#5281). A close failure is logged by the client and
        // never fails the run.
        let session = OpenSession(self.bootstrap.clone());
        let passes = self.passes(now_ms, &mut report).await;
        session.close().await;
        passes?;
        self.progress.progress(FirstSyncProgress {
            phase: FirstSyncPhase::Done,
            completed: 1,
            total: Some(1),
        });
        super::unopened::report(&self.db, &self.diagnostics, &report.bodies);
        Ok(report)
    }

    async fn passes(
        &self,
        now_ms: i64,
        report: &mut FirstSyncReport,
    ) -> Result<(), FirstSyncError> {
        report.window_start = self.window_start(now_ms).await?;

        // The refs pass reads the feed from the start under this declaration,
        // which is the cursor-skip repair too. Recording both here keeps the
        // first pass after it on the stored cursor; a resumed first sync whose
        // cursor predates the markers starts over once.
        let declaration = self.pull.declaration().header_value();
        self.db
            .call(move |conn| {
                feed_restart::restart_on_new_declaration(conn, &declaration, now_ms)?;
                feed_restart::begin_cursor_skip_repair(conn, now_ms).map(drop)
            })
            .await?;

        // Records first (#5232): packs, then the feed from where they end,
        // then the manifest decides, so the note list fills before any body.
        let record_packs_used = self
            .diagnostics
            .phase(DiagnosticPhase::RecordPacks, self.record_packs_pass(report))
            .await?;
        // A reconcile still to run pulls every held row the manifest disagrees
        // with, so the refs pass leaves `deleted` to it (#5405).
        let reconciled = self.db.call(|c| read_meta(c, META_FIRST_SYNC_RECONCILED));
        let defer = record_packs_used && reconciled.await?.is_none();
        let refs = self.refs_pass(defer, report);
        self.diagnostics.phase(DiagnosticPhase::Refs, refs).await?;
        // The feed has been read to its end: the vault's total is known.
        self.records_progress(true).await?;
        if record_packs_used {
            self.diagnostics
                .phase(DiagnosticPhase::Reconcile, self.reconcile(report))
                .await?;
        }
        self.diagnostics
            .phase(DiagnosticPhase::Metadata, self.metadata_pass(report))
            .await?;
        // A chunk that was not a pull envelope, or an id the server did not serve,
        // leaves its rows `metadata-only`. A row held corrupt or refused does too,
        // and a re-read does not fix it.
        self.db
            .call(|conn| {
                if !metadata_left_behind(conn)? {
                    return Ok(());
                }
                feed_restart::reopen_cursor_skip_repair(conn)
            })
            .await?;
        // After the reconcile, so a document whose record is a tombstone or
        // absent takes no packed body (§8.10).
        let body_packs_used = self
            .diagnostics
            .phase(DiagnosticPhase::BodyPacks, self.body_packs_pass(report))
            .await?;
        let window_start = report.window_start;
        self.diagnostics
            .phase(
                DiagnosticPhase::Bodies,
                self.bodies_pass(window_start, body_packs_used, report),
            )
            .await?;
        report.bodies_owed = read_body_counts(&self.db).await?.1 as usize;
        report.metadata_corrupt = progress::read_corrupt_count(&self.db).await?;

        self.db
            .call(move |conn| {
                let txn = nested_tx::begin(conn).map_err(sqlite_failed)?;
                note_body_feed::finish_legacy_pull(&txn)?;
                write_meta(&txn, META_FIRST_SYNC_COMPLETED, &now_ms.to_string())?;
                txn.commit().map_err(sqlite_failed)
            })
            .await?;
        Ok(())
    }

    /// Pass one: `GET /sync/changes` to the end.
    ///
    /// Refs only. The page's ciphertext is **not** fetched here — that is
    /// pass two's job, and separating them is the whole point of the
    /// windowing: on a large vault the refs pass is twenty calls and gives
    /// the client the complete inventory it needs to order everything else.
    async fn refs_pass(
        &self,
        defer_deletes: bool,
        report: &mut FirstSyncReport,
    ) -> Result<(), FirstSyncError> {
        loop {
            let cursor = self
                .db
                .call(|conn| store::read_cursor(conn, RECORD_CURSOR_SCOPE))
                .await?;
            let mut path = format!("/sync/changes?limit={PULL_PAGE_LIMIT}");
            if let Some(cursor) = &cursor {
                path.push_str("&cursor=");
                path.push_str(cursor);
            }
            // Without `purged_tombstones`, as Electron's run from cursor 0: the
            // page lists no marker. A marker's id can still reach the pull of
            // `deleted` ids below, which applies an attested one (§5.12.3).
            let declared = self
                .pull
                .declaration()
                .header_value_without_purged_tombstones();
            let request = self
                .pull
                .request("GET", &path)
                .header(SYNC_TYPES_HEADER, &declared);
            let request = self.elevate(request).await;
            let body: Json = self
                .http_send(request)
                .await
                .map_err(|source| FirstSyncError::Pull { source })?;

            let page = read_refs_page(&body);
            let next = page.next_cursor.clone().or_else(|| cursor.clone());
            let recorded = page.refs.len();
            let tombstones = page.deleted.len();

            // Durable **before** the cursor advances, in one transaction, so
            // a kill here resumes at this page rather than past it.
            // §5.12.1 (#5340): an id in `deleted` is not a delete. It only
            // names an id to pull, and only the verified typed delete or
            // attested marker the pull returns deletes, before the cursor
            // moves past it. Full chunks are pulled first, and the rest is
            // queued with the cursor move (`deleted_ids`). Before a pending
            // reconcile no pull is needed: it pulls a pack-held row the
            // manifest does not list, pass two a metadata-only row.
            let deleted = if defer_deletes {
                Vec::new()
            } else {
                page.deleted
            };
            let (deleted, missed) = self
                .pull_deleted(deleted, !page.has_more, cursor.as_deref())
                .await?;
            let stored = next.clone();
            let refs = page.refs;
            self.db
                .call(move |conn| {
                    let txn = nested_tx::begin(conn).map_err(sqlite_failed)?;
                    for reference in &refs {
                        record_ref(
                            &txn,
                            &reference.item_type,
                            &reference.item_id,
                            reference.modified_at,
                        )?;
                        // A body this device seeded with no clock and no pull
                        // ever signed (the Inbox, `projects::ensure_inbox`; a
                        // tag mint, `tag_mint::define_used`) is not the
                        // server's: pass two fetches the server's over it (a
                        // local record with no clock takes the remote
                        // wholesale, §6.3.1) rather than the seed being clocked
                        // and pushed over the user's own (#3538).
                        txn.execute(
                            "UPDATE sync_items SET payload_state = 'metadata-only'
                              WHERE item_type = ?1 AND item_id = ?2 AND clock IS NULL
                                AND signer_device_id IS NULL AND payload IS NOT NULL",
                            rusqlite::params![reference.item_type, reference.item_id],
                        )
                        .map_err(sqlite_failed)?;
                    }
                    deleted_ids::keep(&txn, &deleted)?;
                    if missed {
                        feed_restart::reopen_cursor_skip_repair(&txn)?;
                    }
                    // The refs pass serves no bodies (#2299).
                    note_body_feed::rearm_legacy_pull(&txn)?;
                    store::write_cursor(&txn, RECORD_CURSOR_SCOPE, stored.as_deref(), now_ms())?;
                    txn.commit().map_err(sqlite_failed)?;
                    Ok(())
                })
                .await?;

            report.refs_pages += 1;
            report.refs_recorded += recorded;
            report.tombstones += tombstones;

            if !page.has_more {
                return Ok(());
            }
            self.records_progress(false).await?;
        }
    }

    /// Pass two: `POST /sync/pull` over the metadata-only rows, newest first.
    ///
    /// Newest first is the whole of "recently modified content is available
    /// first" (FR-028): the rows are ordered by the `modifiedAt` the refs pass
    /// wrote, so the notes a user is most likely to reach for are typed and
    /// dated before the rest of the vault is touched.
    async fn metadata_pass(&self, report: &mut FirstSyncReport) -> Result<(), FirstSyncError> {
        let outstanding = self.db.call(|conn| pending_metadata_ids(conn)).await?;
        for chunk in outstanding.chunks(METADATA_CHUNK) {
            let page = self.pull.fetch_ids(chunk).await?;
            report.metadata_applied += page.applied;
            self.records_progress(true).await?;
        }
        Ok(())
    }

    /// §10.11 rule 1 and 2, applied at the one place a request is built: renew
    /// at the lead, and on any failure drop the header and keep going.
    async fn elevate(
        &self,
        request: crate::protocol::http::ApiRequest,
    ) -> crate::protocol::http::ApiRequest {
        let Some(bootstrap) = &self.bootstrap else {
            return request;
        };
        let now_s = now_ms() / 1_000;
        bootstrap.renew_if_due(now_s).await;
        bootstrap.elevate(request, now_s)
    }

    async fn http_send(
        &self,
        request: crate::protocol::http::ApiRequest,
    ) -> Result<Json, PullError> {
        Ok(self.pull.http().send_json(request).await?)
    }
}

fn sqlite_failed(error: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or_default()
}

#[cfg(test)]
mod tests;

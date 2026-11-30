//! Attachment downloads: the on-demand fetch, its bounded queue, and the
//! re-driver that retries what never arrived (N206, #1829, #3251).
//!
//! Desktop is the reference (`apps/desktop/src/main/sync/download-queue.ts`,
//! `attachment-download-redriver.ts`): at most three downloads at once, and a
//! walk over referenced-but-missing attachments that does not wait for the
//! note to be re-applied by a pull. Without the walk a fresh device that lost
//! one download keeps a broken picture until someone edits the note.

use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex, Weak};
use std::time::Duration;

use tokio::sync::{OnceCell, Semaphore};
use tokio::time::Instant;

use crate::api::errors::ApiError;
use crate::protocol::attachment_manifest::{AttachmentManifest, EncryptedAttachmentManifest};
use crate::sync::attachments::store::download_failures;

#[allow(unused_imports)]
use super::attachment_failure::{self, AttachmentFailureReason};
use super::*;

/// Desktop's `MAX_CONCURRENT_DOWNLOADS`.
const MAX_CONCURRENT_DOWNLOADS: usize = 3;

/// Desktop's `REDRIVE_BATCH_LIMIT`: one re-drive call asks for at most this
/// many, so a vault with thousands missing spreads them over several calls.
const REDRIVE_BATCH_LIMIT: usize = 25;

/// Desktop's `UNSUPPORTED_COOLDOWN_MS`: a server that answered the manifest
/// batch route 404 is not asked again for this long (§14.5.2), and neither is
/// a manifest a note open was answered 404 for.
const NOT_FOUND_COOLDOWN: Duration = Duration::from_secs(10 * 60);

/// When each vault's server last answered the manifest batch route 404, keyed
/// like [`DOWNLOAD_GATES`] so every `VaultSync` of the vault shares it.
static MANIFEST_BATCH_UNSUPPORTED: LazyLock<NotFoundMemory> = LazyLock::new(Default::default);

/// When each key was last answered 404, for [`NOT_FOUND_COOLDOWN`], on tokio's
/// clock so a paused test runtime drives the window.
///
/// The session holds the one for manifests a note open was answered 404 for
/// (never uploaded, or gone), keyed like [`IN_FLIGHT`]. Without it every open
/// of the note asks for the device directory and the manifest again (#5247);
/// held by the session, a sign-out or a new session asks again.
#[derive(Default)]
pub(crate) struct NotFoundMemory(Mutex<NotFound>);

#[derive(Default)]
struct NotFound {
    at: HashMap<String, Instant>,
    /// Bumped by each clear, so a 404 asked before one is not remembered after
    /// it: a sign-out during an open must not carry its 404 into the next
    /// sign-in.
    generation: u64,
}

impl NotFoundMemory {
    fn map(&self) -> std::sync::MutexGuard<'_, NotFound> {
        self.0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Whether `key` answered 404 within [`NOT_FOUND_COOLDOWN`].
    fn recently(&self, key: &str) -> bool {
        let mut map = self.map();
        map.at.retain(|_, at| at.elapsed() < NOT_FOUND_COOLDOWN);
        map.at.contains_key(key)
    }

    /// What a request captures before it asks, for [`Self::remember`].
    fn generation(&self) -> u64 {
        self.map().generation
    }

    /// Records `key`'s 404, unless the memory was cleared since `asked_in`.
    fn remember(&self, key: &str, asked_in: u64) {
        let mut map = self.map();
        if map.generation == asked_in {
            map.at.insert(key.to_owned(), Instant::now());
        }
    }

    pub(crate) fn clear(&self) {
        let mut map = self.map();
        map.at.clear();
        map.generation += 1;
    }
}

/// One queue per vault, shared by every `VaultSync` the shell mints for it.
static DOWNLOAD_GATES: LazyLock<Mutex<HashMap<String, Arc<Semaphore>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// The fetch running for each attachment, keyed `<vault>/<attachment>`. A
/// second fetch of it waits, then finds the first one's file instead of
/// downloading it again, as desktop's `DownloadQueue` joins the transfer in
/// flight. Weak, so a finished fetch leaves no entry behind.
static IN_FLIGHT: LazyLock<Mutex<HashMap<String, Weak<tokio::sync::Mutex<()>>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn attachment_gate(vault_id: &str, attachment_id: &str) -> Arc<tokio::sync::Mutex<()>> {
    let mut gates = IN_FLIGHT
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    gates.retain(|_, gate| gate.strong_count() > 0);
    let key = format!("{vault_id}/{attachment_id}");
    let gate = gates
        .get(&key)
        .and_then(Weak::upgrade)
        .unwrap_or_else(|| Arc::new(tokio::sync::Mutex::new(())));
    gates.insert(key, Arc::downgrade(&gate));
    gate
}

fn download_gate(vault_id: &str) -> Arc<Semaphore> {
    // A poisoned map only means another thread panicked while inserting; the
    // map itself is still a valid set of semaphores.
    let mut gates = DOWNLOAD_GATES
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    Arc::clone(
        gates
            .entry(vault_id.to_owned())
            .or_insert_with(|| Arc::new(Semaphore::new(MAX_CONCURRENT_DOWNLOADS))),
    )
}

/// What one re-drive did.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct AttachmentRedriveSummary {
    pub downloaded: u32,
    /// Held back by the metered policy (FR-045). Not a failure.
    pub deferred: u32,
    /// Failed this time; still missing, and asked for again when its next
    /// attempt is due.
    pub failed: u32,
    /// Missing attachments past this call's batch, left for the next one.
    pub remaining: u32,
    /// Why the `failed` ones failed, one entry per reason.
    #[uniffi(default = [])]
    pub failures: Vec<AttachmentRedriveFailure>,
}

/// How many of one re-drive's downloads failed for one reason.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct AttachmentRedriveFailure {
    pub reason: AttachmentFailureReason,
    pub count: u32,
}

impl AttachmentRedriveSummary {
    fn count_failure(&mut self, reason: AttachmentFailureReason) {
        self.failed += 1;
        match self
            .failures
            .iter_mut()
            .find(|failure| failure.reason == reason)
        {
            Some(failure) => failure.count += 1,
            None => self
                .failures
                .push(AttachmentRedriveFailure { reason, count: 1 }),
        }
    }
}

#[uniffi::export(async_runtime = "tokio")]
impl VaultSync {
    /// Fetches one attachment's bytes into `images/` (N206's data half).
    ///
    /// **`reachable` is the shell's observation and the policy is the core's.**
    /// Only the shell can see the current path; only one place should decide
    /// what that means, and FR-045's rule — lazy, unmetered by default, with
    /// an explicit per-item override — lives in
    /// [`crate::domain::attachments::may_download`] where a test can reach it
    /// without a network.
    ///
    /// **Deferring is a normal outcome, not an error.** A picture waiting for
    /// wifi is exactly what FR-045 asks for, so it comes back as
    /// `deferred: true` with no bytes written. A shell that met an error there
    /// would show a failure for working behaviour.
    ///
    /// The verification order of §14.4.1 is not this function's to choose: it
    /// calls [`crate::protocol::attachments::fetch_manifest`], which checks
    /// the signature before unwrapping the file key, and an unresolvable
    /// signer is refused there rather than skipped.
    pub async fn fetch_attachment(
        &self,
        attachment_id: String,
        reachable: Reachable,
    ) -> Result<AttachmentFetchSummary, SyncError> {
        self.fetch_with_manifest(attachment_id, reachable, None, &OnceCell::new())
            .await
    }

    /// Retries every attachment a note references whose bytes are not here
    /// (#1829's re-driver). The shell calls it on reconnect and after a sync
    /// pass; each attachment goes through [`Self::fetch_attachment`], so the
    /// metered policy and the bounded queue apply unchanged and large
    /// prefetch on cellular stays opt-in per item.
    ///
    /// One failure never stops the walk: it is counted by reason, and the
    /// attachment is asked for again when its next attempt is due, a day after
    /// a 404 and minutes after a blip (`attachment_download_failures`).
    pub async fn redrive_attachments(
        &self,
        reachable: Reachable,
    ) -> Result<AttachmentRedriveSummary, SyncError> {
        let missing = self
            .db
            .call(|conn| Ok(attachments::missing_downloads(conn, now_ms())))
            .await??;
        let mut summary = AttachmentRedriveSummary {
            downloaded: 0,
            deferred: 0,
            failed: 0,
            remaining: count(missing.len().saturating_sub(REDRIVE_BATCH_LIMIT)),
            failures: Vec::new(),
        };
        // The manifests of this call's downloads are read in one batch first
        // (§14.5.2). The doc comments above feed the UniFFI checksums.
        let window: Vec<String> = missing.into_iter().take(REDRIVE_BATCH_LIMIT).collect();
        let mut prefetched = self.prefetch_manifests(&window, reachable).await?;
        // One device directory for the whole call, read by the first row that
        // downloads, so a deferred or locked re-drive still sends nothing.
        let directory = OnceCell::new();
        for attachment_id in window {
            let manifest = prefetched.remove(&attachment_id);
            match self
                .fetch_with_manifest(attachment_id.clone(), reachable, manifest, &directory)
                .await
            {
                Ok(fetch) if fetch.downloaded => summary.downloaded += 1,
                Ok(_) => summary.deferred += 1,
                // A locked device fails every row the same way; say so once.
                Err(SyncError::Locked) => return Err(SyncError::Locked),
                Err(error) => {
                    let reason = AttachmentFailureReason::of(&error);
                    summary.count_failure(reason);
                    let text = error.to_string();
                    let recorded = self
                        .db
                        .call(move |conn| {
                            let now = now_ms();
                            attachment_failure::record(conn, &attachment_id, reason, &text, now)
                        })
                        .await;
                    if let Err(record) = recorded {
                        eprintln!(
                            "memry-core: attachment re-drive: recording {reason:?}: {record}"
                        );
                    }
                }
            }
        }
        Ok(summary)
    }

    /// Reads the manifest of each attachment `note_id` references that has no
    /// name on this device yet, so `Notes::attachment_for_block` binds the
    /// block naming it (#5675). A block names its file by the manifest's
    /// filename, and a row a pulled note created has none until a manifest is
    /// read. Manifests only: the bytes still go through
    /// [`Self::fetch_attachment`].
    ///
    /// The shell calls it when the user opens the note, whatever the Download
    /// attachments setting. Answers how many it named; one that will not
    /// read is logged and asked again on the next open.
    pub async fn fetch_note_manifests(&self, note_id: String) -> Result<u32, SyncError> {
        // A manifest the server answered 404 for (never uploaded, or gone)
        // waits out [`NOT_FOUND_COOLDOWN`] instead of every open.
        let asked_in = self.session.manifest_not_found.generation();
        let unnamed: Vec<String> = self
            .db
            .call(move |conn| attachments::for_note(conn, &note_id))
            .await?
            .into_iter()
            .filter(|row| row.filename.is_none())
            .map(|row| row.attachment_id)
            .filter(|id| {
                !self
                    .session
                    .manifest_not_found
                    .recently(&self.not_found_key(id))
            })
            .collect();
        if unnamed.is_empty() {
            return Ok(0);
        }
        let master_key = Zeroizing::new(self.session.master_key()?.ok_or(SyncError::Locked)?);
        let vault_key = Zeroizing::new(keys::derive_vault_key(&master_key)?.to_vec());
        let signers = DirectorySigners(account::device_directory(&self.session.http()).await?);
        let mut batch = self.batch_manifests(&unnamed).await;
        let mut named = 0;
        for attachment_id in unnamed {
            let opened = match batch.remove(&attachment_id) {
                Some(envelope) => {
                    protocol_attachments::open_manifest(&envelope, &vault_key, &signers)
                }
                None => {
                    protocol_attachments::fetch_manifest(
                        &self.session.http(),
                        &self.vault_id,
                        &attachment_id,
                        &vault_key,
                        &signers,
                    )
                    .await
                }
            };
            let manifest = match opened {
                Ok((manifest, _)) if manifest.id == attachment_id => manifest,
                Ok((manifest, _)) => {
                    eprintln!(
                        "memry-core: naming attachment {attachment_id}: the manifest names {}",
                        manifest.id
                    );
                    continue;
                }
                Err(error) => {
                    if let protocol_attachments::AttachmentError::Api(ApiError::Status {
                        status: 404,
                        ..
                    }) = error
                    {
                        self.session
                            .manifest_not_found
                            .remember(&self.not_found_key(&attachment_id), asked_in);
                    }
                    eprintln!("memry-core: naming attachment {attachment_id}: {error}");
                    continue;
                }
            };
            let row = ManifestRow::of(&manifest)?;
            self.db
                .call(move |conn| row.put(conn, &attachment_id))
                .await?;
            named += 1;
        }
        Ok(named)
    }
}

/// What the cache row records of an opened manifest.
struct ManifestRow {
    text: String,
    /// Ciphertext, because §14.8 reserves quota against it and the cache
    /// budget is measured in the same figure.
    remote_size: i64,
    filename: String,
    mime_type: String,
}

impl ManifestRow {
    fn of(manifest: &AttachmentManifest) -> Result<Self, SyncError> {
        let json = protocol::attachment_manifest::manifest_json(manifest).map_err(|error| {
            SyncError::AttachmentCorrupt {
                what: error.to_string(),
            }
        })?;
        Ok(Self {
            text: String::from_utf8_lossy(&json).into_owned(),
            remote_size: manifest
                .chunks
                .iter()
                .map(|chunk| chunk.size as i64 + 24 + 16)
                .sum(),
            filename: manifest.filename.clone(),
            mime_type: manifest.mime_type.clone(),
        })
    }

    fn put(&self, conn: &rusqlite::Connection, attachment_id: &str) -> Result<(), StorageError> {
        attachments::put_manifest(
            conn,
            attachment_id,
            &self.text,
            self.remote_size,
            &self.filename,
            &self.mime_type,
        )
    }
}

impl VaultSync {
    fn not_found_key(&self, attachment_id: &str) -> String {
        format!("{}/{attachment_id}", self.vault_id)
    }

    /// `row`'s file and its length when all of it is here: on disk at the
    /// manifest's plaintext length. A file of another length is torn or
    /// foreign, and is downloaded over rather than shown or copied.
    pub(super) fn intact_file(&self, row: &attachments::CachedAttachment) -> Option<(String, u64)> {
        let local_path = row.local_path.as_deref()?;
        let manifest = serde_json::from_str::<AttachmentManifest>(row.manifest.as_deref()?).ok()?;
        let file = std::fs::metadata(self.images_file(local_path)).ok()?;
        (file.is_file() && file.len() == manifest.size).then(|| (local_path.to_owned(), file.len()))
    }

    /// [`Self::fetch_attachment`], opening `prefetched` when a batch already
    /// read this attachment's manifest instead of fetching it alone, and
    /// resolving signers from `directory`, which the first download fills.
    async fn fetch_with_manifest(
        &self,
        attachment_id: String,
        reachable: Reachable,
        prefetched: Option<EncryptedAttachmentManifest>,
        directory: &OnceCell<account::DeviceDirectory>,
    ) -> Result<AttachmentFetchSummary, SyncError> {
        let _in_flight = attachment_gate(&self.vault_id, &attachment_id)
            .lock_owned()
            .await;
        let wanted = attachment_id.clone();
        let cached = self
            .db
            .call(move |conn| Ok(attachments::get(conn, &wanted)))
            .await??;
        if !may_download(cached.as_ref(), reachable) {
            return Ok(AttachmentFetchSummary {
                downloaded: false,
                deferred: true,
                bytes: 0,
                local_path: cached.and_then(|row| row.local_path),
            });
        }
        // Already here: landed by the fetch this one waited for, or before it.
        if let Some((local_path, bytes)) = cached.as_ref().and_then(|row| self.intact_file(row)) {
            return Ok(AttachmentFetchSummary {
                downloaded: true,
                deferred: false,
                bytes,
                local_path: Some(local_path),
            });
        }

        // The bounded queue (#1829): every download, on-demand or re-driven,
        // waits here, so a note full of pictures cannot fan out into a burst
        // the `blob_download` bucket answers with 429s.
        let _permit = download_gate(&self.vault_id)
            .acquire_owned()
            .await
            .map_err(|error| SyncError::Storage {
                source: StorageError::Failed {
                    what: error.to_string(),
                },
            })?;

        let master_key = Zeroizing::new(self.session.master_key()?.ok_or(SyncError::Locked)?);
        let vault_key = Zeroizing::new(keys::derive_vault_key(&master_key)?.to_vec());
        let directory = directory
            .get_or_try_init(|| async { account::device_directory(&self.session.http()).await })
            .await?;

        let signers = DirectorySigners(directory.clone());
        let (manifest, file_key) = match prefetched {
            Some(envelope) => protocol_attachments::open_manifest(&envelope, &vault_key, &signers),
            None => {
                protocol_attachments::fetch_manifest(
                    &self.session.http(),
                    &self.vault_id,
                    &attachment_id,
                    &vault_key,
                    &signers,
                )
                .await
            }
        }
        .map_err(attachment_error)?;
        // §14.7: the attachment id is the manifest's own `id`. A manifest that
        // names another attachment, by a single GET or under a batch key,
        // would land that file under this id.
        if manifest.id != attachment_id {
            return Err(SyncError::AttachmentCorrupt {
                what: format!(
                    "manifest names attachment {}, not {attachment_id}",
                    manifest.id
                ),
            });
        }

        let bytes = self
            .download_chunks(&attachment_id, &manifest, &file_key)
            .await?;
        let local_path = self.write_bytes(&attachment_id, &bytes)?;

        let row = ManifestRow::of(&manifest)?;
        let id = attachment_id.clone();
        let stored = local_path.clone();
        let now = now_ms();
        self.db
            .call(move |conn| {
                row.put(conn, &id)?;
                attachments::record_download(conn, &id, &stored, now)?;
                download_failures::clear_attachment(conn, &id)
            })
            .await?;
        // Only after the row records the file: a crash before this line keeps
        // the landed chunks for the next attempt.
        let _ = std::fs::remove_dir_all(self.partial_dir(&attachment_id));

        Ok(AttachmentFetchSummary {
            downloaded: true,
            deferred: false,
            bytes: bytes.len() as u64,
            local_path: Some(local_path),
        })
    }

    /// The manifests of `window`'s downloads in one batch call (§14.5.2),
    /// leaving out ids the metered policy defers. Empty when fewer than two
    /// would download, when the device is locked, or when the server has no
    /// batch route; each download then fetches its own manifest, and a
    /// failed batch is reported by those single fetches.
    async fn prefetch_manifests(
        &self,
        window: &[String],
        reachable: Reachable,
    ) -> Result<HashMap<String, EncryptedAttachmentManifest>, SyncError> {
        let wanted = window.to_vec();
        // A row that will not read stays out of the batch and fails on its
        // own in `fetch_with_manifest`, so the rest still download.
        let rows = self
            .db
            .call(move |conn| {
                Ok(wanted
                    .iter()
                    .map(|id| {
                        attachments::get(conn, id)
                            .inspect_err(|error| {
                                eprintln!("memry-core: attachment re-drive: reading {id}: {error}");
                            })
                            .ok()
                    })
                    .collect::<Vec<_>>())
            })
            .await?;
        let ids: Vec<String> = window
            .iter()
            .zip(&rows)
            .filter(|(_, row)| {
                row.as_ref()
                    .is_some_and(|row| may_download(row.as_ref(), reachable))
            })
            .map(|(id, _)| id.clone())
            .collect();
        Ok(self.batch_manifests(&ids).await)
    }

    /// The manifests of `ids` in one batch call per [`MANIFEST_BATCH_CAP`]
    /// (§14.5.2). Empty when fewer than two are asked for, when the device is
    /// locked, or when the server has no batch route; the caller then fetches
    /// each manifest alone, and those single fetches report a failed batch.
    ///
    /// [`MANIFEST_BATCH_CAP`]: protocol_attachments::MANIFEST_BATCH_CAP
    async fn batch_manifests(
        &self,
        ids: &[String],
    ) -> HashMap<String, EncryptedAttachmentManifest> {
        let unsupported = MANIFEST_BATCH_UNSUPPORTED.recently(&self.vault_id);
        let asked_in = MANIFEST_BATCH_UNSUPPORTED.generation();
        // A key that cannot be read fails each row on its own, as before.
        let unlocked = matches!(self.session.master_key(), Ok(Some(_)));
        if ids.len() < 2 || unsupported || !unlocked {
            return HashMap::new();
        }
        let mut manifests = HashMap::new();
        for chunk in ids.chunks(protocol_attachments::MANIFEST_BATCH_CAP) {
            match protocol_attachments::fetch_manifests_batch(
                &self.session.http(),
                &self.vault_id,
                chunk,
            )
            .await
            {
                Ok(Some(batch)) => manifests.extend(batch),
                Ok(None) => {
                    MANIFEST_BATCH_UNSUPPORTED.remember(&self.vault_id, asked_in);
                    break;
                }
                Err(_) => break,
            }
        }
        manifests
    }
}

/// FR-045: the row carries the user's override, and its absence means the
/// default, unmetered-only.
fn may_download(row: Option<&attachments::CachedAttachment>, reachable: Reachable) -> bool {
    attachments::may_download_with(row.is_none_or(|row| row.unmetered_only), reachable)
}

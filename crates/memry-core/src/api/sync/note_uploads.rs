//! A note's attachment kept here until it uploads (#5510, §14.7).
//!
//! [`VaultSync::upload_attachment`] keeps the bytes and their row before it
//! touches the network, then tries the upload once. One that did not get
//! through waits in `note_attachment_uploads` (see
//! [`crate::domain::attachment_uploads`]) and goes up on a later sync pass,
//! before that pass pushes, so the note's new reference leaves in the same
//! push.
//!
//! **Exactly one upload per attachment.** Every upload runs under the vault's
//! upload gate and re-reads its row under it, and the row goes in the same
//! transaction that stores the manifest and adds the reference. A second
//! caller then finds no row and uploads nothing. A private retry can link a
//! committed receipt after a lost reply. Otherwise it retries under the same id.
//!
//! **Chunks nothing references go back (#5533).** The server counts a chunk
//! from its put (§14.8), so each try records its chunk addresses before the
//! first put, and the transaction that references the upload forgets them.
//! Keep recorded private chunks until we know whether their publication landed.
//! An abandoned set is dereferenced once, then forgotten.
//!
//! **A purged note's upload waits for a revive, however long (#5578).** Once
//! another device's delete purged the note's body here, nothing goes up, but
//! a same-id revive can still bring the block back (§14.8.2), and these bytes
//! are the only copy. Nothing tells this device the note is gone for good:
//! the server keeps its row and accepts a create over its marker at any age
//! (§5.12.3). So the row and the bytes stay, and the revive's next pass
//! uploads them once. They go only with an upload or a detach, so the disk
//! they hold is the owed rows' bytes. A note deleted only here keeps both,
//! as its delete can be undone.

use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex};

use crate::api::errors::ApiError;
use crate::domain::attachment_uploads::PendingUpload;

#[allow(unused_imports)]
use super::*;

static UPLOAD_GATES: LazyLock<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn upload_gate(vault_id: &str) -> Arc<tokio::sync::Mutex<()>> {
    let mut gates = UPLOAD_GATES
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    Arc::clone(gates.entry(vault_id.to_owned()).or_default())
}

/// Whether the server refused the upload in a way no retry changes: a 4xx
/// other than an expired session (401), a timeout (408) or a rate limit (429),
/// or bytes that would not frame. Everything else, the network above all,
/// keeps the upload owed. The client gate's 403 `PLATFORM_WRITES_DISABLED` and
/// 426 `CLIENT_UPGRADE_REQUIRED` arrive as `WritesDisabled` and
/// `UpgradeRequired`, not as a `Status`, so they keep it owed too.
pub(super) fn is_refused(error: &SyncError) -> bool {
    match error {
        SyncError::Api {
            source: ApiError::Status { status, .. },
        } => (400..500).contains(status) && !matches!(status, 401 | 408 | 429),
        SyncError::AttachmentCorrupt { .. } => true,
        _ => false,
    }
}

/// Why the server refused an owed upload (#5532).
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum AttachmentRefusal {
    /// The `STORAGE_QUOTA_EXCEEDED` code: the plan's storage is full.
    StorageFull,
    /// `STORAGE_FILE_TOO_LARGE` or `VALIDATION_BODY_TOO_LARGE`: the file is
    /// past the plan's or the server's per-file limit, which freeing space
    /// never changes.
    TooLarge,
    /// 403: the account may not upload it.
    NotAllowed,
    /// Any other refusal: a 4xx such as a 400 or a 413 with another code, or
    /// bytes that would not frame.
    Rejected,
}

/// What a walk over the owed uploads has to tell the user (#5532).
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Enum)]
pub enum QueuedAttachmentNews {
    /// The server refused the upload, and the user was not told of this
    /// refusal yet. It stays owed. `status` is the HTTP status, 0 for bytes
    /// that would not frame. `note_title` is empty for an untitled note.
    Refused {
        attachment_id: String,
        note_id: String,
        note_title: String,
        refusal: AttachmentRefusal,
        status: u16,
    },
    /// An upload the user was told was refused has landed.
    Uploaded {
        attachment_id: String,
        note_id: String,
    },
}

/// The refusal in `error` and its status, when no retry changes it.
fn refusal(error: &SyncError) -> Option<(AttachmentRefusal, u16)> {
    if !is_refused(error) {
        return None;
    }
    let SyncError::Api {
        source: ApiError::Status { status, code, .. },
    } = error
    else {
        return Some((AttachmentRefusal::Rejected, 0));
    };
    // The codes `apps/sync-server` answers an upload with: the quota
    // (`services/quota.ts`), and the per-file limits of the plan
    // (`services/entitlements.ts`) and of the server (`routes/blob.ts`).
    let refusal = match (status, code.as_deref()) {
        (_, Some("STORAGE_QUOTA_EXCEEDED")) => AttachmentRefusal::StorageFull,
        (_, Some("STORAGE_FILE_TOO_LARGE" | "VALIDATION_BODY_TOO_LARGE")) => {
            AttachmentRefusal::TooLarge
        }
        (403, _) => AttachmentRefusal::NotAllowed,
        _ => AttachmentRefusal::Rejected,
    };
    Some((refusal, *status))
}

/// What one walk over the owed uploads did.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct QueuedUploadSummary {
    pub uploaded: u32,
    /// Refused by the server this time and still owed. The sync pass counts
    /// them as rejected.
    pub refused: u32,
    /// Refusals the user was not told of yet, and landed uploads they were.
    pub news: Vec<QueuedAttachmentNews>,
}

impl VaultSync {
    /// Uploads every attachment still owed, oldest first. The sync pass runs
    /// it before its push.
    ///
    /// **A refused upload stays owed.** The picture is in a note this user
    /// sees, and the bytes here are the only copy: clearing the row would let
    /// the block unbind and the cache evict them. The next pass tries again,
    /// as desktop's attachment outbox does, so space freed later still gets
    /// it up. Any other failure ends the walk and keeps the rest for the next
    /// pass. A refusal is news until the pass that returns it records it as
    /// told ([`Self::remember_told`]), and its later upload is news too, so
    /// the shell can take back what it showed.
    pub async fn upload_queued_attachments(&self) -> Result<QueuedUploadSummary, SyncError> {
        self.authorize()?;
        {
            let _gate = upload_gate(&self.vault_id).lock_owned().await;
            // Pending private rows reconcile their own chunks under this gate.
            if let Err(error) = self.release_recorded(None).await {
                eprintln!("memry-core: attachment uploads: chunk release deferred: {error}");
            }
        }
        let ids = self
            .db
            .call(|conn| attachment_uploads::pending_ids(conn))
            .await?;
        let mut summary = QueuedUploadSummary::default();
        for attachment_id in ids {
            let id = attachment_id.clone();
            let told = self
                .db
                .call(move |conn| attachment_uploads::told_refusal(conn, &id))
                .await?
                .is_some();
            match self
                .upload_queued(&attachment_id, RetryPolicy::polled())
                .await
            {
                Ok(Some(note_id)) => {
                    summary.uploaded += 1;
                    if told {
                        summary.news.push(QueuedAttachmentNews::Uploaded {
                            attachment_id,
                            note_id,
                        });
                    }
                }
                Ok(None) => {}
                Err(error) => match refusal(&error) {
                    Some((refusal, status)) => {
                        summary.refused += 1;
                        if let Some(news) = self.refused(attachment_id, refusal, status).await? {
                            summary.news.push(news);
                        }
                    }
                    None if matches!(error, SyncError::Locked) => return Err(SyncError::Locked),
                    None => {
                        // Owed rows and recorded chunk sets stay, so the next
                        // pass tries both again.
                        eprintln!(
                            "memry-core: attachment uploads: {attachment_id} waits for the next pass: {error}"
                        );
                        break;
                    }
                },
            }
        }
        Ok(summary)
    }

    /// The refusal as news, unless the user was told of it with this status.
    async fn refused(
        &self,
        attachment_id: String,
        refusal: AttachmentRefusal,
        status: u16,
    ) -> Result<Option<QueuedAttachmentNews>, SyncError> {
        Ok(self
            .db
            .call(move |conn| {
                let Some(upload) = attachment_uploads::get(conn, &attachment_id)? else {
                    return Ok(None);
                };
                if attachment_uploads::told_refusal(conn, &attachment_id)? == Some(status) {
                    return Ok(None);
                }
                let note_title = attachment_uploads::note_title(conn, &upload.note_id)?;
                Ok(Some(QueuedAttachmentNews::Refused {
                    attachment_id,
                    note_id: upload.note_id,
                    note_title,
                    refusal,
                    status,
                }))
            })
            .await?)
    }

    /// Records the refusals in `news` as told. The sync pass calls it last,
    /// once nothing can fail before the shell gets its summary: a pass that
    /// fails after the walk leaves them to be told by the next one.
    pub(super) async fn remember_told(
        &self,
        news: &[QueuedAttachmentNews],
    ) -> Result<(), SyncError> {
        let told: Vec<(String, u16)> = news
            .iter()
            .filter_map(|item| match item {
                QueuedAttachmentNews::Refused {
                    attachment_id,
                    status,
                    ..
                } => Some((attachment_id.clone(), *status)),
                QueuedAttachmentNews::Uploaded { .. } => None,
            })
            .collect();
        if told.is_empty() {
            return Ok(());
        }
        self.db
            .call(move |conn| {
                for (attachment_id, status) in &told {
                    attachment_uploads::remember_refusal(conn, attachment_id, *status)?;
                }
                Ok(())
            })
            .await?;
        Ok(())
    }

    /// Keeps the bytes under `images/` and records them as owed an upload,
    /// before anything goes over the network.
    pub(super) async fn queue_note_attachment(
        &self,
        note_id: String,
        filename: String,
        mime_type: String,
        bytes: &[u8],
    ) -> Result<String, SyncError> {
        // 128 bits of libsodium randomness, hex — the same shape a note id
        // takes, and for the same reason: the id becomes a path parameter on
        // `/sync/attachments/:attachment_id/manifest`.
        let attachment_id = hex_id();
        let local_path = self.write_bytes(&attachment_id, bytes)?;
        let upload = PendingUpload {
            attachment_id: attachment_id.clone(),
            note_id,
            filename,
            mime_type,
            local_path,
        };
        let now = now_ms();
        self.db
            .call(move |conn| attachment_uploads::queue(conn, &upload, now))
            .await?;
        Ok(attachment_id)
    }

    /// Takes back an attach the server refused at once, bytes included.
    pub(super) async fn discard_queued(&self, attachment_id: &str) -> Result<(), SyncError> {
        let id = attachment_id.to_owned();
        self.db
            .call(move |conn| attachment_uploads::discard(conn, &id))
            .await?;
        let _ = std::fs::remove_file(
            PathBuf::from(&self.directory)
                .join("images")
                .join(attachment_id),
        );
        Ok(())
    }

    /// Uploads one owed attachment under its own id and references it from
    /// the note that owns its queue row when it lands.
    ///
    /// - Returns: the note it named, or `None` when nothing was owed (another
    ///   caller uploaded it, or it was detached, before or during the upload)
    ///   or the note is deleted or purged here, which keeps it owed.
    pub(super) async fn upload_queued(
        &self,
        attachment_id: &str,
        initiate: RetryPolicy,
    ) -> Result<Option<String>, SyncError> {
        let _gate = upload_gate(&self.vault_id).lock_owned().await;
        let id = attachment_id.to_owned();
        let owed = self
            .db
            .call(move |conn| {
                let Some(upload) = attachment_uploads::get(conn, &id)? else {
                    return Ok(None);
                };
                if !attachment_uploads::note_is_live(conn, &upload.note_id)? {
                    return Ok(None);
                }
                let recorded = attachment_uploads::recorded_chunks(conn, Some(&id))?.pop();
                Ok(Some((upload, recorded)))
            })
            .await?;
        let Some((upload, recorded)) = owed else {
            return Ok(None);
        };
        let device_id = self.session.device_id()?;
        let path = PathBuf::from(&self.directory)
            .join("images")
            .join(&upload.local_path);
        let bytes = std::fs::read(path).map_err(storage_error)?;

        let mut committed = None;
        if let Some((id, hashes)) = recorded {
            if self.session.http().private_wire {
                committed = self.committed_note_upload(&upload, &bytes, &hashes).await?;
            }
            if committed.is_none() {
                self.release_chunks(id, &hashes).await?;
            }
        }
        let uploaded = match committed {
            Some(blob) => blob,
            None => {
                self.upload_blob(
                    upload.attachment_id.clone(),
                    &upload.filename,
                    &upload.mime_type,
                    &bytes,
                    initiate,
                    async |hashes| {
                        let id = upload.attachment_id.clone();
                        Ok(self
                            .db
                            .call(move |conn| attachment_uploads::record_chunks(conn, &id, &hashes))
                            .await?)
                    },
                )
                .await?
            }
        };

        let referenced = self
            .db
            .call(move |conn| {
                // #5849: stamped inside the hold that writes the note.
                let now = now_ms();
                let tx = crate::storage::nested_tx::begin(conn).map_err(notes::failed)?;
                // Invariant: the upload names the note that owns its queue row
                // when it lands, read here in the transaction that references
                // it, never the note read before the bytes went up. While they
                // were going up the row may have moved (a journal day merge
                // settling moves `F`'s rows to `j<D>`, #5801), and the old
                // note can still be live, so naming it would lose the picture
                // from the day. No row: the user detached the picture while
                // the bytes were going up, so no note gains it back.
                let Some(current) = attachment_uploads::get(&tx, &upload.attachment_id)? else {
                    return Ok(None);
                };
                // The owning note was deleted while the bytes went up: the
                // upload stays owed and runs if the note comes back.
                if !attachment_uploads::note_is_live(&tx, &current.note_id)? {
                    return Ok(None);
                }
                uploaded.cache(&tx, now)?;
                notes::add_attachment_reference(
                    &tx,
                    &current.note_id,
                    &current.attachment_id,
                    &device_id,
                    now,
                )?;
                attachment_uploads::clear(&tx, &current.attachment_id)?;
                attachment_uploads::forget_chunks(&tx, &current.attachment_id)?;
                tx.commit().map_err(notes::failed)?;
                Ok(Some(current.note_id))
            })
            .await?;
        if referenced.is_none() {
            // Detach releases the chunks. A deleted private note may still revive.
            self.release_recorded(Some(attachment_id)).await?;
        }
        Ok(referenced)
    }

    async fn committed_note_upload(
        &self,
        upload: &PendingUpload,
        bytes: &[u8],
        hashes: &[String],
    ) -> Result<Option<UploadedBlob>, SyncError> {
        let http = self.session.http();
        let id = &upload.attachment_id;
        let envelope =
            match protocol_attachments::fetch_encrypted_manifest(&http, &self.vault_id, id).await {
                Ok(envelope) => envelope,
                Err(protocol_attachments::AttachmentError::Api(ApiError::Status {
                    status: 404,
                    ..
                })) => return Ok(None),
                Err(error) => return Err(attachment_error(error)),
            };
        let master_key = Zeroizing::new(self.session.master_key()?.ok_or(SyncError::Locked)?);
        let vault_key = Zeroizing::new(keys::derive_vault_key(&master_key)?.to_vec());
        let signers = DirectorySigners(account::device_directory(&http).await?);
        let (manifest, _) =
            protocol_attachments::open_manifest(&envelope, id, &vault_key, &signers)
                .map_err(attachment_error)?;
        if manifest.filename != upload.filename
            || manifest.mime_type != upload.mime_type
            || manifest.size != bytes.len() as u64
            || manifest
                .chunks
                .iter()
                .map(|chunk| &chunk.encrypted_hash)
                .ne(hashes)
            || manifest.checksum != protocol_attachments::hex_sha256(bytes)
        {
            return Ok(None);
        }

        // A private PUT without a session can only acknowledge an existing receipt.
        // The server checks that its chunks still exist and match before we link it.
        attachment_upload::put_manifest(&http, &self.vault_id, id, &envelope)
            .await
            .map_err(attachment_error)?;
        let size = manifest
            .chunks
            .iter()
            .map(|chunk| attachment_upload::DirectChunk::framed(chunk).b)
            .sum();
        UploadedBlob::from_manifest(manifest, size).map(Some)
    }

    async fn release_recorded(&self, only: Option<&str>) -> Result<(), SyncError> {
        let only = only.map(str::to_owned);
        let private = self.session.http().private_wire;
        let sets = self
            .db
            .call(move |conn| {
                let mut orphaned = Vec::new();
                for (id, hashes) in attachment_uploads::recorded_chunks(conn, only.as_deref())? {
                    if !private || attachment_uploads::get(conn, &id)?.is_none() {
                        orphaned.push((id, hashes));
                    }
                }
                Ok(orphaned)
            })
            .await?;
        for (id, hashes) in sets {
            self.release_chunks(id, &hashes).await?;
        }
        Ok(())
    }

    async fn release_chunks(&self, id: String, hashes: &[String]) -> Result<(), SyncError> {
        attachment_upload::dereference(&self.session.http(), &self.vault_id, hashes)
            .await
            .map_err(attachment_error)?;
        self.db
            .call(move |conn| attachment_uploads::forget_chunks(conn, &id))
            .await?;
        Ok(())
    }
}

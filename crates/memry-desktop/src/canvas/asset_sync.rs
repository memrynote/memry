//! Canvas image bytes over the open vault's attachment sync (Step 30f, #3547): the server half of
//! Electron's `canvas/assets/asset-service.ts` (`uploadCanvasAsset`, `ensureAssetsPresent`,
//! `holdCanvasAssetsForPush`) and `asset-service-context.ts` (`canUploadCanvasAssets`,
//! `holdCanvasAssetsBeforePush`). The bytes move through the transfer the attachment sync runs
//! ([`AttachmentSync::owner_files`]); the canvas's `canvas_assets` row records which attachment
//! holds each image. Nothing here runs while the transfer is stopped.
//!
//! A re-upload before a push saves the canvas again ([`CanvasService::resave_sidecar`]), so the
//! record the push then reads names the new attachment, as Electron's `sceneWithCurrentAssetRows`
//! (`canvas-handler.ts:439`) does for its payload.
//!
//! Departure from Electron: an upload goes straight through the transfer, not through the
//! persisted upload queue: the editor waits on it and keeps the image inline when it fails, so
//! there is nothing to re-drive.

use std::collections::BTreeMap;
use std::fs::File;
use std::sync::Arc;

use memry_core::crypto::keys::derive_vault_key;
use memry_core::domain::canvas;
use memry_core::protocol::attachment_upload::dereference;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_core::sync::attachments::download::DownloadTarget;
use memry_core::sync::attachments::holds::{self, HoldOutcome, Holder, canvas_asset_holder_id};
use memry_core::sync::push::{HoldDecision, PrePushHook};
use memry_core::sync::server_vault;
use serde_json::Value;
use sha2::{Digest as _, Sha256};

use super::assets::{
    AssetError, CanvasUploadAssetInput, MemryAssetDescriptor, UploadedAsset, memry_file_url,
    record, rows, store_file,
};
use super::reconcile::now_ms;
use super::service::{CanvasError, CanvasService, CanvasUpdateInput};
use crate::sync::attachments::{AttachmentSync, OwnerFiles};
use crate::vault::fs_atomic::{WriteError, atomic_create};

const SCOPE: &str = "CanvasAssetSync";

impl CanvasService {
    /// The running attachment transfer of this vault, `None` while sync is stopped.
    fn owner_files(&self) -> Option<OwnerFiles> {
        AttachmentSync::of_vault(&self.vault).and_then(|sync| sync.owner_files())
    }

    /// `canUploadCanvasAssets`: new image bytes can go up now. While they cannot, the editor keeps
    /// new images inline in the scene.
    pub fn can_upload_assets(&self) -> bool {
        self.owner_files().is_some()
    }
}

/// `uploadCanvasAsset`: a dedup hit as [`CanvasService::upload_asset`]; new bytes are written to
/// the store, uploaded under the canvas, then recorded. With sync stopped new bytes are refused
/// ([`AssetError::UploadUnavailable`]) before anything is written.
pub async fn upload_asset(
    service: Arc<CanvasService>,
    input: CanvasUploadAssetInput,
    now_ms: i64,
) -> Result<UploadedAsset, AssetError> {
    let input = Arc::new(input);
    let deduped = blocking({
        let (service, input) = (Arc::clone(&service), Arc::clone(&input));
        move || service.upload_asset(&input, now_ms)
    })
    .await;
    if !matches!(deduped, Err(AssetError::UploadUnavailable)) {
        return deduped;
    }
    let files = service.owner_files().ok_or(AssetError::UploadUnavailable)?;
    let content_hash = hex::encode(Sha256::digest(&input.data));
    let filename = format!("{content_hash}.{}", ext_for_mime(&input.mime_type));
    let path = blocking({
        let (service, input, filename) =
            (Arc::clone(&service), Arc::clone(&input), filename.clone());
        move || {
            let path = store_file(&service.vault, &filename)?;
            let folder = path.parent().unwrap_or(&service.vault);
            std::fs::create_dir_all(folder).map_err(|source| WriteError {
                path: path.clone(),
                source,
            })?;
            // The folder was created through whatever is on the path: check it again.
            store_file(&service.vault, &filename)?;
            // Content-addressed: a file already there holds these bytes from an earlier attempt.
            match atomic_create(&path, &input.data) {
                Err(error) if !error.already_exists() => Err(error.into()),
                _ => Ok(path),
            }
        }
    })
    .await?;
    let file = File::open(&path).map_err(|source| WriteError {
        path: path.clone(),
        source,
    })?;
    let uploaded = files
        .transfer
        .upload_file(file, &filename, &[], None)
        .await
        .map_err(AssetError::Upload)?;
    let descriptor = MemryAssetDescriptor {
        file_id: input.file_id.clone(),
        attachment_id: uploaded.attachment_id,
        content_hash,
        chunk_hashes: chunk_hashes(&uploaded.manifest),
        mime_type: input.mime_type.clone(),
        size_bytes: i64::try_from(input.data.len()).unwrap_or(i64::MAX),
        filename,
    };
    blocking({
        let (service, input, row) = (Arc::clone(&service), Arc::clone(&input), descriptor.clone());
        move || service.record_asset(&input.canvas_id, &row, now_ms)
    })
    .await?;
    Ok(UploadedAsset {
        reference: memry_file_url(&path),
        descriptor,
        deduped: false,
    })
}

/// `ensureAssetsPresent`: downloads each image the canvas's synced scene names (its `memryAssets`
/// sidecar) whose store file is missing. One failed image is logged and the rest still run; the
/// next pull of the canvas retries, an unchanged re-pull included.
pub async fn restore_assets(service: Arc<CanvasService>, canvas_id: String) {
    let Some(files) = service.owner_files() else {
        return;
    };
    let id = canvas_id.clone();
    let listed = blocking({
        let service = Arc::clone(&service);
        move || {
            let scene = service
                .canvases
                .db()
                .read_blocking(move |conn| canvas::get(conn, &id))?;
            Ok(sidecar(&scene.map(|c| c.scene).unwrap_or_default()))
        }
    })
    .await;
    let assets = match listed {
        Ok(assets) => assets,
        Err(error) => {
            tracing::warn!(scope = SCOPE, canvas_id, %error, "could not list a pulled canvas's images");
            return;
        }
    };
    for asset in assets {
        let Ok(path) = store_file(&service.vault, &asset.filename) else {
            tracing::warn!(
                scope = SCOPE,
                canvas_id,
                "a pulled canvas image names a file outside the asset folder"
            );
            continue;
        };
        if path.exists() {
            continue;
        }
        if let Some(folder) = path.parent()
            && let Err(error) = std::fs::create_dir_all(folder)
        {
            tracing::warn!(scope = SCOPE, canvas_id, %error, "could not create the canvas asset folder");
            return;
        }
        // The folder was created through whatever is on the path: check it again.
        if store_file(&service.vault, &asset.filename).is_err() {
            return;
        }
        let target = DownloadTarget::Path(path);
        if let Err(error) = files
            .transfer
            .download_to_file(&asset.attachment_id, target)
            .await
        {
            tracing::warn!(
                scope = SCOPE,
                canvas_id,
                file_id = asset.file_id,
                %error,
                "a pulled canvas image did not download; its next version retries"
            );
        }
    }
}

/// The canvas [`PrePushHook`] (§14.8.1, `holdCanvasAssetsBeforePush`): holds the chunks of every
/// image the canvas's scene names before the scene goes out, re-uploading an image whose chunks
/// the server no longer keeps.
pub struct CanvasHolds {
    service: Arc<CanvasService>,
    store: Arc<dyn SecureStore>,
}

impl CanvasHolds {
    pub fn new(service: Arc<CanvasService>, store: Arc<dyn SecureStore>) -> Self {
        Self { service, store }
    }
}

#[async_trait::async_trait]
impl PrePushHook for CanvasHolds {
    async fn before_push(&self, _item_type: &str, canvas_id: &str) -> HoldDecision {
        match self.hold(canvas_id).await {
            Ok(decision) => decision,
            Err(error) => {
                tracing::warn!(scope = SCOPE, canvas_id, %error, "canvas image holds could not run; the push waits");
                HoldDecision::Defer
            }
        }
    }
}

/// What a hold needs that can fail before a request: the push waits a wave on it.
#[derive(Debug, thiserror::Error)]
enum HoldError {
    #[error("attachment sync is not running")]
    NotRunning,
    #[error("no master key on this device")]
    NoKey,
    #[error("this vault is bound to no server vault")]
    Unbound,
    #[error("{0}")]
    Failed(String),
}

/// One image the pushed scene names, with the chunks this device's row records for it.
struct Shown {
    descriptor: MemryAssetDescriptor,
    chunk_hashes: Vec<String>,
}

impl CanvasHolds {
    async fn hold(&self, canvas_id: &str) -> Result<HoldDecision, HoldError> {
        let (shown, server_vault) = self.read(canvas_id).await?;
        if shown.is_empty() {
            return Ok(HoldDecision::Push);
        }
        let files = self.service.owner_files().ok_or(HoldError::NotRunning)?;
        let server_vault = server_vault.ok_or(HoldError::Unbound)?;
        let master = self
            .store
            .get(SecureStoreKey::MasterKey)
            .map_err(|error| HoldError::Failed(error.to_string()))?
            .ok_or(HoldError::NoKey)?;
        let vault_key = derive_vault_key(&master).map_err(|e| HoldError::Failed(e.to_string()))?;
        let mut by_holder = BTreeMap::new();
        let mut holders = Vec::with_capacity(shown.len());
        for image in &shown {
            let content_hash = &image.descriptor.content_hash;
            let holder_id = canvas_asset_holder_id(&vault_key, canvas_id, content_hash)
                .map_err(|e| HoldError::Failed(e.to_string()))?;
            by_holder.insert(holder_id.clone(), image);
            holders.push(Holder {
                holder_id,
                chunk_hashes: image.chunk_hashes.clone(),
            });
        }
        let http = files.session.http();
        let missing = match holds::hold(&http, &server_vault, &holders).await {
            HoldOutcome::Held { missing } => missing,
            // A server without holds cannot report freed chunks either; push as before.
            HoldOutcome::Unsupported => return Ok(HoldDecision::Push),
            HoldOutcome::Failed {
                retryable: false,
                status,
            } => {
                tracing::warn!(
                    scope = SCOPE,
                    canvas_id,
                    status,
                    images = holders.len(),
                    "server refused canvas image holds; pushing without them"
                );
                return Ok(HoldDecision::Push);
            }
            HoldOutcome::Failed { status, .. } => {
                tracing::warn!(
                    scope = SCOPE,
                    canvas_id,
                    status,
                    "canvas image holds failed; the push waits"
                );
                return Ok(HoldDecision::Defer);
            }
        };
        let reupload = Reupload {
            service: &self.service,
            files: &files,
            server_vault: &server_vault,
            vault_key: &vault_key,
            canvas_id,
        };
        for holder in missing {
            let Some(image) = by_holder.get(&holder) else {
                continue;
            };
            if !reupload.run(&image.descriptor).await {
                return Ok(HoldDecision::Defer);
            }
        }
        Ok(HoldDecision::Push)
    }

    /// The images the canvas's synced scene names and the server vault, read on a blocking thread.
    async fn read(&self, canvas_id: &str) -> Result<(Vec<Shown>, Option<String>), HoldError> {
        let service = Arc::clone(&self.service);
        let id = canvas_id.to_owned();
        let read = tokio::task::spawn_blocking(move || {
            service.canvases.db().read_blocking(move |conn| {
                let scene = canvas::get(conn, &id)?.map(|c| c.scene).unwrap_or_default();
                let recorded = rows(conn, &id)?;
                let bound = server_vault::bound(conn)?;
                Ok((sidecar(&scene), recorded, bound))
            })
        })
        .await
        .map_err(|error| HoldError::Failed(error.to_string()))?;
        let (sidecar, recorded, bound) =
            read.map_err(|error| HoldError::Failed(error.to_string()))?;
        let recorded: BTreeMap<_, _> = recorded
            .into_iter()
            .map(|row| (row.content_hash.clone(), row.chunk_hashes))
            .collect();
        let mut shown: BTreeMap<String, Shown> = BTreeMap::new();
        for descriptor in sidecar {
            let chunk_hashes = recorded
                .get(&descriptor.content_hash)
                .cloned()
                .unwrap_or_else(|| descriptor.chunk_hashes.clone());
            shown.insert(
                descriptor.content_hash.clone(),
                Shown {
                    descriptor,
                    chunk_hashes,
                },
            );
        }
        Ok((shown.into_values().collect(), bound))
    }
}

/// `reuploadMissingAsset`: uploads this device's copy of an image whose chunks the server freed,
/// holds the new chunks, and drops the upload's own reference so the hold is their only owner.
struct Reupload<'a> {
    service: &'a Arc<CanvasService>,
    files: &'a OwnerFiles,
    server_vault: &'a str,
    vault_key: &'a [u8],
    canvas_id: &'a str,
}

impl Reupload<'_> {
    /// `false` defers the push to a later wave.
    async fn run(&self, image: &MemryAssetDescriptor) -> bool {
        let canvas_id = self.canvas_id;
        let path = match store_file(&self.service.vault, &image.filename) {
            Ok(path) if path.exists() => path,
            // Nothing to upload from: the image stays broken, and waiting would not bring it back.
            _ => {
                tracing::warn!(
                    scope = SCOPE,
                    canvas_id,
                    "canvas image chunks are gone and no local copy exists"
                );
                return true;
            }
        };
        let uploaded = match File::open(&path) {
            Ok(file) => {
                self.files
                    .transfer
                    .upload_file(file, &image.filename, &[], None)
                    .await
            }
            Err(error) => Err(error.into()),
        };
        let uploaded = match uploaded {
            Ok(uploaded) => uploaded,
            Err(error) => {
                tracing::warn!(scope = SCOPE, canvas_id, %error, "re-upload of a canvas image with freed chunks failed");
                return false;
            }
        };
        let chunk_hashes = chunk_hashes(&uploaded.manifest);
        let http = self.files.session.http();
        let held = match canvas_asset_holder_id(self.vault_key, canvas_id, &image.content_hash) {
            Ok(holder_id) => {
                let holder = Holder {
                    holder_id,
                    chunk_hashes: chunk_hashes.clone(),
                };
                holds::hold(&http, self.server_vault, &[holder]).await
            }
            Err(_) => HoldOutcome::Failed {
                retryable: true,
                status: 0,
            },
        };
        // Either way the upload's own reference goes: a failed hold leaves nothing else that would
        // drop it (#3036), and a held one keeps the chunks through the hold.
        if let Err(error) = dereference(&http, self.server_vault, &chunk_hashes).await {
            tracing::warn!(scope = SCOPE, canvas_id, %error, "could not drop the reference of a re-uploaded canvas image");
        }
        if !matches!(&held, HoldOutcome::Held { missing } if missing.is_empty()) {
            return false;
        }
        let row = MemryAssetDescriptor {
            attachment_id: uploaded.attachment_id,
            chunk_hashes,
            ..image.clone()
        };
        let service = Arc::clone(self.service);
        let id = canvas_id.to_owned();
        let repointed = tokio::task::spawn_blocking(move || {
            service.repoint_asset(&id, &row)?;
            service.resave_sidecar(&id)
        })
        .await;
        match repointed {
            Ok(Ok(())) => true,
            // The record would still name the freed chunks: the push waits a wave.
            Ok(Err(error)) => {
                tracing::warn!(scope = SCOPE, canvas_id, %error, "a re-uploaded canvas image did not reach the scene; the push waits");
                false
            }
            Err(error) => {
                tracing::warn!(scope = SCOPE, canvas_id, %error, "the re-upload record task failed; the push waits");
                false
            }
        }
    }
}

impl CanvasService {
    fn record_asset(
        &self,
        canvas_id: &str,
        row: &MemryAssetDescriptor,
        now_ms: i64,
    ) -> Result<(), AssetError> {
        let vault_id = self.canvases.vault_id().to_owned();
        self.write::<_, AssetError>(|conn| Ok(record(conn, &vault_id, canvas_id, row, now_ms)?))
    }

    /// Saves the canvas's document scene again, so the record's sidecar names this device's rows
    /// as they are now (a re-upload's new attachment) before the push reads it. The save goes
    /// through [`CanvasService::update`] with the token of the document it read; the reader
    /// token leaves the sidecar out ([`super::files::scene_token`]), so an open editor's next save
    /// is no conflict.
    fn resave_sidecar(&self, canvas_id: &str) -> Result<(), CanvasError> {
        let Some(view) = self.get(canvas_id)? else {
            return Ok(());
        };
        if view.unreadable == Some(true) || view.scene.is_empty() {
            return Ok(());
        }
        let input = CanvasUpdateInput {
            id: canvas_id.to_owned(),
            scene: Some(view.scene),
            expected_sha256: view.sha256,
            ..CanvasUpdateInput::default()
        };
        self.update(&input, now_ms())?;
        Ok(())
    }

    /// `repointAsset`: this canvas's row of the image names the re-uploaded attachment.
    fn repoint_asset(
        &self,
        canvas_id: &str,
        row: &MemryAssetDescriptor,
    ) -> Result<(), CanvasError> {
        let chunk_hashes = serde_json::to_string(&row.chunk_hashes).unwrap_or_default();
        self.write::<_, CanvasError>(|conn| {
            conn.execute(
                "UPDATE canvas_assets SET attachment_id = ?1, chunk_hashes = ?2
                 WHERE canvas_id = ?3 AND content_hash = ?4",
                rusqlite::params![row.attachment_id, chunk_hashes, canvas_id, row.content_hash],
            )
            .map_err(|error| memry_core::api::errors::StorageError::Failed {
                what: format!("canvas_assets: {error}"),
            })?;
            Ok(())
        })
    }
}

/// `readMemryAssets`: the whole descriptors of a scene's sidecar; anything else names no image.
fn sidecar(scene: &str) -> Vec<MemryAssetDescriptor> {
    let Ok(Value::Object(mut parsed)) = serde_json::from_str::<Value>(scene) else {
        return Vec::new();
    };
    let Some(Value::Array(entries)) = parsed.remove("memryAssets") else {
        return Vec::new();
    };
    entries
        .into_iter()
        .filter_map(|entry| serde_json::from_value(entry).ok())
        .collect()
}

fn chunk_hashes(
    manifest: &memry_core::protocol::attachment_manifest::AttachmentManifest,
) -> Vec<String> {
    manifest
        .chunks
        .iter()
        .map(|chunk| chunk.encrypted_hash.clone())
        .collect()
}

/// `extForMime`.
fn ext_for_mime(mime_type: &str) -> &'static str {
    match mime_type {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/svg+xml" => "svg",
        _ => "bin",
    }
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, AssetError> + Send + 'static,
) -> Result<T, AssetError> {
    tokio::task::spawn_blocking(work)
        .await
        .unwrap_or_else(|error| {
            Err(AssetError::Storage(
                memry_core::api::errors::StorageError::Failed {
                    what: format!("canvas asset task: {error}"),
                },
            ))
        })
}

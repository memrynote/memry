//! A board cover's bytes over the open vault's attachment sync (Step 30f, #3547): the byte half
//! of Electron's `reconcileHomeCovers` (`home/cover-service.ts:281-343`). The cover's
//! `attachmentId` names the uploaded file and travels in the `home_page` payload:
//! - a file with no attachment id uploads under the board, and the id is saved on the cover if
//!   the board still shows that cover;
//! - an attachment id with no file downloads to exactly the cover's `ref`.
//!
//! Nothing runs while sync is stopped; every call is idempotent, so a failure waits for the next.
//! Departure: Electron also runs this when sync starts and on reconnect, inside its sync runtime.
//! Here it runs when the boards are listed, after a cover is set, and when the renderer finds a
//! cover file missing (`home_pages_materialize_cover`), so the sync mechanism stays untouched.

use std::collections::BTreeSet;
use std::fs::File;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};

use memry_core::sync::attachments::download::DownloadTarget;
use serde_json::Value;

use super::HomeBoards;
use super::covers::cover_lock;
use crate::sync::attachments::{AttachmentSync, OwnerFiles};
use crate::vault::covers::cover_file_path;

const SCOPE: &str = "HomeCoverBytes";

/// One board cover whose bytes are on one side only.
enum Due {
    Upload {
        board_id: String,
        reference: String,
        file: PathBuf,
    },
    Download {
        board_id: String,
        attachment_id: String,
        file: PathBuf,
    },
}

/// Uploads and downloads what the covers of `board_id` (or every board) owe. Returns the boards
/// whose cover file landed, which the caller announces as updated.
pub async fn sync_cover_bytes(boards: Arc<HomeBoards>, board_id: Option<String>) -> Vec<String> {
    let Some(files) = AttachmentSync::of_vault(&boards.vault).and_then(|sync| sync.owner_files())
    else {
        return Vec::new();
    };
    let listed = {
        let boards = Arc::clone(&boards);
        tokio::task::spawn_blocking(move || boards.due(board_id.as_deref())).await
    };
    let due = match listed {
        Ok(Ok(due)) => due,
        Ok(Err(error)) => {
            tracing::warn!(scope = SCOPE, %error, "could not list the board covers to sync");
            return Vec::new();
        }
        Err(error) => {
            tracing::warn!(scope = SCOPE, %error, "the board cover listing task failed");
            return Vec::new();
        }
    };
    let mut landed = Vec::new();
    for item in due {
        let file = match &item {
            Due::Upload { file, .. } | Due::Download { file, .. } => file.clone(),
        };
        // Another call is moving this cover's bytes: it records them, nothing is owed twice.
        let Some(_claim) = Claim::take(file) else {
            continue;
        };
        match item {
            Due::Upload {
                board_id,
                reference,
                file,
            } => upload(&boards, &files, board_id, reference, file).await,
            Due::Download {
                board_id,
                attachment_id,
                file,
            } => {
                if download(&files, &board_id, &attachment_id, file).await {
                    landed.push(board_id);
                }
            }
        }
    }
    landed
}

async fn upload(
    boards: &Arc<HomeBoards>,
    files: &OwnerFiles,
    board_id: String,
    reference: String,
    file: PathBuf,
) {
    // A call that held the claim before this one may have recorded the upload meanwhile.
    let still_due = {
        let (boards, board_id, reference) =
            (Arc::clone(boards), board_id.clone(), reference.clone());
        tokio::task::spawn_blocking(move || boards.uploaded(&board_id, &reference)).await
    };
    if !matches!(still_due, Ok(Ok(false))) {
        return;
    }
    let name = file
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let uploaded = match File::open(&file) {
        Ok(handle) => files.transfer.upload_file(handle, &name, &[], None).await,
        Err(error) => Err(error.into()),
    };
    let attachment_id = match uploaded {
        Ok(uploaded) => uploaded.attachment_id,
        Err(error) => {
            tracing::warn!(scope = SCOPE, board_id, %error, "board cover upload failed; the next reconcile retries it");
            return;
        }
    };
    let boards = Arc::clone(boards);
    let saved = tokio::task::spawn_blocking(move || {
        boards.record_attachment(&board_id, &reference, &attachment_id)
    })
    .await;
    if !matches!(saved, Ok(Ok(()))) {
        tracing::warn!(
            scope = SCOPE,
            "an uploaded board cover was not recorded; the next reconcile uploads it again"
        );
    }
}

async fn download(files: &OwnerFiles, board_id: &str, attachment_id: &str, file: PathBuf) -> bool {
    // A call that held the claim before this one may have landed it meanwhile.
    if file.exists() {
        return false;
    }
    if let Some(folder) = file.parent()
        && let Err(error) = std::fs::create_dir_all(folder)
    {
        tracing::warn!(scope = SCOPE, board_id, %error, "could not create a board cover folder");
        return false;
    }
    match files
        .transfer
        .download_to_file(attachment_id, DownloadTarget::Path(file))
        .await
    {
        Ok(_) => true,
        Err(error) => {
            tracing::warn!(scope = SCOPE, board_id, %error, "board cover download failed; the next reconcile retries it");
            false
        }
    }
}

/// The cover files whose bytes are moving now, Electron's `inFlight` (`cover-service.ts:172`):
/// a cover set, the list that follows it and a materialize start together, and each would
/// otherwise upload the file again, leaving the earlier attachments on the server for good.
static IN_FLIGHT: Mutex<BTreeSet<PathBuf>> = Mutex::new(BTreeSet::new());

/// One cover file's place in [`IN_FLIGHT`], given back on drop.
struct Claim(PathBuf);

impl Claim {
    fn take(file: PathBuf) -> Option<Self> {
        let claimed = in_flight().insert(file.clone());
        claimed.then(|| Self(file))
    }
}

impl Drop for Claim {
    fn drop(&mut self) {
        in_flight().remove(&self.0);
    }
}

fn in_flight() -> std::sync::MutexGuard<'static, BTreeSet<PathBuf>> {
    IN_FLIGHT.lock().unwrap_or_else(PoisonError::into_inner)
}

impl HomeBoards {
    /// Whether the board's cover at `reference` already names an upload, or the board shows
    /// another cover now: either way nothing is owed.
    fn uploaded(
        &self,
        board_id: &str,
        reference: &str,
    ) -> Result<bool, memry_core::api::errors::StorageError> {
        let cover = self
            .boards
            .get(board_id.to_owned())?
            .and_then(|board| board.cover.as_deref().and_then(parse_cover));
        Ok(match cover {
            Some(cover) => {
                cover.get("ref").and_then(Value::as_str) != Some(reference)
                    || cover.get("attachmentId").is_some()
            }
            None => true,
        })
    }

    /// The covers whose bytes are on one side only.
    fn due(
        &self,
        board_id: Option<&str>,
    ) -> Result<Vec<Due>, memry_core::api::errors::StorageError> {
        let boards = match board_id {
            Some(id) => self.boards.get(id.to_owned())?.into_iter().collect(),
            None => self.boards.list()?,
        };
        let mut due = Vec::new();
        for board in boards {
            let Some(cover) = board.cover.as_deref().and_then(parse_cover) else {
                continue;
            };
            let Some(reference) = cover.get("ref").and_then(Value::as_str) else {
                continue;
            };
            let Some(file) = cover_file_path(&self.vault, &board.id, reference) else {
                continue;
            };
            let attachment_id = cover.get("attachmentId").and_then(Value::as_str);
            match (file.exists(), attachment_id) {
                (true, None) => due.push(Due::Upload {
                    board_id: board.id.clone(),
                    reference: reference.to_owned(),
                    file,
                }),
                (false, Some(id)) => due.push(Due::Download {
                    board_id: board.id.clone(),
                    attachment_id: id.to_owned(),
                    file,
                }),
                _ => {}
            }
        }
        Ok(due)
    }

    /// Saves `attachment_id` on the board's cover, unless another cover was picked meanwhile.
    fn record_attachment(
        &self,
        board_id: &str,
        reference: &str,
        attachment_id: &str,
    ) -> Result<(), memry_core::api::errors::StorageError> {
        let _guard = cover_lock();
        let Some(board) = self.boards.get(board_id.to_owned())? else {
            return Ok(());
        };
        let Some(Value::Object(mut cover)) = board.cover.as_deref().and_then(parse_cover) else {
            return Ok(());
        };
        if cover.get("ref").and_then(Value::as_str) != Some(reference) {
            return Ok(());
        }
        cover.insert(
            "attachmentId".into(),
            Value::String(attachment_id.to_owned()),
        );
        self.save_cover(board_id, Some(Value::Object(cover)))?;
        Ok(())
    }
}

fn parse_cover(text: &str) -> Option<Value> {
    serde_json::from_str(text).ok()
}

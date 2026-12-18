//! `images.ts`: the name a Readwise image is stored under, so it can be found again, and the
//! download that stores it. Downloads land in a temp folder outside the vault and are saved
//! once all of them are in, so a cancel leaves nothing in the vault.

use std::fs;

use sha2::{Digest, Sha256};
use tokio_util::sync::CancellationToken;

use super::client::cancellable;
use super::image_staging::ImageJob;
use super::library::Library;
use super::run_state::cover_copy_failed;
use super::types::SavedImages;
use crate::attachments::{self, relative_ref};
use crate::vault::layout::ATTACHMENTS_DIR;

const SCOPE: &str = "ReadwiseImages";
const STAGING_FAILED: &str = "Could not stage Readwise images. Check temporary storage and retry.";

/// `imageFileStem`: `rw-` and the first 16 hex digits of the SHA-256 of the URL's UTF-8 bytes.
pub fn image_file_stem(url: &str) -> String {
    let digest = hex::encode(Sha256::digest(url.as_bytes()));
    format!("rw-{}", &digest[..16])
}

/// Downloaded images not saved yet: each `(url, rw- file name)` is a file in `dir`, which is
/// removed with the value.
#[derive(Default)]
pub(crate) struct StagedImages {
    dir: Option<ImageJob>,
    entries: Vec<(String, String)>,
    pub(super) storage_failed: bool,
}

/// `resolveImages`: saves each remote image as an attachment of the note named
/// `rw-<hash>.<ext>` (D14), reusing a file already there, so an unchanged book downloads
/// nothing and a takeover finds the files that synced with the notes. A failed download leaves
/// the URL out of the map and the planners leave it out of the note. `None` once `cancel`
/// fires, with nothing saved. Local staging errors must reach the book retry list.
pub(crate) fn resolve_images(
    library: &Library,
    note_id: &str,
    note_path: &str,
    urls: &[String],
    cancel: &CancellationToken,
) -> Result<Option<SavedImages>, String> {
    resolve_with_cover(library, note_id, note_path, urls, cancel, None)
}

pub(super) enum InitialCover<'a> {
    OnPartial(&'a str),
    Retry(&'a str),
}

pub(super) fn resolve_with_cover(
    library: &Library,
    note_id: &str,
    note_path: &str,
    urls: &[String],
    cancel: &CancellationToken,
    cover: Option<InitialCover<'_>>,
) -> Result<Option<SavedImages>, String> {
    let mut resolved = SavedImages::new();
    // An append normally downloads only new highlights, not the book's cover.
    let extra = match cover {
        Some(InitialCover::Retry(url)) if !urls.iter().any(|u| u == url) => Some(url.to_owned()),
        _ => None,
    };
    if urls.is_empty() && extra.is_none() {
        return Ok(Some(resolved));
    }
    let existing = attachments::list(&library.open, note_id).unwrap_or_else(|error| {
        tracing::warn!(
            scope = SCOPE,
            note_id,
            "the note's attachments could not be listed: {error}"
        );
        Vec::new()
    });
    let mut missing = Vec::new();
    for url in urls.iter().chain(&extra) {
        let prefix = format!("{}.", image_file_stem(url));
        match existing
            .iter()
            .find(|file| file.filename.starts_with(&prefix))
        {
            Some(present) => {
                let target = format!("{ATTACHMENTS_DIR}/{note_id}/{}", present.filename);
                resolved.insert(url.clone(), relative_ref(note_path, &target));
            }
            None => missing.push(url.clone()),
        }
    }
    let Some(mut staged) = stage_images(library, &missing, cancel, note_id) else {
        return Ok(None);
    };
    if cancel.is_cancelled() {
        return Ok(None);
    }
    // A partial creation can still keep its cover. On retry, wait for the
    // whole batch so another staging failure leaves the note alone.
    let initial = match cover {
        Some(InitialCover::OnPartial(url)) if staged.storage_failed => Some(url),
        Some(InitialCover::Retry(url)) if !staged.storage_failed => Some(url),
        _ => None,
    };
    if let Some(url) = initial {
        if let Some(index) = staged.entries.iter().position(|(file, _)| file == url) {
            let (url, name) = staged.entries.remove(index);
            let path = staged.save_one(library, note_id, &name).map_err(|reason| {
                tracing::warn!(
                    scope = SCOPE,
                    note_id,
                    "could not copy the staged cover: {reason}"
                );
                cover_copy_failed(note_id)
            })?;
            resolved.insert(url, path);
        }
        if let Some(path) = resolved.get(url) {
            if cancel.is_cancelled() {
                // The attachment exists, but its assignment is still owed on this note.
                return Err(cover_copy_failed(note_id));
            }
            if matches!(cover, Some(InitialCover::Retry(_))) && library.busy(note_id, false) {
                return Err("note-open".to_owned());
            }
            library
                .notes
                .set_initial_cover(&library.open, note_id.to_owned(), path.clone())
                .map_err(|error| error.to_string())?;
        }
    }
    if staged.storage_failed {
        return Err(STAGING_FAILED.to_owned());
    }
    resolved.extend(save_staged(library, note_id, staged));
    Ok(Some(resolved))
}

/// The downloads of `resolveImages`: each `http(s)` URL, at most `MAX_REMOTE_BYTES`, into a
/// temp folder outside the vault. A failed download is logged and left out. Local staging
/// errors also set `storage_failed`, so a one-shot Reader write can reject partial staging.
/// `None` once `cancel` fires: the download in flight is dropped and the folder removed.
/// `about` names the note or Reader document in the logs.
pub(crate) fn stage_images(
    library: &Library,
    urls: &[String],
    cancel: &CancellationToken,
    about: &str,
) -> Option<StagedImages> {
    let mut staged = StagedImages::default();
    if urls.is_empty() {
        return Some(staged);
    }
    let dir = match library.image_staging.start() {
        Ok(dir) => staged.dir.insert(dir),
        Err(error) => {
            tracing::warn!(
                scope = SCOPE,
                about,
                "no temp folder for the Readwise images: {error}"
            );
            staged.storage_failed = true;
            return Some(staged);
        }
    };
    for (done, url) in urls.iter().enumerate() {
        if staged.entries.iter().any(|(seen, _)| seen == url) {
            continue;
        }
        let lower = url.get(..8).unwrap_or(url).to_ascii_lowercase();
        if !lower.starts_with("http://") && !lower.starts_with("https://") {
            tracing::warn!(
                scope = SCOPE,
                about,
                "skipping a Readwise image that is not an http(s) URL"
            );
            continue;
        }
        let download = cancellable(cancel, library.images.fetch(url));
        let Ok(fetched) = library.runtime.block_on(download) else {
            tracing::info!(
                scope = SCOPE,
                about,
                not_fetched = urls.len() - done,
                "the Readwise image downloads stopped: the run or command was cancelled"
            );
            return None;
        };
        let fetched = match fetched {
            Ok(fetched) => fetched,
            Err(failure) => {
                tracing::warn!(
                    scope = SCOPE,
                    about,
                    "a Readwise image could not be downloaded; it stays out of the note: {failure:?}"
                );
                continue;
            }
        };
        let extension = attachments::extension(&fetched.filename);
        let name = format!("{}.{extension}", image_file_stem(url));
        match fs::write(dir.path().join(&name), &fetched.bytes) {
            Ok(()) => staged.entries.push((url.clone(), name)),
            Err(error) => {
                tracing::warn!(
                    scope = SCOPE,
                    about,
                    "a Readwise image could not be staged: {error}"
                );
                staged.storage_failed = true;
            }
        }
    }
    Some(staged)
}

impl StagedImages {
    fn save_one(&self, library: &Library, note_id: &str, name: &str) -> Result<String, String> {
        let dir = self.dir.as_ref().ok_or(STAGING_FAILED)?;
        let bytes = fs::read(dir.path().join(name)).map_err(|error| error.to_string())?;
        let note_path = attachments::writable_note(&library.open, note_id)
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "the note has no file".to_owned())?;
        let saved =
            attachments::save_exact(&library.open.path, note_id, Some(&note_path), name, &bytes)
                .map_err(|error| error.to_string())?;
        Ok(saved.path)
    }
}

/// Saves each staged image as an attachment of `note_id`, read back one at a time. One that
/// cannot be saved is logged and left out of the map.
pub(crate) fn save_staged(library: &Library, note_id: &str, staged: StagedImages) -> SavedImages {
    let mut saved = SavedImages::new();
    for (url, name) in &staged.entries {
        match staged.save_one(library, note_id, name) {
            Ok(path) => {
                saved.insert(url.clone(), path);
            }
            Err(reason) => tracing::warn!(
                scope = SCOPE,
                note_id,
                "a Readwise image could not be saved; it stays out of the note: {reason}"
            ),
        }
    }
    saved
}

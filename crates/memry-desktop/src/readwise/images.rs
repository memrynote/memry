//! `images.ts`: the name a Readwise image is stored under, so it can be found again, and the
//! download that stores it. Downloads land in a temp folder outside the vault and are saved
//! once all of them are in, so a cancel leaves nothing in the vault.

use std::fs;

use sha2::{Digest, Sha256};
use tokio_util::sync::CancellationToken;

use super::client::cancellable;
use super::image_staging::ImageJob;
use super::library::Library;
use super::types::SavedImages;
use crate::attachments::{self, relative_ref};
use crate::vault::layout::ATTACHMENTS_DIR;

const SCOPE: &str = "ReadwiseImages";
pub(super) const STAGING_FAILED: &str =
    "Could not stage Readwise images. Check temporary storage and retry.";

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
    files: Vec<(String, String)>,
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
    resolve_or_partial(library, note_id, note_path, urls, cancel)
        .map_err(|_| STAGING_FAILED.to_owned())
}

/// Only creation can use a partially staged batch: an article cover is written once.
pub(super) fn resolve_or_partial(
    library: &Library,
    note_id: &str,
    note_path: &str,
    urls: &[String],
    cancel: &CancellationToken,
) -> Result<Option<SavedImages>, StagedImages> {
    let mut resolved = SavedImages::new();
    if urls.is_empty() {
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
    for url in urls {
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
    let Some(staged) = stage_images(library, &missing, cancel, note_id) else {
        return Ok(None);
    };
    if staged.storage_failed {
        return Err(staged);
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
        if staged.files.iter().any(|(seen, _)| seen == url) {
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
            Ok(()) => staged.files.push((url.clone(), name)),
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
    pub(super) fn save_cover(
        mut self,
        library: &Library,
        note_id: &str,
        url: &str,
    ) -> Option<String> {
        self.files.retain(|(staged, _)| staged == url);
        save_staged(library, note_id, self).remove(url)
    }
}

/// Saves each staged image as an attachment of `note_id`, read back one at a time. One that
/// cannot be saved is logged and left out of the map.
pub(crate) fn save_staged(library: &Library, note_id: &str, staged: StagedImages) -> SavedImages {
    let mut saved = SavedImages::new();
    let Some(dir) = &staged.dir else {
        return saved;
    };
    for (url, name) in &staged.files {
        let bytes = fs::read(dir.path().join(name)).map_err(|error| error.to_string());
        match bytes.and_then(|bytes| save_image(library, note_id, name, &bytes)) {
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

fn save_image(
    library: &Library,
    note_id: &str,
    name: &str,
    bytes: &[u8],
) -> Result<String, String> {
    let note_path = attachments::writable_note(&library.open, note_id)
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "the note has no file".to_owned())?;
    let saved = attachments::save_exact(&library.open.path, note_id, Some(&note_path), name, bytes)
        .map_err(|error| error.to_string())?;
    Ok(saved.path)
}

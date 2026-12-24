//! The `inbox` captures beyond text and the retry of a capture's job: `capture-link` and
//! `capture-file` (`runInbox`, `apps/cli/src/cli-commands-work.ts:376-397`, over `captureLink` and
//! `captureFile` of `apps/cli/src/app-core/inbox.ts:248-316`), `capture-image|pdf|voice` and
//! `retry` (`runInboxExtras`, `apps/cli/src/commands/inbox.ts:125-161`, over `captureBinary` and
//! `retry` of `inbox-filing.ts:557-616`).
//!
//! A capture is the app's: [`InboxItems::capture_link`] and [`InboxItems::capture_image`], which
//! stores the file under `attachments/inbox/<id>/` before its row. The jobs a capture needs (a
//! link's preview, a memo's transcription) run in the app, as the TypeScript's did: a link is
//! fetched at the app's next open of the vault (`queue_unfetched_links`), and a memo's job is
//! queued here for the app's runner.

use std::io::Write;
use std::path::PathBuf;

use memry_core::api::inbox_records::InboxItemRecord;
use memry_core::domain::inbox::jobs::InboxJobType;
use memry_core::markdown::frontmatter::js_trim;
use memry_desktop::services::image_processing::{ImageService, InboxImage};
use memry_desktop::services::inbox_items::{
    CaptureImageMeta, CaptureLinkInput, InboxUpdateInput, check_capture_image, check_capture_link,
};

use crate::CliError;
use crate::context::{VaultContext, storage_error};
use crate::folders::node_error;
use crate::inbox::{Opened, answered, refused};
use crate::parse::ParsedCli;
use crate::values::{parse_boolean_flag, require_first};

/// The open app's job runner sleeps until it is woken or a job it knows of comes due, so a job
/// queued by another process waits for the app's next open of the vault.
const LINK_NOTICE: &str = "MemryNote fetches this link's preview the next time it opens this vault; if it is open now, restart it.";
const VOICE_NOTICE: &str = "MemryNote transcribes this voice memo the next time it opens this vault with voice transcription set up; if it is open now, restart it.";

/// `captureFile`'s 50 MB limit.
const MAX_BYTES: u64 = 50 * 1024 * 1024;

/// `mimeTypesByExtension` (`app-core/inbox.ts:71-90`).
const FILE_MIME: [(&str, &str); 18] = [
    (".png", "image/png"),
    (".jpg", "image/jpeg"),
    (".jpeg", "image/jpeg"),
    (".gif", "image/gif"),
    (".webp", "image/webp"),
    (".svg", "image/svg+xml"),
    (".mp3", "audio/mpeg"),
    (".wav", "audio/wav"),
    (".ogg", "audio/ogg"),
    (".m4a", "audio/mp4"),
    (".flac", "audio/flac"),
    (".aac", "audio/aac"),
    (".webm", "video/webm"),
    (".mp4", "video/mp4"),
    (".mov", "video/quicktime"),
    (".avi", "video/x-msvideo"),
    (".mkv", "video/x-matroska"),
    (".pdf", "application/pdf"),
];

/// `captureMimeByKind` (`inbox-filing.ts:165-187`).
const IMAGE_MIME: &[(&str, &str)] = &[
    (".png", "image/png"),
    (".jpg", "image/jpeg"),
    (".jpeg", "image/jpeg"),
    (".gif", "image/gif"),
    (".webp", "image/webp"),
    (".svg", "image/svg+xml"),
];
const PDF_MIME: &[(&str, &str)] = &[(".pdf", "application/pdf")];
const VOICE_MIME: &[(&str, &str)] = &[
    (".mp3", "audio/mpeg"),
    (".wav", "audio/wav"),
    (".webm", "audio/webm"),
    (".m4a", "audio/mp4"),
    (".ogg", "audio/ogg"),
    (".flac", "audio/flac"),
    (".aac", "audio/aac"),
];

/// Straight to the process's stderr, as `tasks` says its notice: stdout keeps the TypeScript's.
pub(crate) fn notice(text: &str) {
    let _ = writeln!(std::io::stderr().lock(), "{text}");
}

/// The `--tag` values as `setTags` keeps them: trimmed, a blank one dropped.
pub(crate) fn tags(parsed: &ParsedCli) -> Vec<String> {
    parsed
        .flags
        .list("tag")
        .iter()
        .map(|tag| js_trim(tag).to_owned())
        .filter(|tag| !tag.is_empty())
        .collect()
}

/// `captureLink`: the app's link capture, answered even when the link was captured before.
pub(crate) fn capture_link(
    inbox: &Opened,
    parsed: &ParsedCli,
) -> Result<InboxItemRecord, CliError> {
    let url = js_trim(require_first(&parsed.positionals, "inbox URL")?);
    if url.is_empty() {
        return Err("Inbox link URL is required".into());
    }
    let input = CaptureLinkInput {
        url: url.to_owned(),
        tags: Some(tags(parsed)),
        force: Some(true),
        source: Some("api".to_owned()),
    };
    check_capture_link(&input).map_err(refused)?;
    let response = inbox.items.capture_link(input);
    answered(response.error)?;
    let item = inbox.found(
        &response
            .item
            .ok_or("Inbox item not found after link capture")?
            .id,
    )?;
    if item.processing_status.as_deref() == Some("pending") {
        notice(LINK_NOTICE);
    }
    Ok(item)
}

/// `capture-file <path> [--mime] [--title]`.
pub(crate) fn capture_file(
    inbox: &Opened,
    vault: &VaultContext,
    parsed: &ParsedCli,
) -> Result<InboxItemRecord, CliError> {
    let path = require_first(&parsed.positionals, "inbox file path")?;
    let mime = parsed.flags.get("mime");
    stored(inbox, vault, parsed, path, |extension| {
        mime.map(str::to_owned)
            .or_else(|| lookup(&FILE_MIME, extension))
    })
}

/// `captureBinary`: `capture-image|pdf|voice <path> [--title] [--transcribe false]`, the type
/// named by the file's extension. A memo's transcription is queued unless `--transcribe false`.
pub(crate) fn capture_binary(
    inbox: &Opened,
    vault: &VaultContext,
    parsed: &ParsedCli,
    kind: &str,
) -> Result<InboxItemRecord, CliError> {
    let path = require_first(&parsed.positionals, &format!("inbox {kind} file path"))?;
    let transcribe = parse_boolean_flag(&parsed.flags, "transcribe")?;
    let table = match kind {
        "image" => IMAGE_MIME,
        "pdf" => PDF_MIME,
        _ => VOICE_MIME,
    };
    let extension = extension(path).to_lowercase();
    let Some(mime) = lookup(table, &extension) else {
        let expected: Vec<&str> = table.iter().map(|(extension, _)| *extension).collect();
        return Err(format!(
            "Unsupported {kind} file: {path} (expected {})",
            expected.join(", ")
        )
        .into());
    };
    let item = stored(inbox, vault, parsed, path, |_| Some(mime))?;
    if kind != "voice" || transcribe == Some(false) {
        return Ok(item);
    }
    inbox
        .core
        .start_transcription(item.id.clone(), "pending".to_owned())
        .map_err(storage_error)?;
    inbox
        .core
        .enqueue_job(item.id.clone(), InboxJobType::Transcription)
        .map_err(storage_error)?;
    notice(VOICE_NOTICE);
    inbox.found(&item.id)
}

fn lookup(table: &[(&str, &str)], extension: &str) -> Option<String> {
    table
        .iter()
        .find(|(known, _)| *known == extension)
        .map(|(_, mime)| (*mime).to_owned())
}

/// Node's `path.extname` of the last segment: from its last `.`, unless that starts the name.
fn extension(path: &str) -> &str {
    let name = path.rsplit(['/', '\\']).next().unwrap_or(path);
    match name.rfind('.') {
        Some(at) if at > 0 => &name[at..],
        _ => "",
    }
}

/// `captureFile`: the file at `path` (resolved against the working folder) stored by the app's
/// file capture, titled `--title` when one is given.
fn stored(
    inbox: &Opened,
    vault: &VaultContext,
    parsed: &ParsedCli,
    path: &str,
    mime_of: impl FnOnce(&str) -> Option<String>,
) -> Result<InboxItemRecord, CliError> {
    let source = vault.cwd.join(path);
    let stat = std::fs::metadata(&source).map_err(|error| node_error(&error, "stat", &source))?;
    if !stat.is_file() {
        return Err(format!("Inbox file is not a regular file: {path}").into());
    }
    if stat.len() > MAX_BYTES {
        return Err("Inbox file exceeds 50MB limit".into());
    }
    let filename = source
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let mime = mime_of(&extension(&filename).to_lowercase())
        .ok_or_else(|| format!("Cannot infer MIME type for inbox file: {path}"))?;
    if !["image/", "audio/", "video/"]
        .iter()
        .any(|kind| mime.starts_with(kind))
        && mime != "application/pdf"
    {
        return Err(format!("Unsupported inbox file type: {mime}").into());
    }
    let title = parsed.flags.get("title");
    if title.is_some_and(|title| !(1..=200).contains(&title.encode_utf16().count())) {
        return Err("title must be 1 to 200 characters".into());
    }
    let meta = CaptureImageMeta {
        filename,
        mime_type: mime,
        tags: Some(tags(parsed)),
        source: Some("api".to_owned()),
    };
    check_capture_image(&meta).map_err(refused)?;
    let data = std::fs::read(&source).map_err(|error| node_error(&error, "open", &source))?;
    let response = inbox.items.capture_image(meta, &data, inspect);
    answered(response.error)?;
    let id = response
        .item
        .ok_or("Inbox item not found after file capture")?
        .id;
    if let Some(title) = title {
        let written = inbox.items.update(InboxUpdateInput {
            id: id.clone(),
            title: Some(title.to_owned()),
            content: None,
        });
        answered(written.response.error)?;
    }
    inbox.found(&id)
}

/// `processInboxImageAttachment` as the app runs it; an image it cannot read keeps the plain file
/// metadata and no thumbnail, as the app's capture does.
fn inspect(path: PathBuf) -> Option<InboxImage> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .ok()?;
    runtime.block_on(ImageService::new().inbox_image(path)).ok()
}

/// `retry`: a link's preview fetched again, or a memo transcribed again, by the app's runner.
pub(crate) fn retry(inbox: &Opened, id: &str) -> Result<(), CliError> {
    let item = inbox
        .core
        .get(id.to_owned())
        .map_err(storage_error)?
        .ok_or("Item not found")?;
    match item.item_type.as_str() {
        "link" => {
            if item.source_url.as_deref().is_none_or(str::is_empty) {
                return Err("Item has no source URL".into());
            }
            inbox
                .core
                .requeue_link(id.to_owned())
                .map_err(storage_error)?;
            notice(LINK_NOTICE);
        }
        "voice" => {
            if item.attachment_path.is_none() {
                return Err("No audio file attached to this item".into());
            }
            inbox
                .core
                .start_transcription(id.to_owned(), "pending".to_owned())
                .map_err(storage_error)?;
            inbox
                .core
                .enqueue_job(id.to_owned(), InboxJobType::Transcription)
                .map_err(storage_error)?;
            notice(VOICE_NOTICE);
        }
        _ => return Err("Only link and voice items can be retried".into()),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::extension;

    #[test]
    fn extension_is_nodes_extname() {
        assert_eq!(extension("a/b/photo.PNG"), ".PNG");
        assert_eq!(extension(".bashrc"), "");
        assert_eq!(extension("dir.d/file"), "");
        assert_eq!(extension("memo.tar.wav"), ".wav");
    }
}

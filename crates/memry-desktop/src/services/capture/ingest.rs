//! A `/capture` written into the Inbox: `ingestArticleCapture` (`inbox/ingest.ts:41-163`) with
//! `storeInboxAttachment` (`inbox/attachments.ts:244-299`) and `parseDataUrl`
//! (`inbox/parse-data-url.ts`). The row itself is the inbox owner's: `Inbox::duplicate_by_url`,
//! `Inbox::enrich_article` and `Inbox::capture_article`. This module only stores the files that
//! row points at.

use std::io::{self, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use memry_core::api::errors::StorageError;
use memry_core::crypto::sodium;
use memry_core::domain::inbox::ingest::{
    InboxArticle, InboxArticleFiles, InboxArticlePdf, is_plain_name,
};
use memry_core::domain::inbox::write::check_file;
use memry_core::seams::secure_store::SecureStore;
use tempfile::NamedTempFile;

use super::HeroDownload;
use super::schema::{ArticleCapture, AttachmentBytes, DecodedDataUrl, ParsedCapture};
use crate::session::OpenVault;

const INLINE_DATA_URL_CAP: usize = 64 * 1024;

/// `CaptureSource` of an extension capture.
pub const CAPTURE_SOURCE: &str = "browser-extension";

/// What a capture did to the Inbox, which the shell announces as `ingestArticleCapture` does.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Ingested {
    /// A new capture (`emitCapturedAndSync`, `ingest.ts:160`).
    Created { id: String },
    /// A live capture of the same URL took the article's body (`emitUpdated`, `ingest.ts:72`).
    Enriched { id: String, content: String },
}

impl Ingested {
    pub fn id(&self) -> &str {
        match self {
            Self::Created { id } | Self::Enriched { id, .. } => id,
        }
    }
}

/// Captures `capture` into the open vault's Inbox: an existing live capture of the same URL is
/// enriched unless `force`, else a new one is created.
pub async fn ingest(
    open: OpenVault,
    store: Arc<dyn SecureStore>,
    hero: Option<Arc<dyn HeroDownload>>,
    mut capture: ArticleCapture,
) -> Result<Ingested, String> {
    let parsed = ParsedCapture {
        article: capture.article,
        screenshot: capture
            .screenshot_data_url
            .take()
            .map(|s| decode_data_url_payload(&s, None)),
        pdf: capture
            .pdf_data_url
            .take()
            .map(|s| decode_data_url_payload(&s, Some("application/pdf"))),
        pdf_filename: capture.pdf_filename.take(),
        tags: capture.tags.take(),
        force: capture.force,
        folder: capture.folder.take(),
        vault_id: capture.vault_id.take(),
    };
    ingest_parsed(open, store, hero, parsed).await
}

/// [`ingest`] taking a [`ParsedCapture`] whose large data URLs were already decoded directly
/// from the request buffer without holding a second full-buffer copy in RAM.
pub(super) async fn ingest_parsed(
    open: OpenVault,
    store: Arc<dyn SecureStore>,
    hero: Option<Arc<dyn HeroDownload>>,
    capture: ParsedCapture,
) -> Result<Ingested, String> {
    let ParsedCapture {
        article,
        screenshot,
        pdf,
        pdf_filename,
        tags,
        force,
        ..
    } = capture;
    let (inbox, existing) = blocking({
        let open = open.clone();
        let url = article.url.clone();
        move || {
            let inbox = open.vault.inbox(store).map_err(|e| e.to_string())?;
            let existing = if force {
                None
            } else {
                inbox.duplicate_by_url(url).map_err(|e| e.to_string())?
            };
            Ok((inbox, existing.map(|item| item.id)))
        }
    })
    .await?;

    if let Some(id) = existing {
        drop(screenshot);
        drop(pdf);
        let hero_path = download_hero(hero.as_deref(), &open, &id, &article).await;
        let content = article.content_markdown.clone();
        return blocking(move || {
            inbox
                .enrich_article(id.clone(), article, hero_path)
                .map(|_| Ingested::Enriched { id, content })
                .map_err(|e| e.to_string())
        })
        .await;
    }

    let id = inbox.new_id();
    let mut files = blocking({
        let (open, id) = (open.clone(), id.clone());
        move || Ok(store_files(&open.path, &id, screenshot, pdf, pdf_filename))
    })
    .await?;
    if files.screenshot_path.is_none() {
        files.hero_path = download_hero(hero.as_deref(), &open, &id, &article).await;
    }
    blocking(move || {
        inbox
            .capture_article(id, article, files, tags, CAPTURE_SOURCE.to_owned())
            .map(|outcome| Ingested::Created {
                id: outcome.item.id,
            })
            .map_err(|e| e.to_string())
    })
    .await
}

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| e.to_string())?
}

/// The screenshot and the PDF of a new capture, each stored under its folder. A file that
/// fails to decode or store is logged and left out, so the capture degrades (no screenshot
/// body, a link instead of a pdf) rather than being lost (`ingest.ts:90-131`).
fn store_files(
    vault: &Path,
    id: &str,
    screenshot: Option<DecodedDataUrl>,
    pdf: Option<DecodedDataUrl>,
    pdf_filename: Option<String>,
) -> InboxArticleFiles {
    let mut files = InboxArticleFiles::default();
    if let Some(DecodedDataUrl::Ready { mime, payload }) = screenshot {
        match store_payload(vault, id, payload, "screenshot", &mime) {
            Ok(path) => files.screenshot_path = Some(path),
            Err(error) => {
                tracing::warn!(
                    scope = "Capture",
                    item_id = id,
                    "screenshot attachment failed: {error}"
                )
            }
        }
    }
    if let Some(pdf) = pdf {
        match pdf {
            DecodedDataUrl::Ready { mime, payload } if mime == "application/pdf" => {
                let size = match &payload {
                    AttachmentBytes::Inline(b) => b.len() as u64,
                    AttachmentBytes::TempFile { len, .. } => *len as u64,
                };
                let filename = pdf_filename.as_deref().unwrap_or("document.pdf");
                match store_payload(vault, id, payload, filename, "application/pdf") {
                    Ok(path) => {
                        files.pdf = Some(InboxArticlePdf {
                            path,
                            filename: filename.to_owned(),
                            size,
                        })
                    }
                    Err(error) => {
                        tracing::warn!(
                            scope = "Capture",
                            item_id = id,
                            "pdf attachment failed: {error}"
                        )
                    }
                }
            }
            DecodedDataUrl::Ready { mime, .. } => tracing::warn!(
                scope = "Capture",
                item_id = id,
                mime = Some(mime),
                "pdf capture had a non-pdf data url"
            ),
            DecodedDataUrl::Invalid => tracing::warn!(
                scope = "Capture",
                item_id = id,
                mime = None::<String>,
                "pdf capture had a non-pdf data url"
            ),
        }
    }
    files
}

fn store_payload(
    vault: &Path,
    id: &str,
    payload: AttachmentBytes,
    filename: &str,
    mime: &str,
) -> Result<String, String> {
    match payload {
        AttachmentBytes::Inline(bytes) => store_attachment(vault, id, &bytes, filename, mime),
        AttachmentBytes::TempFile { file, len } => {
            check_attachment(mime, len)?;
            let name = format!(
                "{}-{}.{}",
                prefix(),
                sanitize(stem(filename)),
                extension(mime)
            );
            let dir = item_dir(vault, id);
            std::fs::create_dir_all(&dir).map_err(|e| e.kind().to_string())?;
            let dest = dir.join(&name);
            let mut src = std::fs::File::open(file.path()).map_err(|e| e.kind().to_string())?;
            let mut dst = std::fs::File::create(&dest).map_err(|e| e.kind().to_string())?;
            io::copy(&mut src, &mut dst).map_err(|e| e.kind().to_string())?;
            Ok(format!("attachments/inbox/{id}/{name}"))
        }
    }
}

/// A repeat URL enriches a capture whose id may have synced in from a peer unchecked, so one
/// that is not a plain name gets no hero rather than a write outside its folder, as the
/// metadata job does (Electron downloads it regardless).
async fn download_hero(
    hero: Option<&dyn HeroDownload>,
    open: &OpenVault,
    id: &str,
    article: &InboxArticle,
) -> Option<String> {
    let (hero, url) = (hero?, article.hero_image.as_deref()?);
    if !is_plain_name(id) {
        tracing::warn!(
            scope = "Capture",
            item_id = id,
            "hero_skipped_capture_id_not_plain: repeat-URL enrich of a capture whose id is not \
             a plain name, kept without a thumbnail"
        );
        return None;
    }
    let dir = item_dir(&open.path, id);
    let name = hero.download(url, &dir).await?;
    Some(format!("attachments/inbox/{id}/{name}"))
}

fn item_dir(vault: &Path, id: &str) -> PathBuf {
    vault.join("attachments").join("inbox").join(id)
}

/// `storeInboxAttachment`'s type and size checks, the inbox owner's rules (`check_file`), on a
/// length alone, so a shell refuses a body it has only borrowed before copying it. A refusal
/// is Electron's text (`Unsupported file type: ...`, `File too large: ...`).
pub fn check_attachment(mime: &str, len: usize) -> Result<(), String> {
    check_file(mime, len as u64)
        .map(drop)
        .map_err(|error| match error {
            StorageError::Invalid { what } => what,
            other => other.to_string(),
        })
}

/// `storeInboxAttachment`: [`check_attachment`], then
/// `<6 random [0-9a-z]>-<sanitized name>.<ext of the MIME type>` in the item's folder.
/// Returns the vault-relative path.
pub fn store_attachment(
    vault: &Path,
    id: &str,
    bytes: &[u8],
    filename: &str,
    mime: &str,
) -> Result<String, String> {
    check_attachment(mime, bytes.len())?;
    let name = format!(
        "{}-{}.{}",
        prefix(),
        sanitize(stem(filename)),
        extension(mime)
    );
    let dir = item_dir(vault, id);
    std::fs::create_dir_all(&dir).map_err(|e| e.kind().to_string())?;
    std::fs::write(dir.join(&name), bytes).map_err(|e| e.kind().to_string())?;
    Ok(format!("attachments/inbox/{id}/{name}"))
}

/// `filename.replace(/\.[^.]+$/, '')`.
fn stem(filename: &str) -> &str {
    match filename.rsplit_once('.') {
        Some((stem, ext)) if !ext.is_empty() => stem,
        _ => filename,
    }
}

/// `sanitizeFilename`: anything outside `[a-zA-Z0-9.-]` becomes `_`, runs of `_` collapse, and
/// the result is cut to 100 characters (all ASCII by then).
fn sanitize(name: &str) -> String {
    let mut out = String::with_capacity(name.len().min(100));
    for c in name.chars() {
        let c = if c.is_ascii_alphanumeric() || c == '.' || c == '-' {
            c
        } else {
            '_'
        };
        if !(c == '_' && out.ends_with('_')) {
            out.push(c);
        }
    }
    out.truncate(100);
    out
}

/// `generatePrefix`: 6 characters of `[0-9a-z]`, uniform (bytes past 251 are redrawn).
fn prefix() -> String {
    const ALPHABET: &[u8; 36] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut out = String::with_capacity(6);
    while out.len() < 6 {
        for byte in sodium::random_bytes(8) {
            if byte < 252 && out.len() < 6 {
                out.push(ALPHABET[usize::from(byte % 36)] as char);
            }
        }
    }
    out
}

/// `getExtensionFromMimeType`.
fn extension(mime: &str) -> &'static str {
    match mime {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/svg+xml" => "svg",
        "audio/mpeg" | "audio/mp3" => "mp3",
        "audio/wav" => "wav",
        "audio/ogg" => "ogg",
        "audio/mp4" | "audio/x-m4a" => "m4a",
        "audio/flac" => "flac",
        "audio/aac" => "aac",
        "audio/webm" | "video/webm" => "webm",
        "video/mp4" => "mp4",
        "video/quicktime" => "mov",
        "video/x-msvideo" => "avi",
        "video/x-matroska" => "mkv",
        "application/pdf" => "pdf",
        _ => "bin",
    }
}

fn split_data_url(input: &str) -> Option<(String, &str)> {
    let input = input.trim_matches(super::schema::is_js_whitespace);
    let head = input.get(..5)?;
    if !head.eq_ignore_ascii_case("data:") {
        return None;
    }
    let rest = &input[5..];
    let semi = rest.find(';')?;
    let (mime, tail) = rest.split_at(semi);
    let marker = tail.get(..8)?;
    if !marker.eq_ignore_ascii_case(";base64,") {
        return None;
    }
    let payload = &tail[8..];
    let mime_ok = !mime.is_empty()
        && mime
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".+/-".contains(&b));
    // The regex's `.` stops at a line terminator.
    let line = !payload.is_empty() && !payload.contains(['\n', '\r', '\u{2028}', '\u{2029}']);
    if !mime_ok || !line {
        return None;
    }
    Some((mime.to_ascii_lowercase(), payload))
}

/// `parseDataUrl`: `data:<mime>;base64,<payload>` after a JavaScript `trim`, the MIME type
/// lowercased, the payload one line, decoded as Node's `Buffer.from(_, 'base64')` decodes.
/// `None` for anything else or for an empty decode.
pub fn parse_data_url(input: &str) -> Option<(String, Vec<u8>)> {
    let (mime, payload) = split_data_url(input)?;
    let bytes = node_base64(payload);
    (!bytes.is_empty()).then_some((mime, bytes))
}

/// Streaming variant of [`parse_data_url`]: keeps small payloads (<= 64 KiB) inline and spills
/// large ones directly to a temp file in 4 KiB stack chunks so multi-megabyte PDFs never
/// allocate a second heap buffer while the request body is still live.
pub(super) fn decode_data_url_payload(input: &str, expected_mime: Option<&str>) -> DecodedDataUrl {
    let Some((mime, payload)) = split_data_url(input) else {
        return DecodedDataUrl::Invalid;
    };
    let mut inline: Vec<u8> = Vec::new();
    let mut temp: Option<BufWriter<NamedTempFile>> = None;
    let mut total_len = 0usize;
    let keep_bytes = expected_mime.is_none_or(|want| mime == want);
    let mut failed_io = false;

    let mut write_chunk = |chunk: &[u8]| {
        if failed_io || chunk.is_empty() {
            return;
        }
        total_len += chunk.len();
        if !keep_bytes {
            return;
        }
        if temp.is_none() && inline.len() + chunk.len() <= INLINE_DATA_URL_CAP {
            inline.extend_from_slice(chunk);
            return;
        }
        if temp.is_none() {
            match NamedTempFile::new() {
                Ok(file) => {
                    let mut w = BufWriter::with_capacity(INLINE_DATA_URL_CAP, file);
                    if w.write_all(&inline).is_err() {
                        failed_io = true;
                        return;
                    }
                    inline.clear();
                    inline.shrink_to_fit();
                    temp = Some(w);
                }
                Err(_) => {
                    failed_io = true;
                    return;
                }
            }
        }
        if let Some(w) = temp.as_mut()
            && w.write_all(chunk).is_err()
        {
            failed_io = true;
        }
    };

    let mut buf = [0u8; 4096];
    let mut buf_len = 0usize;
    let (mut acc, mut n) = (0u32, 0u8);
    for byte in payload.bytes() {
        let value = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            b'=' => break,
            _ => continue,
        };
        acc = (acc << 6) | u32::from(value);
        n += 1;
        if n == 4 {
            if buf_len + 3 > buf.len() {
                write_chunk(&buf[..buf_len]);
                buf_len = 0;
            }
            buf[buf_len] = (acc >> 16) as u8;
            buf[buf_len + 1] = (acc >> 8) as u8;
            buf[buf_len + 2] = acc as u8;
            buf_len += 3;
            (acc, n) = (0, 0);
            if !keep_bytes {
                // Only needed to confirm at least 1 byte decodes for the wrong-mime warning.
                break;
            }
        }
    }
    if keep_bytes || buf_len == 0 {
        match n {
            2 => {
                if buf_len + 1 > buf.len() {
                    write_chunk(&buf[..buf_len]);
                    buf_len = 0;
                }
                buf[buf_len] = (acc >> 4) as u8;
                buf_len += 1;
            }
            3 => {
                if buf_len + 2 > buf.len() {
                    write_chunk(&buf[..buf_len]);
                    buf_len = 0;
                }
                buf[buf_len] = (acc >> 10) as u8;
                buf[buf_len + 1] = (acc >> 2) as u8;
                buf_len += 2;
            }
            _ => {}
        }
    }
    if buf_len > 0 {
        write_chunk(&buf[..buf_len]);
    }
    if failed_io || total_len == 0 {
        return DecodedDataUrl::Invalid;
    }
    let payload = match temp {
        Some(mut w) => match w
            .flush()
            .and_then(|()| w.into_inner().map_err(io::IntoInnerError::into_error))
        {
            Ok(file) => AttachmentBytes::TempFile {
                file,
                len: total_len,
            },
            Err(_) => return DecodedDataUrl::Invalid,
        },
        None => AttachmentBytes::Inline(inline),
    };
    DecodedDataUrl::Ready { mime, payload }
}

/// Node's lenient base64: both alphabets, every other character skipped, decoding stops at the
/// first `=`, and a trailing partial group yields what bits it completes.
fn node_base64(payload: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(payload.len() / 4 * 3 + 2);
    let (mut acc, mut n) = (0u32, 0u8);
    for byte in payload.bytes() {
        let value = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            b'=' => break,
            _ => continue,
        };
        acc = (acc << 6) | u32::from(value);
        n += 1;
        if n == 4 {
            out.extend_from_slice(&[(acc >> 16) as u8, (acc >> 8) as u8, acc as u8]);
            (acc, n) = (0, 0);
        }
    }
    match n {
        2 => out.push((acc >> 4) as u8),
        3 => out.extend_from_slice(&[(acc >> 10) as u8, (acc >> 2) as u8]),
        _ => {}
    }
    out
}

#[cfg(test)]
mod tests;

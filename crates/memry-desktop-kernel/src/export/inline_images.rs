//! Port of `export-image-inliner.ts`: every `<img src>` of an exported note
//! that names a readable local image becomes a `data:` URI, so the exported
//! document carries its images wherever it goes.
//!
//! Only the image extensions below are inlined. A note is data, and a synced or
//! imported one can name any path its author liked, so without the allowlist an
//! `<img src="file:///…/id_rsa">` would put those bytes into a document the user
//! then sends on. The extension is the gate, as in Electron, and the extension
//! of the real file, links followed, must name an image too: it gives the type.
//!
//! A file is read only when its real location, links followed, is inside the open vault or the
//! app's data folder, the two roots the `memry-file` scheme serves. Electron's comment on its
//! inliner names that check as the intent, but the inliner read any path it was given. A
//! network path (`\\host\share`, `//host/share`, `file://host/share`) and a device path
//! (`\\?\`, `\??\`) are refused before the file system is asked anything, so an export never
//! opens a connection to a host a note names.

use std::collections::HashMap;
use std::fs::File;
use std::io::{self, Read as _, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::LazyLock;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use base64::write::EncoderWriter;
use regex::{Captures, Regex};

use crate::attachments::resolve_vault_ref;
use crate::shell::file_open::{FileId, LinkPolicy, OpenError, file_identity, open_checked};

/// Where an exported note's image refs resolve, and the roots a file may be read from.
#[derive(Debug, Clone, Copy, Default)]
pub struct ImageSource<'a> {
    /// The note's vault-relative path, e.g. `Folder/Note.md`.
    pub note_path: Option<&'a str>,
    /// The owner's id for root-relative attachment refs.
    pub note_id: Option<&'a str>,
    /// Absolute path of the open vault. An empty path is no vault, as Electron's `!vaultPath`.
    pub vault_path: Option<&'a Path>,
    /// The app's data folder (Electron's `userData`), the other root `memry-file` serves.
    pub app_data: Option<&'a Path>,
}

fn image_mime(ext: &str) -> Option<&'static str> {
    Some(match ext {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        _ => return None,
    })
}

/// JavaScript's `/i` folds ASCII only: `ſrc` is not `src`.
static IMG_TAG: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i-u:<img)(?-u:\b)[^>]*>").expect("valid regex"));
/// `(\ssrc\s*=\s*)(["'])([^"']*)\2` without the back-reference.
static SRC_ATTR: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(\s(?i-u:src)\s*=\s*)(?:"([^"']*)"|'([^"']*)')"#).expect("valid regex")
});
/// Matches `https:`, `data:`, `memry-file:`, and `C:` on Windows.
static HAS_SCHEME: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[a-zA-Z][a-zA-Z\d+\-.]*:").expect("valid regex"));
static WINDOWS_DRIVE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[a-zA-Z]:[/\\]").expect("valid regex"));

fn is_separator(c: char) -> bool {
    c == '/' || c == '\\'
}

/// `getExtension`: the text after the path's last `.`, lowercased.
fn extension(path: &str) -> String {
    match path.rfind('.') {
        Some(dot) if dot + 1 < path.len() => path[dot + 1..].to_lowercase(),
        _ => String::new(),
    }
}

/// `decodeURIComponent`, `None` where it throws.
fn decode_uri_component(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = bytes.get(i + 1..i + 3)?;
            if !hex.iter().all(u8::is_ascii_hexdigit) {
                return None;
            }
            out.push(u8::from_str_radix(std::str::from_utf8(hex).ok()?, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// Node's `fileURLToPath`, which refuses an encoded separator.
fn file_url_to_path(url: &str) -> Option<PathBuf> {
    let parsed = url::Url::parse(url).ok()?;
    let path = parsed.path().to_ascii_lowercase();
    if path.contains("%2f") || (cfg!(windows) && path.contains("%5c")) {
        return None;
    }
    parsed.to_file_path().ok()
}

fn memry_file_url_to_path(url: &str) -> Option<String> {
    let parsed = url::Url::parse(url).ok()?;
    let decoded = decode_uri_component(parsed.path())?;
    if cfg!(windows) {
        Some(decoded.strip_prefix('/').unwrap_or(&decoded).to_owned())
    } else if decoded.starts_with('/') {
        Some(decoded)
    } else {
        Some(format!("/{decoded}"))
    }
}

/// The file an `<img src>` names, before the roots are checked.
enum Target {
    /// A relative ref: a plain path under the vault, with `/` separators.
    InVault { vault: PathBuf, rel: String },
    /// An absolute path, a `file:` or a `memry-file:` URL.
    Absolute(PathBuf),
}

impl Target {
    fn path(&self) -> PathBuf {
        match self {
            Self::InVault { vault, rel } => vault.join(rel),
            Self::Absolute(path) => path.clone(),
        }
    }
}

fn non_empty(path: Option<&Path>) -> Option<&Path> {
    path.filter(|path| !path.as_os_str().is_empty())
}

/// What an `<img src>` names, or `None` when the src is not a local file to
/// read: a remote or already-inlined URL, an unknown scheme, a relative ref
/// that escapes the vault, or a network or device path.
fn resolve_local_path(src: &str, source: ImageSource<'_>) -> Option<Target> {
    let reference = super::js_trim(src);
    if reference.is_empty() {
        return None;
    }
    let absolute = if WINDOWS_DRIVE.is_match(reference) {
        Some(PathBuf::from(reference))
    } else if HAS_SCHEME.is_match(reference) {
        let scheme = reference[..reference.find(':')?].to_lowercase();
        Some(match scheme.as_str() {
            "file" => file_url_to_path(reference)?,
            "memry-file" => PathBuf::from(memry_file_url_to_path(reference)?),
            _ => return None,
        })
    } else if reference.starts_with('/') || reference.starts_with('\\') {
        Some(PathBuf::from(reference))
    } else {
        None
    };
    if let Some(path) = absolute {
        return (!is_network_or_device(&path.to_string_lossy())).then_some(Target::Absolute(path));
    }

    let (note_path, vault) = (source.note_path?, non_empty(source.vault_path)?);
    if note_path.is_empty() {
        return None;
    }
    let rel = resolve_vault_ref(vault, note_path, source.note_id, reference)?;
    Some(Target::InVault {
        vault: vault.to_path_buf(),
        rel,
    })
}

/// `\\host\share`, `//host/share` and Windows' device paths `\\?\`, `\\.\` and
/// `\??\`, in either separator: a path that starts with a separator and then a
/// second separator or `?`. On Windows, asking about a network path opens an
/// SMB connection, which hands the host the user's NTLM hash.
fn is_network_or_device(path: &str) -> bool {
    let mut chars = path.chars();
    matches!(
        (chars.next(), chars.next()),
        (Some(first), Some(second)) if is_separator(first) && (is_separator(second) || second == '?')
    )
}

/// The target opened through [`open_checked`], which follows links and
/// refuses a real location outside the vault or the app data folder, with the
/// MIME type of the extension of the file it opened and checked, so a link
/// swapped while it is opened gives the type of the file read. A link named like
/// an image to a file that is not one (`db.png` to the vault's database) is
/// refused. `None` when the file does not exist.
fn open_target(
    target: &Target,
    source: ImageSource<'_>,
    between: &mut dyn FnMut(),
) -> std::io::Result<Option<(File, &'static str)>> {
    let outside = || std::io::Error::other("outside the vault and the app data folder");
    let real = match std::fs::canonicalize(target.path()) {
        Ok(real) => real,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let (root, rel) = match target {
        Target::InVault { vault, rel } => (vault.clone(), rel.clone()),
        Target::Absolute(_) => [source.vault_path, source.app_data]
            .into_iter()
            .filter_map(non_empty)
            .filter_map(|root| std::fs::canonicalize(root).ok())
            .find_map(|root| {
                let rel = real.strip_prefix(&root).ok()?;
                let parts: Option<Vec<&str>> = rel
                    .components()
                    .map(|part| match part {
                        Component::Normal(name) => name.to_str(),
                        _ => None,
                    })
                    .collect();
                let rel = parts?.join("/");
                (!rel.is_empty()).then_some((root, rel))
            })
            .ok_or_else(outside)?,
    };
    let opened = open_checked(&root, &rel, LinkPolicy::RejectHardLinks, between).map_err(
        |error| match error {
            OpenError::Io(error) => error,
            other => std::io::Error::other(other.to_string()),
        },
    )?;
    let Some((file, opened_path)) = opened else {
        return Ok(None);
    };
    let mime = image_mime(&extension(&opened_path.to_string_lossy()))
        .ok_or_else(|| std::io::Error::other("the linked file is not a known image type"))?;
    Ok(Some((file, mime)))
}

fn src_of<'h>(found: &Captures<'h>) -> &'h str {
    found
        .get(2)
        .or_else(|| found.get(3))
        .map_or("", |m| m.as_str())
}

/// V8's longest string (`buffer.constants.MAX_STRING_LENGTH` in Electron 43):
/// Electron could not build a longer `data:` URI and left the reference as
/// written.
pub const MAX_DATA_URI_LEN: u64 = 536_870_888;

thread_local! {
    static READS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// Image files the inliner has read on this thread, for the test that one file
/// named several ways is read once.
#[cfg(feature = "test-hooks")]
pub fn image_reads() -> usize {
    READS.with(std::cell::Cell::get)
}

/// Small data URIs (<= 64 KiB, capped at 256 KiB per document) are cached so a
/// small image named several ways is read once; larger images stream directly
/// through base64 in [`STREAM_CHUNK_BYTES`] chunks without buffering in RAM.
const SMALL_URI_CACHE_LIMIT: u64 = 64 * 1024;
const MAX_URI_CACHE_BYTES: u64 = 256 * 1024;
/// Exact multiple of 3 so base64 chunk boundaries emit cleanly with no extra
/// buffering.
const STREAM_CHUNK_BYTES: usize = 48 * 1024;

enum ApprovedFile {
    Cached(String),
    Streamed(u64),
}

enum SrcOutcome {
    Skipped,
    Inlined(FileId),
}

enum ResolvedImage {
    Cached(FileId),
    Stream {
        file: File,
        mime: &'static str,
        len: u64,
    },
}

/// Streaming state for one exported document. Every distinct file is charged
/// once against [`MAX_DATA_URI_LEN`]; small images cache their URI so repeated
/// spellings read once, while large images stream directly into the output
/// writer in fixed [`STREAM_CHUNK_BYTES`] chunks.
#[derive(Default)]
struct Inliner<'h> {
    by_file: HashMap<FileId, ApprovedFile>,
    by_src: HashMap<&'h str, SrcOutcome>,
    total: u64,
    cached_bytes: u64,
    stream_buf: Vec<u8>,
}

impl<'h> Inliner<'h> {
    /// Resolves, validates, and budgets `src` before any bytes of its `<img>`
    /// tag are rewritten. Returns `None` when the reference should stay as
    /// written (non-local, unknown extension, outside roots, over cap, or
    /// unreadable metadata).
    fn prepare(
        &mut self,
        src: &'h str,
        source: ImageSource<'_>,
        between: &mut dyn FnMut(),
    ) -> Option<ResolvedImage> {
        if let Some(outcome) = self.by_src.get(src) {
            return match outcome {
                SrcOutcome::Skipped => None,
                SrcOutcome::Inlined(id) => match self.by_file.get(id) {
                    Some(ApprovedFile::Cached(_)) => Some(ResolvedImage::Cached(*id)),
                    Some(ApprovedFile::Streamed(approved_len)) => {
                        self.reopen_streamed(src, source, *approved_len, between)
                    }
                    None => None,
                },
            };
        }
        let Some(target) = resolve_local_path(src, source) else {
            self.by_src.insert(src, SrcOutcome::Skipped);
            return None;
        };
        let file_path = target.path();
        if image_mime(&extension(&file_path.to_string_lossy())).is_none() {
            tracing::warn!(
                src,
                file_path = %file_path.display(),
                "Export skipped a reference that is not a known image type"
            );
            self.by_src.insert(src, SrcOutcome::Skipped);
            return None;
        }
        match self.open_and_budget(&target, source, between) {
            Ok((id, resolved)) => {
                self.by_src.insert(src, SrcOutcome::Inlined(id));
                Some(resolved)
            }
            Err(error) => {
                tracing::warn!(
                    src,
                    file_path = %file_path.display(),
                    %error,
                    "Export could not inline an image, leaving the reference as written"
                );
                self.by_src.insert(src, SrcOutcome::Skipped);
                None
            }
        }
    }

    fn reopen_streamed(
        &self,
        src: &str,
        source: ImageSource<'_>,
        approved_len: u64,
        between: &mut dyn FnMut(),
    ) -> Option<ResolvedImage> {
        let target = resolve_local_path(src, source)?;
        let (file, mime) = open_target(&target, source, between).ok()??;
        let len = file.metadata().ok()?.len().min(approved_len);
        Some(ResolvedImage::Stream { file, mime, len })
    }

    /// Opens the target through [`open_target`] (which refuses FIFOs, hard
    /// links, and paths outside the roots), checks the per-document byte cap
    /// before reading, and either caches a small URI or returns the verified
    /// open [`File`] for direct base64 streaming.
    fn open_and_budget(
        &mut self,
        target: &Target,
        source: ImageSource<'_>,
        between: &mut dyn FnMut(),
    ) -> io::Result<(FileId, ResolvedImage)> {
        let Some((file, mime)) = open_target(target, source, between)? else {
            return Err(io::ErrorKind::NotFound.into());
        };
        let (id, _) = file_identity(&file)?;
        if let Some(approved) = self.by_file.get(&id) {
            return match approved {
                ApprovedFile::Cached(_) => Ok((id, ResolvedImage::Cached(id))),
                ApprovedFile::Streamed(approved_len) => {
                    let len = file.metadata()?.len().min(*approved_len);
                    Ok((id, ResolvedImage::Stream { file, mime, len }))
                }
            };
        }
        let len = file.metadata()?.len();
        let prefix_len = "data:".len() + mime.len() + ";base64,".len();
        let uri_len = prefix_len as u64 + 4 * len.div_ceil(3);
        if self.total + uri_len > MAX_DATA_URI_LEN {
            return Err(io::Error::other("too large to inline"));
        }
        if uri_len <= SMALL_URI_CACHE_LIMIT && self.cached_bytes + uri_len <= MAX_URI_CACHE_BYTES {
            let mut bytes = Vec::with_capacity(usize::try_from(len).unwrap_or(0));
            file.take(len).read_to_end(&mut bytes)?;
            READS.with(|reads| reads.set(reads.get() + 1));
            let uri = format!("data:{mime};base64,{}", STANDARD.encode(&bytes));
            self.total += uri.len() as u64;
            self.cached_bytes += uri.len() as u64;
            self.by_file.insert(id, ApprovedFile::Cached(uri));
            return Ok((id, ResolvedImage::Cached(id)));
        }
        self.total += uri_len;
        READS.with(|reads| reads.set(reads.get() + 1));
        self.by_file.insert(id, ApprovedFile::Streamed(len));
        Ok((id, ResolvedImage::Stream { file, mime, len }))
    }

    fn write_streamed(
        &mut self,
        file: File,
        mime: &'static str,
        len: u64,
        out: &mut impl Write,
    ) -> io::Result<()> {
        out.write_all(b"data:")?;
        out.write_all(mime.as_bytes())?;
        out.write_all(b";base64,")?;
        if self.stream_buf.is_empty() {
            self.stream_buf.resize(STREAM_CHUNK_BYTES, 0);
        }
        let mut reader = file.take(len);
        let mut encoder = EncoderWriter::new(&mut *out, &STANDARD);
        loop {
            let n = match reader.read(&mut self.stream_buf) {
                Ok(0) => break,
                Ok(n) => n,
                Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
                Err(err) => return Err(err),
            };
            encoder.write_all(&self.stream_buf[..n])?;
        }
        encoder.finish()?;
        Ok(())
    }
}

/// Streams `html` to `out`, rewriting every `<img src>` that names a readable
/// local image into a `data:` URI in fixed-size base64 chunks so peak memory
/// stays independent of image sizes. A src that names no readable local file is
/// written unchanged.
pub fn inline_export_images_to_writer(
    html: &str,
    source: ImageSource<'_>,
    out: &mut impl Write,
) -> io::Result<()> {
    inline_images_to_writer(html, source, out, &mut || {})
}

/// [`inline_export_images_to_writer`] with a hook that runs between each file's
/// open and its re-check, so a test can swap the file in that window.
#[cfg(feature = "test-hooks")]
pub fn inline_export_images_to_writer_between(
    html: &str,
    source: ImageSource<'_>,
    out: &mut impl Write,
    between: &mut dyn FnMut(),
) -> io::Result<()> {
    inline_images_to_writer(html, source, out, between)
}

/// Rewrites every `<img src>` in a rendered note to a `data:` URI holding the
/// file's bytes. A src that names no readable local file is left as written.
pub fn inline_export_images(html: &str, source: ImageSource<'_>) -> String {
    inline_images(html, source, &mut || {})
}

/// [`inline_export_images`] with a hook that runs between each file's open and
/// its re-check, so a test can swap the file in that window.
#[cfg(feature = "test-hooks")]
pub fn inline_export_images_between(
    html: &str,
    source: ImageSource<'_>,
    between: &mut dyn FnMut(),
) -> String {
    inline_images(html, source, between)
}

fn inline_images(html: &str, source: ImageSource<'_>, between: &mut dyn FnMut()) -> String {
    let mut out = Vec::with_capacity(html.len());
    if let Err(error) = inline_images_to_writer(html, source, &mut out, between) {
        tracing::warn!(%error, "Export failed while streaming images into memory");
        return html.to_owned();
    }
    String::from_utf8(out).expect("html and base64 output is valid utf-8")
}

fn inline_images_to_writer(
    html: &str,
    source: ImageSource<'_>,
    out: &mut impl Write,
    between: &mut dyn FnMut(),
) -> io::Result<()> {
    let mut inliner = Inliner::default();
    let mut cursor = 0usize;
    for found_tag in IMG_TAG.find_iter(html) {
        out.write_all(&html.as_bytes()[cursor..found_tag.start()])?;
        cursor = found_tag.end();
        let tag = found_tag.as_str();
        let Some(found) = SRC_ATTR.captures(tag) else {
            out.write_all(tag.as_bytes())?;
            continue;
        };
        let src = src_of(&found);
        if src.is_empty() {
            out.write_all(tag.as_bytes())?;
            continue;
        }
        let Some(resolved) = inliner.prepare(src, source, between) else {
            out.write_all(tag.as_bytes())?;
            continue;
        };
        let whole = found.get(0).expect("group 0");
        let quote = if found.get(2).is_some() { b'"' } else { b'\'' };
        out.write_all(&tag.as_bytes()[..whole.start()])?;
        out.write_all(found[1].as_bytes())?;
        out.write_all(&[quote])?;
        match resolved {
            ResolvedImage::Cached(id) => {
                if let Some(ApprovedFile::Cached(uri)) = inliner.by_file.get(&id) {
                    out.write_all(uri.as_bytes())?;
                }
            }
            ResolvedImage::Stream { file, mime, len } => {
                inliner.write_streamed(file, mime, len, out)?;
            }
        }
        out.write_all(&[quote])?;
        out.write_all(&tag.as_bytes()[whole.end()..])?;
    }
    out.write_all(&html.as_bytes()[cursor..])
}

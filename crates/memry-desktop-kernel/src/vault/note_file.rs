//! Reading and writing note files without changing a byte nobody edited.
//!
//! A read refuses a file that is not valid UTF-8, because turning bad bytes into U+FFFD and
//! writing the text back would destroy them. Callers that only need a hash (rename pairing)
//! use [`hash_file`], which decodes the way Electron did.
//!
//! A write goes through the Step 05 serializer, which re-emits an unchanged frontmatter
//! block verbatim (protocol 12.4), and writes nothing when the bytes are already on disk:
//! no mtime change, no watcher event, no sync item for a no-op save.

use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Duration;

use memry_core::api::note_files::NoteFiles;
use memry_core::markdown::frontmatter::{
    FrontmatterSplit, ParsedMarkdownNote, YamlError, YamlMap, parse_markdown_note,
    serialize_parsed_markdown_note, split_frontmatter_block, write_markdown_note,
};
use memry_core::markdown::shared::markdown_class::{
    MarkdownClassThresholds, MarkdownClassification, classify_markdown_content,
    classify_markdown_stat,
};

use super::fs_atomic::{self, WriteError};
use super::hash::{content_hash, hash_reader};
use super::late_writes::{Replaced, holds_across_rename};
use super::paths::{open_vault_file, resolve_vault_file};
use crate::shell::file_open::{OpenError, Resolution};

pub use memry_core::domain::note_files::MAX_NOTE_BYTES;

#[derive(Debug, thiserror::Error)]
pub enum NoteFileError {
    #[error(transparent)]
    Open(#[from] OpenError),
    /// The file has a second hard link. A save replaces the file with a new one and so would
    /// cut the link, leaving the other name on the old text; the app refuses instead. The user
    /// can copy the note to a new file.
    #[error("this note is a hard link to another file, so it cannot be saved safely")]
    HardLinked,
    #[error("note file is not valid UTF-8")]
    NotUtf8,
    #[error("note file is larger than {MAX_NOTE_BYTES} bytes")]
    TooLarge,
    #[error("frontmatter could not be serialized: {0}")]
    Yaml(#[from] YamlError),
    #[error("a file already exists at that path")]
    AlreadyExists,
    /// The file changed, moved or went between the read the write was decided on and the
    /// write; nothing was written.
    #[error("the file changed while it was being written")]
    ChangedUnderWrite,
    #[error(transparent)]
    Write(#[from] WriteError),
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

/// A note file as it is on disk.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NoteFile {
    pub raw: String,
    /// `generateContentHash(raw)`.
    pub hash: String,
}

impl NoteFile {
    /// Where the body starts; `block + body == raw`.
    pub fn split(&self) -> FrontmatterSplit<'_> {
        split_frontmatter_block(&self.raw)
    }

    pub fn parse(&self) -> Result<ParsedMarkdownNote, YamlError> {
        parse_markdown_note(&self.raw)
    }
}

/// The class of a note file of `bytes` when its size alone makes it large-file class: the app
/// shows it in the large-file viewer, and the editor opens its document read-only. The one
/// predicate every reader and writer of a note file classifies with; the thresholds are
/// `markdown_class`'s.
pub fn large_by_size(bytes: u64) -> Option<MarkdownClassification> {
    let bytes = usize::try_from(bytes).unwrap_or(usize::MAX);
    classify_markdown_stat(bytes, MarkdownClassThresholds::default())
}

/// The class of `raw`, a note file's whole text, when it is large-file class: by its size,
/// which settles it before a block is measured, else by its largest block.
pub fn large_file_class(raw: &str) -> Option<MarkdownClassification> {
    large_by_size(raw.len() as u64).or_else(|| {
        let class = classify_markdown_content(raw, MarkdownClassThresholds::default());
        class.large_file.is_some().then_some(class)
    })
}

/// Records the class a read or write of `note_id`'s file just measured, which the editor opens
/// the note by ([`NoteFiles::record_large_file`]). Every code that reads or writes a note file
/// records it. A failure is logged, and the file's next read records the class again.
pub fn record_large_file(files: &NoteFiles, note_id: &str, large: bool) {
    if let Err(error) = files.record_large_file(note_id, large) {
        tracing::error!(
            scope = "note_file",
            note_id,
            large,
            "the size class of a note's file was not recorded: {error}"
        );
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WriteOutcome {
    Written,
    /// The bytes on disk already equal the output; nothing was touched.
    Unchanged,
}

pub(super) fn open_note_file(vault: &Path, rel: &str) -> Result<Option<File>, NoteFileError> {
    open_vault_file(vault, rel).map_err(|error| match error {
        OpenError::HardLinked => NoteFileError::HardLinked,
        other => other.into(),
    })
}

fn read_bytes(vault: &Path, rel: &str) -> Result<Option<Vec<u8>>, NoteFileError> {
    let Some(file) = open_note_file(vault, rel)? else {
        return Ok(None);
    };
    // A file already past the cap is refused before a byte is read: finding out by reading held
    // the cap's 256 MiB at every read of a large file's note (its properties at each open).
    if file.metadata()?.len() > MAX_NOTE_BYTES {
        return Err(NoteFileError::TooLarge);
    }
    // One byte past the cap tells a file that grew after the open from one at the cap.
    let mut bytes = Vec::new();
    file.take(MAX_NOTE_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_NOTE_BYTES {
        return Err(NoteFileError::TooLarge);
    }
    Ok(Some(bytes))
}

/// The UTF-8 text of the note at `rel`, or `None` when the file does not exist.
/// Skips computing [`content_hash`] for read-only callers that only scan the text.
pub fn read_note_text(vault: &Path, rel: &str) -> Result<Option<String>, NoteFileError> {
    let Some(bytes) = read_bytes(vault, rel)? else {
        return Ok(None);
    };
    String::from_utf8(bytes)
        .map(Some)
        .map_err(|_| NoteFileError::NotUtf8)
}

/// The note at `rel`, or `None` when the file does not exist.
pub fn read_note(vault: &Path, rel: &str) -> Result<Option<NoteFile>, NoteFileError> {
    let Some(raw) = read_note_text(vault, rel)? else {
        return Ok(None);
    };
    let hash = content_hash(&raw);
    Ok(Some(NoteFile { raw, hash }))
}

/// [`read_note`] for a file that is not UTF-8: the text Node's UTF-8 decoder gives (each
/// invalid sequence one U+FFFD), which Electron reads every note file as, and its hash, which is
/// [`hash_file`]'s. Past the cap it fails as [`read_note`] does.
pub fn read_note_lossy(vault: &Path, rel: &str) -> Result<Option<NoteFile>, NoteFileError> {
    let Some(bytes) = read_bytes(vault, rel)? else {
        return Ok(None);
    };
    let raw = String::from_utf8_lossy(&bytes).into_owned();
    let hash = content_hash(&raw);
    Ok(Some(NoteFile { raw, hash }))
}

/// The hash of the file at `rel` as Electron computes it, streamed; `None` when missing.
pub fn hash_file(vault: &Path, rel: &str) -> Result<Option<String>, NoteFileError> {
    let Some(file) = open_note_file(vault, rel)? else {
        return Ok(None);
    };
    Ok(Some(hash_reader(file)?.0))
}

pub(super) fn target(vault: &Path, rel: &str) -> Result<(PathBuf, Resolution), NoteFileError> {
    match resolve_vault_file(vault, rel)? {
        Resolution::Inside(path) => Ok((path.clone(), Resolution::Inside(path))),
        // A path linked outside the vault is never written over.
        Resolution::Outside => Err(OpenError::Outside.into()),
        Resolution::Missing => Ok((vault.join(rel), Resolution::Missing)),
    }
}

/// The check that runs once more right before the rename: the path must still resolve inside
/// the vault, and to the file the write was aimed at. A folder or file swapped for a link in
/// the meantime stops the write instead of landing outside.
pub(super) fn still_contained<'a>(
    vault: &'a Path,
    rel: &'a str,
    path: &'a Path,
    aimed_at: Resolution,
    between: &'a mut dyn FnMut(),
) -> impl FnMut() -> std::io::Result<()> + 'a {
    move || {
        between();
        let outside = || std::io::Error::other("the target resolves outside the vault");
        match (resolve_vault_file(vault, rel)?, &aimed_at) {
            (Resolution::Outside, _) => Err(outside()),
            (Resolution::Inside(now), Resolution::Inside(_)) if now != path => Err(outside()),
            _ => Ok(()),
        }
    }
}

fn write_if_changed(
    vault: &Path,
    rel: &str,
    output: String,
    between: &mut dyn FnMut(),
) -> Result<WriteOutcome, NoteFileError> {
    let (path, aimed_at) = target(vault, rel)?;
    if read_bytes(vault, rel)?.is_some_and(|existing| existing == output.as_bytes()) {
        return Ok(WriteOutcome::Unchanged);
    }
    let mut check = still_contained(vault, rel, &path, aimed_at, between);
    fs_atomic::atomic_write_checked(&path, output.as_bytes(), &default_delays(), &mut check)?;
    Ok(WriteOutcome::Written)
}

/// Writes an existing note back: `parsed` is what [`NoteFile::parse`] returned, `content`
/// the new body. The frontmatter block is kept byte for byte unless `frontmatter_edited`.
pub fn write_note(
    vault: &Path,
    rel: &str,
    parsed: &ParsedMarkdownNote,
    content: &str,
    frontmatter_edited: bool,
) -> Result<WriteOutcome, NoteFileError> {
    write_note_checked(vault, rel, parsed, content, frontmatter_edited, &mut || {})
}

/// [`write_note`] with a hook that runs after the temp file is written and before the
/// containment re-check, so a test can swap a folder for a link in that window.
#[doc(hidden)]
pub fn write_note_checked(
    vault: &Path,
    rel: &str,
    parsed: &ParsedMarkdownNote,
    content: &str,
    frontmatter_edited: bool,
    between: &mut dyn FnMut(),
) -> Result<WriteOutcome, NoteFileError> {
    let output = serialize_parsed_markdown_note(parsed, content, frontmatter_edited)?;
    write_if_changed(vault, rel, output, between)
}

/// Replaces the note at `rel`, read with hash `read_hash`, with `output`. Right before the
/// rename the file is hashed again: a file that changed, moved or went since that read is not
/// written over ([`NoteFileError::ChangedUnderWrite`]), so an edit that lands while the write
/// runs is kept. Its folder is never created, so a folder moved away meanwhile does not come
/// back. The window left is the rename itself. Answers the file it replaced, held open from the
/// last check on where that cannot fail the rename ([`Replaced`]).
pub fn write_note_over(
    vault: &Path,
    rel: &str,
    output: &str,
    read_hash: &str,
) -> Result<Replaced, NoteFileError> {
    write_note_over_checked(vault, rel, output, read_hash, &mut || {})
}

/// [`write_note_over`] with a hook that runs after the temp file is written and before the
/// re-checks, so a test can edit the file in that window.
#[doc(hidden)]
pub fn write_note_over_checked(
    vault: &Path,
    rel: &str,
    output: &str,
    read_hash: &str,
    between: &mut dyn FnMut(),
) -> Result<Replaced, NoteFileError> {
    write_note_over_guarded(vault, rel, output, read_hash, between, || Ok(()))
}

/// Hold the policy permit across the final containment and hash checks and the rename.
pub(crate) fn write_note_over_guarded<P>(
    vault: &Path,
    rel: &str,
    output: &str,
    read_hash: &str,
    between: &mut dyn FnMut(),
    mut permit: impl FnMut() -> Result<P, NoteFileError>,
) -> Result<Replaced, NoteFileError> {
    let (path, aimed_at) = target(vault, rel)?;
    // `Ok(None)` only for a file that is not the one read (other bytes, or gone); a file that
    // cannot be read is an error, not a change: the pass fails and the next schedule retries.
    let unchanged = || -> Result<Option<File>, NoteFileError> {
        let Some(file) = open_note_file(vault, rel)? else {
            return Ok(None);
        };
        Ok((hash_reader(&file)?.0 == read_hash).then_some(file))
    };
    let mut replaced: Option<File> = None;
    let mut unreadable: Option<NoteFileError> = None;
    let mut nothing = || {};
    let mut contained = still_contained(vault, rel, &path, aimed_at, &mut nothing);
    let mut check = || {
        between();
        let guard = permit().map_err(|error| {
            let reason = std::io::Error::other(error.to_string());
            unreadable = Some(error);
            reason
        })?;
        contained()?;
        match unchanged() {
            Ok(Some(file)) => {
                replaced = holds_across_rename(&file).then_some(file);
                Ok(guard)
            }
            Ok(None) => Err(std::io::Error::other("the file changed under the write")),
            Err(error) => {
                let stop = std::io::Error::other(error.to_string());
                unreadable = Some(error);
                Err(stop)
            }
        }
    };
    let written =
        fs_atomic::atomic_replace_guarded(&path, output.as_bytes(), &default_delays(), &mut check);
    let Err(error) = written else {
        return Ok(Replaced::new(replaced, read_hash));
    };
    if let Some(error) = unreadable {
        return Err(error);
    }
    // Whatever stopped it (the check, a folder that went), a file that is not the one read is
    // the reason.
    match unchanged()? {
        None => Err(NoteFileError::ChangedUnderWrite),
        Some(_) => Err(error.into()),
    }
}

/// Creates a new note file; a file at the path, even one that appears while this runs, is
/// never replaced.
pub fn write_new_note(
    vault: &Path,
    rel: &str,
    frontmatter: &YamlMap,
    content: &str,
) -> Result<(), NoteFileError> {
    write_new_note_checked(vault, rel, frontmatter, content, &mut || {})
}

/// [`write_new_note`] with a hook that runs after the temp file is written, so a test can
/// create the target in the window a check-then-write would lose.
#[doc(hidden)]
pub fn write_new_note_checked(
    vault: &Path,
    rel: &str,
    frontmatter: &YamlMap,
    content: &str,
    between: &mut dyn FnMut(),
) -> Result<(), NoteFileError> {
    let output = write_markdown_note(frontmatter, content)?;
    write_new_text_checked(vault, rel, &output, between)
}

/// Creates a new vault file holding `output` as given, under [`write_new_note`]'s rules.
pub fn write_new_text(vault: &Path, rel: &str, output: &str) -> Result<(), NoteFileError> {
    write_new_text_checked(vault, rel, output, &mut || {})
}

/// [`write_new_text`] with [`write_new_note_checked`]'s hook.
pub(crate) fn write_new_text_checked(
    vault: &Path,
    rel: &str,
    output: &str,
    between: &mut dyn FnMut(),
) -> Result<(), NoteFileError> {
    let (path, aimed_at) = target(vault, rel)?;
    let mut check = still_contained(vault, rel, &path, aimed_at, between);
    fs_atomic::atomic_create_checked(&path, output.as_bytes(), &default_delays(), &mut check)
        .map_err(|err| {
            if err.already_exists() {
                NoteFileError::AlreadyExists
            } else {
                err.into()
            }
        })
}

fn default_delays() -> [Duration; 3] {
    fs_atomic::RETRY_DELAYS_MS.map(Duration::from_millis)
}

//! The attachment backfill (#3535 S5): queues the vault files a note owns or
//! embeds that the server never got (`attachment-backfill.ts`,
//! `attachment-files.ts` `referencedVaultFiles`). Every upload re-drive runs it
//! before the drain, and a write of a note runs it for that note alone
//! ([`queue_note_files`]).
//!
//! It only adds: a queue row, a record that follows a renamed file, or a
//! record that counts a pre-record note's files as known. Each note's writes
//! are one transaction, and a file with a queue row keeps its attempts and its
//! retry window, so a pass cut off anywhere converges on the next.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::io::{self, Read};
use std::sync::{Arc, LazyLock};

use regex::Regex;
use rusqlite::{Connection, OptionalExtension};

use super::plan::{ChangePlan, NoteAttachments};
use super::queue::VaultFiles;
use super::revival::{NoteRow, live_notes, own_folder_files, records_on_disk};
use super::store::upload_queue::Refusals;
use super::store::{files, upload_queue};
use crate::api::errors::StorageError;
use crate::markdown::frontmatter::{YamlValue, parse_markdown_note};
use crate::markdown::shared::{attachment_ref, cover_image};
use crate::storage::{Db, nested_tx};

/// A note body is scanned up to this size: a larger file is not a note anyone
/// writes by hand, and its first part still offers its embeds.
const MAX_BODY_BYTES: u64 = 32 * 1024 * 1024;

/// `![alt](url)`, `EMBED_RE` (`attachment-files.ts:30`).
static EMBED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)"#).expect("EMBED_RE")
});
/// `<!-- file:{"url": ...} -->`, `FILE_MARKER_RE` (`attachment-files.ts:32`).
static FILE_MARKER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"<!--\s*file:(\{.*?\})\s*-->").expect("FILE_MARKER_RE"));
/// An HTML image, bare or inside a figure (`IMG_SRC_RE`).
static IMG_SRC: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)<img\b[^>]*?\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))"#)
        .expect("IMG_SRC_RE")
});

/// The paths a note names without probing the disk, for placement before the files land.
pub fn embedded_files(markdown: &str, note_path: &str, note_id: &str) -> Vec<String> {
    resolve_embeds(markdown, note_path, note_id, |_| Ok(false)).paths
}

#[derive(Default)]
pub struct ReferencedFiles {
    pub paths: Vec<String>,
    /// The scan reached EOF without losing text or skipping unreadable frontmatter.
    pub complete: bool,
}

/// The refs in a Markdown file, with shared-folder fallback for an absent local file.
pub fn referenced_files(
    vault: &dyn VaultFiles,
    note_path: &str,
    note_id: &str,
) -> io::Result<ReferencedFiles> {
    let mut file = match vault.open(note_path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Ok(ReferencedFiles::default());
        }
        Err(error) => return Err(error),
    };
    let mut bytes = Vec::new();
    (&mut file).take(MAX_BODY_BYTES).read_to_end(&mut bytes)?;
    let complete = bytes.len() < MAX_BODY_BYTES as usize || file.read(&mut [0])? == 0;
    let markdown = String::from_utf8_lossy(&bytes);
    let lossless = matches!(&markdown, std::borrow::Cow::Borrowed(_));
    let mut scan = resolve_embeds(&markdown, note_path, note_id, |rel| match vault.open(rel) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    });
    scan.complete &= complete && lossless;
    Ok(scan)
}

fn resolve_embeds(
    markdown: &str,
    note_path: &str,
    note_id: &str,
    present: impl Fn(&str) -> io::Result<bool>,
) -> ReferencedFiles {
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    let mut add = |raw: &str| {
        if let Some(path) = attachment_ref::resolve(note_path, Some(note_id), raw, &present)
            && seen.insert(path.clone())
        {
            out.push(path);
        }
    };
    for found in EMBED.captures_iter(markdown) {
        add(&found[1]);
    }
    for found in FILE_MARKER.captures_iter(markdown) {
        let marker: Option<serde_json::Value> = serde_json::from_str(&found[1]).ok();
        if let Some(url) = marker.as_ref().and_then(|m| m.get("url")?.as_str()) {
            add(url);
        }
    }
    for found in IMG_SRC.captures_iter(markdown) {
        let (_, [url]) = found.extract();
        add(url.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}'));
    }
    let mut complete = true;
    if markdown.trim_start_matches('\u{feff}').starts_with("---") {
        match parse_markdown_note(markdown) {
            Ok(note) => {
                if let YamlValue::Map(map) = note.frontmatter
                    && let Some(YamlValue::String(cover)) =
                        map.get(cover_image::COVER_FRONTMATTER_KEY)
                    && cover_image::is_cover_text(cover)
                {
                    add(cover);
                }
            }
            Err(_) => {
                complete = false;
                eprintln!(
                    "memry-core: attachment scan skipped unreadable cover for note {note_id}"
                );
            }
        }
    }
    ReferencedFiles {
        paths: out,
        complete,
    }
}

/// What one backfill pass did.
#[derive(Debug, Default)]
pub struct BackfillReport {
    pub notes: usize,
    pub queued: usize,
    /// Notes this pass could not finish, with the reason; the next pass
    /// retries them.
    pub errors: Vec<String>,
}

/// One pass over every live note (`backfillUnsyncedAttachmentsWith`).
pub async fn backfill(db: &Db, vault: Arc<dyn VaultFiles>) -> Result<BackfillReport, StorageError> {
    let (notes, refusals) = db
        .read(|conn| Ok((live_notes(conn, None)?, upload_queue::refusals(conn)?)))
        .await?;
    let refusals = Arc::new(refusals);
    let ids: BTreeSet<String> = notes.iter().map(|note| note.id.clone()).collect();
    let file_notes: FileNotes = notes
        .iter()
        .filter(|note| !note.markdown)
        .filter_map(|n| Some((n.path.clone()?, (n.id.clone(), n.attachment_id.is_some()))))
        .collect();
    let attachment_folders = attachment_folder_entries(vault.as_ref());
    let mut report = BackfillReport::default();
    for note in notes {
        if note.local_only {
            continue;
        }
        let found = embedded_of(vault.as_ref(), &note).and_then(|embedded| {
            note_files(
                vault.as_ref(),
                &note,
                embedded,
                &ids,
                &file_notes,
                attachment_folders.as_ref(),
            )
        });
        let files = match found {
            Ok(files) => files,
            Err(error) => {
                report.errors.push(format!("note {}: {error}", note.id));
                continue;
            }
        };
        // `backfill_note` only adds queue rows, rename moves, or pre-record
        // `count_known` rows; for a markdown note with neither on-disk files nor
        // references, `ChangePlan::for_note` is guaranteed empty regardless of
        // existing `attachment_files` rows, so skip acquiring the writer lock.
        if note.markdown && files.is_empty() && note.references.is_empty() {
            continue;
        }
        let (vault, id, refusals) = (vault.clone(), note.id.clone(), refusals.clone());
        let written = db
            .call(move |conn| backfill_note(conn, vault.as_ref(), &refusals, &note, files))
            .await;
        match written {
            Ok(0) => {}
            Ok(queued) => {
                report.notes += 1;
                report.queued += queued;
            }
            Err(error) => report.errors.push(format!("note {id}: {error}")),
        }
    }
    for error in &report.errors {
        eprintln!("memry-core: attachment backfill skipped {error}");
    }
    Ok(report)
}

/// The files one note owns or embeds that the server never got, queued as a
/// write of the note lands (`queueEmbeddedVaultFilesWith`,
/// `attachment-backfill.ts:199`): the backfill of that note alone, read from
/// the body its file holds, so they upload with the write instead of at the
/// next re-drive. A note that is gone, kept local or not markdown queues
/// nothing. Returns the rows it added.
pub async fn queue_note_files(
    db: &Db,
    vault: Arc<dyn VaultFiles>,
    note_id: &str,
) -> Result<usize, StorageError> {
    let id = note_id.to_owned();
    let Some(note) = db
        .read(move |conn| live_notes(conn, Some(&id)))
        .await?
        .pop()
    else {
        return Ok(0);
    };
    if note.local_only || !note.markdown {
        return Ok(0);
    }
    let unreadable = |error: io::Error| StorageError::Failed {
        what: format!("note {}: {error}", note.id),
    };
    let embedded = embedded_of(vault.as_ref(), &note).map_err(unreadable)?;
    let (embedded, ids, file_notes) = db
        .read(move |conn| {
            let (ids, file_notes) = owners_of(conn, &embedded)?;
            Ok((embedded, ids, file_notes))
        })
        .await?;
    let files =
        note_files(vault.as_ref(), &note, embedded, &ids, &file_notes, None).map_err(unreadable)?;
    if files.is_empty() && note.references.is_empty() {
        return Ok(0);
    }
    let refusals = db.read(upload_queue::refusals).await?;
    db.call(move |conn| backfill_note(conn, vault.as_ref(), &refusals, &note, files))
        .await
}

/// The live file notes by path: the note's id, and whether its bytes are on their way.
type FileNotes = BTreeMap<String, (String, bool)>;

/// What [`backfill`] knows of every live note, for `files` alone: the
/// `attachments/<folder>/` folders that name a live note, and the live file
/// notes at those paths with whether their bytes are on their way.
fn owners_of(
    conn: &Connection,
    files: &[String],
) -> Result<(BTreeSet<String>, FileNotes), StorageError> {
    let mut note_ids = BTreeSet::new();
    let mut file_notes = BTreeMap::new();
    let mut live = conn
        .prepare_cached("SELECT 1 FROM notes WHERE id = ?1 AND deleted_at IS NULL")
        .map_err(failed)?;
    let mut file_note = conn
        .prepare_cached(
            "SELECT n.id, n.attachment_id IS NOT NULL
             FROM notes n JOIN note_files f ON f.note_id = n.id
             WHERE f.path = ?1 AND n.deleted_at IS NULL AND n.file_type != 'markdown'",
        )
        .map_err(failed)?;
    for file in files {
        if let Some(rest) = file.strip_prefix("attachments/") {
            let folder = rest.split('/').next().unwrap_or_default();
            if live.exists([folder]).map_err(failed)? {
                note_ids.insert(folder.to_owned());
            }
        } else if let Some(owner) = file_note
            .query_row([file], |row| Ok((row.get(0)?, row.get(1)?)))
            .optional()
            .map_err(failed)?
        {
            file_notes.insert(file.clone(), owner);
        }
    }
    Ok((note_ids, file_notes))
}

fn embedded_of(vault: &dyn VaultFiles, note: &NoteRow) -> io::Result<Vec<String>> {
    match note.path.as_deref().filter(|_| note.markdown) {
        Some(path) => referenced_files(vault, path, &note.id).map(|scan| scan.paths),
        None => Ok(Vec::new()),
    }
}

/// Entry names directly under `<vault>/attachments/`, ASCII-lowercased so
/// case-insensitive filesystems never falsely skip a matching folder. Returns
/// `Some(empty)` when `attachments/` does not exist, and `None` on any other
/// I/O error so callers fall back to probing per note and preserve errors.
fn attachment_folder_entries(vault: &dyn VaultFiles) -> Option<HashSet<String>> {
    let dir = match std::fs::read_dir(vault.root().join("attachments")) {
        Ok(dir) => dir,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Some(HashSet::new()),
        Err(_) => return None,
    };
    let mut entries = HashSet::new();
    for entry in dir {
        let entry = entry.ok()?;
        entries.insert(entry.file_name().to_string_lossy().to_ascii_lowercase());
    }
    Some(entries)
}

/// The files to offer for `note`: a file note's own file, its own folder, and
/// what its `body` embeds outside every note's folder (the folder scan owns
/// those) and outside a file note that has its bytes on their way.
fn note_files(
    vault: &dyn VaultFiles,
    note: &NoteRow,
    embedded: Vec<String>,
    note_ids: &BTreeSet<String>,
    file_notes: &FileNotes,
    attachment_folders: Option<&HashSet<String>>,
) -> io::Result<Vec<String>> {
    let may_have_folder = match attachment_folders {
        Some(entries)
            if note.id.is_ascii()
                && !note.id.is_empty()
                && !note.id.contains('/')
                && !note.id.contains('\\')
                && note.id != "."
                && note.id != ".." =>
        {
            entries.contains(&note.id.to_ascii_lowercase())
        }
        _ => true,
    };
    let mut found = if may_have_folder {
        own_folder_files(vault, &note.id)?
    } else {
        Vec::new()
    };
    for file in embedded {
        let keep = match file.strip_prefix("attachments/") {
            Some(rest) => {
                let folder = rest.split('/').next().unwrap_or_default();
                folder != note.id && !note_ids.contains(folder)
            }
            None => !file_notes.get(&file).is_some_and(|(_, uploaded)| *uploaded),
        };
        if keep && vault.open(&file).is_ok() {
            found.push(file);
        }
    }
    Ok(found)
}

/// Writes one note's plan: file-note offer, counts, moves, then offers. One
/// transaction. Returns the rows it added.
fn backfill_note(
    conn: &Connection,
    vault: &dyn VaultFiles,
    refusals: &Refusals,
    note: &NoteRow,
    files_found: Vec<String>,
) -> Result<usize, StorageError> {
    let now = super::transfer::now_ms();
    let records = records_on_disk(conn, vault, &note.id)?;
    let transaction = nested_tx::begin(conn).map_err(failed)?;
    let mut queued = 0;
    if let (false, Some(path)) = (note.markdown, &note.path)
        && own_file_unsent(&transaction, vault, note, path)?
        && upload_queue::queue_if_absent(&transaction, vault, refusals, &note.id, path, now)?
    {
        queued += 1;
    }
    let plan = ChangePlan::for_note(&NoteAttachments {
        note_id: note.id.clone(),
        references: note.references.clone(),
        own_attachment_id: note.attachment_id.clone(),
        files: files_found,
        records,
        ..NoteAttachments::default()
    });
    if !plan.count_known.is_empty() {
        files::count_known(&transaction, &note.id, &plan.count_known, now)?;
    }
    for moved in &plan.move_records {
        files::move_record(&transaction, &note.id, &moved.from, &moved.to, now)?;
    }
    for file in &plan.offer {
        if upload_queue::queue_if_absent(&transaction, vault, refusals, &note.id, file, now)? {
            queued += 1;
        }
    }
    transaction.commit().map_err(failed)?;
    Ok(queued)
}

/// Whether the file note's own file at `path` holds bytes no server has:
/// `queueUnsentFileNotes` (`attachment-backfill.ts:127-150`), a file whose
/// note names no attachment, and Electron's watcher on a change of a file
/// note's file (`handleNonMarkdownFileChange` -> `onSaved`,
/// `vault/watcher.ts:1521-1564`), a file changed since the bytes its note
/// names were recorded at its path ([`files::holds_recorded`]), even when its
/// modification time went back. A file no row records stays: its bytes
/// came before the records, or are a change kept from a peer's replacement
/// (`own_file::decide` in memry-desktop).
fn own_file_unsent(
    conn: &Connection,
    vault: &dyn VaultFiles,
    note: &NoteRow,
    path: &str,
) -> Result<bool, StorageError> {
    if super::case_twin::own_file_held(conn, vault, &note.id, path)? {
        return Ok(false);
    }
    let Ok(file) = vault.open(path) else {
        return Ok(false);
    };
    if note.attachment_id.is_none() {
        return Ok(true);
    }
    let metadata = file.metadata().ok();
    Ok(files::holds_recorded(conn, &note.id, path, metadata.as_ref())? == Some(false))
}

fn failed(error: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
    }
}

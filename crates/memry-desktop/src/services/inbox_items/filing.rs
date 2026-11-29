//! Filing a capture into a vault folder as a note (`fileToFolder` / `convertToNote` of
//! `inbox/filing.ts`), and the bulk filings over it (`bulkFileToFolder`, `handleBulkFile`,
//! `handleFileAllStale` of `inbox/batch.ts`).
//!
//! A text capture becomes a note file through the notes service's create, as desktop's
//! `createNoteCommand`: the same folder default, `<title> N.md` collision names, frontmatter,
//! templates and note outbox row. Then the capture is marked filed (its outbox row; the filed
//! row is the filing history the suggestions read, as the core keeps no `filing_history`).
//!
//! The note and the capture live in two stores, so a crash can fall between them. Desktop made
//! a second note when the user filed again. Here the note's id is written to a journal,
//! `.memry/inbox-filing/<capture id>.json`, once the create has reserved it and before its
//! file is written; filing again takes the journaled note when it is still there with its file,
//! and the journal goes once the capture is marked filed. So a crash leaves the capture unfiled
//! with its content (never filed without its note), and filing it again files it into the note
//! made before (never a second one). A capture found filed drops a journal a crash left behind.
//!
//! A file capture (image, voice, pdf, video) is not filed yet: desktop moves its file into the
//! folder, and that port is the next stage. It answers `success: false` and stays as it is.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use chrono::Local;
use memry_core::api::inbox_records::InboxItemRecord;
use serde::{Deserialize, Serialize};

use super::batch::{BulkWritten, each, refused};
use super::crud::{Written, Wrote, is_minted, message};
use super::{InboxItems, filed_note, units};
use crate::notes::create::NewNoteFile;
use crate::notes::error::NotesError;
use crate::notes::folders::on_disk;
use crate::notes::read;
use crate::notes::service::NotesService;
use crate::session::OpenVault;
use crate::vault::fs_atomic::atomic_write;

/// The folder `handleFileAllStale` files into.
pub const STALE_FOLDER: &str = "Unsorted";
const JOURNAL_DIR: [&str; 2] = [".memry", "inbox-filing"];
const DAY_MS: i64 = 24 * 60 * 60 * 1000;

/// One filing at a time: `inbox:file` and a bulk filing of the same capture would otherwise
/// both find it unfiled and each make a note.
static FILING: Mutex<()> = Mutex::new(());

/// `FileResponse`: `filedTo` is `null` on a refusal.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FileResponse {
    pub success: bool,
    pub filed_to: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub note_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub error: Option<String>,
}

impl FileResponse {
    pub fn refused(error: impl Into<String>) -> Self {
        Self {
            success: false,
            filed_to: None,
            note_id: None,
            error: Some(error.into()),
        }
    }
}

/// Where a capture is filed: a folder (`fileToFolder`) or a new note at the default folder
/// (`convertToNote`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FileTarget {
    /// Vault-relative; `""` is the vault's default note folder.
    Folder {
        path: String,
        tags: Vec<String>,
    },
    NewNote,
}

/// `BulkFileSchema`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BulkFileInput {
    pub item_ids: Vec<String>,
    pub destination: BulkFileDestination,
    #[serde(default)]
    #[specta(optional)]
    pub tags: Option<Vec<String>>,
    #[serde(default)]
    #[specta(optional)]
    pub plain_checklists: Option<bool>,
}

/// `BulkFileSchema.destination`; `type` is `folder`, `note` or `new-note`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BulkFileDestination {
    #[serde(rename = "type")]
    pub kind: DestinationKind,
    #[serde(default)]
    #[specta(optional)]
    pub path: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub note_id: Option<String>,
}

/// `destination.type`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "kebab-case")]
pub enum DestinationKind {
    Folder,
    Note,
    NewNote,
}

/// `z.array(z.string().max(50)).max(20)`.
pub fn check_tags(tags: &[String]) -> Result<(), String> {
    if tags.len() > 20 {
        return Err("tags must hold at most 20 tags".to_owned());
    }
    if tags.iter().any(|tag| units(tag) > 50) {
        return Err("a tag must be at most 50 characters".to_owned());
    }
    Ok(())
}

/// The bulk file request desktop's schema accepts; anything else rejects the call.
pub fn check_bulk_file(input: &BulkFileInput) -> Result<(), String> {
    if !(1..=100).contains(&input.item_ids.len()) {
        return Err("itemIds must hold 1 to 100 ids".to_owned());
    }
    check_tags(input.tags.as_deref().unwrap_or_default())
}

/// `.memry/inbox-filing/<id>.json`; `None` for an id outside the minted alphabet.
fn journal_path(vault: &Path, id: &str) -> Option<PathBuf> {
    is_minted(id).then(|| {
        JOURNAL_DIR
            .iter()
            .fold(vault.to_path_buf(), |path, part| path.join(part))
            .join(format!("{id}.json"))
    })
}

/// The note a filing made for a capture before it was marked filed.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Journaled {
    note_id: String,
}

fn read_journal(path: &Path) -> Option<String> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return None,
        Err(error) => {
            tracing::warn!(scope = "Inbox", %error, "a filing journal is unreadable");
            return None;
        }
    };
    match serde_json::from_slice::<Journaled>(&bytes) {
        Ok(journaled) => Some(journaled.note_id),
        Err(error) => {
            tracing::warn!(scope = "Inbox", %error, "a filing journal does not parse");
            None
        }
    }
}

fn write_journal(path: &Path, note_id: &str) -> Result<(), NotesError> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let bytes = serde_json::to_vec(&Journaled {
        note_id: note_id.to_owned(),
    })
    .map_err(std::io::Error::other)?;
    atomic_write(path, &bytes).map_err(|error| NotesError::Io(std::io::Error::other(error)))
}

fn drop_journal(path: Option<&Path>) {
    let Some(path) = path else { return };
    match std::fs::remove_file(path) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => {
            tracing::warn!(scope = "Inbox", %error, "a filed capture's journal stays on disk");
        }
    }
}

/// `[...new Set([...existing, ...tags, 'inbox'])]`.
fn merged_tags(existing: &[String], tags: &[String]) -> Vec<String> {
    let mut merged: Vec<String> = Vec::new();
    for tag in existing
        .iter()
        .chain(tags)
        .map(String::as_str)
        .chain(["inbox"])
    {
        if !merged.iter().any(|seen| seen == tag) {
            merged.push(tag.to_owned());
        }
    }
    merged
}

impl InboxItems {
    /// The note a filing of `item` made before a crash, when it is still there with its file.
    fn journaled_note(&self, open: &OpenVault, journal: Option<&Path>) -> Option<(String, String)> {
        let note_id = read_journal(journal?)?;
        match read::get(open, &note_id, None) {
            Ok(Some(note)) if open.path.join(&note.path).is_file() => Some((note.id, note.path)),
            Ok(_) => None,
            Err(error) => {
                tracing::warn!(scope = "Inbox", %error, "a journaled filing note is unreadable");
                None
            }
        }
    }

    /// The note for a text capture: the journaled one, else a new one.
    fn filed_note(
        &self,
        notes: &NotesService,
        open: &OpenVault,
        item: &InboxItemRecord,
        target: &FileTarget,
        plain_checklists: bool,
        journal: Option<&Path>,
    ) -> Result<(String, String), NotesError> {
        if let Some(note) = self.journaled_note(open, journal) {
            return Ok(note);
        }
        let (folder, tags) = match target {
            FileTarget::Folder { path, tags } => (path.as_str(), tags.as_slice()),
            FileTarget::NewNote => ("", &[][..]),
        };
        // `ensureFolderExists`: `""` is the root, which always exists.
        if !folder.is_empty() && !on_disk(open, folder)?.is_dir() {
            notes.create_folder(open, folder)?;
        }
        let now = Local::now();
        let note = NewNoteFile {
            title: filed_note::title(item, &now),
            content: filed_note::content(&self.vault, item, &now),
            folder: (!folder.is_empty()).then(|| folder.to_owned()),
            tags: merged_tags(&item.tags, tags),
            properties: filed_note::properties(item),
            emoji: None,
            template: None,
            plain_checklists,
        };
        let created = notes.create_reserving(open, note, &mut |note_id| match journal {
            Some(path) => write_journal(path, note_id),
            None => Ok(()),
        })?;
        Ok((created.id, created.path))
    }

    /// `fileToFolder` (action `folder`) and `convertToNote` (action `note`).
    pub fn file(
        &self,
        notes: &NotesService,
        open: &OpenVault,
        id: String,
        target: FileTarget,
        plain_checklists: bool,
    ) -> Written<FileResponse> {
        let refused = |error: String| Written {
            response: FileResponse::refused(error),
            wrote: None,
        };
        let _filing = FILING
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let item = match self.inbox.get(id.clone()) {
            Ok(Some(item)) => item,
            Ok(None) => return refused("Inbox item not found".to_owned()),
            Err(error) => return refused(message(&error)),
        };
        let journal = journal_path(&self.vault, &id);
        if item.filed_at_ms.is_some() {
            drop_journal(journal.as_deref());
            return refused("Item has already been filed".to_owned());
        }
        if item.is_binary {
            return refused("Filing a file capture is not available yet".to_owned());
        }
        let action = match target {
            FileTarget::Folder { .. } => "folder",
            FileTarget::NewNote => "note",
        };
        let (note_id, path) = match self.filed_note(
            notes,
            open,
            &item,
            &target,
            plain_checklists,
            journal.as_deref(),
        ) {
            Ok(note) => note,
            Err(error) => {
                tracing::warn!(scope = "Inbox", %error, "a capture's note was not made");
                return refused(error.to_string());
            }
        };
        if let Err(error) = self
            .inbox
            .mark_filed(id.clone(), path.clone(), action.to_owned())
        {
            // The journal keeps the note, so filing again files into it.
            tracing::warn!(scope = "Inbox", %error, "a capture's note was made but it is not filed");
            return refused(message(&error));
        }
        drop_journal(journal.as_deref());
        self.reindex(&id);
        Written {
            response: FileResponse {
                success: true,
                filed_to: Some(path.clone()),
                note_id: Some(note_id),
                error: None,
            },
            wrote: Some(Wrote::Filed {
                id,
                filed_to: path,
                filed_action: action.to_owned(),
            }),
        }
    }

    fn file_each(
        &self,
        notes: &NotesService,
        open: &OpenVault,
        ids: Vec<String>,
        folder: &str,
        tags: &[String],
        plain_checklists: bool,
    ) -> BulkWritten {
        each(ids, |id| {
            let target = FileTarget::Folder {
                path: folder.to_owned(),
                tags: tags.to_vec(),
            };
            let written = self.file(notes, open, id, target, plain_checklists);
            match written.response.error {
                None => Ok(written.wrote),
                Some(error) => Err(error),
            }
        })
    }

    /// `handleBulkFile` after [`check_bulk_file`]: `fileToFolder` per id, each on its own.
    pub fn bulk_file(
        &self,
        notes: &NotesService,
        open: &OpenVault,
        input: BulkFileInput,
    ) -> BulkWritten {
        if input.destination.kind != DestinationKind::Folder {
            return refused("Bulk filing only supports folder destination");
        }
        let folder = input.destination.path.unwrap_or_default();
        let tags = input.tags.unwrap_or_default();
        let plain = input.plain_checklists.unwrap_or(false);
        self.file_each(notes, open, input.item_ids, &folder, &tags, plain)
    }

    /// `handleFileAllStale`: every capture not filed, snoozed or archived and older than the
    /// stale threshold (`getStaleItemIds`), filed into `Unsorted`. A failed read answers the
    /// `batch` error.
    pub fn file_all_stale(&self, notes: &NotesService, open: &OpenVault) -> BulkWritten {
        let cutoff = chrono::Utc::now().timestamp_millis() - self.stale_days * DAY_MS;
        let stale: Vec<String> = match self.inbox.list(true) {
            Ok(items) => items
                .into_iter()
                .filter(|item| item.snoozed_until_ms.is_none() && item.created_at_ms < cutoff)
                .map(|item| item.id)
                .collect(),
            Err(error) => {
                let mut written = refused(&message(&error));
                for failure in &mut written.response.errors {
                    "batch".clone_into(&mut failure.item_id);
                }
                return written;
            }
        };
        if stale.is_empty() {
            return each(Vec::new(), |_| Ok(None));
        }
        self.file_each(notes, open, stale, STALE_FOLDER, &[], false)
    }
}

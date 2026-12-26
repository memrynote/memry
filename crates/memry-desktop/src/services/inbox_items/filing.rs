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
//! made before (never a second one), when it is filed to the same folder with the same tags and
//! the capture is as it was. A filing to another target, or of a capture edited since, makes a
//! fresh note with the capture's text now, as desktop does, and the journaled note stays as a
//! plain note, as desktop leaves the note of a filing that failed after it. Filing, archiving or
//! deleting the capture drops its journal, and each of them waits for a filing in progress. A
//! journal whose capture is filed or gone (a crash after the filed mark) goes at the next
//! filing.
//!
//! A file capture (image, voice, pdf, video) becomes a note as a text one when it is filed as a
//! new note (`convertToNote` has no file branch). Filed into a folder, its file is moved there
//! and no note is made ([`super::link_file`]); a filing a crash cut after the move is rolled
//! forward at the next vault open ([`register_filing_recovery`]) and before any filing.

use std::sync::{Arc, Mutex};

use chrono::Local;
use memry_core::api::inbox_records::InboxItemRecord;
use memry_core::markdown::frontmatter::YamlMap;
use memry_core::seams::secure_store::SecureStore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::batch::{BulkWritten, each, refused};
use super::crud::{Written, Wrote, message};
use super::journal::{
    Journaled, drop_journal, fresh_journal, journal_dir, read_journal, write_journal,
};
use super::{InboxItems, filed_note, units};
use crate::notes::create::NewNoteFile;
use crate::notes::error::NotesError;
use crate::notes::folders::on_disk;
use crate::notes::read;
use crate::notes::service::NotesService;
use crate::session::{OpenStage, OpenVault, Session};

/// The folder `handleFileAllStale` files into.
pub const STALE_FOLDER: &str = "Unsorted";
const DAY_MS: i64 = 24 * 60 * 60 * 1000;

/// One filing at a time: `inbox:file` and a bulk filing of the same capture would otherwise
/// both find it unfiled and each make a note. Archiving and deleting a capture take it too, so
/// neither lands between a filing's journal and its end.
static FILING: Mutex<()> = Mutex::new(());

/// Sweeps the filing journals at every vault open ([`InboxItems::sweep_journals`]), so a folder
/// filing a crash cut after its move is filed to the moved file before anything meets the
/// capture without its inbox file. It runs at [`OpenStage::LockGuard`]: before the watcher
/// ([`OpenStage::Watcher`]), which would index the moved file, and before the inbox job runner
/// ([`OpenStage::Defaults`]) and the sync start ([`OpenStage::SyncStart`], after the open), whose
/// upload pass would drop the capture's upload mark. A failure is logged and never stops the
/// open.
pub fn register_filing_recovery(session: &Session, store: Arc<dyn SecureStore>) {
    session.on_open(
        "inbox-filing-recovery",
        OpenStage::LockGuard,
        Arc::new(move |open| {
            match InboxItems::open(open, store.clone()) {
                Ok(items) => {
                    let _filing = one_filing();
                    items.sweep_journals();
                }
                Err(error) => {
                    tracing::warn!(scope = "Inbox", %error, "the filing journals are not swept at open");
                }
            }
            Ok(())
        }),
    );
}

/// Holds [`FILING`] for one filing, archive or delete.
pub(super) fn one_filing() -> std::sync::MutexGuard<'static, ()> {
    FILING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// `FileResponse`: `filedTo` is `null` on a refusal; `fellBackToLink` only `true` or absent.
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub fell_back_to_link: Option<bool>,
}

impl FileResponse {
    pub fn refused(error: impl Into<String>) -> Self {
        Self {
            success: false,
            filed_to: None,
            note_id: None,
            error: Some(error.into()),
            fell_back_to_link: None,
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

/// What a filed capture's note is made from, as a hash: its type, text, source, files,
/// metadata and tags.
fn capture_print(item: &InboxItemRecord) -> String {
    let made_from = serde_json::json!([
        item.item_type,
        item.title,
        item.content,
        item.metadata_json,
        item.source_url,
        item.source_title,
        item.thumbnail_path,
        item.attachment_path,
        item.tags,
    ]);
    hex::encode(Sha256::digest(made_from.to_string().as_bytes()))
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
    /// The note a filing of `item` to `folder` with `tags` made before a crash, when it is still
    /// there with its file and the capture is as it was. A note made for another target, or from
    /// the capture before an edit, is left as it is.
    fn journaled_note(
        &self,
        open: &OpenVault,
        item: &InboxItemRecord,
        folder: &str,
        tags: &[String],
    ) -> Option<(Journaled, String, String)> {
        let journaled = read_journal(&self.vault, &item.id)?;
        if journaled.folder.as_deref() != Some(folder) || journaled.tags.as_deref() != Some(tags) {
            tracing::info!(
                scope = "Inbox",
                "a journaled filing note is for another target; filing makes a new note"
            );
            return None;
        }
        if journaled.capture.as_deref() != Some(capture_print(item).as_str()) {
            tracing::info!(
                scope = "Inbox",
                "a journaled filing note is of the capture before an edit; filing makes a new note"
            );
            return None;
        }
        match read::get(open, &journaled.note_id, None) {
            Ok(Some(note)) if open.path.join(&note.path).is_file() => {
                Some((journaled, note.path, note.title))
            }
            Ok(_) => None,
            Err(error) => {
                tracing::warn!(scope = "Inbox", %error, "a journaled filing note is unreadable");
                None
            }
        }
    }

    /// The note for a text capture filed to `folder` with `tags`: the journaled one, else a new
    /// one, journaled before its file is written. Answers its journal, path and title: the
    /// title it was made with, which a link filing's line names (`generateNoteTitle` once for
    /// both, `filing.ts:1530`), so a fallback title's minute is read once.
    pub(super) fn filed_note(
        &self,
        notes: &NotesService,
        open: &OpenVault,
        item: &InboxItemRecord,
        folder: &str,
        tags: &[String],
        plain_checklists: bool,
    ) -> Result<(Journaled, String, String), NotesError> {
        if let Some(note) = self.journaled_note(open, item, folder, tags) {
            return Ok(note);
        }
        // `ensureFolderExists`: `""` is the root, which always exists.
        if !folder.is_empty() && !on_disk(open, folder)?.is_dir() {
            notes.create_folder(open, folder)?;
        }
        let now = Local::now();
        let title = filed_note::title(item, &now);
        let note = NewNoteFile {
            id: None,
            title: title.clone(),
            content: filed_note::content(&self.vault, item, &now),
            folder: (!folder.is_empty()).then(|| folder.to_owned()),
            tags: merged_tags(&item.tags, tags),
            properties: filed_note::properties(item),
            emoji: None,
            icon_color: None,
            template: None,
            plain_checklists,
            file_values: YamlMap::new(),
            created: None,
            modified: None,
        };
        let mut journaled = Journaled {
            note_id: String::new(),
            folder: Some(folder.to_owned()),
            tags: Some(tags.to_vec()),
            capture: Some(capture_print(item)),
            ..fresh_journal(&self.vault, &item.id)
        };
        let created = notes.create_reserving(open, note, &mut |note_id| {
            note_id.clone_into(&mut journaled.note_id);
            write_journal(&self.vault, &item.id, &journaled)
        })?;
        journaled.note_id = created.id;
        Ok((journaled, created.path, title))
    }

    /// The capture `id` as a filing takes it, under [`one_filing`]: live and not filed. A journal
    /// a crash left after the filed mark goes, this capture's and any other's, and a folder
    /// filing a crash cut after its move is filed ([`Self::recover_filing`]).
    pub(super) fn unfiled(&self, id: &str) -> Result<InboxItemRecord, String> {
        self.sweep_journals();
        match self.inbox.get(id.to_owned()) {
            Ok(Some(item)) if item.filed_at_ms.is_some() => {
                drop_journal(&self.vault, id);
                Err("Item has already been filed".to_owned())
            }
            Ok(Some(item)) => Ok(item),
            Ok(None) => Err("Inbox item not found".to_owned()),
            Err(error) => Err(message(&error)),
        }
    }

    /// Drops the journals whose capture is filed or gone: a crash between the filed mark and
    /// the journal's removal leaves one behind, which only its own capture's filing, archive or
    /// delete would drop otherwise. A capture not filed keeps its journal, with its folder
    /// filing recovered.
    fn sweep_journals(&self) {
        let entries = match journal_dir(&self.vault, false) {
            Ok(Some(dir)) => std::fs::read_dir(dir),
            Ok(None) => return,
            Err(error) => {
                tracing::warn!(scope = "Inbox", %error, "the filing journals are unreachable");
                return;
            }
        };
        let entries = match entries {
            Ok(entries) => entries,
            Err(error) => {
                tracing::warn!(scope = "Inbox", %error, "the filing journals are unreadable");
                return;
            }
        };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(id) = name.to_str().and_then(|name| name.strip_suffix(".json")) else {
                continue;
            };
            match self.inbox.get(id.to_owned()) {
                Ok(Some(item)) if item.filed_at_ms.is_none() => self.recover_filing(&item),
                Ok(_) => drop_journal(&self.vault, id),
                Err(error) => {
                    tracing::warn!(scope = "Inbox", %error, "a filing journal's capture is unreadable");
                }
            }
        }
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
        let _filing = one_filing();
        let item = match self.unfiled(&id) {
            Ok(item) => item,
            Err(error) => return refused(error),
        };
        if let (true, FileTarget::Folder { path, .. }) = (item.is_binary, &target) {
            return match self.file_binary(notes, open, &item, path) {
                Ok((filed_to, wrote)) => Written {
                    // No `noteId`: no note is made.
                    response: FileResponse {
                        success: true,
                        filed_to: Some(filed_to),
                        note_id: None,
                        error: None,
                        fell_back_to_link: None,
                    },
                    wrote: Some(wrote),
                },
                Err(error) => refused(error),
            };
        }
        let action = match target {
            FileTarget::Folder { .. } => "folder",
            FileTarget::NewNote => "note",
        };
        let (folder, tags) = match &target {
            FileTarget::Folder { path, tags } => (path.as_str(), tags.as_slice()),
            FileTarget::NewNote => ("", &[][..]),
        };
        let (note_id, path) =
            match self.filed_note(notes, open, &item, folder, tags, plain_checklists) {
                Ok((journaled, path, _)) => (journaled.note_id, path),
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
        drop_journal(&self.vault, &id);
        self.reindex(&id);
        Written {
            response: FileResponse {
                success: true,
                filed_to: Some(path.clone()),
                note_id: Some(note_id),
                error: None,
                fell_back_to_link: None,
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

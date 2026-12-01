//! Filing a file capture (image, voice, pdf, video): into notes as a link (`linkBinaryToNotes`,
//! `inbox/filing.ts:1296`), reached through `inbox:file` with a `note` destination and as the
//! fallback of an embed the attachment store refuses (`filing.ts:1326-1332`), or into a folder
//! (`fileBinaryToFolder`, `filing.ts:651`).
//!
//! A link filing copies the capture's file into the filing's folder, else the first target
//! note's folder (`filing.ts:1337-1347`); a folder filing copies it into that folder and makes
//! no note. The copy takes its filed name (`getFiledBinaryFilename`) or the first free
//! `<name>-<n>.<ext>` (`getUniqueFilePath`), and never replaces a file. A link filing's every
//! target gains `- [[<name without extension>]] *(date)*` right under its `## Inbox Captures`
//! heading, or under a new one at the end of its body, through the notes service's app edit as
//! a text capture's line ([`super::link`]). Then the capture is marked filed, as `linked` or
//! `folder`, to the copy and its inbox files go. The vault watcher finds the copy as it finds
//! any file added to the vault: it indexes it as a file note and queues its upload.
//!
//! A crash can fall between any two steps. The copy (and a link filing's line) is journaled
//! right after the copy, so a retry into the same folder takes that copy rather than making
//! another, and a link filing skips the targets that took the line. A crash between the copy
//! and the journal leaves a second copy at the next free name. Electron moved the file before
//! it edited the targets; this copies it and removes the inbox file once filed, so a crash
//! never leaves the capture without its file.
//!
//! Two differences from Electron: the copy carries no tags (Electron wrote the filing's tags to
//! its local index only, never synced), and a capture whose blob is already on the server is
//! uploaded again as the file note's (`reuseInboxAttachmentForNote` is not ported).

use std::path::Path;

use chrono::Local;
use memry_core::api::inbox_records::InboxItemRecord;

use super::InboxItems;
use super::crud::{Wrote, message, remove_files};
use super::embed::{filed_binary_filename, inbox_file, stem};
use super::journal::{Journaled, drop_journal, fresh_journal, read_journal, write_journal};
use super::link::Lines;
use crate::attachments::extension;
use crate::locks::Locks;
use crate::notes::folders::{on_disk, vault_folder};
use crate::notes::import_files::MAX_CANDIDATES;
use crate::notes::service::NotesService;
use crate::session::OpenVault;
use crate::vault::import_copy::copy_imported_file;
use crate::vault::note_file::NoteFileError;

impl InboxItems {
    /// `linkBinaryToNotes` of the file capture `item` into `target_ids` (at `paths`), its file
    /// copied into `folder` (`""`: the first target's folder). Answers the filing to publish,
    /// or the error to answer.
    pub(super) fn link_file(
        &self,
        notes: &NotesService,
        open: &OpenVault,
        item: &InboxItemRecord,
        target_ids: &[String],
        paths: &[String],
        folder: &str,
    ) -> Result<Wrote, String> {
        let source = inbox_file(&item.id, item.attachment_path.as_deref())
            .ok_or_else(|| "No attachment found for this item".to_owned())?;
        let folder = match folder {
            "" => paths[0]
                .rsplit_once('/')
                .map_or("", |(dir, _)| dir)
                .to_owned(),
            folder => ensured(notes, open, folder)?,
        };
        let owner = &target_ids[0];
        // A retry with another first target in the same folder takes the copy and its line too.
        let kept = read_journal(&self.vault, &item.id).filter(|journaled| {
            journaled.folder.as_deref() == Some(folder.as_str())
                && journaled.entry.is_some()
                && journaled
                    .file
                    .as_deref()
                    .is_some_and(|file| self.vault.join(file).is_file())
        });
        let mut journaled = match kept {
            Some(journaled) => journaled,
            None => {
                let now = Local::now();
                let name = filed_binary_filename(item, &now);
                let file = copy_free(&self.vault, &self.vault.join(source), &folder, &name)?;
                let filed_name = file.rsplit('/').next().unwrap_or(&file);
                // `[[title]]`, the name without its extension, as the index titles a file.
                let entry = format!("- [[{}]] *({})*", stem(filed_name), now.format("%Y-%m-%d"));
                let journaled = Journaled {
                    note_id: owner.clone(),
                    folder: Some(folder.clone()),
                    entry: Some(entry),
                    file: Some(file),
                    ..fresh_journal(&self.vault, &item.id)
                };
                write_journal(&self.vault, &item.id, &journaled).map_err(|e| e.to_string())?;
                journaled
            }
        };
        let (Some(file), Some(entry)) = (journaled.file.clone(), journaled.entry.clone()) else {
            return Err("the filing journal names no file".to_owned());
        };
        let lines = Lines {
            gap: "\n",
            uncounted: false,
            entry_of: &|_| entry.clone(),
        };
        self.add_to_targets(
            notes,
            open,
            &item.id,
            &mut journaled,
            target_ids,
            paths,
            &lines,
        )?;
        let filed = self
            .inbox
            .mark_filed(item.id.clone(), file.clone(), "linked".to_owned());
        if let Err(error) = filed {
            // The journal keeps the copy and the targets that took it.
            tracing::warn!(scope = "Inbox", %error, "a file was linked but it is not filed");
            return Err(message(&error));
        }
        drop_journal(&self.vault, &item.id);
        remove_files(&self.vault, &item.id);
        self.reindex(&item.id);
        tracing::info!(
            scope = "Inbox",
            targets = target_ids.len(),
            "linked a file capture into notes"
        );
        Ok(Wrote::Filed {
            id: item.id.clone(),
            filed_to: file,
            filed_action: "linked".to_owned(),
        })
    }
}

impl InboxItems {
    /// `fileBinaryToFolder` of the file capture `item` into `folder` (`""`: the vault root):
    /// its file copied there, filed as `folder` to the copy. Answers the copy's path and the
    /// filing to publish, or the error to answer.
    pub(super) fn file_binary(
        &self,
        notes: &NotesService,
        open: &OpenVault,
        item: &InboxItemRecord,
        folder: &str,
    ) -> Result<(String, Wrote), String> {
        let source = inbox_file(&item.id, item.attachment_path.as_deref())
            .ok_or_else(|| "No attachment found for this item".to_owned())?;
        // `assertFolderWritable`, before anything is copied.
        Locks::of(open)
            .refuse_folder(folder)
            .map_err(|e| e.to_string())?;
        let folder = match folder {
            "" => String::new(),
            folder => ensured(notes, open, folder)?,
        };
        // A copy a crashed filing of this capture left in this folder, a link filing's too.
        let kept = read_journal(&self.vault, &item.id)
            .filter(|journaled| journaled.folder.as_deref() == Some(folder.as_str()))
            .and_then(|journaled| journaled.file)
            .filter(|file| self.vault.join(file).is_file());
        let file = match kept {
            Some(file) => file,
            None => {
                let name = filed_binary_filename(item, &Local::now());
                let file = copy_free(&self.vault, &self.vault.join(source), &folder, &name)?;
                let journaled = Journaled {
                    folder: Some(folder),
                    file: Some(file.clone()),
                    ..fresh_journal(&self.vault, &item.id)
                };
                write_journal(&self.vault, &item.id, &journaled).map_err(|e| e.to_string())?;
                file
            }
        };
        let filed = self
            .inbox
            .mark_filed(item.id.clone(), file.clone(), "folder".to_owned());
        if let Err(error) = filed {
            // The journal keeps the copy, so filing again files it.
            tracing::warn!(scope = "Inbox", %error, "a file was copied but it is not filed");
            return Err(message(&error));
        }
        drop_journal(&self.vault, &item.id);
        remove_files(&self.vault, &item.id);
        self.reindex(&item.id);
        tracing::info!(scope = "Inbox", "filed a file capture into a folder");
        let wrote = Wrote::Filed {
            id: item.id.clone(),
            filed_to: file.clone(),
            filed_action: "folder".to_owned(),
        };
        Ok((file, wrote))
    }
}

/// `ensureFolderExists` of the vault folder `folder`; its plain spelling.
fn ensured(notes: &NotesService, open: &OpenVault, folder: &str) -> Result<String, String> {
    if !on_disk(open, folder).map_err(|e| e.to_string())?.is_dir() {
        notes
            .create_folder(open, folder)
            .map_err(|e| e.to_string())?;
    }
    vault_folder(&open.path, folder).map_err(|e| e.to_string())
}

/// Copies `source` into `folder` as `name`, else the first free `<stem>-<n>.<ext>`
/// (`getUniqueFilePath`); its vault-relative path.
fn copy_free(vault: &Path, source: &Path, folder: &str, name: &str) -> Result<String, String> {
    let (base, ext) = match extension(name) {
        "" => (name, String::new()),
        ext => (stem(name), format!(".{ext}")),
    };
    for counter in 0..MAX_CANDIDATES {
        let name = match counter {
            0 => name.to_owned(),
            n => format!("{base}-{n}{ext}"),
        };
        let rel = match folder {
            "" => name,
            folder => format!("{folder}/{name}"),
        };
        let on_disk = rel
            .split('/')
            .fold(vault.to_path_buf(), |path, part| path.join(part));
        if on_disk.symlink_metadata().is_ok() {
            continue;
        }
        match copy_imported_file(vault, source, &rel, false) {
            Ok(()) => return Ok(rel),
            Err(NoteFileError::AlreadyExists) => continue,
            Err(error) => return Err(error.to_string()),
        }
    }
    Err(format!("{MAX_CANDIDATES} names were taken"))
}

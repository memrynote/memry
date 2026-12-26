//! Filing a file capture (image, voice, pdf, video): into notes as a link (`linkBinaryToNotes`,
//! `inbox/filing.ts:1296`), reached through `inbox:file` with a `note` destination and as the
//! fallback of an embed the attachment store refuses (`filing.ts:1326-1332`), or into a folder
//! (`fileBinaryToFolder`, `filing.ts:651`).
//!
//! A link filing copies the capture's file into the filing's folder, else the first target
//! note's folder (`filing.ts:1337-1347`); a folder filing moves it into that folder
//! (`filing.ts:696-706`) and makes no note. The file takes its filed name
//! (`getFiledBinaryFilename`) or the first free `<name>-<n>.<ext>` (`getUniqueFilePath`), and
//! never replaces a file. A link filing's every target gains `- [[<name without extension>]]
//! *(date)*` right under its `## Inbox Captures` heading, or under a new one at the end of its
//! body, through the notes service's app edit as a text capture's line ([`super::link`]). Then
//! the capture is marked filed, as `linked` or `folder`, to the file and its inbox files go. The
//! vault watcher finds the file as it finds any file added to the vault: it indexes it as a file
//! note and queues its upload.
//!
//! A crash can fall between any two steps. A link filing journals its copy (and its line) right
//! after the copy, so a retry into the same folder takes that copy rather than making another,
//! and skips the targets that took the line; a crash between the copy and the journal leaves a
//! second copy at the next free name. Electron moved the file before it edited the targets; a
//! link filing copies it and removes the inbox file once filed, so a crash never leaves the
//! capture without its file.
//!
//! A folder filing journals the name before it moves the file there, with a plain rename, so a
//! large video takes no longer than a small note under [`super::filing::one_filing`]. A rename
//! the volume refuses (`EXDEV`) copies instead and leaves the inbox file until the capture is
//! filed. A filed mark that fails undoes the move (or removes the copy) at once, so a retry into
//! another folder leaves one file. A crash after the move leaves the file where the journal
//! names it and no inbox file; the next vault open, before the watcher and sync start, files the
//! capture to it as the filing would have ([`InboxItems::recover_filing`], rolled forward), so
//! the file stays one file note and the capture is never deleted with it.
//!
//! Two differences from Electron: the filed file carries no tags (Electron wrote the filing's
//! tags to its local index only, never synced), and a capture whose blob is already on the
//! server is uploaded again as the file note's (`reuseInboxAttachmentForNote` is not ported).

use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::Duration;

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
use crate::shell::file_open::Resolution;
use crate::vault::fs_atomic::{RETRY_DELAYS_MS, rename_no_replace, sync_dir, with_transient_retry};
use crate::vault::import_copy::copy_imported_file;
use crate::vault::note_file::NoteFileError;
use crate::vault::paths::resolve_vault_file;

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
    /// its file moved there, filed as `folder` to it. Answers the file's path and the filing to
    /// publish, or the error to answer.
    pub(super) fn file_binary(
        &self,
        notes: &NotesService,
        open: &OpenVault,
        item: &InboxItemRecord,
        folder: &str,
    ) -> Result<(String, Wrote), String> {
        let source = inbox_file(&item.id, item.attachment_path.as_deref())
            .ok_or_else(|| "No attachment found for this item".to_owned())?;
        // `assertFolderWritable`, before anything is moved.
        Locks::of(open)
            .refuse_folder(folder)
            .map_err(|e| e.to_string())?;
        let folder = match folder {
            "" => String::new(),
            folder => ensured(notes, open, folder)?,
        };
        let journaled = read_journal(&self.vault, &item.id);
        let left = journaled
            .as_ref()
            .and_then(|journaled| journaled.file.clone())
            .filter(|file| vault_path(&self.vault, file).is_file());
        let (file, placed) = match (journaled, left) {
            // A copy a crashed link filing left in this folder, or a moved file whose capture
            // could not be filed when the filing took it.
            (Some(journaled), Some(left))
                if journaled.folder.as_deref() == Some(folder.as_str()) =>
            {
                (left, None)
            }
            (Some(journaled), Some(left)) if is_folder_filing(&journaled) => {
                return Err(format!(
                    "The file of this item is already at {left}, but the item could not be \
                     marked filed; try again"
                ));
            }
            _ => {
                let name = filed_binary_filename(item, &Local::now());
                let (file, moved) = self.move_free(&item.id, source, &folder, &name)?;
                (file, Some(moved))
            }
        };
        let filed = self
            .inbox
            .mark_filed(item.id.clone(), file.clone(), "folder".to_owned());
        if let Err(error) = filed {
            tracing::warn!(scope = "Inbox", item_id = %item.id, %error, "a file was moved but it is not filed");
            // A mark that committed before it failed keeps the file where it is filed.
            match (placed, self.inbox.get(item.id.clone())) {
                (Some(moved), Ok(Some(now))) if now.filed_at_ms.is_none() => {
                    self.undo_place(&item.id, source, &file, moved);
                }
                (_, Err(error)) => {
                    tracing::warn!(scope = "Inbox", item_id = %item.id, %error, "a capture is unreadable; its moved file stays journaled");
                }
                _ => {}
            }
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

    /// Moves the capture's file `source` into `folder` as `name`, else the first free
    /// `<stem>-<n>.<ext>` (`getUniqueFilePath`); its vault-relative path, and whether it was
    /// moved (`false`: copied). The name is journaled right before the file moves there, so a
    /// crash leaves the file where the journal says or still in the inbox; a filing that fails
    /// before anything is placed leaves a journal that names no file. A rename that fails for
    /// another reason than a taken name, after the retries of a transient lock, copies instead,
    /// and the inbox file stays until it is filed.
    fn move_free(
        &self,
        id: &str,
        source: &str,
        folder: &str,
        name: &str,
    ) -> Result<(String, bool), String> {
        let from = vault_path(&self.vault, source);
        // Only the capture's own plain file is moved, and nothing is journaled without it.
        match from.symlink_metadata() {
            Ok(meta) if meta.is_file() => {}
            Ok(_) => return Err("The item's attachment is not a file".to_owned()),
            Err(error) => {
                tracing::warn!(scope = "Inbox", item_id = %id, %error, "a capture's file is missing");
                return Err("No attachment found for this item".to_owned());
            }
        }
        let placed = self.place_free(id, &from, folder, name);
        if placed.is_err() {
            self.forget_file(id);
        }
        placed
    }

    fn place_free(
        &self,
        id: &str,
        from: &Path,
        folder: &str,
        name: &str,
    ) -> Result<(String, bool), String> {
        let delays = RETRY_DELAYS_MS.map(Duration::from_millis);
        for rel in free_names(folder, name) {
            match resolve_vault_file(&self.vault, &rel) {
                Ok(Resolution::Missing) => {}
                // Taken, or a link that leads out of the vault: never written over.
                Ok(Resolution::Inside(_) | Resolution::Outside) => continue,
                Err(error) => return Err(error.to_string()),
            }
            let to = vault_path(&self.vault, &rel);
            let journaled = Journaled {
                folder: Some(folder.to_owned()),
                file: Some(rel.clone()),
                ..fresh_journal(&self.vault, id)
            };
            write_journal(&self.vault, id, &journaled).map_err(|e| e.to_string())?;
            match with_transient_retry(&delays, || rename_no_replace(from, &to)) {
                Ok(()) => {
                    // On disk before the filed mark, so a power cut never undoes a filed move.
                    to.parent().into_iter().for_each(sync_dir);
                    from.parent().into_iter().for_each(sync_dir);
                    return Ok((rel, true));
                }
                Err(error) if error.kind() == ErrorKind::AlreadyExists => continue,
                Err(error) => {
                    tracing::warn!(scope = "Inbox", item_id = %id, %error, "a capture's file does not move; it is copied");
                }
            }
            match copy_imported_file(&self.vault, from, &rel, false) {
                Ok(()) => return Ok((rel, false)),
                Err(NoteFileError::AlreadyExists) => continue,
                Err(error) => return Err(error.to_string()),
            }
        }
        Err(format!("{MAX_CANDIDATES} names were taken"))
    }

    /// Undoes what this filing placed at `file` after its filed mark failed: the moved file goes
    /// back to the inbox path `source`, a copy is removed. A file that does not go back stays
    /// journaled, and the next vault open files the capture to it ([`Self::recover_filing`]).
    fn undo_place(&self, id: &str, source: &str, file: &str, moved: bool) {
        let (placed, source) = (
            vault_path(&self.vault, file),
            vault_path(&self.vault, source),
        );
        let delays = RETRY_DELAYS_MS.map(Duration::from_millis);
        let undone = match moved {
            true => with_transient_retry(&delays, || rename_no_replace(&placed, &source)),
            false => with_transient_retry(&delays, || std::fs::remove_file(&placed)),
        };
        match undone {
            Ok(()) => {
                source.parent().into_iter().for_each(sync_dir);
                placed.parent().into_iter().for_each(sync_dir);
                self.forget_file(id);
            }
            Err(error) => tracing::warn!(
                scope = "Inbox",
                item_id = %id,
                %error,
                "a failed filing's file does not go back; the journal keeps it"
            ),
        }
    }

    /// Rewrites the capture's journal without a folder filing's file and folder.
    fn forget_file(&self, id: &str) {
        let Some(mut journaled) = read_journal(&self.vault, id) else {
            return;
        };
        journaled.file = None;
        journaled.folder = None;
        if let Err(error) = write_journal(&self.vault, id, &journaled) {
            tracing::warn!(scope = "Inbox", item_id = %id, %error, "a filing journal still names a file it did not place");
        }
    }

    /// A folder filing of the unfiled capture `item` that a crash (or a failed undo) cut after
    /// its move: the journal names a file that is there and the inbox file is gone, so the move
    /// happened, and the capture is filed to that file as the filing would have been (rolled
    /// forward). Any other folder filing journal forgets its file: a file at that name the filing
    /// cannot prove it placed (a copy beside the inbox file, or one that landed there later)
    /// stays as a vault file. Link and embed journals stay as they are.
    pub(super) fn recover_filing(&self, item: &InboxItemRecord) {
        let Some(journaled) = read_journal(&self.vault, &item.id) else {
            return;
        };
        let Some(file) = journaled
            .file
            .filter(|_| journaled.entry.is_none() && journaled.embedded.is_none())
        else {
            return;
        };
        let Some(source) = inbox_file(&item.id, item.attachment_path.as_deref()) else {
            return;
        };
        let placed = vault_path(&self.vault, &file)
            .symlink_metadata()
            .is_ok_and(|meta| meta.is_file());
        let moved = placed
            && vault_path(&self.vault, source)
                .symlink_metadata()
                .is_err_and(|error| error.kind() == ErrorKind::NotFound);
        if !moved {
            self.forget_file(&item.id);
            return;
        }
        let filed = self
            .inbox
            .mark_filed(item.id.clone(), file, "folder".to_owned());
        if let Err(error) = filed {
            tracing::warn!(scope = "Inbox", item_id = %item.id, %error, "a moved file's capture is not filed; the journal keeps it");
            return;
        }
        drop_journal(&self.vault, &item.id);
        remove_files(&self.vault, &item.id);
        self.reindex(&item.id);
        tracing::info!(scope = "Inbox", item_id = %item.id, "filed a capture whose filing a crash cut after the move");
    }
}

/// A folder filing's journal: a file with no link line or embed, whose copy no note refers to.
fn is_folder_filing(journaled: &Journaled) -> bool {
    journaled.file.is_some() && journaled.entry.is_none() && journaled.embedded.is_none()
}

/// The vault-relative `rel` on disk, joined part by part so a verbatim Windows path never
/// holds a `/`.
fn vault_path(vault: &Path, rel: &str) -> PathBuf {
    rel.split('/')
        .fold(vault.to_path_buf(), |path, part| path.join(part))
}

/// `name` in `folder`, then `<stem>-<n>.<ext>` (`getUniqueFilePath`), vault-relative.
fn free_names<'a>(folder: &'a str, name: &'a str) -> impl Iterator<Item = String> + 'a {
    let (base, ext) = match extension(name) {
        "" => (name, String::new()),
        ext => (stem(name), format!(".{ext}")),
    };
    (0..MAX_CANDIDATES).map(move |counter| {
        let name = match counter {
            0 => name.to_owned(),
            n => format!("{base}-{n}{ext}"),
        };
        match folder {
            "" => name,
            folder => format!("{folder}/{name}"),
        }
    })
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
    for rel in free_names(folder, name) {
        if vault_path(vault, &rel).symlink_metadata().is_ok() {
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

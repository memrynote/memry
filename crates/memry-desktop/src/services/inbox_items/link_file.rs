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
//! filed. Until it is filed, the moved file is still the capture's: a failed filed mark moves it
//! back at once, and a crash is settled ([`InboxItems::settle`]) before the next filing or the
//! capture's archive: the file goes back to the inbox, or an equal copy left beside the inbox
//! file goes. So a retry into another folder leaves one file, never a copy in the first folder.
//!
//! Two differences from Electron: the filed file carries no tags (Electron wrote the filing's
//! tags to its local index only, never synced), and a capture whose blob is already on the
//! server is uploaded again as the file note's (`reuseInboxAttachmentForNote` is not ported).

use std::fs::File;
use std::io::{BufRead, BufReader, ErrorKind};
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
        let file = match (journaled, left) {
            // A copy a crashed link filing left in this folder, or a folder filing's file that
            // did not go back when the filing took the capture.
            (Some(journaled), Some(left))
                if journaled.folder.as_deref() == Some(folder.as_str()) =>
            {
                left
            }
            (Some(journaled), Some(left)) if is_folder_filing(&journaled) => {
                return Err(format!(
                    "The file of this item is still at {left} and could not be moved back; \
                     close any app using it and try again"
                ));
            }
            _ => {
                let name = filed_binary_filename(item, &Local::now());
                self.move_free(&item.id, source, &folder, &name)?
            }
        };
        let filed = self
            .inbox
            .mark_filed(item.id.clone(), file.clone(), "folder".to_owned());
        if let Err(error) = filed {
            tracing::warn!(scope = "Inbox", item_id = %item.id, %error, "a file was moved but it is not filed");
            // A mark that committed before it failed keeps the file where it is filed.
            match self.inbox.get(item.id.clone()) {
                Ok(Some(now)) if now.filed_at_ms.is_none() => {
                    // A file that does not go back stays journaled, and the next filing settles it.
                    self.settle(item);
                }
                Ok(_) => {}
                Err(error) => {
                    tracing::warn!(scope = "Inbox", item_id = %item.id, %error, "a capture is unreadable; its moved file stays journaled");
                }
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
    /// `<stem>-<n>.<ext>` (`getUniqueFilePath`); its vault-relative path. The name is journaled
    /// right before the file moves there, so a crash leaves the file where the journal says or
    /// still in the inbox; a filing that fails before anything is placed leaves a journal that
    /// names no file. A rename that fails for another reason than a taken name, after the
    /// retries of a transient lock, copies instead, and the inbox file stays until it is filed.
    fn move_free(
        &self,
        id: &str,
        source: &str,
        folder: &str,
        name: &str,
    ) -> Result<String, String> {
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
    ) -> Result<String, String> {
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
                    return Ok(rel);
                }
                Err(error) if error.kind() == ErrorKind::AlreadyExists => continue,
                Err(error) => {
                    tracing::warn!(scope = "Inbox", item_id = %id, %error, "a capture's file does not move; it is copied");
                }
            }
            match copy_imported_file(&self.vault, from, &rel, false) {
                Ok(()) => return Ok(rel),
                Err(NoteFileError::AlreadyExists) => continue,
                Err(error) => return Err(error.to_string()),
            }
        }
        Err(format!("{MAX_CANDIDATES} names were taken"))
    }

    /// Rewrites the capture's journal without a folder filing's file and folder.
    fn forget_file(&self, id: &str) -> bool {
        let Some(mut journaled) = read_journal(&self.vault, id) else {
            return true;
        };
        journaled.file = None;
        journaled.folder = None;
        match write_journal(&self.vault, id, &journaled) {
            Ok(()) => true,
            Err(error) => {
                tracing::warn!(scope = "Inbox", item_id = %id, %error, "a filing journal still names a file it did not place");
                false
            }
        }
    }

    /// Settles the file a folder filing of the unfiled capture `item` moved or copied before it
    /// failed or crashed: moved, it goes back to the capture's inbox path; copied, the copy goes
    /// when it still equals the inbox file. A copy that differs is left as the user changed it.
    /// The journal then names no file, so no filing takes a file that later lands at that name.
    /// `false` when a file could not be settled, and the journal still names it.
    pub(super) fn settle(&self, item: &InboxItemRecord) -> bool {
        let Some(journaled) = read_journal(&self.vault, &item.id) else {
            return true;
        };
        // A link or embed filing's journal holds a copy notes refer to; it stays.
        let Some(file) = journaled
            .file
            .clone()
            .filter(|_| is_folder_filing(&journaled))
        else {
            return true;
        };
        let Some(source) = inbox_file(&item.id, item.attachment_path.as_deref()) else {
            return true;
        };
        let (left, source) = (
            vault_path(&self.vault, &file),
            vault_path(&self.vault, source),
        );
        let left_there = left.symlink_metadata().is_ok_and(|meta| meta.is_file());
        let delays = RETRY_DELAYS_MS.map(Duration::from_millis);
        if left_there && source.symlink_metadata().is_err() {
            let back = source
                .parent()
                .map_or(Ok(()), std::fs::create_dir_all)
                .and_then(|()| with_transient_retry(&delays, || rename_no_replace(&left, &source)));
            if let Err(error) = back {
                tracing::warn!(
                    scope = "Inbox",
                    item_id = %item.id,
                    %error,
                    "a capture's moved file does not go back to the inbox; the journal keeps it"
                );
                return false;
            }
            source.parent().into_iter().for_each(sync_dir);
            left.parent().into_iter().for_each(sync_dir);
            tracing::info!(scope = "Inbox", item_id = %item.id, "moved a capture's file back to the inbox");
        } else if left_there {
            match same_bytes(&left, &source) {
                Ok(true) => {
                    let removed = with_transient_retry(&delays, || std::fs::remove_file(&left));
                    if let Err(error) = removed {
                        tracing::warn!(
                            scope = "Inbox",
                            item_id = %item.id,
                            %error,
                            "a capture's left copy stays; the journal keeps it"
                        );
                        return false;
                    }
                }
                Ok(false) => tracing::warn!(
                    scope = "Inbox",
                    item_id = %item.id,
                    "a capture's left copy was changed since; it stays as a vault file"
                ),
                Err(error) => {
                    tracing::warn!(
                        scope = "Inbox",
                        item_id = %item.id,
                        %error,
                        "a capture's left copy is unreadable; the journal keeps it"
                    );
                    return false;
                }
            }
        }
        self.forget_file(&item.id)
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

/// Whether the files `a` and `b` hold the same bytes, read in step.
fn same_bytes(a: &Path, b: &Path) -> std::io::Result<bool> {
    let (a, b) = (File::open(a)?, File::open(b)?);
    if a.metadata()?.len() != b.metadata()?.len() {
        return Ok(false);
    }
    let (mut a, mut b) = (BufReader::new(a), BufReader::new(b));
    loop {
        let (left, right) = (a.fill_buf()?, b.fill_buf()?);
        let n = left.len().min(right.len());
        if n == 0 {
            return Ok(left.is_empty() && right.is_empty());
        }
        if left[..n] != right[..n] {
            return Ok(false);
        }
        a.consume(n);
        b.consume(n);
    }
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

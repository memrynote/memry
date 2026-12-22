//! One-use confirmation receipts and settlement for recoverable folder moves (#3813 Stage B).
//!
//! Never writes or reuses the OS-trash delete marker (`notes.folder_delete.v1:<path>`), because
//! that marker settles on source absence alone. Instead, [`NotesService::confirm_folder_recovery`]
//! verifies there is no stale marker, renders kept note bodies in memory before touching disk,
//! executes the verified Stage A rename ([`super::FolderRecovery::confirm`]), writes kept copies
//! exclusively inside the retained tree, and settles the database atomically under the same held
//! row lane only after every disk step is durable.

#[cfg(any(target_os = "linux", target_os = "macos"))]
use std::collections::HashMap;
#[cfg(any(target_os = "linux", target_os = "macos"))]
use std::fs::{self, File};
#[cfg(any(target_os = "linux", target_os = "macos"))]
use std::io::{self, Write};
#[cfg(any(target_os = "linux", target_os = "macos"))]
use std::path::{Component, Path};
#[cfg(any(target_os = "linux", target_os = "macos"))]
use std::sync::{Mutex, PoisonError};

#[cfg(any(target_os = "linux", target_os = "macos"))]
use memry_core::domain::notes::app_move::BeginError;
#[cfg(any(target_os = "linux", target_os = "macos"))]
use memry_core::domain::notes::folder_delete::FolderDeleteRecorded;
#[cfg(any(target_os = "linux", target_os = "macos"))]
use rustix::fs::{Mode, OFlags, mkdirat, openat};
use serde::Serialize;

use super::super::error::NotesError;
#[cfg(any(target_os = "linux", target_os = "macos"))]
use super::super::folder_move::within;
#[cfg(any(target_os = "linux", target_os = "macos"))]
use super::super::moves::disk_spelling;
use super::super::service::NotesService;
#[cfg(any(target_os = "linux", target_os = "macos"))]
use super::{FolderRecovery, FolderRecoveryError, check, keeps_case_twins};
#[cfg(any(target_os = "linux", target_os = "macos"))]
use crate::journal::folder_follow::follow_moved_journal;
#[cfg(any(target_os = "linux", target_os = "macos"))]
use crate::locks::{Locks, Refused};
use crate::session::OpenVault;
#[cfg(any(target_os = "linux", target_os = "macos"))]
use crate::vault::app_edit::Kept;
#[cfg(any(target_os = "linux", target_os = "macos"))]
use crate::vault::config::settings::JournalFollow;
#[cfg(any(target_os = "linux", target_os = "macos"))]
use crate::vault::consumer::{Applied, ChangeSource};
#[cfg(any(target_os = "linux", target_os = "macos"))]
use crate::vault::file_types::FileType;
#[cfg(any(target_os = "linux", target_os = "macos"))]
use crate::vault::journal_rename::{JournalVault, finish_journal_change};

#[cfg(any(target_os = "linux", target_os = "macos"))]
pub(super) const RECOVERY_ROOT: &str = ".memry/folder-recovery";

/// The result of deleting a folder interactively in the app: either `Deleted` (trashed and
/// settled) or `NeedsRecovery` (OS trash refused without partial loss; a one-use recovery move
/// into `recovery_root` is available under `token`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum FolderDeleteOutcome {
    Deleted,
    #[serde(rename_all = "camelCase")]
    NeedsRecovery {
        token: String,
        folder: String,
        recovery_root: String,
    },
}

/// The result of confirming a recoverable folder move: `Moved` (verified and settled), `Retained`
/// (verified at `path` but rollback/kept-copy/settlement failed; nothing settled), or `Displaced`
/// (unapproved entry observed at `path`; nothing settled).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum FolderRecoveryOutcome {
    #[serde(rename_all = "camelCase")]
    Moved { path: String },
    #[serde(rename_all = "camelCase")]
    Retained { path: String, reason: String },
    #[serde(rename_all = "camelCase")]
    Displaced { path: String },
}

/// In-memory store of one-use [`FolderRecovery`] receipts waiting for user confirmation.
#[derive(Default)]
pub(crate) struct PendingRecoveries {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    offers: Mutex<HashMap<String, FolderRecovery>>,
}

impl PendingRecoveries {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    pub(super) fn insert(&self, plan: FolderRecovery) -> String {
        let token = uuid::Uuid::new_v4().to_string();
        self.offers
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(token.clone(), plan);
        token
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    fn take(&self, token: &str) -> Option<FolderRecovery> {
        self.offers
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(token)
    }

    pub(crate) fn cancel(&self, token: &str) {
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        {
            self.offers
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .remove(token);
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        let _ = token;
    }

    pub(crate) fn clear(&self) {
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        {
            self.offers
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .clear();
        }
    }
}

impl NotesService {
    /// Drops a pending folder recovery receipt without touching disk.
    pub fn cancel_folder_recovery(&self, token: &str) {
        self.folder_recoveries.cancel(token);
    }

    /// Drops every pending folder recovery receipt, releasing open directory descriptors on vault
    /// close or switch.
    pub fn clear_folder_recoveries(&self) {
        self.folder_recoveries.clear();
    }

    /// Consumes the one-use receipt `token` after explicit user consent, moves the folder into
    /// `.memry/folder-recovery/<uuid>/<name>`, writes any kept note bodies into it, and settles
    /// the database only after every disk step is verified and durable.
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    pub fn confirm_folder_recovery(
        &self,
        open: &OpenVault,
        token: &str,
    ) -> Result<FolderRecoveryOutcome, NotesError> {
        let plan = self
            .folder_recoveries
            .take(token)
            .ok_or(NotesError::FolderRecoveryExpired)?;
        let folder = plan.folder().to_owned();
        let root = open.path.as_path();

        let notices = self.tier.identity().notices();
        let writer = self.tier.device().notes_writer(&open.vault)?;
        let held = follow_moved_journal(root, &writer, notices.as_deref());
        if held.holds(&folder) {
            return Err(NotesError::JournalFolderHeld);
        }
        Locks::of(open).refuse_folder_tree(&disk_spelling(root, &folder))?;
        let settings = JournalFollow::hold();
        let at = JournalVault {
            root,
            vault: &open.vault,
            tier: &self.tier,
        };
        if finish_journal_change(at, &settings).is_some_and(|waits| waits.holds(&folder)) {
            return Err(NotesError::JournalChangeWaits);
        }
        let exact = check(root, &folder)?;
        let rows = self.tier.rows();
        let session = rows.session_for(&open.vault)?;
        let writer = self.tier.device().notes_writer(&open.vault)?;
        let mut lane = rows.lane_of(session)?;
        let all = lane.files().list_paths()?;
        keeps_case_twins(root, &folder, exact, &all)?;
        let gone: Vec<(String, String)> = all
            .into_iter()
            .filter(|(_, at)| within(at, &folder))
            .collect();
        if gone.iter().any(|(_, at)| open.vault.excluded().covers(at)) {
            return Err(NotesError::Locked(Refused::Excluded));
        }
        for (note_id, _) in &gone {
            if writer.journal_date(note_id)?.is_some()
                || open.vault.notes().metadata(note_id.clone())?.is_none()
            {
                return Err(NotesError::MovePending(BeginError::NotANote(
                    note_id.clone(),
                )));
            }
        }
        // Hard exclusion of stale OS-trash delete markers before touching disk.
        for recorded in writer.pending_folder_deletes()? {
            match recorded {
                FolderDeleteRecorded::Delete(p)
                    if p == folder || within(&folder, &p) || within(&p, &folder) =>
                {
                    return Err(NotesError::MovePending(BeginError::Unsettled));
                }
                FolderDeleteRecorded::Unreadable(p, why)
                    if p == folder || within(&folder, &p) || within(&p, &folder) =>
                {
                    return Err(NotesError::MovePending(BeginError::Unreadable(why)));
                }
                _ => {}
            }
        }

        plan.recheck(open)?;

        // Render every kept note body in memory before moving the folder (#4251).
        let folder_prefix = format!("{folder}/");
        let mut kept_bodies: Vec<(String, String)> = Vec::new();
        for (note_id, _) in &gone {
            let Some(row) = lane.files().by_id(note_id)? else {
                continue;
            };
            if row.file_type != FileType::Markdown.as_str() || row.content_hash.is_some() {
                continue;
            }
            let taken = lane.check(&row.note_id, &row.path).is_err()
                || fs::symlink_metadata(root.join(&row.path)).is_ok();
            match self.kept_text(open, &row) {
                Ok((output, _)) => {
                    let rel = row
                        .path
                        .strip_prefix(&folder_prefix)
                        .ok_or(NotesError::InvalidFolder)?;
                    kept_bodies.push((rel.to_owned(), output));
                }
                Err(NotesError::EditKept(Kept::FileAhead)) if taken => {}
                Err(NotesError::EditKept(kept)) => {
                    return Err(NotesError::FolderKeptUnwritable(kept));
                }
                Err(error) => return Err(error),
            }
        }

        for (note_id, _) in &gone {
            self.tier.on_note_deleting(open, note_id);
        }
        let retained_path = match plan.confirm(open) {
            Ok(path) => path,
            Err(FolderRecoveryError::Refused(error)) => return Err(error),
            Err(FolderRecoveryError::Retained { path, why, .. }) => {
                return Ok(FolderRecoveryOutcome::Retained {
                    path: path.to_string_lossy().into_owned(),
                    reason: why.to_string(),
                });
            }
            Err(FolderRecoveryError::Displaced { path }) => {
                return Ok(FolderRecoveryOutcome::Displaced {
                    path: path.to_string_lossy().into_owned(),
                });
            }
            Err(FolderRecoveryError::Unresolved { .. }) => {
                return Err(NotesError::FolderRecoveryUnresolved);
            }
        };

        let retained_display = retained_path.to_string_lossy().into_owned();
        if let Err(error) = write_kept_copies(&retained_path, &kept_bodies) {
            return Ok(FolderRecoveryOutcome::Retained {
                path: retained_display,
                reason: error.to_string(),
            });
        }

        let ids: Vec<&str> = gone.iter().map(|(id, _)| id.as_str()).collect();
        if let Err(error) = lane.folder_deleted_by_app(&writer, &folder, &ids) {
            return Ok(FolderRecoveryOutcome::Retained {
                path: retained_display,
                reason: error.to_string(),
            });
        }
        for (note_id, at) in &gone {
            lane.publish(Applied::Removed {
                note_id: note_id.clone(),
                path: at.clone(),
                source: ChangeSource::App,
            });
        }
        drop(lane);
        for (note_id, _) in &gone {
            self.tier.on_note_deleted(open, note_id);
        }
        Ok(FolderRecoveryOutcome::Moved {
            path: retained_display,
        })
    }

    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    pub fn confirm_folder_recovery(
        &self,
        _open: &OpenVault,
        _token: &str,
    ) -> Result<FolderRecoveryOutcome, NotesError> {
        Err(NotesError::FolderRecoveryExpired)
    }
}

/// Writes every pre-rendered kept note copy exclusively into `retained_root`, falling back to
/// `.memry-kept-<12 hex>/` inside `retained_root` when a target path is already occupied.
#[cfg(any(target_os = "linux", target_os = "macos"))]
fn write_kept_copies(retained_root: &Path, copies: &[(String, String)]) -> io::Result<()> {
    if copies.is_empty() {
        return Ok(());
    }
    let root_dir = open_dir_nofollow(retained_root)?;
    for (rel, body) in copies {
        let segments = normal_segments(rel)?;
        match write_exclusive_under(&root_dir, &segments, body.as_bytes()) {
            Ok(()) => {}
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::AlreadyExists | io::ErrorKind::NotADirectory
                ) =>
            {
                let suffix = &uuid::Uuid::new_v4().simple().to_string()[..12];
                let fallback_name = format!(".memry-kept-{suffix}");
                mkdirat(
                    &root_dir,
                    fallback_name.as_str(),
                    Mode::RUSR | Mode::WUSR | Mode::XUSR,
                )
                .map_err(io::Error::from)?;
                let fallback_dir = open_dir_at(&root_dir, fallback_name.as_str())?;
                write_exclusive_under(&fallback_dir, &segments, body.as_bytes())?;
                fallback_dir.sync_all()?;
                root_dir.sync_all()?;
            }
            Err(error) => return Err(error),
        }
    }
    root_dir.sync_all()
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn normal_segments(rel: &str) -> io::Result<Vec<&str>> {
    let mut parts = Vec::new();
    for component in Path::new(rel).components() {
        match component {
            Component::Normal(part) => {
                let text = part
                    .to_str()
                    .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "invalid path"))?;
                parts.push(text);
            }
            _ => {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "invalid kept note path",
                ));
            }
        }
    }
    if parts.is_empty() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "empty kept note path",
        ));
    }
    Ok(parts)
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn open_dir_nofollow(path: &Path) -> io::Result<File> {
    let flags = OFlags::RDONLY
        .union(OFlags::DIRECTORY)
        .union(OFlags::NOFOLLOW)
        .union(OFlags::CLOEXEC);
    Ok(openat(rustix::fs::CWD, path, flags, Mode::empty()).map(File::from)?)
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn open_dir_at(parent: &File, name: &str) -> io::Result<File> {
    let flags = OFlags::RDONLY
        .union(OFlags::DIRECTORY)
        .union(OFlags::NOFOLLOW)
        .union(OFlags::CLOEXEC);
    Ok(openat(parent, name, flags, Mode::empty()).map(File::from)?)
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn write_exclusive_under(base: &File, segments: &[&str], bytes: &[u8]) -> io::Result<()> {
    let (file_name, dirs) = segments
        .split_last()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "empty path"))?;
    let mut current = base.try_clone()?;
    for dir in dirs {
        match mkdirat(&current, *dir, Mode::RUSR | Mode::WUSR | Mode::XUSR) {
            Ok(()) | Err(rustix::io::Errno::EXIST) => {}
            Err(error) => return Err(io::Error::from(error)),
        }
        let next = open_dir_at(&current, dir)?;
        current.sync_all()?;
        current = next;
    }
    let flags = OFlags::WRONLY
        .union(OFlags::CREATE)
        .union(OFlags::EXCL)
        .union(OFlags::NOFOLLOW)
        .union(OFlags::CLOEXEC);
    let mut file = openat(&current, *file_name, flags, Mode::RUSR | Mode::WUSR)
        .map(File::from)
        .map_err(io::Error::from)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    current.sync_all()
}

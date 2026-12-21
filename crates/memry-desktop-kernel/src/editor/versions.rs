//! The version history of a note or a journal day (Step 14d, #3531; Electron
//! `vault/notes-versions.ts` and `note-snapshots.ts`). Core keeps the versions and their rules
//! ([`memry_core::domain::note_snapshots`]); this lists, reads, deletes and restores them, and
//! keeps close versions of open notes on window close and quit.
//!
//! **Restore** replaces the note's body with the version's, through the app edit with
//! [`Precondition::Restore`], in the note's write turn: the file it replaces is kept as the
//! newest version first, and the feed keeps the document's body when it is ahead of the file,
//! so the text the user had can be restored in turn. The feed is the outside-edit feed
//! (`Origin::External`), so every open editor swaps to the restored body. The file's
//! frontmatter stays as it is: a version is a whole file, but the frontmatter carries the
//! note's id, tags and properties, whose records follow only their own edits. A locked note
//! refuses the restore (`Kept::Locked`).
//!
//! **Close versions**: the `close-snapshots` quit step keeps the file of every note an editor
//! holds as a `close` version (`createCloseSnapshots`), after the write-back's flush, so it
//! holds the last edit.

use std::cell::RefCell;
use std::sync::Arc;

use memry_core::api::errors::StorageError;
use memry_core::domain::note_snapshots::{Kept, Listed};
use memry_core::markdown::frontmatter::split_frontmatter_block;
use serde::Serialize;

use crate::notes::error::NotesError;
use crate::notes::read;
use crate::notes::service::NotesService;
use crate::notes::update::tag_keys;
use crate::notes::view::NoteView;
use crate::session::{OpenVault, Session};
use crate::shell::shutdown::{CLOSE_VERSIONS, StepFn, WRITEBACK_FLUSH, close_versions_timeout};
use crate::vault::app_edit::{Edited, Precondition};
use crate::vault::consumer::{ChangeSource, VaultTier};
use crate::vault::file_types::FileType;
use crate::vault::note_file::read_note;
use crate::vault::writeback::WriteBack;

const SCOPE: &str = "versions";

/// `SnapshotListItem`. `reason` is the stored column, which the renderer reads as
/// `SnapshotReason`; `outside_write` tells an outside-write version from the other
/// `significant` ones, which Electron never did ([`Listed::outside_write`]).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct VersionView {
    pub id: String,
    pub note_id: String,
    pub title: String,
    pub word_count: u32,
    pub reason: String,
    pub created_at: String,
    pub outside_write: bool,
}

/// `SnapshotDetail`: the version and what a restore puts in the note, which the panel previews:
/// the version's body ([`restore_body`]). Electron sent the whole file, whose frontmatter its
/// restore wrote too; this restore keeps the note's.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct VersionDetailView {
    pub id: String,
    pub note_id: String,
    pub title: String,
    pub word_count: u32,
    pub reason: String,
    pub created_at: String,
    pub outside_write: bool,
    pub file_content: String,
}

impl From<Listed> for VersionView {
    fn from(listed: Listed) -> Self {
        Self {
            word_count: u32::try_from(listed.word_count).unwrap_or(u32::MAX),
            id: listed.id,
            note_id: listed.note_id,
            title: listed.title,
            reason: listed.reason,
            created_at: listed.created_at,
            outside_write: listed.outside_write,
        }
    }
}

impl From<Kept> for VersionDetailView {
    fn from(kept: Kept) -> Self {
        let VersionView {
            id,
            note_id,
            title,
            word_count,
            reason,
            created_at,
            outside_write,
        } = kept.listed.into();
        Self {
            id,
            note_id,
            title,
            word_count,
            reason,
            created_at,
            outside_write,
            file_content: restore_body(&kept.content).to_owned(),
        }
    }
}

/// What a restore came to.
#[derive(Debug)]
pub struct Restored {
    /// The note as it reads now; `None` for a journal day, which is no note.
    pub note: Option<NoteView>,
    /// The body's `#tags` changed (`notes:tags-changed`).
    pub tags_changed: bool,
}

/// The note's versions, newest first (`notes:get-versions`).
pub fn list(open: &OpenVault, note_id: &str) -> Result<Vec<VersionView>, NotesError> {
    let listed = open.vault.versions().list(note_id)?;
    Ok(listed.into_iter().map(VersionView::from).collect())
}

/// One version (`notes:get-version`).
pub fn get(open: &OpenVault, id: &str) -> Result<Option<VersionDetailView>, NotesError> {
    Ok(open.vault.versions().get(id)?.map(VersionDetailView::from))
}

/// Deletes one version (`notes:delete-version`). True when it was there.
pub fn delete(open: &OpenVault, id: &str) -> Result<bool, NotesError> {
    Ok(open.vault.versions().delete(id)?)
}

/// Restores the version `id` (`notes:restore-version`): see the module comment.
pub fn restore(notes: &NotesService, open: &OpenVault, id: &str) -> Result<Restored, NotesError> {
    let version = open
        .vault
        .versions()
        .get(id)?
        .ok_or_else(|| NotesError::NotFound(id.to_owned()))?;
    let note_id = version.listed.note_id.as_str();
    let body = restore_body(&version.content);
    let read_body = RefCell::new(String::new());
    let edited = notes.order.run(note_id, |turn| {
        notes.save_edit(open)?.run(
            turn,
            Precondition::Restore(&notes.own_files),
            ChangeSource::Save,
            |text| {
                let split = split_frontmatter_block(text);
                *read_body.borrow_mut() = split.body.to_owned();
                Ok::<_, NotesError>(Some(format!("{}{body}", split.block.unwrap_or(""))))
            },
        )
    })?;
    if let Edited::Kept(kept) = edited {
        tracing::info!(scope = SCOPE, note_id, ?kept, "a restore was refused");
        return Err(NotesError::EditKept(kept));
    }
    Ok(Restored {
        note: read::get(open, note_id, None)?,
        tags_changed: tag_keys(&read_body.into_inner()) != tag_keys(body),
    })
}

/// What a restore of a version whose file is `content` puts in the note: its body, without the
/// frontmatter block and the byte order mark, which the note's file keeps as they are.
pub fn restore_body(content: &str) -> &str {
    split_frontmatter_block(content.strip_prefix('\u{feff}').unwrap_or(content)).body
}

/// A switch can stop the writer and release the documents during the renderer
/// flush. Neither the vault nor the original ids can be recovered at the end.
pub struct WindowClose {
    open: OpenVault,
    writeback: Arc<WriteBack>,
    ids: Vec<String>,
}

impl WindowClose {
    pub(crate) fn new(open: OpenVault, writeback: Arc<WriteBack>) -> Self {
        let ids = open_note_ids(&open);
        Self {
            open,
            writeback,
            ids,
        }
    }

    pub fn still_current(&self, session: &Session) -> bool {
        session
            .current()
            .is_some_and(|current| Arc::ptr_eq(&self.open.vault, &current.vault))
    }

    /// Consume the close once, after the last hook and the renderer's input cutoff.
    pub async fn finish(self) -> Result<(), String> {
        let keep = tokio::task::spawn_blocking(move || {
            let Self {
                open,
                writeback,
                mut ids,
            } = self;
            ids.extend(open_note_ids(&open));
            ids.sort_unstable();
            ids.dedup();
            if ids.is_empty() {
                return Ok(());
            }
            if !writeback.flush(WRITEBACK_FLUSH) {
                writeback.after_passes(move || {
                    if let Err(error) = keep_window_notes(&open, &ids) {
                        tracing::error!(scope = SCOPE, "{error}");
                    }
                });
                return Err("the close write-back ran out of time".to_owned());
            }
            keep_window_notes(&open, &ids)
        });
        tokio::time::timeout(WRITEBACK_FLUSH + CLOSE_VERSIONS, keep)
            .await
            .map_err(|_| "the close versions ran out of time".to_owned())?
            .map_err(|error| error.to_string())?
    }
}

fn keep_window_notes(open: &OpenVault, ids: &[String]) -> Result<(), String> {
    let mut failures = Vec::new();
    for id in ids {
        // A failed pass leaves the queue idle too. The persisted body mark
        // survives even a switch that stopped the write-back thread.
        match open.vault.note_files().behind_body(id) {
            Ok(false) => {
                if let Err(error) = keep_close(open, id) {
                    failures.push(format!("{id}: {error}"));
                }
            }
            Ok(true) => failures.push(format!("{id}: file behind document")),
            Err(error) => failures.push(format!("{id}: {error}")),
        }
    }
    if failures.is_empty() {
        Ok(())
    } else {
        Err(format!("close versions failed: {}", failures.join("; ")))
    }
}

/// The `close-snapshots` quit step: [`keep_close_versions`] for the open vault, within what is
/// left of the quit, at most [`close_versions_timeout`] of it. Best effort, as Electron's
/// `createCloseSnapshots`: a failure or a timeout is logged and the step succeeds, since a
/// failed step ends the sequence before the steps behind it (the sync runtime's stop and final
/// push), and the timeout leaves them the rest. The versions a timeout cuts short go on being
/// kept beside them.
pub fn close_step(session: Session, tier: Arc<VaultTier>) -> StepFn {
    Arc::new(move |_, deadline| {
        let (session, tier) = (session.clone(), tier.clone());
        Box::pin(async move {
            let keep = tokio::task::spawn_blocking(move || {
                let Some(open) = session.current() else {
                    return 0;
                };
                match tier.writeback_for(&open.vault) {
                    Some(writeback) => {
                        let ids = open_note_ids(&open);
                        keep_written_close_notes(open, ids, &writeback)
                    }
                    None => keep_close_versions(&open),
                }
            });
            let timeout = close_versions_timeout(deadline.remaining());
            match tokio::time::timeout(timeout, keep).await {
                Ok(Ok(_)) => {}
                Ok(Err(error)) => {
                    tracing::error!(scope = SCOPE, "the close versions failed: {error}");
                }
                Err(_) => tracing::warn!(scope = SCOPE, "the close versions ran out of time"),
            }
            Ok(())
        })
    })
}

/// A timed-out flush may leave a note's file behind its last edit. Defer those versions
/// with the same vault's write-back instead of taking a stale snapshot.
fn keep_written_close_notes(open: OpenVault, ids: Vec<String>, writeback: &WriteBack) -> usize {
    let pending = writeback.pending();
    let (later, now): (Vec<_>, Vec<_>) = ids.into_iter().partition(|id| pending.contains(id));
    let kept = keep_close_notes(&open, &now);
    if !later.is_empty() {
        writeback.after_passes(move || {
            keep_close_notes(&open, &later);
        });
    }
    kept
}

/// Keeps the file of every note an editor holds as a `close` version; the number kept. The
/// editor is never built here (that reads the device identity, which a locked keychain
/// refuses): with none built, no note is open. A note that fails is logged by id and the
/// rest still run.
pub fn keep_close_versions(open: &OpenVault) -> usize {
    keep_close_notes(open, &open_note_ids(open))
}

/// The notes an editor holds, none while no editor is built.
fn open_note_ids(open: &OpenVault) -> Vec<String> {
    open.vault
        .built_editor()
        .map_or_else(Vec::new, |editor| editor.open_note_ids())
}

fn keep_close_notes(open: &OpenVault, note_ids: &[String]) -> usize {
    let mut kept = 0;
    for note_id in note_ids {
        match keep_close(open, note_id) {
            Ok(true) => kept += 1,
            Ok(false) => {}
            Err(error) => {
                tracing::error!(scope = SCOPE, note_id, "no close version was kept: {error}")
            }
        }
    }
    if kept > 0 {
        tracing::info!(scope = SCOPE, kept, "close versions kept");
    }
    kept
}

fn keep_close(open: &OpenVault, note_id: &str) -> Result<bool, String> {
    let row = open.vault.note_files().by_id(note_id);
    let Some(row) = row.map_err(|error| error.to_string())? else {
        return Ok(false);
    };
    if row.file_type != FileType::Markdown.as_str() {
        return Ok(false);
    }
    let file = read_note(&open.path, &row.path).map_err(|error| error.to_string())?;
    let Some(file) = file else { return Ok(false) };
    open.vault
        .versions()
        .keep_close(note_id, &file.raw)
        .map_err(|error: StorageError| error.to_string())
}

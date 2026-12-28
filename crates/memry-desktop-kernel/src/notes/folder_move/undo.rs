//! Rollback helpers for a folder move that did not finish, under the rows' lane.

use std::fs;
use std::path::{Component, Path};

use memry_core::api::notes_write::NotesWriter;
use memry_core::domain::notes::app_move::AppMoved;

use super::Carried;
use crate::notes::error::SCOPE;
use crate::vault::app_move::on_disk;
use crate::vault::consumer::identity::{IdentityCtx, NoteIdentity};
use crate::vault::consumer::rows::Lane;
use crate::vault::consumer::{Applied, MoveKind};
use crate::vault::move_dir::IncompleteRollback;
use crate::vault::move_journal::STAGING_PREFIX;

/// What a move that did not happen undoes, under the lane.
pub(super) struct Undo<'a, 'l> {
    pub(super) lane: &'a mut Lane<'l>,
    pub(super) writer: &'a NotesWriter,
    pub(super) root: &'a Path,
}

impl Undo<'_, '_> {
    /// Forgets the folder's and each note's record of the move.
    pub(super) fn forget(&mut self, (from, to): (&str, &str), moves: &[(&str, AppMoved<'_>)]) {
        if let Err(error) = self.lane.forget_folder_move(self.writer, from, to) {
            tracing::warn!(
                scope = SCOPE,
                "the record of an undone folder move waits for the next open: {error}"
            );
        }
        for (note_id, moved) in moves {
            if let Err(error) =
                self.lane
                    .forget_move(self.writer, note_id, moved.old_path, moved.new_path)
            {
                tracing::warn!(
                    scope = SCOPE,
                    note_id,
                    "the record of an undone folder move waits for the next open: {error}"
                );
            }
        }
    }

    /// A rollback that left files in the visible `<name> (incomplete move)` folder: each note
    /// whose file waits there follows it, so the file is not taken for a new note and the note
    /// for a removed one. What waits in the hidden staging folder is put back by the next
    /// open's sweep, its rows untouched.
    pub(super) fn keep_aside(
        &mut self,
        ctx: &IdentityCtx<'_>,
        identity: &dyn NoteIdentity,
        from: &str,
        carried: &[Carried],
        incomplete: &IncompleteRollback,
    ) {
        let visible = incomplete.kept.iter().filter(|kept| {
            kept.file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| !name.starts_with(STAGING_PREFIX))
        });
        let Some(kept) = visible.filter_map(|kept| vault_rel(self.root, kept)).next() else {
            return;
        };
        for note in carried {
            if fs::symlink_metadata(on_disk(self.root, &note.old)).is_ok() {
                continue;
            }
            let new = format!("{kept}{}", &note.old[from.len()..]);
            if fs::symlink_metadata(on_disk(self.root, &new)).is_err() {
                continue;
            }
            let keeps_kind = identity
                .keeps_kind(ctx, &note.note_id, &new)
                .unwrap_or(false);
            let moved = AppMoved {
                old_path: &note.old,
                new_path: &new,
                title: None,
                keeps_kind,
            };
            match self
                .lane
                .move_by_app(self.writer, &note.note_id, moved.at(self.root))
            {
                Ok(()) => self.lane.publish(Applied::Renamed {
                    note_id: note.note_id.clone(),
                    old_path: note.old.clone(),
                    new_path: new,
                    kind: MoveKind::Moved,
                }),
                Err(error) => tracing::error!(
                    scope = SCOPE,
                    note_id = note.note_id,
                    "a note whose file a failed folder move left aside did not follow it: {error}"
                ),
            }
        }
    }
}

/// `path` under `root`, vault-relative with `/`; `None` for one that is not, or not UTF-8.
fn vault_rel(root: &Path, path: &Path) -> Option<String> {
    let segments: Option<Vec<&str>> = path
        .strip_prefix(root)
        .ok()?
        .components()
        .map(|component| match component {
            Component::Normal(name) => name.to_str(),
            _ => None,
        })
        .collect();
    segments.map(|segments| segments.join("/"))
}

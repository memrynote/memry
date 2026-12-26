//! One write-back pass for one note; the rules are the module invariants.

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use memry_core::api::errors::StorageError;
use memry_core::api::vault::Vault;
use memry_core::domain::app_settings::AppSettings;
use memry_core::domain::note_files::{self, StampMark};
use memry_core::domain::note_pulled_marks::PulledMark;
use memry_core::domain::note_snapshots;
use memry_core::domain::note_status::file_debt;
use memry_core::domain::write_back::Fork;
use memry_core::markdown::frontmatter::split_frontmatter_block;
use memry_core::seams::secure_store::SecureStore;
use memry_core::storage::nested_tx;

use super::output::{Over, output_over};
use super::place::{PARKED, Patch, header_tags_of, moves, owed_aliases};
use crate::attachments;
use crate::locks::Locks;
use crate::notes::properties::text_values;
use crate::sync::attachments::place_after_write;
use crate::vault::app_edit::OwnFiles;
use crate::vault::consumer::rows::{RowError, RowOwner, RowSession, RowStat, now_ms};
use crate::vault::consumer::{Applied, ChangeSource};
use crate::vault::file_types::FileType;
use crate::vault::hash::content_hash;
use crate::vault::note_file::{
    NoteFileError, large_file_class, read_note, record_large_file, write_note_over_checked,
    write_note_over_guarded,
};
use crate::vault::watch::EchoGuard;

/// What a pass came to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    /// The file now holds the body. `version_kept` when the replaced file was kept first.
    /// `replaced_outside` when the write replaced an outside edit the consumer read
    /// ([`OwnFiles`]), which a version holds: the signal to tell the user. `version_kept` alone
    /// is also true for the app's own write of ten words or more, and for a file of an earlier
    /// run.
    Wrote {
        hash: String,
        version_kept: bool,
        replaced_outside: bool,
    },
    /// The file already holds the body, byte for byte.
    Unchanged,
    Kept(Keep),
    /// The pass could not finish (a read or a write failed); the file is as it was, unless
    /// the reason says the row was not recorded after the write.
    Failed(String),
    /// The pass cannot finish, and runs of it fail the same way until the note, its file or the
    /// app changes: a body that does not read, a file that does not serialize, no path for a first
    /// file, a pass that panicked. Told as a failed write, and not retried on its own.
    Broken(String),
    /// The file's frontmatter does not parse: its block is bytes the document does not hold,
    /// so the file is never written over, and no later pass writes it until the file is fixed
    /// (#3750). The user is told, as for a failure.
    FrontmatterUnreadable(String),
}

/// Why the file was kept as it is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Keep {
    /// The vault session of this pass is over.
    Closed,
    /// No row names the note's file, and none was made: the note is gone, or the open walk
    /// has not ended (`unfiled`).
    NoRow,
    /// The path of a day's first file is taken (`unfiled`).
    PathTaken,
    /// A day's first file is not named now: the vault's settings cannot be read, or a journal
    /// setting change or a moved journal folder holds the days (`unfiled`).
    DayWaits,
    NotMarkdown,
    /// The row names a file that is not there.
    NoFile,
    /// The row has no hash: the document is not known to hold the file.
    NotRead,
    /// The file differs from its row's hash, or changed while the write ran.
    FileChanged,
    /// The file holds an edit the document did not take (owed or refused).
    FileAhead,
    /// The note's server body has not been pulled.
    BodyNotPulled,
    /// Writing would lose content; the nodes the schema cannot build, when those are it.
    NotRepresentable(Vec<String>),
    /// The body forked: writing it would wipe or cut the file. Logged as an error.
    Forked(Fork),
    /// No live note by that id.
    NoNote,
}

/// Everything a pass needs, for one vault session.
pub struct Pass {
    pub(crate) root: PathBuf,
    pub(crate) vault: Arc<Vault>,
    pub(crate) rows: Arc<RowOwner>,
    pub(crate) session: RowSession,
    pub(crate) echo: Arc<EchoGuard>,
    pub(crate) settings: Option<AppSettings>,
    /// What the write-back and the app's other writers wrote this run, and the outside edits the
    /// consumer read.
    pub(super) own_files: Arc<OwnFiles>,
    /// Reaches the notes writer, for a pulled place's move (`place`).
    pub(super) store: Arc<dyn SecureStore>,
    /// The days whose file a pass left off its date's path this session, logged once
    /// (`day_place`).
    pub(super) refused_days: Mutex<HashSet<String>>,
}

impl Pass {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        root: PathBuf,
        vault: Arc<Vault>,
        rows: Arc<RowOwner>,
        session: RowSession,
        echo: Arc<EchoGuard>,
        settings: Option<AppSettings>,
        own_files: Arc<OwnFiles>,
        store: Arc<dyn SecureStore>,
    ) -> Self {
        Self {
            root,
            vault,
            rows,
            session,
            echo,
            settings,
            own_files,
            store,
            refused_days: Mutex::default(),
        }
    }

    /// Writes the note's body to its file, or says why the file was kept.
    pub fn run(&self, note_id: &str) -> Outcome {
        self.run_checked(note_id, &mut || {})
    }

    /// [`Pass::run`] with a hook that runs after the new file is written aside and before the
    /// checks ahead of its rename, or before a first file is created (`unfiled`), so a test can
    /// edit or move the file in that window.
    #[doc(hidden)]
    pub fn run_checked(&self, note_id: &str, between: &mut dyn FnMut()) -> Outcome {
        let mut lane = match self.rows.lane_of(self.session) {
            Ok(lane) => lane,
            Err(RowError::Busy) => return Outcome::Failed(RowError::Busy.to_string()),
            Err(_) => return Outcome::Kept(Keep::Closed),
        };
        // The row's stamp and its log mark: taken before the body is read, so an edit made
        // after the read is after the stamp and the note stays behind its body (`reconcile`).
        let read_at = now_ms();
        let read_mark = match self.vault.write_back().body_mark(note_id) {
            Ok(mark) => StampMark::At(mark),
            Err(error) => return Outcome::Failed(format!("the body's log mark: {error}")),
        };
        // A pulled change: settled only once the file took it, so every stop before (and a quit)
        // leaves the mark to the next pass; every drop is of this read, never of a later pull's.
        let held = match self.held_mark(note_id) {
            Ok(held) => held,
            Err(why) => return Outcome::Failed(why),
        };
        let row = match lane.files().by_id(note_id) {
            Ok(Some(row)) => row,
            Ok(None) => {
                let outcome = self.file_unfiled(&mut lane, note_id, (read_at, read_mark), between);
                // The first file takes the record's place and frontmatter.
                if matches!(outcome, Outcome::Wrote { .. } | Outcome::Unchanged) {
                    self.forget_pulled(note_id, held.as_ref());
                }
                return outcome;
            }
            Err(error) => return Outcome::Failed(format!("note_files: {error}")),
        };
        if row.file_type != FileType::Markdown.as_str() {
            return self.place_landed_file(&mut lane, &row, held.as_ref());
        }
        // A large file owing its record's aliases gets its `aliases` key alone (`owed`).
        if row.content_hash.is_none()
            && let Some(outcome) =
                self.owed_large(&mut lane, note_id, &row, (read_at, read_mark), between)
        {
            return outcome;
        }
        let Some(row_hash) = row.content_hash.clone() else {
            return Outcome::Kept(Keep::NotRead);
        };
        let file = match read_note(&self.root, &row.path) {
            Ok(Some(file)) => file,
            Ok(None) => {
                self.forget_pulled(note_id, held.as_ref());
                return Outcome::Kept(Keep::NoFile);
            }
            Err(error) => return Outcome::Failed(format!("the file could not be read: {error}")),
        };
        if file.hash != row_hash {
            return Outcome::Kept(Keep::FileChanged);
        }
        // A live day's file stands at its date's path (`day_place`, #5786).
        let day_place = self.place_day(&mut lane, &row);
        // A parked mark ([`PARKED`]) waits for the next pull.
        let mark = held.clone().filter(|mark| mark.failed < PARKED);
        let snapshot = if mark.is_some() {
            // A newer pull can remove the status during placement. Its debt must never
            // authorize the earlier record's status through the unguarded patch.
            self.vault.db_handle().read_blocking(|conn| {
                let tx = nested_tx::begin(conn).map_err(|error| StorageError::Failed {
                    what: format!("write-back snapshot: {error}"),
                })?;
                Ok((
                    note_files::placed(&tx, note_id)?,
                    file_debt::read(&tx, note_id)?,
                    file_debt::conflict(&tx, note_id)?,
                ))
            })
        } else {
            let files = lane.files();
            files
                .owed_task_status(note_id)
                .and_then(|pending| Ok((None, pending, files.conflicted_task_status(note_id)?)))
        };
        let (record, pending, conflict) = match snapshot {
            Ok(inputs) => inputs,
            Err(error) => return Outcome::Failed(format!("write-back inputs: {error}")),
        };
        if record.is_none() {
            self.forget_pulled(note_id, mark.as_ref());
        }
        let pulled = mark.zip(record);
        // The mark a pass that keeps the file leaves, so the pass after the wait (a body not
        // pulled yet, #5509) still gives the file the pulled change; a pass that wrote it
        // settles it, unless a failed move is to be tried again.
        let mut waiting = pulled.as_ref().map(|(mark, _)| mark.clone());
        let mut move_again = false;
        // A file owing its record's aliases (`owed`) gets them from a pull's patch, or alone.
        let owed = match pulled {
            Some(_) => None,
            None => match self.owed_record(note_id) {
                Ok(owed) => owed,
                Err(why) => return Outcome::Failed(why),
            },
        };
        let pays =
            owed.is_some() || (pulled.as_ref()).is_some_and(|(_, record)| record.aliases.is_some());
        // A conflict always protects the file. Otherwise only a concrete task status
        // needs admission: a winning removal or retype belongs to the pulled patch.
        let task_status = pending
            .as_ref()
            .filter(|owed| owed.value.is_some())
            .map(|owed| owed.name().to_owned());
        let protected_status = conflict.is_none() && task_status.is_some();
        let preserve = conflict.or(task_status);
        let wait = |waiting: Option<PulledMark>, move_again: bool, outcome: Outcome| {
            let wrote = matches!(outcome, Outcome::Wrote { .. } | Outcome::Unchanged);
            if wrote && pays {
                self.paid(note_id);
            }
            // A deleted note's mark goes: one that comes back is pulled again.
            if outcome == Outcome::Kept(Keep::NoNote) {
                self.forget_pulled(note_id, held.as_ref());
            } else if let Some(mark) = waiting.filter(|_| wrote && !move_again) {
                self.settle_pulled(note_id, &mark, protected_status);
            }
            outcome
        };
        let mut moved = day_place.is_some();
        let mut path = day_place.unwrap_or_else(|| row.path.clone());
        // A day's path is its date's (`day_place`): a pulled record never places it.
        let places = pulled
            .as_ref()
            .zip(waiting.as_mut())
            .filter(|((mark, record), _)| record.date.is_none() && moves(mark));
        if let Some(((mark, record), waiting)) = places {
            let folder = record.folder_path.as_deref().unwrap_or("");
            let title = record.title.as_str();
            let rename = (mark.title_before.as_deref() != Some(title)).then_some(title);
            match self.place(&mut lane, &row, folder, rename, None) {
                Ok(Some(new)) => (path, moved) = (new, true),
                Ok(None) => {}
                // The file and its row stay where they were, and the body is written there: a
                // move that cannot happen never holds the file back from the note's edits.
                Err(why) => {
                    move_again = self.retry_pulled(note_id, waiting, &why);
                }
            }
        }
        let pulled = pulled.as_ref().map(|(_, record)| record);
        let patch = pulled.map(|record| Patch {
            record,
            types: self.property_types(),
            preserve_property: preserve.as_deref(),
        });
        let made = (&*self.vault, self.settings.as_ref(), self.root.as_path());
        let output = match output_over(made, note_id, &path, &file, Over::OnDisk, patch.as_ref()) {
            Ok(output) => match &owed {
                Some(record) => owed_aliases(output, record),
                None => Ok(output),
            },
            Err(outcome) => return wait(waiting, move_again, outcome),
        };
        let base_output = match output {
            Ok(output) => output,
            Err(why) => return wait(waiting, move_again, Outcome::Failed(why)),
        };
        let task = match self.task_projection(note_id, &path, &file, &base_output, pending) {
            Ok(task) => task,
            Err(error) => {
                tracing::warn!(
                    scope = "vault_writeback",
                    note_id,
                    "task-only projection kept: {error}"
                );
                None
            }
        };
        let output = task
            .as_ref()
            .map_or(base_output.as_str(), |it| it.output.as_str());
        let patched = pulled.is_some()
            && split_frontmatter_block(&file.raw).block != split_frontmatter_block(output).block;
        // Electron's `applyUpsert` sends a `sync` `notes:updated` for every pulled place or
        // frontmatter it gives the file.
        let source = if moved || patched {
            ChangeSource::Sync
        } else if output != base_output {
            ChangeSource::AppEdit
        } else {
            ChangeSource::App
        };
        if output == file.raw {
            let stat = RowStat {
                file_type: FileType::Markdown,
                size: file.raw.len() as u64,
                content_hash: Some(row_hash.clone()),
                file_hash: Some(row_hash),
            };
            if let Err(error) = lane.put_as_of(note_id, &path, stat, (read_at, read_mark)) {
                // The file is right; the note is behind once more on the next open, whose
                // pass finds it unchanged again.
                tracing::warn!(
                    scope = "vault_writeback",
                    note_id,
                    "the row was not stamped: {error}"
                );
            }
            if let Some(task) = task.as_ref() {
                self.task_projected(note_id, &file.hash, task);
            }
            if moved {
                lane.publish(Applied::Changed {
                    note_id: note_id.to_owned(),
                    path,
                    content_hash: Some(file.hash),
                    source,
                });
            }
            return wait(waiting, move_again, Outcome::Unchanged);
        }
        let hash = content_hash(output);
        let kept = self.keep_replaced(
            note_id,
            &file.raw,
            &file.hash,
            output,
            patched || output != base_output,
        );
        let (version_kept, replaced_outside) = match kept {
            Ok(kept) => kept,
            Err(error) => {
                return wait(
                    waiting,
                    move_again,
                    Outcome::Failed(format!("no version of the replaced file was kept: {error}")),
                );
            }
        };
        // Until the pass ends: the row names the old bytes until it is stamped below.
        let _writing = self.own_files.writing(note_id, &hash);
        // A locked note's document takes only another device's edits (the core refuses local
        // ones), so its write-back goes through the lock, and its text becomes the baseline.
        let written = self.echo.writing(&path, &hash, || {
            if let Some(task) = task.as_ref().filter(|task| task.guarded) {
                let files = self.vault.note_files();
                let excluded = self.vault.excluded();
                write_note_over_guarded(&self.root, &path, output, &file.hash, between, || {
                    // Keep the writer and rule read guards until the checked rename finishes.
                    let current = files
                        .task_status_commit(note_id, &path, &task.owed, (&file.hash, &hash))
                        .map_err(std::io::Error::other)?
                        .ok_or(NoteFileError::ChangedUnderWrite)?;
                    let allowed = excluded
                        .permit_write(&path)
                        .ok_or(NoteFileError::ChangedUnderWrite)?;
                    Ok((current, allowed))
                })
            } else {
                Locks::new(&self.root, &self.vault).write_through(&path, output, || {
                    write_note_over_checked(&self.root, &path, output, &file.hash, between)
                })
            }
        });
        match written {
            // A writer of bytes the run did not write may still be writing the file replaced.
            Ok(replaced) if !self.own_files.ours(note_id, &file.hash) => {
                let told = Applied::OutsideEditKept {
                    note_id: note_id.to_owned(),
                    path: path.clone(),
                };
                replaced.keep_late_writes(&self.vault, &self.rows, note_id, told);
            }
            Ok(_) => {}
            Err(NoteFileError::ChangedUnderWrite) => {
                return wait(waiting, move_again, Outcome::Kept(Keep::FileChanged));
            }
            Err(error) => {
                return wait(
                    waiting,
                    move_again,
                    Outcome::Failed(format!("the file was not written: {error}")),
                );
            }
        }
        // An attachment rename the body carries moves the file on this device too (#1714).
        attachments::reconcile_renames(&self.root, &self.vault, note_id, &file.raw, output);
        // A download that landed before this body moves where the body links it.
        place_after_write(&self.root, &self.vault.db_handle(), note_id);
        // A body grown past the class (typed, merged) makes the note a large file: the editor
        // stops taking edits, as Electron's write-back degrades the note. Recorded before the
        // row, so a row write that fails leaves no large file the editor still takes edits of.
        record_large_file(lane.files(), note_id, large_file_class(output).is_some());
        self.own_files.wrote_back(note_id, &hash);
        let stat = RowStat {
            file_type: FileType::Markdown,
            size: output.len() as u64,
            content_hash: Some(hash.clone()),
            file_hash: Some(hash.clone()),
        };
        if let Err(error) = lane.put_as_of(note_id, &path, stat, (read_at, read_mark)) {
            // The file holds the document's body and the row the old hash, so the next pass
            // reads it as an outside edit and keeps it. The feed (12e-3b) reads it back
            // `Unchanged` and records the hash; until then the file only waits.
            return wait(
                waiting,
                move_again,
                Outcome::Failed(format!("the file was written, its row was not: {error}")),
            );
        }
        if let Some(record) = pulled.filter(|_| patched) {
            let preserve = preserve.as_deref().map(|name| {
                let value = patch
                    .as_ref()
                    .and_then(|patch| text_values(output, &patch.types))
                    .and_then(|mut values| values.shift_remove(name));
                (name, value)
            });
            self.wrote_pulled(note_id, record, preserve);
            if record.date.is_some()
                && let Err(error) = lane.files().file_tags_seen(note_id, &record.tags)
            {
                tracing::warn!(
                    scope = "vault_writeback",
                    note_id,
                    "the day's tag baseline did not move: {error}"
                );
            }
        }
        // A sync update can land in the record while a file is written. This acknowledgement
        // never mirrors the status and only pays the exact generation/value that landed.
        if let Some(task) = task.as_ref() {
            self.task_projected(note_id, &hash, task);
        }
        lane.publish(Applied::Changed {
            note_id: note_id.to_owned(),
            path: path.clone(),
            content_hash: Some(hash.clone()),
            source,
        });
        if patched && header_tags_of(&file.raw) != header_tags_of(output) {
            lane.publish(Applied::TagsPulled {
                note_id: note_id.to_owned(),
            });
        }
        // The one signal of outside text a version holds now: never `version_kept`, which the
        // app's own writes raise too.
        if replaced_outside {
            lane.publish(Applied::OutsideEditKept {
                note_id: note_id.to_owned(),
                path,
            });
        }
        wait(
            waiting,
            move_again,
            Outcome::Wrote {
                hash,
                version_kept,
                replaced_outside,
            },
        )
    }

    /// Keeps the file a write replaces when the write changes bytes the document does not hold
    /// ([`replaces_unheld_bytes`]) and the file is not what this run wrote last for the note
    /// (this write-back, or another writer of the app: [`OwnFiles`]), or, when it is, when the
    /// body moves by ten words or more
    /// ([`note_snapshots::is_significant`], Electron's `keepVersionBeforeWriteback`). Answers
    /// whether a version was written, and whether the replaced bytes are an outside edit the
    /// consumer read (then a version holds them, newly kept or kept before). An error stops the write: the
    /// replaced file is the only copy of those bytes.
    fn keep_replaced(
        &self,
        note_id: &str,
        raw: &str,
        hash: &str,
        output: &str,
        pulled_frontmatter: bool,
    ) -> Result<(bool, bool), String> {
        if !replaces_unheld_bytes(raw, output) {
            return Ok((false, false));
        }
        let ours = self.own_files.ours(note_id, hash);
        let body = split_frontmatter_block(raw).body;
        // A pulled frontmatter rewrite always keeps the file it replaces first (#5309).
        if ours
            && !pulled_frontmatter
            && !note_snapshots::is_significant(body, split_frontmatter_block(output).body)
        {
            return Ok((false, false));
        }
        // Bytes the run did not write are an outside edit the body took, or a file of an
        // earlier run: kept as an outside write, they rotate only significant versions, as the
        // consumer's and the lock's outside keeps do (#4250).
        let write_back = self.vault.write_back();
        let kept = if ours {
            write_back.keep_replaced(note_id, raw, body)
        } else {
            write_back.keep_outside_write(note_id, raw, body)
        };
        let outside = !ours && self.own_files.is_outside(note_id, hash);
        Ok((kept.map_err(|error| error.to_string())?, outside))
    }
}

/// Whether writing `output` over `raw` changes bytes the document does not hold: the body as
/// the file spells it, or the frontmatter block, which the document holds only the `writing`
/// data of.
pub(super) fn replaces_unheld_bytes(raw: &str, output: &str) -> bool {
    let (old, new) = (
        split_frontmatter_block(raw),
        split_frontmatter_block(output),
    );
    old.block != new.block || old.body != new.body
}

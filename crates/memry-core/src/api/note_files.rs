//! `NoteFiles`: path identity and file state of the vault's files, for the
//! desktop vault tier (Step 12). Reached from
//! [`crate::api::vault::Vault::note_files`]. Not exported over UniFFI: iOS keeps
//! no files of its own to track.
//!
//! The rules (path format, no case folding, hash ownership) are in
//! [`crate::domain::note_files`]. Every method blocks; the shell runs them in
//! `spawn_blocking`.

use std::collections::{BTreeMap, BTreeSet, HashSet};
#[cfg(feature = "markdown")]
use std::sync::MutexGuard;

#[cfg(feature = "markdown")]
use rusqlite::Connection;

use serde_json::{Map, Value};

use crate::api::errors::StorageError;
use crate::domain::folder_disk_seen;
use crate::domain::inbox::queries::FiledVoice;
use crate::domain::note_files::{self, FiledTextFile, NoteFile, NoteFileStat, StampMark};
use crate::domain::note_list::{self, ListedNote, NoteListPage, NoteListQuery};
use crate::domain::note_pulled_marks;
use crate::domain::note_status::file_debt::{self, OwedStatus};
use crate::domain::notes;
use crate::domain::notes::local_only::{self, LocalOnlyChange};
use crate::domain::properties;
use crate::domain::{owed_file_aliases, owed_file_body};
use crate::storage::{Db, nested_tx};

mod batch;
mod folder;

/// A task projection's checked commit holds the writer until its rename finishes.
#[cfg(feature = "markdown")]
pub struct TaskStatusCommit<'a> {
    _writer: MutexGuard<'a, Connection>,
}

pub struct NoteFiles {
    db: Db,
}

impl NoteFiles {
    pub(crate) fn over(db: Db) -> Self {
        Self { db }
    }

    pub fn by_path(&self, path: &str) -> Result<Option<NoteFile>, StorageError> {
        let path = path.to_owned();
        self.db
            .read_blocking(move |conn| note_files::by_path(conn, &path))
    }

    /// The voice capture filed to `path`, when one was.
    pub fn filed_voice(&self, path: &str) -> Result<Option<FiledVoice>, StorageError> {
        let path = path.to_owned();
        self.db
            .read_blocking(move |conn| crate::domain::inbox::queries::filed_voice(conn, &path))
    }

    /// The attachment the live note `note_id` names as its own file ([`notes::own_file`]): a
    /// file note synced from another device has one before its bytes download.
    pub fn own_file(&self, note_id: &str) -> Result<Option<String>, StorageError> {
        let note_id = note_id.to_owned();
        self.db
            .read_blocking(move |conn| notes::own_file(conn, &note_id))
    }

    pub fn by_id(&self, note_id: &str) -> Result<Option<NoteFile>, StorageError> {
        let note_id = note_id.to_owned();
        self.db
            .read_blocking(move |conn| note_files::by_id(conn, &note_id))
    }

    pub fn upsert_stat(&self, stat: NoteFileStat) -> Result<(), StorageError> {
        self.upsert_stats(std::slice::from_ref(&stat))
    }

    /// [`note_files::upsert_stats`]: every row or none, in one transaction.
    pub fn upsert_stats(&self, stats: &[NoteFileStat]) -> Result<(), StorageError> {
        self.db
            .call_blocking(move |conn| note_files::upsert_stats(conn, stats))
    }

    /// [`note_files::upsert_stats_as`] of one row.
    pub fn upsert_stat_as(&self, stat: NoteFileStat, mark: StampMark) -> Result<(), StorageError> {
        self.db.call_blocking(move |conn| {
            note_files::upsert_stats_as(conn, std::slice::from_ref(&stat), mark)
        })
    }

    /// [`note_files::upsert_stats_as`] of rows each stamped with its own mark: every row or
    /// none, in one transaction.
    pub fn upsert_stats_marked(
        &self,
        rows: &[(NoteFileStat, StampMark)],
    ) -> Result<(), StorageError> {
        self.db.call_blocking(move |conn| {
            let failed = |error: rusqlite::Error| StorageError::Failed {
                what: format!("could not write the rows: {error}"),
            };
            let tx = nested_tx::begin(conn).map_err(failed)?;
            for (stat, mark) in rows {
                note_files::upsert_stats_as(&tx, std::slice::from_ref(stat), *mark)?;
            }
            tx.commit().map_err(failed)
        })
    }

    /// [`note_files::refresh_stat`].
    pub fn refresh_stat(&self, stat: NoteFileStat) -> Result<(), StorageError> {
        self.db
            .call_blocking(move |conn| note_files::refresh_stat(conn, &stat))
    }

    /// [`note_files::set_hash`].
    pub fn set_hash(&self, note_id: &str, content_hash: Option<&str>) -> Result<(), StorageError> {
        let (note_id, hash) = (note_id.to_owned(), content_hash.map(str::to_owned));
        self.db
            .call_blocking(move |conn| note_files::set_hash(conn, &note_id, hash.as_deref()))
    }

    /// [`note_files::set_file_hash`].
    pub fn set_file_hash(
        &self,
        note_id: &str,
        file_hash: Option<&str>,
    ) -> Result<(), StorageError> {
        let (note_id, hash) = (note_id.to_owned(), file_hash.map(str::to_owned));
        self.db
            .call_blocking(move |conn| note_files::set_file_hash(conn, &note_id, hash.as_deref()))
    }

    pub fn rename_path(&self, note_id: &str, new_path: &str) -> Result<(), StorageError> {
        let (note_id, new_path) = (note_id.to_owned(), new_path.to_owned());
        self.db
            .call_blocking(move |conn| note_files::rename_path(conn, &note_id, &new_path))
    }

    pub fn rename_prefix(&self, old_dir: &str, new_dir: &str) -> Result<usize, StorageError> {
        let (old_dir, new_dir) = (old_dir.to_owned(), new_dir.to_owned());
        self.db
            .call_blocking(move |conn| note_files::rename_prefix(conn, &old_dir, &new_dir))
    }

    pub fn remove(&self, note_id: &str) -> Result<bool, StorageError> {
        let note_id = note_id.to_owned();
        self.db
            .call_blocking(move |conn| note_files::remove(conn, &note_id))
    }

    /// Whether the note's file holds a body its document has not taken
    /// ([`crate::domain::owed_file_body`]).
    pub fn owes_file_body(&self, note_id: &str) -> Result<bool, StorageError> {
        let note_id = note_id.to_owned();
        self.db
            .read_blocking(move |conn| owed_file_body::owes(conn, &note_id))
    }

    /// Whether the note's server body is still to be pulled ([`crate::sync::body_debt`]): a file
    /// it owes cannot be taken before.
    pub fn server_body_owed(&self, note_id: &str) -> Result<bool, StorageError> {
        let note_id = note_id.to_owned();
        self.db
            .read_blocking(move |conn| crate::sync::body_debt::is_owed(conn, &note_id))
    }

    /// Whether the note's document has anything on this device: an update or a snapshot
    /// ([`crate::crdt::update_log::has_rows`]). A document with none holds no body.
    pub fn has_document(&self, note_id: &str) -> Result<bool, StorageError> {
        let note_id = note_id.to_owned();
        self.db
            .read_blocking(move |conn| crate::crdt::update_log::has_rows(conn, &note_id))
    }

    /// Which of `note_ids` still owe their server body ([`Self::server_body_owed`]), in one read.
    pub fn server_bodies_owed(&self, note_ids: &[String]) -> Result<HashSet<String>, StorageError> {
        let note_ids = note_ids.to_vec();
        self.db.read_blocking(move |conn| {
            let mut owed = HashSet::new();
            for note_id in note_ids {
                if crate::sync::body_debt::is_owed(conn, &note_id)? {
                    owed.insert(note_id);
                }
            }
            Ok(owed)
        })
    }

    /// Every live note that owes its file body, in id order.
    pub fn owed_file_bodies(&self) -> Result<Vec<String>, StorageError> {
        self.db.read_blocking(owed_file_body::list)
    }

    /// The document took the file (or the file no longer matters): the note no
    /// longer owes it. True when there was a marker.
    pub fn clear_owed_file_body(&self, note_id: &str) -> Result<bool, StorageError> {
        let note_id = note_id.to_owned();
        self.db
            .call_blocking(move |conn| owed_file_body::clear(conn, &note_id))
    }

    /// Markdown notes whose files still owe a task-derived header status.
    pub fn owed_task_statuses(&self) -> Result<Vec<String>, StorageError> {
        self.db.read_blocking(file_debt::list)
    }

    /// Whether this specific note needs a task-only header pass.
    pub fn owes_task_status(&self, id: &str) -> Result<bool, StorageError> {
        self.db.read_blocking(move |conn| file_debt::owes(conn, id))
    }

    /// The value the record currently holds for this pending task status.
    pub fn owed_task_status(&self, id: &str) -> Result<Option<OwedStatus>, StorageError> {
        self.db.read_blocking(move |conn| file_debt::read(conn, id))
    }

    /// Persists a guarded intent if both the file origin and the current task debt still match.
    pub fn prepare_task_status(
        &self,
        id: &str,
        owed: &OwedStatus,
        hashes: (&str, &str),
        seen: Option<&Value>,
    ) -> Result<bool, StorageError> {
        self.db
            .call_blocking(move |conn| file_debt::prepare(conn, id, owed, hashes, seen))
    }

    /// Disputed header properties are not projected from either task or pulled records.
    pub fn conflicted_task_status(&self, id: &str) -> Result<Option<String>, StorageError> {
        self.db
            .read_blocking(move |conn| file_debt::conflict(conn, id))
    }

    /// Check under the SQLite writer at the last possible moment and keep that writer until
    /// rename. Same-vault local locks also share the file lane; synced lock rows share this writer.
    #[cfg(feature = "markdown")]
    pub fn task_status_commit(
        &self,
        id: &str,
        path: &str,
        owed: &OwedStatus,
        hashes: (&str, &str),
    ) -> Result<Option<TaskStatusCommit<'_>>, StorageError> {
        let writer = self.db.lock_writer()?;
        if crate::domain::vault_locks::is_note_locked(&writer, id, Some(path))?
            || !file_debt::still_prepared(&writer, id, owed, hashes)?
        {
            return Ok(None);
        }
        Ok(Some(TaskStatusCommit { _writer: writer }))
    }

    /// Mark only the status the file actually took as paid; never publish a record change.
    pub fn task_status_landed(
        &self,
        id: &str,
        owed: &OwedStatus,
        hash: &str,
        values: Map<String, Value>,
    ) -> Result<bool, StorageError> {
        self.db
            .call_blocking(move |conn| file_debt::landed(conn, id, owed, hash, values))
    }

    /// Whether the note's file owes its record's aliases ([`owed_file_aliases`]).
    pub fn owes_file_aliases(&self, note_id: &str) -> Result<bool, StorageError> {
        let note_id = note_id.to_owned();
        self.db
            .read_blocking(move |conn| owed_file_aliases::owes(conn, &note_id))
    }

    /// Every note whose file owes its record's aliases, in id order.
    pub fn owed_file_aliases(&self) -> Result<Vec<String>, StorageError> {
        self.db.read_blocking(owed_file_aliases::list)
    }

    /// The file holds its record's aliases: the debt is paid. True when there was one.
    pub fn clear_owed_file_aliases(&self, note_id: &str) -> Result<bool, StorageError> {
        let note_id = note_id.to_owned();
        self.db
            .call_blocking(move |conn| owed_file_aliases::clear(conn, &note_id))
    }

    /// Whether the last read of the note's file found it large-file class
    /// ([`note_files::is_large_file`]).
    pub fn is_large_file(&self, note_id: &str) -> Result<bool, StorageError> {
        let note_id = note_id.to_owned();
        self.db
            .read_blocking(move |conn| note_files::is_large_file(conn, &note_id))
    }

    /// Records the class a read of the note's file just measured; the editor opens a
    /// large-file note read-only from it. Takes the writer only when the class changed, so a
    /// read that records the class it found costs no write.
    pub fn record_large_file(&self, note_id: &str, large: bool) -> Result<(), StorageError> {
        if self.is_large_file(note_id)? == large {
            return Ok(());
        }
        let note_id = note_id.to_owned();
        self.db
            .call_blocking(move |conn| note_files::set_large_file(conn, &note_id, large))
    }

    pub fn list_missing_candidates(&self) -> Result<Vec<NoteFile>, StorageError> {
        self.db.read_blocking(note_files::list_missing_candidates)
    }

    /// Every note whose file may be behind its body ([`note_files::behind_bodies`]).
    pub fn behind_bodies(&self) -> Result<Vec<String>, StorageError> {
        self.db.read_blocking(note_files::behind_bodies)
    }

    /// Every live note and day no row names ([`note_files::unfiled_bodies`]).
    pub fn unfiled_bodies(&self) -> Result<Vec<String>, StorageError> {
        self.db.read_blocking(note_files::unfiled_bodies)
    }

    /// The record `id` when no row names it ([`note_files::unfiled`]).
    pub fn unfiled(&self, id: &str) -> Result<Option<note_files::Unfiled>, StorageError> {
        let id = id.to_owned();
        self.db
            .read_blocking(move |conn| note_files::unfiled(conn, &id))
    }

    /// The file note `id` when no row names it ([`note_files::unfiled_file`]).
    pub fn unfiled_file(&self, id: &str) -> Result<Option<note_files::UnfiledFile>, StorageError> {
        let id = id.to_owned();
        self.db
            .read_blocking(move |conn| note_files::unfiled_file(conn, &id))
    }

    /// A recorded null is a deliberate removal, not an invitation to import a cover.
    pub fn has_cover_decision(&self, id: &str) -> Result<bool, StorageError> {
        let id = id.to_owned();
        self.db.read_blocking(move |conn| {
            let payload = crate::domain::note_meta::note_payload(conn, &id)?;
            Ok(payload.is_some_and(|p| p.contains_key("cover") || p.contains_key("coverImage")))
        })
    }

    /// The live markdown note or journal day `id` as its record reads now
    /// ([`note_files::placed`]).
    pub fn placed(&self, id: &str) -> Result<Option<note_files::Unfiled>, StorageError> {
        let id = id.to_owned();
        self.db
            .read_blocking(move |conn| note_files::placed(conn, &id))
    }

    /// A pull changed the note: its file is owed the record's place and frontmatter
    /// ([`note_pulled_marks::mark_pulled`]).
    pub fn mark_pulled(&self, id: &str, title_before: Option<&str>) -> Result<(), StorageError> {
        let (id, title_before) = (id.to_owned(), title_before.map(str::to_owned));
        self.db.call_blocking(move |conn| {
            note_pulled_marks::mark_pulled(conn, &id, title_before.as_deref())
        })
    }

    /// [`note_pulled_marks::pulled_mark`].
    pub fn pulled_mark(
        &self,
        id: &str,
    ) -> Result<Option<note_pulled_marks::PulledMark>, StorageError> {
        let id = id.to_owned();
        self.db
            .read_blocking(move |conn| note_pulled_marks::pulled_mark(conn, &id))
    }

    /// [`note_pulled_marks::settle_pulled`].
    pub fn settle_pulled(&self, id: &str, pulls: i64) -> Result<(), StorageError> {
        let id = id.to_owned();
        self.db
            .call_blocking(move |conn| note_pulled_marks::settle_pulled(conn, &id, pulls))
    }

    /// [`note_pulled_marks::fail_pulled`].
    pub fn fail_pulled(&self, id: &str, pulls: i64) -> Result<Option<u32>, StorageError> {
        let id = id.to_owned();
        self.db
            .call_blocking(move |conn| note_pulled_marks::fail_pulled(conn, &id, pulls))
    }

    /// [`note_pulled_marks::pulled_notes`].
    pub fn pulled_notes(&self, tries: u32) -> Result<Vec<String>, StorageError> {
        self.db
            .read_blocking(move |conn| note_pulled_marks::pulled_notes(conn, tries))
    }

    /// The write-back wrote the record's property `values` into the note's file
    /// ([`properties::file_written`]).
    pub fn file_properties_written(
        &self,
        id: &str,
        values: Map<String, Value>,
    ) -> Result<(), StorageError> {
        let id = id.to_owned();
        self.db
            .call_blocking(move |conn| properties::file_written(conn, &id, values))
    }

    /// The write-back wrote the note's file with `cover` (`None` for no cover)
    /// ([`crate::domain::notes::file_cover::written`]).
    #[cfg(feature = "markdown")]
    pub fn file_cover_written(
        &self,
        id: &str,
        cover: Option<Map<String, Value>>,
    ) -> Result<(), StorageError> {
        let id = id.to_owned();
        self.db.call_blocking(move |conn| {
            crate::domain::notes::file_cover::written(conn, &id, cover.as_ref())
        })
    }

    /// The write-back wrote a journal day's file holding `tags`
    /// ([`crate::domain::notes::file_tags::seen`]).
    #[cfg(feature = "markdown")]
    pub fn file_tags_seen(&self, id: &str, tags: &[String]) -> Result<(), StorageError> {
        let id = id.to_owned();
        let tags = tags.to_vec();
        self.db
            .call_blocking(move |conn| crate::domain::notes::file_tags::seen(conn, &id, &tags))
    }

    /// Whether a pending task-status projection intent exists for `id`.
    pub fn has_task_status_intent(&self, id: &str) -> Result<bool, StorageError> {
        let id = id.to_owned();
        self.db
            .read_blocking(move |conn| file_debt::has_intent(conn, &id))
    }

    /// Whether a day's file must wait to be named ([`note_files::days_wait`]).
    #[cfg(feature = "markdown")]
    pub fn days_wait(&self) -> Result<bool, StorageError> {
        self.db.read_blocking(note_files::days_wait)
    }

    /// [`note_files::mark_unmarked`], once the vault opened.
    pub fn mark_unmarked(&self) -> Result<usize, StorageError> {
        self.db
            .call_blocking(|conn| note_files::mark_unmarked(conn))
    }

    /// Whether the note's body moved after its row's stamp ([`note_files::behind_body`]).
    pub fn behind_body(&self, note_id: &str) -> Result<bool, StorageError> {
        self.db
            .read_blocking(move |conn| note_files::behind_body(conn, note_id))
    }

    /// The markdown rows of tombstoned notes, each with whether its note is owed a move
    /// ([`note_files::rows_of_deleted_notes`]).
    pub fn rows_of_deleted_notes(&self) -> Result<Vec<(NoteFile, bool)>, StorageError> {
        self.db.read_blocking(note_files::rows_of_deleted_notes)
    }

    /// `PRAGMA data_version` of the writer: SQLite changes it when another connection commits,
    /// never for this connection's own commits, so a change means another process wrote the
    /// database. The desktop row lane reads it to catch up with `memrynote-cli`'s rows.
    pub fn data_version(&self) -> Result<i64, StorageError> {
        self.db.call_blocking(|conn| {
            conn.query_row("PRAGMA data_version", [], |row| row.get(0))
                .map_err(|error| StorageError::Failed {
                    what: format!("could not read data_version: {error}"),
                })
        })
    }

    pub fn list_paths(&self) -> Result<Vec<(String, String)>, StorageError> {
        self.db.read_blocking(note_files::list_paths)
    }

    /// [`note_files::by_filename_lower`].
    pub fn by_filename_lower(
        &self,
        file_type: &str,
        names: &BTreeSet<String>,
    ) -> Result<BTreeMap<String, Vec<String>>, StorageError> {
        self.db
            .read_blocking(|conn| note_files::by_filename_lower(conn, file_type, names))
    }

    /// Sets or clears the note's local-only flag and settles its outbox rows
    /// in the same transaction (see [`local_only::set`]).
    pub fn set_local_only(
        &self,
        note_id: &str,
        local_only: bool,
    ) -> Result<LocalOnlyChange, StorageError> {
        let note_id = note_id.to_owned();
        self.db.call_blocking(move |conn| {
            local_only::set(
                conn,
                &note_id,
                local_only,
                crate::api::tasks_write::now_ms(),
            )
        })
    }

    pub fn local_only_count(&self) -> Result<i64, StorageError> {
        self.db.read_blocking(note_files::local_only_count)
    }

    /// The live notes with a file, one page ([`note_list::list`]).
    pub fn list_notes(&self, query: NoteListQuery) -> Result<NoteListPage, StorageError> {
        self.db
            .read_blocking(move |conn| note_list::list(conn, &query))
    }

    /// The live note `note_id`, when it has a file ([`note_list::by_id`]).
    pub fn listed_by_id(&self, note_id: &str) -> Result<Option<ListedNote>, StorageError> {
        let note_id = note_id.to_owned();
        self.db
            .read_blocking(move |conn| note_list::by_id(conn, &note_id))
    }

    /// The live note whose file is at `path` ([`note_list::by_path`]).
    pub fn listed_by_path(&self, path: &str) -> Result<Option<ListedNote>, StorageError> {
        let path = path.to_owned();
        self.db
            .read_blocking(move |conn| note_list::by_path(conn, &path))
    }

    /// The live note or journal day `id`, when it has a file ([`note_list::entry_by_id`]).
    pub fn entry_by_id(&self, id: &str) -> Result<Option<ListedNote>, StorageError> {
        let id = id.to_owned();
        self.db
            .read_blocking(move |conn| note_list::entry_by_id(conn, &id))
    }

    /// The live note or journal day whose file is at `path` ([`note_list::entry_by_path`]).
    pub fn entry_by_path(&self, path: &str) -> Result<Option<ListedNote>, StorageError> {
        let path = path.to_owned();
        self.db
            .read_blocking(move |conn| note_list::entry_by_path(conn, &path))
    }

    /// The filed PDFs and images among `ids`, or every one ([`note_files::filed_text_files`]).
    pub fn filed_text_files(
        &self,
        ids: Option<Vec<String>>,
    ) -> Result<Vec<FiledTextFile>, StorageError> {
        self.db
            .read_blocking(move |conn| note_files::filed_text_files(conn, ids.as_deref()))
    }

    /// The markdown notes among `ids`, as `(note_id, path)` ([`note_files::markdown_notes`]).
    pub fn markdown_notes(&self, ids: Vec<String>) -> Result<Vec<(String, String)>, StorageError> {
        self.db
            .read_blocking(move |conn| note_files::markdown_notes(conn, &ids))
    }

    /// The ids among `ids` that name no note any more ([`note_files::gone_notes`]).
    pub fn gone_notes(&self, ids: Vec<String>) -> Result<Vec<String>, StorageError> {
        self.db
            .read_blocking(move |conn| note_files::gone_notes(conn, &ids))
    }

    /// Marks `paths` (and each non-empty ancestor segment) as observed on disk on this device.
    /// Returns `true` when at least one new receipt was inserted.
    pub fn mark_folders_on_disk(&self, paths: &[String]) -> Result<bool, StorageError> {
        let paths = paths.to_vec();
        self.db.call_blocking(move |conn| {
            let missing = folder_disk_seen::unseen_paths(conn, &paths)?;
            if missing.is_empty() {
                return Ok(false);
            }
            folder_disk_seen::mark_seen(conn, &missing)?;
            Ok(true)
        })
    }

    /// Removes `path` and every descendant receipt from `folder_disk_seen`.
    pub fn unmark_folder_tree_on_disk(&self, path: &str) -> Result<(), StorageError> {
        let path = path.to_owned();
        self.db
            .call_blocking(move |conn| folder_disk_seen::unmark_tree(conn, &path))
    }

    /// Removes each exact path in `paths` from `folder_disk_seen`.
    pub fn unmark_folders_on_disk(&self, paths: &[String]) -> Result<(), StorageError> {
        let paths = paths.to_vec();
        self.db
            .call_blocking(move |conn| folder_disk_seen::unmark_paths(conn, &paths))
    }

    /// Lists every folder path observed on disk on this device, sorted ascending.
    pub fn list_folders_on_disk(&self) -> Result<Vec<String>, StorageError> {
        self.db.read_blocking(folder_disk_seen::list_seen)
    }
}

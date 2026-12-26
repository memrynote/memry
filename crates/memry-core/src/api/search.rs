//! `Search`: the FTS index over one opened vault.
//!
//! The browse screen filters the note list it already holds, which matches
//! titles and only titles — a vault where the word is in the body reads as "no
//! results". `search_notes` has been in the core since the index tier landed;
//! it had no way across the FFI.
//!
//! **This opens `index.db`, which `Vault` deliberately does not.** The index is
//! a cache of `data.db` (data-model §A.5) and is rebuilt from it when it cannot
//! be trusted, so opening a vault must not depend on it. Building a `Search` is
//! where that cost is paid, and a vault that is never searched never pays it.
//!
//! **The index may be stale; the answer may not.** Every hit is checked against
//! `data.db` before it is returned, so a note deleted since the last reindex
//! cannot surface. That can return fewer hits than the limit asked for, which
//! is the right trade: a result that opens nothing is worse than a short list.
//!
//! **A reindex is the caller's to schedule.** It is idempotent and safe at any
//! time, but it walks the vault, so it is not hidden inside a keystroke.

#[cfg(feature = "markdown")]
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};

use rusqlite::OptionalExtension as _;

use crate::api::errors::StorageError;
use crate::api::semantic::SemanticSearch;
use crate::domain::journal_ops::links::{self, BacklinkRow, OutgoingLink};
#[cfg(feature = "markdown")]
use crate::domain::note_properties::{self, NoteWithProperty, PropertyUse, StoredProperty};
#[cfg(feature = "markdown")]
use crate::domain::note_stats::{self, MeasuredFile, NoteStatsRow, StoredStats, Unindexed};
#[cfg(feature = "markdown")]
use crate::domain::notes::journal_day;
use crate::domain::search::{self, LinkChanges, SearchFilter, SearchHit};
use crate::domain::task_filter::locale_compare;
use crate::domain::unlinked_mentions::{self, UnlinkedMention};
use crate::domain::wiki_target;
use crate::storage::{Db, open_index};
use crate::sync::attachments::queue::VaultFiles;

// Desktop folds notes and reads block references; iOS links none of it.
#[cfg(feature = "markdown")]
mod block_refs;
mod desktop_links;
#[cfg(feature = "vec")]
mod embeddings;
#[cfg(feature = "markdown")]
mod file_text;
#[cfg(feature = "markdown")]
mod fold;
#[cfg(feature = "markdown")]
mod folder_view;
mod graph;
#[cfg(feature = "vec")]
mod grouped;
#[cfg(feature = "vec")]
mod image_embeddings;
// Desktop indexes a capture at write time.
mod inbox;
// The command line's index open and reindex beside a running app, kept apart for the line ceiling.
mod keeping;
#[cfg(feature = "markdown")]
mod objects;
mod reindex;
#[cfg(test)]
mod reindex_tests;
mod results;
#[cfg(feature = "vec")]
mod similarity;
#[cfg(feature = "markdown")]
mod tags;
mod tasks;
#[cfg(feature = "vec")]
mod voice_embeddings;

pub use results::{SearchGroups, SearchResult};

/// What a reindex did.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct ReindexSummary {
    /// Whether the index was rebuilt from nothing rather than topped up.
    pub full: bool,
    pub notes_indexed: u32,
    pub tasks_indexed: u32,
    /// Rows the apply path had already flagged corrupt. **Not an error**: they
    /// are skipped by the indexer and counted here so a shell can say the
    /// index is short rather than pretending it is complete.
    pub corrupt_skipped: u32,
}

/// One note that links to another (N800).
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct Backlink {
    /// The note doing the linking.
    pub source_id: String,
    pub source_title: String,
    /// The title the link actually spells, which is not always the target's
    /// current title: a note renamed after being linked to keeps the old
    /// spelling in the link until the source is edited.
    pub target_title: String,
    /// `true` when the link is a `linkMention` carried in a property rather
    /// than written in the body, which desktop labels differently ("property
    /// → title") because it is not a sentence the user wrote.
    pub via_property: bool,
}

/// How a backlink list is ordered (N800), matching desktop's three.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum BacklinkOrder {
    /// Most recently touched first, which is the default a reader wants.
    Recent,
    /// Alphabetical by the linking note's title.
    Title,
    /// Oldest first, for reading a thread of notes in the order it grew.
    Oldest,
}

/// The search surface over one opened vault.
#[derive(uniffi::Object)]
pub struct Search {
    pub(crate) data: Db,
    pub(crate) index: Db,
    /// The vault's reindex pass, shared by its `Search`es: they step one pass
    /// and never run two at once (#5842).
    pass: SharedPass,
    pub(crate) directory: PathBuf,
    /// `None` searches FTS alone.
    semantic: Option<Arc<SemanticSearch>>,
    /// Desktop reads unfed notes through this vault reader. iOS has no vault folder.
    pub(crate) files: Option<Arc<dyn VaultFiles>>,
}

impl Search {
    /// Built by [`crate::api::vault::Vault::search`], which holds the data
    /// handle and knows the directory the index belongs beside.
    pub(crate) fn over(
        data: Db,
        pass: SharedPass,
        directory: &str,
        semantic: Option<Arc<SemanticSearch>>,
    ) -> Result<Self, StorageError> {
        Self::over_reporting(data, pass, directory, semantic, None).map(|(search, _)| search)
    }

    /// [`Search::over`] with a vault reader and the reason `index.db` was rebuilt, if any.
    pub(crate) fn over_reporting(
        data: Db,
        pass: SharedPass,
        directory: &str,
        semantic: Option<Arc<SemanticSearch>>,
        files: Option<Arc<dyn VaultFiles>>,
    ) -> Result<(Self, Option<String>), StorageError> {
        let directory = PathBuf::from(directory);
        let opened = open_index(&directory.join("index.db"))?;
        Ok((
            Self {
                data,
                index: opened.db,
                pass,
                directory,
                semantic,
                files,
            },
            opened.rebuild_reason,
        ))
    }

    /// The `index.db` handle, for the desktop e2e debug query. Not on the FFI surface.
    #[doc(hidden)]
    pub fn index_handle(&self) -> Db {
        self.index.clone()
    }
}

/// The desktop note index (`note_stats`, [`note_stats`]): measured from vault files, which
/// iOS does not keep, so none of it is on the FFI surface.
#[cfg(feature = "markdown")]
impl Search {
    /// Measures each file on the caller's thread, then stores the rows in one transaction:
    /// the index writer is not held while a large file is measured. Each row takes the
    /// journal day of its record ([`journal_day::file_date`]). Returns the notes whose relation
    /// values gained or lost a note, and those notes ([`note_stats::write`]).
    pub fn index_note_files(&self, files: Vec<MeasuredFile>) -> Result<LinkChanges, StorageError> {
        let ids: Vec<String> = files.iter().map(|file| file.note_id.clone()).collect();
        let dates = self.data.read_blocking(move |data| {
            ids.iter()
                .map(|id| journal_day::file_date(data, id))
                .collect::<Result<Vec<_>, _>>()
        })?;
        let rows: Vec<NoteStatsRow> = files
            .into_iter()
            .zip(dates)
            .map(|(file, date)| NoteStatsRow::measured(file, date))
            .collect();
        self.index
            .call_blocking(move |index| note_stats::write(index, &rows, now_ms()))
    }

    pub fn forget_note_stats(&self, note_id: &str) -> Result<bool, StorageError> {
        let note_id = note_id.to_owned();
        self.index
            .call_blocking(move |index| note_stats::forget(index, &note_id))
    }

    pub fn note_stats(&self, note_id: &str) -> Result<Option<StoredStats>, StorageError> {
        let note_id = note_id.to_owned();
        self.index
            .read_blocking(move |index| note_stats::read(index, &note_id))
    }

    /// The task ids of each note among `note_ids` with a row ([`note_stats::task_ids_of`]).
    pub fn note_task_ids(
        &self,
        note_ids: Vec<String>,
    ) -> Result<HashMap<String, Vec<String>>, StorageError> {
        self.index
            .read_blocking(move |index| note_stats::task_ids_of(index, &note_ids))
    }

    /// The note's `note_properties` rows ([`note_properties::read`]).
    pub fn note_properties(&self, note_id: &str) -> Result<Vec<StoredProperty>, StorageError> {
        let note_id = note_id.to_owned();
        self.index
            .read_blocking(move |index| note_properties::read(index, &note_id))
    }

    /// Drops the `note_properties` rows of `note_ids`: notes the index could not read.
    pub fn forget_note_properties(&self, note_ids: Vec<String>) -> Result<(), StorageError> {
        if note_ids.is_empty() {
            return Ok(());
        }
        self.index.call_blocking(move |index| {
            note_ids
                .iter()
                .try_for_each(|note_id| note_properties::forget(index, note_id))
        })
    }

    /// The notes with a `note_properties` row of any of `names`.
    pub fn notes_holding_properties(
        &self,
        names: Vec<String>,
    ) -> Result<Vec<String>, StorageError> {
        self.index
            .read_blocking(move |index| note_properties::holding(index, &names))
    }

    /// [`note_properties::usage`].
    pub fn property_usage(&self) -> Result<Vec<PropertyUse>, StorageError> {
        self.index.read_blocking(note_properties::usage)
    }

    /// [`note_properties::values_named`].
    pub fn property_values(&self, name: &str) -> Result<Vec<(String, String)>, StorageError> {
        let name = name.to_owned();
        self.index
            .read_blocking(move |index| note_properties::values_named(index, &name))
    }

    /// [`note_properties::named`].
    pub fn notes_with_property(&self, name: &str) -> Result<Vec<NoteWithProperty>, StorageError> {
        let index = self.index.clone();
        self.data.read_blocking(move |data| {
            index.read_blocking(|index| note_properties::named(data, index, name))
        })
    }

    /// [`note_properties::unfit`].
    pub fn unfit_property_types(
        &self,
        types: BTreeMap<String, String>,
    ) -> Result<BTreeSet<String>, StorageError> {
        self.index
            .read_blocking(move |index| note_properties::unfit(index, &types))
    }

    /// The definitions' types the `note_properties` rows were typed with
    /// ([`note_properties::typed_with`]).
    pub fn properties_typed_with(&self) -> Result<Option<BTreeMap<String, String>>, StorageError> {
        self.index.read_blocking(note_properties::typed_with)
    }

    pub fn set_properties_typed_with(
        &self,
        types: BTreeMap<String, String>,
    ) -> Result<(), StorageError> {
        self.index
            .call_blocking(move |index| note_properties::set_typed_with(index, &types))
    }

    /// Drops the rows of notes with no markdown file row ([`note_stats::prune`]). Holds the
    /// index writer while it reads the rows, so no row measured meanwhile is dropped.
    pub fn prune_note_stats(&self) -> Result<usize, StorageError> {
        let data = self.data.clone();
        self.index
            .call_blocking(move |index| data.read_blocking(|data| note_stats::prune(data, index)))
    }

    /// The markdown notes to measure, smallest file first ([`note_stats::unindexed`]).
    pub fn unindexed_notes(&self, all: bool) -> Result<Vec<Unindexed>, StorageError> {
        let index = self.index.clone();
        self.data.read_blocking(move |data| {
            index.read_blocking(|index| note_stats::unindexed(data, index, all))
        })
    }
}

#[uniffi::export(async_runtime = "tokio")]
impl Search {
    /// Every note linking to this one (N800).
    ///
    /// **Answerable only since the link projection landed.** `note_links`
    /// existed in the index schema and nothing wrote a row into it, so this
    /// query would have returned an empty list forever and read as "no note
    /// links here".
    ///
    /// Matched on the **title** (any case) and on the note's vault-path forms
    /// (`Folder/Note`, `/Folder/Note.md`, ...) rather than only on a resolved
    /// id, so a link written before its target existed still counts once the
    /// target is created — which is the case `target_id` being nullable
    /// exists for.
    pub fn backlinks(
        &self,
        note_id: String,
        order: BacklinkOrder,
    ) -> Result<Vec<Backlink>, StorageError> {
        let index = self.index.clone();
        self.data.read_blocking(move |data| {
            let note: Option<(String, Option<String>)> = data
                .query_row(
                    "SELECT title, folder_path FROM notes WHERE id = ?1 AND deleted_at IS NULL",
                    rusqlite::params![&note_id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()
                .map_err(|error| StorageError::Failed {
                    what: error.to_string(),
                })?;
            // No such note is an empty list rather than an error: a note that
            // is not here has nothing linking to it that this vault can name.
            let Some((title, folder_path)) = note else {
                return Ok(Vec::new());
            };
            let keys =
                serde_json::to_string(&wiki_target::path_link_keys(folder_path.as_deref(), &title))
                    .map_err(|error| StorageError::Failed {
                        what: error.to_string(),
                    })?;

            let sources: Vec<(String, String)> = index.read_blocking(|index| {
                let mut statement = index
                    .prepare(
                        "SELECT source_id, target_title FROM note_links \
                         WHERE target_id = ?1 OR target_title = ?2 COLLATE NOCASE \
                           OR lower(target_title) IN (SELECT value FROM json_each(?3))",
                    )
                    .map_err(|error| StorageError::Failed {
                        what: error.to_string(),
                    })?;
                let rows = statement
                    .query_map(rusqlite::params![&note_id, &title, &keys], |row| {
                        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                    })
                    .map_err(|error| StorageError::Failed {
                        what: error.to_string(),
                    })?;
                rows.collect::<Result<Vec<_>, _>>()
                    .map_err(|error| StorageError::Failed {
                        what: error.to_string(),
                    })
            })?;

            // The source's own title and timestamps live in `data.db`, so the
            // two halves are joined here rather than in SQL: the index and the
            // data are separate databases on purpose.
            // One read of every source, not one per source.
            let live = links::live_items(data, sources.iter().map(|(id, _)| id.as_str()))?;
            let mut out = Vec::new();
            for (source_id, target_title) in sources {
                if source_id == note_id {
                    // A note linking to itself is not a backlink.
                    continue;
                }
                // A tombstoned source is skipped: its link is gone with it. So is a journal
                // day: this list is notes only ([`Self::links_to`] has both).
                let Some(links::Item::Note { title, stamp }) =
                    live.get(&source_id).map(|source| &source.item)
                else {
                    continue;
                };
                out.push((
                    Backlink {
                        source_id,
                        source_title: title.clone(),
                        target_title,
                        // Nothing writes property-sourced links yet, so this
                        // is honestly false rather than guessed: see
                        // `research.md`.
                        via_property: false,
                    },
                    *stamp,
                ));
            }

            match order {
                BacklinkOrder::Recent => out.sort_by(|a, b| {
                    b.1.cmp(&a.1)
                        .then_with(|| a.0.source_id.cmp(&b.0.source_id))
                }),
                BacklinkOrder::Oldest => out.sort_by(|a, b| {
                    a.1.cmp(&b.1)
                        .then_with(|| a.0.source_id.cmp(&b.0.source_id))
                }),
                BacklinkOrder::Title => out.sort_by(|a, b| {
                    locale_compare(&a.0.source_title, &b.0.source_title)
                        .then_with(|| a.0.source_id.cmp(&b.0.source_id))
                }),
            }
            Ok(out.into_iter().map(|(backlink, _)| backlink).collect())
        })
    }

    /// Every note or journal day linking to `target_id` (a note id or a
    /// journal record id), each carrying its kind and, for a day, its date so
    /// the shell can route it (spec 005-journal JP026). [`Self::backlinks`]
    /// keeps its note-only answer for older callers.
    pub fn links_to(
        &self,
        target_id: String,
        order: BacklinkOrder,
    ) -> Result<Vec<BacklinkRow>, StorageError> {
        let index = self.index.clone();
        self.data.read_blocking(move |data| {
            index.read_blocking(|index| links::backlinks(data, index, &target_id, order))
        })
    }

    /// Every link a note or journal day makes, resolved now: to a note, a
    /// journal day, or nothing (a broken link).
    pub fn links_from(&self, source_id: String) -> Result<Vec<OutgoingLink>, StorageError> {
        let index = self.index.clone();
        self.data.read_blocking(move |data| {
            index.read_blocking(|index| links::outgoing_links(data, index, &source_id))
        })
    }

    /// Notes and journal days that mention `target_id`'s title or an alias as
    /// plain text without linking to it (#3320), by source title. Read from
    /// the index, so a body edited since the last reindex can lag.
    pub fn unlinked_mentions(
        &self,
        target_id: String,
    ) -> Result<Vec<UnlinkedMention>, StorageError> {
        let index = self.index.clone();
        self.data.read_blocking(move |data| {
            index.read_blocking(|index| {
                unlinked_mentions::unlinked_mentions(data, index, &target_id)
            })
        })
    }

    /// Everything matching `query`, in desktop's four groups, each best
    /// first and at most `limit` long. `filter` narrows the types, the
    /// modified date and the tags; `None` narrows nothing.
    ///
    /// A query carrying no searchable term returns **empty, not everything**:
    /// an empty search box is not a request for the whole vault.
    ///
    /// With semantic search on and its model loaded, notes and journals near
    /// the query's meaning fuse into their groups. The query is embedded
    /// before any database lock is taken, and never waits on a model load:
    /// the first query starts the load and answers from FTS alone, with
    /// `semantic_pending` set.
    pub fn search(
        &self,
        query: String,
        filter: Option<SearchFilter>,
        limit: u32,
    ) -> Result<SearchGroups, StorageError> {
        let index = self.index.clone();
        let filter = filter.unwrap_or_default();
        let limit = limit as usize;
        let (hits, semantic_pending) = match self
            .semantic
            .as_ref()
            .map(|semantic| semantic.hits(&self.directory, &query))
        {
            Some(None) => (Vec::new(), true),
            Some(Some(hits)) => (hits, false),
            None => (Vec::new(), false),
        };
        // Two pooled readers, so two snapshots: one of `data.db` and one of
        // `index.db`, each the last commit when its reader started the call. A
        // write landing between them can show a hit whose note was just edited
        // or deleted; the next search sees both sides. `index.db` is derived and
        // trails `data.db` by design (a reindex moves it forward), so the ranking
        // was never a single-snapshot promise. A caller that needs one view
        // routes through the writer, as the pre-pool code did.
        self.data.read_blocking(move |data| {
            index.read_blocking(|index| {
                let mut groups = search::search(data, index, &query, &filter, limit)?;
                if let Err(error) =
                    search::semantic::fuse(data, index, &mut groups, &hits, &filter, limit)
                {
                    eprintln!("memry-core: semantic fusion failed, FTS only: {error}");
                }
                let results =
                    |hits: Vec<SearchHit>| hits.into_iter().map(SearchResult::from).collect();
                Ok(SearchGroups {
                    notes: results(groups.notes),
                    journals: results(groups.journals),
                    tasks: results(groups.tasks),
                    inbox: results(groups.inbox),
                    semantic_pending,
                })
            })
        })
    }

    /// Waits for the semantic model load in flight, if any, and answers
    /// whether the model is loaded now. A search that came back with
    /// `semantic_pending` runs again once, and only on `true`: a load that
    /// failed or was released by a memory warning answers `false`.
    pub async fn semantic_model_loaded(&self) -> bool {
        match &self.semantic {
            Some(semantic) => semantic.load_finished().await,
            None => false,
        }
    }

    /// Brings the index up to date with the vault.
    ///
    /// Idempotent, incremental where it can be, and a full rebuild against an
    /// empty index. It walks what has changed since the last watermark, so it
    /// belongs on an explicit moment — a screen appearing, a sync finishing —
    /// and never on a keystroke.
    pub fn reindex(&self) -> Result<ReindexSummary, StorageError> {
        // One pass per vault at a time (#5842): a step through another `Search` waits for it.
        let _slot = self.pass.lock().unwrap_or_else(PoisonError::into_inner);
        Ok(summary(
            self.reindex_in_batches(&|| false, &mut LinkChanges::default())?
                .unwrap_or_default(),
        ))
    }

    /// One batch of [`Search::reindex`]: `Some` when it ended the pass, `None`
    /// when more remain.
    ///
    /// For a shell that runs core calls on one serial queue: a call per batch
    /// lets the queue's other calls run between batches (#5842). The pass
    /// belongs to the vault, so a step through any of its `Search`es goes on
    /// with it. A step that fails, or finds the pass stale, drops it; the next
    /// step plans again and resumes after the batches already committed.
    pub fn reindex_step(&self) -> Result<Option<ReindexSummary>, StorageError> {
        let mut slot = self.pass.lock().unwrap_or_else(PoisonError::into_inner);
        let mut pass = match slot.take() {
            Some(pass) => pass,
            None => self.plan_reindex()?,
        };
        let (step, _rest) =
            self.reindex_batch(&mut pass, &|| false, &mut LinkChanges::default())?;
        Ok(match step {
            search::ReindexStep::Done(done) => Some(summary(done)),
            search::ReindexStep::More => {
                *slot = Some(pass);
                None
            }
            search::ReindexStep::Stopped | search::ReindexStep::Stale => None,
        })
    }
}

fn summary(done: search::Reindexed) -> ReindexSummary {
    ReindexSummary {
        full: done.full,
        notes_indexed: done.notes_indexed as u32,
        tasks_indexed: done.tasks_indexed as u32,
        corrupt_skipped: done.corrupt_skipped as u32,
    }
}

/// A vault's reindex pass in progress, shared by its `Search`es so two passes never
/// interleave their batches (#5842).
pub(crate) type SharedPass = Arc<Mutex<Option<search::ReindexPass>>>;

/// Wall clock, in epoch milliseconds (data-model §A.6).
pub(crate) fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or_default()
}

#[cfg(test)]
#[path = "search_semantic_tests.rs"]
mod semantic_tests;

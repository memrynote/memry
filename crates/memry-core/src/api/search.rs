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

use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use rusqlite::OptionalExtension as _;

use crate::api::errors::StorageError;
use crate::api::semantic::SemanticSearch;
use crate::domain::journal_ops::links::{self, BacklinkRow, OutgoingLink};
use crate::domain::search::{self, HitKind, MatchKind, SearchFilter, SearchHit, SnippetSegment};
use crate::domain::unlinked_mentions::{self, UnlinkedMention};
use crate::domain::{journal, wiki_target};
use crate::storage::{Db, open_index};

/// One search result.
///
/// Flattened from [`SearchHit`] because uniffi has no enum-with-payload that
/// reads well in Swift here: `journal_date` is `Some` exactly when `kind` is
/// `journal`, and `emoji` and `folder_path` are `None` for anything but a
/// note.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct SearchResult {
    pub id: String,
    pub title: String,
    /// `note`, `journal`, `task` or `inbox`.
    pub kind: String,
    /// The journal's calendar date, and `None` for everything else. A journal
    /// entry has no title of its own (§A.5), so this is what names it.
    pub journal_date: Option<String>,
    /// The note's stored icon value verbatim (an emoji, or a desktop icon
    /// reference the shell may not draw), and `None` for everything else.
    pub emoji: Option<String>,
    /// The note's icon background color (`iconColor`, §13.4), and `None` for
    /// everything else.
    #[uniffi(default = None)]
    pub icon_color: Option<String>,
    /// The note's vault folder (`Work/Accounts`), `None` at the vault root and
    /// for everything that is not a note.
    pub folder_path: Option<String>,
    /// A per-kind diagnostic value, never re-sorted: the order returned is
    /// already the ranking. The bm25 score for a body hit (negative, more
    /// negative is better), zero for a fuzzy or alias hit, and the cosine for
    /// a semantic hit.
    pub score: f64,
    /// The body text around the match, highlighted runs marked (#4316). Plain
    /// runs only when the hit matched its title alone; empty when the body
    /// (a task's description) is.
    pub snippet: Vec<SnippetSegment>,
    /// Whether the index, the fuzzy title fallback, an alias (#4319) or the
    /// on-device embedding (#4505) found the hit. Only a body hit carries a
    /// snippet.
    pub match_kind: MatchKind,
    /// The alias the query matched, for a note or journal whose title does
    /// not hold the query. The row shows it as "also: <name>".
    pub matched_name: Option<String>,
}

impl From<SearchHit> for SearchResult {
    fn from(hit: SearchHit) -> Self {
        let (kind, journal_date, emoji, icon_color, folder_path) = match hit.kind {
            HitKind::Note {
                emoji,
                icon_color,
                folder_path,
            } => ("note", None, emoji, icon_color, folder_path),
            HitKind::Journal { date } => ("journal", Some(date), None, None, None),
            HitKind::Task => ("task", None, None, None, None),
            HitKind::Inbox => ("inbox", None, None, None, None),
        };
        Self {
            id: hit.id,
            title: hit.title,
            kind: kind.to_owned(),
            journal_date,
            emoji,
            icon_color,
            folder_path,
            score: hit.score,
            snippet: hit.snippet,
            match_kind: hit.match_kind,
            matched_name: hit.matched_name,
        }
    }
}

/// One search's results by type. Each group is ranked on its own, because a
/// bm25 score is relative to the table it was computed over.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct SearchGroups {
    pub notes: Vec<SearchResult>,
    pub journals: Vec<SearchResult>,
    pub tasks: Vec<SearchResult>,
    /// Captures in every state: filed, archived and snoozed ones too (#4320).
    pub inbox: Vec<SearchResult>,
    /// The query wanted semantic hits and got FTS alone because the model
    /// was loading (#4615). Run it once more after
    /// [`Search::semantic_model_loaded`] returns.
    #[uniffi(default = false)]
    pub semantic_pending: bool,
}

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
        let directory = PathBuf::from(directory);
        let opened = open_index(&directory.join("index.db"))?;
        Ok(Self {
            data,
            index: opened.db,
            pass,
            directory,
            semantic,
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
        self.data.call_blocking(move |data| {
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

            let sources: Vec<(String, String)> = index.call_blocking(|index| {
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
            let mut out = Vec::new();
            for (source_id, target_title) in sources {
                if source_id == note_id {
                    // A note linking to itself is not a backlink.
                    continue;
                }
                let row = data
                    .query_row(
                        &format!(
                            "SELECT title, COALESCE(modified_at, created_at, 0) FROM notes \
                             WHERE id = ?1 AND deleted_at IS NULL AND {}",
                            journal::not_a_journal_day("id")
                        ),
                        rusqlite::params![&source_id],
                        |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
                    )
                    .optional()
                    .map_err(|error| StorageError::Failed {
                        what: error.to_string(),
                    })?;
                // A tombstoned source is skipped: its link is gone with it.
                let Some((source_title, stamp)) = row else {
                    continue;
                };
                out.push((
                    Backlink {
                        source_id,
                        source_title,
                        target_title,
                        // Nothing writes property-sourced links yet, so this
                        // is honestly false rather than guessed: see
                        // `research.md`.
                        via_property: false,
                    },
                    stamp,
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
                    a.0.source_title
                        .to_lowercase()
                        .cmp(&b.0.source_title.to_lowercase())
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
        self.data.call_blocking(move |data| {
            index.call_blocking(|index| links::backlinks(data, index, &target_id, order))
        })
    }

    /// Every link a note or journal day makes, resolved now: to a note, a
    /// journal day, or nothing (a broken link).
    pub fn links_from(&self, source_id: String) -> Result<Vec<OutgoingLink>, StorageError> {
        let index = self.index.clone();
        self.data.call_blocking(move |data| {
            index.call_blocking(|index| links::outgoing_links(data, index, &source_id))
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
        self.data.call_blocking(move |data| {
            index.call_blocking(|index| {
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
        self.data.call_blocking(move |data| {
            index.call_blocking(|index| {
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
        // A full rebuild of a large vault is minutes of work. It holds
        // `data.db` one batch at a time, so the sync pass started beside it
        // and every write wait one batch, not the pass (#5842).
        loop {
            let held = Instant::now();
            if let Some(summary) = self.reindex_step()? {
                return Ok(summary);
            }
            self.let_waiters_in(held.elapsed());
        }
    }

    /// One batch of [`Search::reindex`]: `Some` when it ended the pass, `None`
    /// when more remain.
    ///
    /// For a shell that runs core calls on one serial queue: a call per batch
    /// lets the queue's other calls run between batches (#5842). The pass
    /// belongs to the vault, so a step through any of its `Search`es goes on
    /// with it. A step that fails drops the pass; the next one starts over.
    pub fn reindex_step(&self) -> Result<Option<ReindexSummary>, StorageError> {
        let mut slot = self.pass.lock().unwrap_or_else(PoisonError::into_inner);
        let mut pass = slot.take().unwrap_or_default();
        let now = now_ms();
        let step = self.data.call_blocking(|data| {
            self.index
                .call_blocking(|index| pass.step(data, index, now, search::REINDEX_BATCH))
        })?;
        Ok(match step {
            search::ReindexStep::Done(done) => Some(ReindexSummary {
                full: done.full,
                notes_indexed: done.notes_indexed as u32,
                tasks_indexed: done.tasks_indexed as u32,
                corrupt_skipped: done.corrupt_skipped as u32,
            }),
            search::ReindexStep::More => {
                *slot = Some(pass);
                None
            }
        })
    }
}

impl Search {
    /// Waits while calls are queued on `data.db`, for about as long as the
    /// batch held it (10 ms to a second), so they run before the next batch.
    /// The time bounds only the wait, never what the pass indexes.
    fn let_waiters_in(&self, held: Duration) {
        let until = Instant::now() + held.clamp(Duration::from_millis(10), Duration::from_secs(1));
        while self.data.waiting() > 0 && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(1));
        }
    }
}

/// A vault's reindex pass in progress, shared by its `Search`es.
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

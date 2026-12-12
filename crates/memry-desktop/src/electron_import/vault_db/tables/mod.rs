//! Every table of an Electron vault database pair and what the import does with it.
//!
//! `TABLE_MAP` is exhaustive: the coverage tests replay the frozen Electron migrations and
//! scan the Electron sources for tables created in code, and fail when a table has no entry.
//! At run time [`super::preflight`] refuses a source table that has no entry
//! ([`ImportError::UnmappedTable`]) before anything is written.

use super::ImportError;
use super::TableCtx;

mod agent;
mod attachments;
mod calendar;
pub(super) mod canvas;
pub mod canvas_library;
mod derived;
mod inbox;
pub mod js_json;
mod locks;
mod nav;
pub(super) mod note_file;
mod notes;
pub mod queue;
mod readwise;
pub mod records;
mod reminders;
pub mod replay;
mod row_dumps;
pub mod settings;
pub mod sync_history;
mod tags;
mod tasks;
pub mod unknown_fields;

/// The Electron database a table lives in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum SourceDb {
    Data,
    Index,
}

impl SourceDb {
    pub fn name(self) -> &'static str {
        match self {
            Self::Data => "data.db",
            Self::Index => "index.db",
        }
    }
}

/// Who creates the table in Electron: a drizzle migration, or code at open (the FTS and vec0
/// virtual tables and `voice_embedding_state`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Origin {
    Migration,
    Code,
}

/// How the rows of a class that carries data reach the core: an importer, or the stage (`36b`
/// ... `36f`) that writes it. A source table with rows whose importer is still pending fails
/// the import with [`ImportError::NotReady`]. Stage 36g deletes `Pending`.
#[derive(Debug, Clone, Copy)]
pub enum Importer {
    Pending(&'static str),
    Ready(ImportFn),
}

/// `copy`: same columns and values into a core table. `convert`: a value or shape change into
/// a core table or record type. `reseed`: rows dropped, the owner recreates them. `rebuild`:
/// derived data the owner's projector regenerates. `skip`: nothing carried, the reason says why.
/// Only the two classes that carry rows hold an [`Importer`], so neither can be written without
/// one.
#[derive(Debug, Clone, Copy)]
pub enum Class {
    Copy(Importer),
    Convert(Importer),
    Reseed,
    Rebuild,
    Skip,
}

impl Class {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Copy(_) => "copy",
            Self::Convert(_) => "convert",
            Self::Reseed => "reseed",
            Self::Rebuild => "rebuild",
            Self::Skip => "skip",
        }
    }

    /// The importer of a class that carries rows to the core; `None` for a class whose rows are
    /// dropped.
    pub fn importer(self) -> Option<Importer> {
        match self {
            Self::Copy(importer) | Self::Convert(importer) => Some(importer),
            Self::Reseed | Self::Rebuild | Self::Skip => None,
        }
    }
}

/// Counts one importer reports for its table.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct TableStats {
    pub written: u64,
    /// Source rows not written, by named reason (`staleQueueRows`, `snapshotsWithoutNote`, ...).
    pub dropped: Vec<(&'static str, u64)>,
    /// Source rows written with less than the source held, by named reason (`unreadNoteFiles`).
    pub notices: Vec<(&'static str, u64)>,
}

pub type ImportFn = fn(&mut TableCtx<'_>) -> Result<TableStats, ImportError>;

#[derive(Debug, Clone, Copy)]
pub struct TableMapping {
    pub db: SourceDb,
    pub table: &'static str,
    pub origin: Origin,
    pub owner_step: u8,
    pub class: Class,
    pub reason: &'static str,
}

macro_rules! map {
    ($db:ident $origin:ident $table:literal [$owner:literal, $class:ident => $import:path]: $reason:literal) => {
        map!(@ $db $origin $table $owner, Class::$class(Importer::Ready($import)), $reason)
    };
    ($db:ident $origin:ident $table:literal [$owner:literal, $class:ident, $pending:literal]: $reason:literal) => {
        map!(@ $db $origin $table $owner, Class::$class(Importer::Pending($pending)), $reason)
    };
    ($db:ident $origin:ident $table:literal [$owner:literal, $class:ident]: $reason:literal) => {
        map!(@ $db $origin $table $owner, Class::$class, $reason)
    };
    (@ $db:ident $origin:ident $table:literal $owner:literal, $class:expr, $reason:literal) => {
        TableMapping {
            db: SourceDb::$db,
            table: $table,
            origin: Origin::$origin,
            owner_step: $owner,
            class: $class,
            reason: $reason,
        }
    };
}

/// The journal entries (`when`) of the frozen Electron migration directories
/// (`tests/fixtures/electron-schema`) at which a source's `__drizzle_migrations` ledger may end,
/// oldest first; the last is the directory's last entry. data.db: `0084_notes_created_here`.
/// index.db: `0037_note_pending_write_hash` (release v2026-11-23), `0038_note_property_yaml_string`,
/// `0039_note_embedding_input_hash` (v2026-11-26 to v2026-12-02) and `0040_note_frontmatter_hash`
/// (v2026-12-07 on, #7484), which `TABLE_MAP` reads alike (note_properties is rebuilt,
/// note_embedding_state copied or dropped, note_cache rebuilt, so its frontmatter_hash is never
/// read). A ledger ending elsewhere has another schema than the one `TABLE_MAP` describes, and
/// the import refuses it. `scripts/check-electron-import-migrations.mjs` fails CI when main ships
/// a migration missing here.
pub const ELECTRON_DATA_LEDGER_ENDS: &[i64] = &[1_794_238_491_237];
pub const ELECTRON_INDEX_LEDGER_ENDS: &[i64] = &[
    1_792_900_400_000,
    1_792_900_500_000,
    1_792_900_600_000,
    1_792_900_700_000,
];

/// The drizzle migration ledger; never imported, and the core refuses a database holding it.
pub const LEDGER_TABLE: &str = "__drizzle_migrations";

#[rustfmt::skip]
pub const TABLE_MAP: &[TableMapping] = &[
    // data.db, 65 tables (and sync_unknown_fields, last).
    map!(Data Migration "agent_conversations" [16, Convert => agent::agent_conversations]: "agent_conversation records; clock, field clocks and the version 1 title envelope copied byte for byte, never opened"),
    map!(Data Migration "agent_messages" [16, Convert => agent::agent_messages]: "agent_message records; content and attachments envelopes copied byte for byte, never opened"),
    map!(Data Migration "attachment_download_failures" [18, Copy => attachments::attachment_download_failures]: "Step 18 download failures (data 0036), every column unchanged: probe counts and next attempts drive the reference prune"),
    map!(Data Migration "attachment_files" [18, Convert => attachments::attachment_files]: "Step 18 attachment_files (data 0036), every column unchanged"),
    map!(Data Migration "attachment_upload_queue" [18, Convert => attachments::attachment_upload_queue]: "Step 18 upload queue (data 0036), every column unchanged; pending uploads survive"),
    map!(Data Migration "bookmarks" [29, Convert => calendar::bookmarks]: "bookmark sync_items records, the drizzle row Electron pushes; projected into core bookmarks (data 0009)"),
    map!(Data Migration "calendar_bindings" [28, Convert => calendar::calendar_bindings]: "calendar_binding records as Electron pushes them; the projection keeps created_at verbatim in created_at_raw"),
    map!(Data Migration "calendar_events" [28, Convert => calendar::calendar_events]: "calendar_event records as Electron pushes them, field clocks kept"),
    map!(Data Migration "calendar_external_events" [28, Convert => calendar::calendar_external_events]: "by source provider: google and caldav as calendar_external_event records, ics and unknown providers into calendar_local_events, apple-eventkit dropped with its source"),
    map!(Data Migration "calendar_sources" [28, Convert => calendar::calendar_sources]: "calendar_source records as Electron pushes them; apple-eventkit sources never leave the Mac and the core has no EventKit provider, so they are dropped and counted, their calendar ids kept in calendar_device_calendars for write routing"),
    map!(Data Migration "canvas_assets" [29, Copy => canvas::canvas_assets]: "core canvas_assets (data 0037), every column unchanged: this device's image dedup and GC index"),
    map!(Data Migration "canvas_entity_edges" [29, Rebuild]: "derived from the canvas scene by the Step 30 projector"),
    map!(Data Migration "canvas_entity_refs" [29, Rebuild]: "derived from the canvas scene by the Step 30 projector"),
    map!(Data Migration "canvas_folders" [16, Convert => records::canvas_folders]: "canvas_folder records as Electron pushes them; created_at and updated_at are not in the payload and are dropped"),
    map!(Data Migration "canvas_library_items" [29, Convert => canvas_library::canvas_library_items]: "live rows decrypted with the vault key and merged by item id into canvases/library.excalidrawlib at install, as Electron's reconcile migrates them; tombstones and rows that do not open dropped and counted"),
    map!(Data Migration "canvases" [29, Convert => canvas::canvases]: "canvas records as Electron pushes them, the scene read from the document with current asset rows, in the core form; canvas_files and canvas_scene_marks record each document; a live canvas without a readable drawing dropped and counted; created_at and updated_at are not in the payload and are dropped"),
    map!(Data Migration "crdt_body_debts" [17, Convert => super::docs::crdt_body_debts]: "core body debt meta rows sync.body_owed:<docId> through Step 17"),
    map!(Data Migration "crdt_body_withheld" [17, Convert => super::docs::crdt_body_withheld]: "each row becomes a core body debt sync.body_owed:<docId>"),
    map!(Data Migration "crdt_owed_file_bodies" [12, Convert => super::docs::crdt_owed_file_bodies]: "Step 12 owed file body markers through owed_file_body::record, at the original record time"),
    map!(Data Migration "custom_icons" [13, Convert => row_dumps::custom_icons]: "custom_icon sync_items records with the base64 payload; .memry/icons/ files untouched"),
    map!(Data Migration "deleted_asset_releases" [18, Convert => attachments::deleted_asset_releases]: "Step 18 release queue (data 0036), every column unchanged; deleted_at keeps the 30 day grace"),
    map!(Data Migration "filing_history" [26, Skip]: "derived: core derives filing history from filed inbox_items (Inbox::filing_history)"),
    map!(Data Migration "folder_configs" [13, Convert => records::folder_configs]: "core folders table (data 0002, item id is the folder path)"),
    map!(Data Migration "home_pages" [16, Convert => row_dumps::home_pages]: "home_page records, the drizzle row Electron pushes"),
    map!(Data Migration "inbox_attachment_uploads" [27, Copy => inbox::inbox_attachment_uploads]: "core inbox_attachment_uploads (data 0016)"),
    map!(Data Migration "inbox_item_tags" [26, Convert => inbox::inbox_item_tags]: "core inbox_item_tags (data 0004), keyed by (item, tag); Electron's row id dropped"),
    map!(Data Migration "inbox_items" [26, Convert => inbox::inbox_items]: "inbox sync_items records, the drizzle row Electron pushes (attachment_id included); a local-only row is refused"),
    map!(Data Migration "inbox_jobs" [27, Convert => inbox::inbox_jobs]: "core inbox_jobs (data 0035) as Electron resumes them: running becomes pending; types the core has no processor for dropped"),
    map!(Data Migration "inbox_stats" [26, Rebuild]: "derived counters rebuilt by the Step 27 stats projector"),
    map!(Data Migration "note_metadata" [13, Convert => notes::note_metadata]: "note and journal records built as Electron pushes them (file and index copy) plus the Step 12 note_files row; ids and clocks bit exact"),
    map!(Data Migration "note_positions" [13, Convert => notes::note_positions]: "Step 13 manual order rows (data 0023)"),
    map!(Data Migration "notes_created_here" [13, Skip]: "device-local marker of Electron's create command (data 0084, #5371) for its offline editor rule; core keeps no such marker and imports no note content from it"),
    map!(Data Migration "project_links" [21, Convert => tasks::project_links]: "links of the project record's payload, projected into core project_links"),
    map!(Data Migration "projects" [21, Convert => tasks::projects]: "project records as Electron pushes them, statuses and links nested; clock and field clocks kept"),
    map!(Data Migration "property_definitions" [13, Convert => records::property_definitions]: "core property_definitions table"),
    map!(Data Migration "readwise_highlights" [32, Copy => readwise::readwise_highlights]: "Step 33 readwise_highlights (data 0039, device-local), rows as stored: the dates stay the ISO text the journal compares"),
    map!(Data Migration "readwise_links" [32, Convert => readwise::readwise_links]: "Step 33 readwise_links (data 0039, device-local), ids kept, updated_at ISO to ms; the readwise.* settings rows go to readwise_run_state (settings.rs)"),
    map!(Data Migration "recently_opened" [29, Convert => nav::recently_opened]: "Step 30 recently_opened (device-local) through domain::recently_opened::record, oldest first: ISO time to ms, the newest 50 kept"),
    map!(Data Migration "reminders" [21, Convert => reminders::reminders]: "reminder records as toOutboundReminderPayload sends them (triggeredAt dropped, triggered sent as pending, no remindAt when anchored); a triggered row also writes its reminder_fires rows and an anchored row keeps its local fire time"),
    map!(Data Migration "saved_filters" [21, Convert => reminders::saved_filters]: "filter records, the drizzle row Electron pushes; projected into core saved_filters (data 0003) and saved_filter_expressions (data 0015)"),
    map!(Data Migration "search_reasons" [29, Convert => nav::search_reasons]: "core search_recents and search_recent_icons (device-local) through domain::search::recents::record, oldest first: ISO time to ms, the newest 20 kept"),
    map!(Data Migration "settings" [9, Convert => settings::settings]: "per-key rules in tables/settings.rs: synced record, meta, local_settings, skipped config caches"),
    map!(Data Migration "statuses" [21, Convert => tasks::statuses]: "statuses of the project record's payload, projected into core project_statuses"),
    map!(Data Migration "sticky_drafts" [16, Convert => row_dumps::sticky_drafts]: "sticky_draft records, the drizzle row Electron pushes"),
    map!(Data Migration "suggestion_feedback" [26, Convert => inbox::suggestion_feedback]: "Step 27 inbox_suggestion_feedback (data 0044, device-local), every row; accepted to 0/1, created_at to ms, tag JSON text kept"),
    map!(Data Migration "sync_devices" [19, Skip]: "device list comes from the server, device id from memry-config.json; the key check is Step 37"),
    map!(Data Migration "sync_history" [17, Convert => sync_history::import]: "Step 17 sync_history: type becomes kind, epoch seconds to ms, newest 500 rows"),
    map!(Data Migration "sync_state" [17, Convert => super::sync_state::import]: "per-key rules in sync_state.rs (SYNC_STATE_KEYS)"),
    map!(Data Migration "tag_categories" [13, Convert => tags::tag_categories]: "core tag_categories table"),
    map!(Data Migration "tag_definitions" [13, Convert => tags::tag_definitions]: "core tag_definitions table"),
    map!(Data Migration "task_activity" [21, Convert => tasks::task_activity]: "task_activity records, the drizzle row Electron pushes"),
    map!(Data Migration "task_canvases" [21, Convert => tasks::task_canvases]: "linkedCanvasIds of the task record's payload; core task_links derives from it; created_at dropped, as Electron's push drops it"),
    map!(Data Migration "task_notes" [21, Convert => tasks::task_notes]: "linkedNoteIds of the task record's payload, projected into core tasks.linked_note_ids and task_links; created_at dropped, as Electron's push drops it"),
    map!(Data Migration "task_tags" [21, Convert => tasks::task_tags]: "tags of the task record's payload, projected into core tasks.tags"),
    map!(Data Migration "tasks" [21, Convert => tasks::tasks]: "task records as Electron pushes them (taskRowToWire); clock and 16 field clocks kept"),
    map!(Data Migration "templates" [13, Convert => row_dumps::templates]: "core templates table"),
    map!(Data Migration "vault_lock_baselines" [14, Convert => locks::vault_lock_baselines]: "Step 14 vault_lock_baselines (data 0027) through vault_locks::write_baseline, updated_at to ms"),
    map!(Data Migration "vault_lock_file_modes" [14, Convert => locks::vault_lock_file_modes]: "Step 14 vault_lock_file_modes (data 0027) through vault_locks::record_file_mode"),
    map!(Data Migration "vault_locks" [14, Convert => locks::vault_locks]: "vault_lock records as Electron pushes them; unclocked rows staged unclocked"),
    map!(Data Migration "vault_metadata" [8, Copy => records::vault_metadata]: "singleton vault uuid into core meta vault.id, bit exact; Step 37 opens the vault under it"),
    // index.db, 16 tables.
    map!(Index Migration "block_link_refs" [13, Rebuild]: "derived link table; rebuilt from vault files"),
    map!(Index Migration "extracted_text" [25, Copy => derived::extracted_text]: "Step 25 extracted_text, rows unchanged; the file text runner reads a file again when its signature or OCR languages moved"),
    map!(Index Migration "file_text_jobs" [25, Copy => derived::file_text_jobs]: "Step 25 file_text_jobs, rows unchanged; the runner resets a moved signature and retries failed jobs, as Electron's does"),
    map!(Index Migration "graph_layouts" [29, Copy => nav::graph_layouts]: "Step 30 graph_layouts in data.db through domain::graph::layouts::put_stored: positions as stored, time to ms, so pinned nodes survive"),
    map!(Index Migration "image_embedding_state" [23, Copy => derived::image_embedding_state]: "copied with vec_images; dropped with it when vec_images has another width; the image lane re-embeds another signature or input_version"),
    map!(Index Migration "note_cache" [13, Rebuild]: "derived note cache rebuilt from vault files and core notes"),
    map!(Index Migration "note_embedding_state" [23, Copy => derived::note_embedding_state]: "copied; current rows also record what their vectors were built from (note_embedding_hashes) so unchanged notes are not embedded again"),
    map!(Index Migration "note_fold_chunks" [14, Rebuild]: "90 day cache"),
    map!(Index Migration "note_links" [13, Rebuild]: "derived links"),
    map!(Index Migration "note_names" [13, Rebuild]: "derived names"),
    map!(Index Migration "note_properties" [13, Rebuild]: "derived properties"),
    map!(Index Migration "note_snapshots" [14, Copy => notes::note_snapshots]: "core note_snapshots (data 0020); user data in a derived database"),
    map!(Index Migration "note_tags" [13, Rebuild]: "derived tags"),
    map!(Index Migration "portal_refs" [13, Rebuild]: "derived portal references"),
    map!(Index Migration "property_definitions" [13, Rebuild]: "cache copy of the data row"),
    map!(Index Migration "property_refs" [13, Rebuild]: "derived property references"),
    // Created in code at open: 8 virtual tables and one state table.
    map!(Data Code "fts_tasks" [21, Rebuild]: "created by the owner step code at open, filled by its projector"),
    map!(Data Code "fts_inbox" [26, Rebuild]: "created by the owner step code at open, filled by its projector"),
    map!(Index Code "fts_notes" [23, Rebuild]: "created by the owner step code at open, filled by its projector"),
    map!(Index Code "vec_notes" [23, Copy => derived::vec_notes]: "vec0 rows byte for byte (same model, width 256, input text); the note family is dropped when one of its tables has another width"),
    map!(Index Code "vec_note_chunks" [23, Copy => derived::vec_note_chunks]: "same rule as vec_notes"),
    map!(Index Code "vec_note_similar" [23, Copy => derived::vec_note_similar]: "same rule as vec_notes"),
    map!(Index Code "vec_images" [23, Copy => derived::vec_images]: "same rule as vec_notes, with image_embedding_state"),
    map!(Index Code "vec_voice" [23, Copy => derived::vec_voice]: "same rule as vec_notes, with voice_embedding_state"),
    map!(Index Code "voice_embedding_state" [23, Copy => derived::voice_embedding_state]: "copied with vec_voice; dropped with it when vec_voice has another width"),
    // After every record table: queued pushes are planned against the staged records.
    map!(Data Migration "sync_tombstone_clocks" [17, Copy => queue::sync_tombstone_clocks]: "core sync_tombstone_clocks (data 0005); the note family row under note and journal"),
    map!(Data Migration "sync_queue" [17, Convert => queue::sync_queue]: "folded per item into core outbox rows through outbox::enqueue; deletes write their tombstone; note_body rows become CRDT outbox rows (docs.rs)"),
    map!(Data Migration "sync_pending_deletes" [17, Convert => replay::sync_pending_deletes]: "replayed as flushPendingLocalDeletes does: core outbox delete rows plus tombstone sync items; a delete of a re-created id is dropped"),
    map!(Data Migration "sync_intents" [17, Convert => replay::sync_intents]: "replayed in seq order as drainSyncIntents does, before the dirty sweeps: a task or project create or update becomes an outbox row with its clock and the field clocks of changedFields ticked under the device; a delete intent repeats its sync_pending_deletes row; a delete whose row exists again is dropped with that row; unreadable rows dropped and counted"),
    map!(Data Migration "note_body_sync" [17, Convert => super::docs::note_body_sync]: "Step 17 note_body_sync; pushed_state_vector dropped and counted (not in core); after note_metadata and sync_queue, its in-flight full states name a staged note"),
    // Last: it counts the merge into the records every table above wrote.
    map!(Data Migration "sync_unknown_fields" [16, Convert => unknown_fields::import]: "merged into the verbatim sync_items.payload of the same (type, item_id)"),
];

/// What a refused user is told a pending stage carries, in their words. `None` for a name that
/// is no stage (the coverage test holds every pending entry to a known one).
pub fn pending_area(stage: &str) -> Option<&'static str> {
    Some(match stage {
        "36c3" => "sync progress",
        "36c4" => "note edit history",
        "36d1" => "inbox items, calendars or bookmarks",
        // `settings.rs` `TAG_RENAME_JOB`: the previous app finishes it at its next start.
        "tagRename" => "tag rename that has not finished",
        _ => return None,
    })
}

pub fn mapping(db: SourceDb, table: &str) -> Option<&'static TableMapping> {
    TABLE_MAP.iter().find(|m| m.db == db && m.table == table)
}

#[cfg(test)]
mod coverage_tests;

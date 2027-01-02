//! Forward-only migration lists for `data.db`, `index.db`, and `vectors.db`.

use super::Migration;

/// `data.db`: source of record, then the typed projections over it.
pub const DATA_MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        name: "baseline",
        sql: include_str!("data/0001_baseline.sql"),
    },
    Migration {
        version: 2,
        name: "projections",
        sql: include_str!("data/0002_projections.sql"),
    },
    Migration {
        version: 3,
        name: "saved_filters",
        sql: include_str!("data/0003_saved_filters.sql"),
    },
    Migration {
        version: 4,
        name: "inbox",
        sql: include_str!("data/0004_inbox.sql"),
    },
    Migration {
        version: 5,
        name: "tombstone_clocks",
        sql: include_str!("data/0005_tombstone_clocks.sql"),
    },
    // Spec 007 calendar: after main's 0005, so an install that already ran
    // 0005 still receives these.
    Migration {
        version: 6,
        name: "calendar",
        sql: include_str!("data/0006_calendar.sql"),
    },
    Migration {
        version: 7,
        name: "calendar_source_states",
        sql: include_str!("data/0007_calendar_source_states.sql"),
    },
    Migration {
        version: 8,
        name: "calendar_push_queue",
        sql: include_str!("data/0008_calendar_push_queue.sql"),
    },
    Migration {
        version: 9,
        name: "bookmarks",
        sql: include_str!("data/0009_bookmarks.sql"),
    },
    Migration {
        version: 10,
        name: "note_body_tags",
        sql: include_str!("data/0010_note_body_tags.sql"),
    },
    Migration {
        version: 11,
        name: "yjs_doc_epochs",
        sql: include_str!("data/0011_yjs_doc_epochs.sql"),
    },
    Migration {
        version: 12,
        name: "journal_aliases",
        sql: include_str!("data/0012_journal_aliases.sql"),
    },
    // main's 13..18, shipped in v2026-11-05.2 and later (18 in v2026-11-23).
    // feat/tauri-v2 builds had used 13..22, then 15..24, then 17..28, then
    // 18..38, for the entries from 19 on; `legacy_numbering` moves a file of
    // any of them onto this numbering (#4052, #4438, #5221).
    Migration {
        version: 13,
        name: "calendar_cursor_reset",
        sql: include_str!("data/0013_calendar_cursor_reset.sql"),
    },
    Migration {
        version: 14,
        name: "calendar_foreign_cursor_reset",
        sql: include_str!("data/0014_calendar_foreign_cursor_reset.sql"),
    },
    Migration {
        version: 15,
        name: "saved_filter_expressions",
        sql: include_str!("data/0015_saved_filter_expressions.sql"),
    },
    Migration {
        version: 16,
        name: "inbox_attachments",
        sql: include_str!("data/0016_inbox_attachments.sql"),
    },
    Migration {
        version: 17,
        name: "search_recents",
        sql: include_str!("data/0017_search_recents.sql"),
    },
    Migration {
        version: 18,
        name: "note_attachment_uploads",
        sql: include_str!("data/0018_note_attachment_uploads.sql"),
    },
    Migration {
        version: 19,
        name: "attachment_download_failures",
        sql: include_str!("data/0019_attachment_download_failures.sql"),
    },
    // feat/tauri-v2's own, shifted one up in the main -> feat/tauri-v2 merge of #5221 so
    // main's shipped 18 keeps its number; `legacy_numbering` moves a file a build before that
    // merge left (own migrations from 18) onto this numbering.
    Migration {
        version: 20,
        name: "note_snapshots",
        sql: include_str!("data/0020_note_snapshots.sql"),
    },
    Migration {
        version: 21,
        name: "local_settings",
        sql: include_str!("data/0021_local_settings.sql"),
    },
    Migration {
        version: 22,
        name: "note_files",
        sql: include_str!("data/0022_note_files.sql"),
    },
    Migration {
        version: 23,
        name: "notes_device_tables",
        sql: include_str!("data/0023_notes_device_tables.sql"),
    },
    Migration {
        version: 24,
        name: "note_file_hashes",
        sql: include_str!("data/0024_note_file_hashes.sql"),
    },
    Migration {
        version: 25,
        name: "note_identity",
        sql: include_str!("data/0025_note_identity.sql"),
    },
    Migration {
        version: 26,
        name: "wiki_name_keys",
        sql: include_str!("data/0026_wiki_name_keys.sql"),
    },
    Migration {
        version: 27,
        name: "vault_locks",
        sql: include_str!("data/0027_vault_locks.sql"),
    },
    Migration {
        version: 28,
        name: "note_large_files",
        sql: include_str!("data/0028_note_large_files.sql"),
    },
    Migration {
        version: 29,
        name: "note_file_marks",
        sql: include_str!("data/0029_note_file_marks.sql"),
    },
    Migration {
        version: 30,
        name: "desktop_record_types",
        sql: include_str!("data/0030_desktop_record_types.sql"),
    },
    Migration {
        version: 31,
        name: "agent_records",
        sql: include_str!("data/0031_agent_records.sql"),
    },
    // 31 follows the main -> feat/tauri-v2 shifts: main's #4419 keeps data
    // 0017, and feat's own 0017-0028 (28 is #4456's agent records) moved to
    // 0018-0029 (#4438); main's #5526 keeps 0018, and they moved on to
    // 0019-0030 (#5221). 31 must not land before 29 and 30: the runner
    // applies only `version > user_version`.
    Migration {
        version: 32,
        name: "sync_refused_items",
        sql: include_str!("data/0032_sync_refused_items.sql"),
    },
    Migration {
        version: 33,
        name: "sync_hardening",
        sql: include_str!("data/0033_sync_hardening.sql"),
    },
    Migration {
        version: 34,
        name: "note_body_sync",
        sql: include_str!("data/0034_note_body_sync.sql"),
    },
    Migration {
        version: 35,
        name: "inbox_jobs",
        sql: include_str!("data/0035_inbox_jobs.sql"),
    },
    Migration {
        version: 36,
        name: "attachment_sync",
        sql: include_str!("data/0036_attachment_sync.sql"),
    },
    Migration {
        version: 37,
        name: "recents",
        sql: include_str!("data/0037_recents.sql"),
    },
    Migration {
        version: 38,
        name: "canvases",
        sql: include_str!("data/0038_canvases.sql"),
    },
    Migration {
        version: 39,
        name: "task_links",
        sql: include_str!("data/0039_task_links.sql"),
    },
    Migration {
        version: 40,
        name: "readwise",
        sql: include_str!("data/0040_readwise.sql"),
    },
    Migration {
        version: 41,
        name: "manifest_watermark",
        sql: include_str!("data/0041_manifest_watermark.sql"),
    },
    Migration {
        version: 42,
        name: "note_snapshot_outside_writes",
        sql: include_str!("data/0042_note_snapshot_outside_writes.sql"),
    },
    Migration {
        version: 43,
        name: "reminder_fires",
        sql: include_str!("data/0043_reminder_fires.sql"),
    },
    Migration {
        version: 44,
        name: "inbox_suggestion_feedback",
        sql: include_str!("data/0044_inbox_suggestion_feedback.sql"),
    },
    Migration {
        version: 45,
        name: "graph_layouts",
        sql: include_str!("data/0045_graph_layouts.sql"),
    },
    Migration {
        version: 46,
        name: "attachment_revivals",
        sql: include_str!("data/0046_attachment_revivals.sql"),
    },
    Migration {
        version: 47,
        name: "note_pulled_marks",
        sql: include_str!("data/0047_note_pulled_marks.sql"),
    },
    Migration {
        version: 48,
        name: "canvas_scene_marks",
        sql: include_str!("data/0048_canvas_scene_marks.sql"),
    },
    Migration {
        version: 49,
        name: "calendar_device_calendars",
        sql: include_str!("data/0049_calendar_device_calendars.sql"),
    },
    Migration {
        version: 50,
        name: "inbox_processing_error",
        sql: include_str!("data/0050_inbox_processing_error.sql"),
    },
    Migration {
        version: 51,
        name: "attachment_file_stamps",
        sql: include_str!("data/0051_attachment_file_stamps.sql"),
    },
    Migration {
        version: 52,
        name: "task_write_indexes",
        sql: include_str!("data/0052_task_write_indexes.sql"),
    },
    Migration {
        version: 53,
        name: "calendar_device_sources",
        sql: include_str!("data/0053_calendar_device_sources.sql"),
    },
    Migration {
        version: 54,
        name: "sync_items_live",
        sql: include_str!("data/0054_sync_items_live.sql"),
    },
    Migration {
        version: 55,
        name: "reminder_repeat_and_event_alerts",
        sql: include_str!("data/0055_reminder_repeat_and_event_alerts.sql"),
    },
    Migration {
        version: 56,
        name: "icon_colors",
        sql: include_str!("data/0056_icon_colors.sql"),
    },
    Migration {
        version: 57,
        name: "note_opens",
        sql: include_str!("data/0057_note_opens.sql"),
    },
    Migration {
        version: 58,
        name: "note_previews",
        sql: include_str!("data/0058_note_previews.sql"),
    },
    Migration {
        version: 59,
        name: "folder_disk_seen",
        sql: include_str!("data/0059_folder_disk_seen.sql"),
    },
    Migration {
        version: 60,
        name: "hot_query_indexes",
        sql: include_str!("data/0060_hot_query_indexes.sql"),
    },
    Migration {
        version: 61,
        name: "tag_indexes_and_field_holders",
        sql: include_str!("data/0061_tag_indexes_and_field_holders.sql"),
    },
    Migration {
        version: 62,
        name: "note_list_and_file_indexes",
        sql: include_str!("data/0062_note_list_and_file_indexes.sql"),
    },
    Migration {
        version: 63,
        name: "behind_orphans_calendar_indexes",
        sql: include_str!("data/0063_behind_orphans_calendar_indexes.sql"),
    },
    Migration {
        version: 64,
        name: "large_notes_suggest_links_attach_indexes",
        sql: include_str!("data/0064_large_notes_suggest_links_attach_indexes.sql"),
    },
    Migration {
        version: 65,
        name: "aliases_inbox_tags_indexes",
        sql: include_str!("data/0065_aliases_inbox_tags_indexes.sql"),
    },
    Migration {
        version: 66,
        name: "filed_voice_cal_ext_note_attachments_indexes",
        sql: include_str!("data/0066_filed_voice_cal_ext_note_attachments_indexes.sql"),
    },
    Migration {
        version: 67,
        name: "calendar_readwise_journal_outbox_indexes",
        sql: include_str!("data/0067_calendar_readwise_journal_outbox_indexes.sql"),
    },
    Migration {
        version: 68,
        name: "snapshot_dirty_mark",
        sql: include_str!("data/0068_snapshot_dirty_mark.sql"),
    },
];

/// `index.db`: the rebuildable search and link index.
///
/// An `index.db` at a lower version migrates in place through this list and
/// keeps every row; only a damaged file, or one written by a newer build, is
/// deleted and rebuilt (`index_db`). So an entry is hand written, additive and
/// idempotent (`IF NOT EXISTS`), exactly like a `data.db` migration.
pub const INDEX_MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        name: "fts",
        sql: include_str!("index/0001_fts.sql"),
    },
    Migration {
        version: 2,
        name: "link_target_keys",
        sql: include_str!("index/0002_link_target_keys.sql"),
    },
    Migration {
        version: 3,
        name: "fts_inbox",
        sql: include_str!("index/0003_fts_inbox.sql"),
    },
    Migration {
        version: 4,
        name: "file_text",
        sql: include_str!("index/0004_file_text.sql"),
    },
    Migration {
        version: 5,
        name: "note_stats",
        sql: include_str!("index/0005_note_stats.sql"),
    },
    Migration {
        version: 6,
        name: "note_stats_header_read",
        sql: include_str!("index/0006_note_stats_header_read.sql"),
    },
    Migration {
        version: 7,
        name: "note_fold_chunks",
        sql: include_str!("index/0007_note_fold_chunks.sql"),
    },
    Migration {
        version: 8,
        name: "block_refs",
        sql: include_str!("index/0008_block_refs.sql"),
    },
    Migration {
        version: 9,
        name: "embedding_state",
        sql: include_str!("index/0009_embedding_state.sql"),
    },
    Migration {
        version: 10,
        name: "property_refs",
        sql: include_str!("index/0010_property_refs.sql"),
    },
    Migration {
        version: 11,
        name: "note_embedding_hashes",
        sql: include_str!("index/0011_note_embedding_hashes.sql"),
    },
    Migration {
        version: 12,
        name: "canvas_refs",
        sql: include_str!("index/0012_canvas_refs.sql"),
    },
    Migration {
        version: 13,
        name: "embed_links",
        sql: include_str!("index/0013_embed_links.sql"),
    },
    Migration {
        version: 14,
        name: "fts_tasks_id",
        sql: include_str!("index/0014_fts_tasks_id.sql"),
    },
    Migration {
        version: 15,
        name: "note_frontmatter_hash",
        sql: include_str!("index/0015_note_frontmatter_hash.sql"),
    },
    Migration {
        version: 16,
        name: "fts_notes_inbox_id",
        sql: include_str!("index/0016_fts_notes_inbox_id.sql"),
    },
    Migration {
        version: 17,
        name: "property_object_linked_indexes",
        sql: include_str!("index/0017_property_object_linked_indexes.sql"),
    },
    Migration {
        version: 18,
        name: "portal_links_and_fold_chunks_indexes",
        sql: include_str!("index/0018_portal_links_and_fold_chunks_indexes.sql"),
    },
];

/// `vectors.db`: the semantic-search cache. Unlike `index.db` it migrates
/// forward like `data.db`, so a schema bump never throws away hours of
/// embedding; every entry is additive so an older build still reads the file.
pub const VECTOR_MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        name: "note_vectors",
        sql: include_str!("vectors/0001_note_vectors.sql"),
    },
    Migration {
        version: 2,
        name: "note_embed_attempts",
        sql: include_str!("vectors/0002_note_embed_attempts.sql"),
    },
];

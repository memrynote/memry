//! Typed builders for every table of an Electron vault database pair (#3553, W1).
//!
//! Each builder names its table's columns as the frozen Electron schema declares them;
//! `fixture.rs` holds the list equal to the replayed schema, so a column Electron adds or drops
//! fails there. A builder sets the columns given and leaves the rest to [`electron_db::seed`].
#![allow(dead_code)]

use rusqlite::Connection;
use rusqlite::types::Value;

use super::electron_db;

/// The column a builder field names: the field without its `r#`.
const fn column(ident: &'static str) -> &'static str {
    match ident.as_bytes() {
        [b'r', b'#', rest @ ..] => match std::str::from_utf8(rest) {
            Ok(name) => name,
            Err(_) => panic!("not UTF-8"),
        },
        _ => ident,
    }
}

macro_rules! builders {
    ($($name:ident $db:literal $table:literal { $($col:ident: $ty:ty),* $(,)? })*) => {
        $(
            #[derive(Debug, Default, Clone)]
            pub struct $name {
                $(pub $col: Option<$ty>,)*
            }

            impl $name {
                pub fn seed(&self, conn: &Connection) {
                    let mut values: Vec<(&str, Value)> = Vec::new();
                    $(
                        if let Some(value) = &self.$col {
                            values.push((column(stringify!($col)), Value::from(value.clone())));
                        }
                    )*
                    electron_db::seed(conn, $table, &values);
                }
            }
        )*

        /// `(db, table, columns)` of every builder.
        pub const BUILDERS: &[(&str, &str, &[&str])] = &[
            $(($db, $table, &[$(column(stringify!($col))),*]),)*
        ];
    };
}

#[rustfmt::skip]
builders! {
    AgentConversations "data.db" "agent_conversations" { id: String, vault_id: String, title_ciphertext: String, backend: String, trust_list: String, pinned: i64, vector_clock: String, field_clocks: String, created_at: i64, updated_at: i64, deleted_at: i64, last_synced_at: i64, backend_model: String }
    AgentMessages "data.db" "agent_messages" { id: String, conversation_id: String, role: String, content_ciphertext: String, attachments_ciphertext: String, tool_call_id: String, status: String, vector_clock: String, created_at: i64, updated_at: i64, deleted_at: i64 }
    AttachmentDownloadFailures "data.db" "attachment_download_failures" { id: String, owner_id: String, attachment_id: String, reason: String, attempts: i64, last_error: String, next_attempt_at: i64, updated_at: i64 }
    AttachmentFiles "data.db" "attachment_files" { note_id: String, path: String, attachment_id: String, recorded_at: i64 }
    AttachmentUploadQueue "data.db" "attachment_upload_queue" { id: String, note_id: String, disk_path: String, attempts: i64, last_error: String, created_at: i64, updated_at: i64 }
    Bookmarks "data.db" "bookmarks" { id: String, item_type: String, item_id: String, position: i64, created_at: String, clock: String, synced_at: String }
    CalendarBindings "data.db" "calendar_bindings" { id: String, source_type: String, source_id: String, provider: String, remote_calendar_id: String, remote_event_id: String, ownership_mode: String, writeback_mode: String, remote_version: String, last_local_snapshot: String, archived_at: String, clock: String, synced_at: String, created_at: String, modified_at: String }
    CalendarEvents "data.db" "calendar_events" { id: String, title: String, description: String, location: String, start_at: String, end_at: String, timezone: String, is_all_day: i64, recurrence_rule: String, recurrence_exceptions: String, archived_at: String, clock: String, synced_at: String, created_at: String, modified_at: String, target_calendar_id: String, field_clocks: String, attendees: String, reminders: String, visibility: String, color_id: String, conference_data: String, parent_event_id: String, original_start_time: String }
    CalendarExternalEvents "data.db" "calendar_external_events" { id: String, source_id: String, remote_event_id: String, remote_etag: String, remote_updated_at: String, title: String, description: String, location: String, start_at: String, end_at: String, timezone: String, is_all_day: i64, status: String, recurrence_rule: String, raw_payload: String, archived_at: String, clock: String, synced_at: String, created_at: String, modified_at: String, attendees: String, reminders: String, visibility: String, color_id: String, conference_data: String }
    CalendarSources "data.db" "calendar_sources" { id: String, provider: String, kind: String, account_id: String, remote_id: String, title: String, timezone: String, color: String, is_primary: i64, is_selected: i64, is_memry_managed: i64, sync_cursor: String, sync_status: String, last_synced_at: String, metadata: String, archived_at: String, clock: String, synced_at: String, created_at: String, modified_at: String, last_error: String }
    CanvasAssets "data.db" "canvas_assets" { vault_id: String, canvas_id: String, content_hash: String, attachment_id: String, file_id: String, filename: String, mime_type: String, size_bytes: i64, chunk_hashes: String, created_at: i64 }
    CanvasEntityEdges "data.db" "canvas_entity_edges" { canvas_id: String, arrow_id: String, source_type: String, source_id: String, target_type: String, target_id: String }
    CanvasEntityRefs "data.db" "canvas_entity_refs" { canvas_id: String, entity_type: String, entity_id: String }
    CanvasFolders "data.db" "canvas_folders" { id: String, vault_id: String, path: String, icon: String, created_at: i64, updated_at: i64, deleted_at: i64, clock: String, synced_at: i64, icon_color: String }
    CanvasLibraryItems "data.db" "canvas_library_items" { id: String, vault_id: String, item_ciphertext: String, vector_clock: String, created_at: i64, updated_at: i64, deleted_at: i64, last_synced_at: i64, clock: String }
    Canvases "data.db" "canvases" { id: String, vault_id: String, title: String, snapshot_ciphertext: String, vector_clock: String, created_at: i64, updated_at: i64, deleted_at: i64, last_synced_at: i64, clock: String, file_path: String, folder: String, icon: String, owner_note_id: String, icon_color: String }
    CrdtBodyDebts "data.db" "crdt_body_debts" { note_id: String, reason: String, lowest_cursor: i64, generation: i64, failures: i64, last_failed_at: i64, needs_walk: i64, created_at: i64, updated_at: i64 }
    CrdtBodyWithheld "data.db" "crdt_body_withheld" { note_id: String, created_at: i64 }
    CrdtOwedFileBodies "data.db" "crdt_owed_file_bodies" { note_id: String, created_at: i64 }
    CustomIcons "data.db" "custom_icons" { id: String, name: String, ext: String, data: String, created_at: String, updated_at: String, clock: String, synced_at: String }
    DeletedAssetReleases "data.db" "deleted_asset_releases" { item_type: String, item_id: String, deleted_at: i64, attachment_ids: String }
    FilingHistory "data.db" "filing_history" { id: String, item_type: String, item_content: String, filed_to: String, filed_action: String, tags: String, filed_at: String }
    FolderConfigs "data.db" "folder_configs" { path: String, icon: String, clock: String, created_at: String, modified_at: String, icon_color: String }
    HomePages "data.db" "home_pages" { id: String, name: String, icon: String, position: i64, widgets: String, created_at: String, updated_at: String, clock: String, synced_at: String, cover: String }
    InboxAttachmentUploads "data.db" "inbox_attachment_uploads" { item_id: String, created_at: i64 }
    InboxItemTags "data.db" "inbox_item_tags" { id: String, item_id: String, tag: String, created_at: String }
    InboxItems "data.db" "inbox_items" { id: String, r#type: String, title: String, content: String, created_at: String, modified_at: String, filed_at: String, filed_to: String, filed_action: String, snoozed_until: String, snooze_reason: String, viewed_at: String, processing_status: String, processing_error: String, metadata: String, attachment_path: String, thumbnail_path: String, transcription: String, transcription_status: String, source_url: String, source_title: String, archived_at: String, clock: String, synced_at: String, local_only: i64, capture_source: String, attachment_id: String }
    InboxJobs "data.db" "inbox_jobs" { id: String, item_id: String, r#type: String, status: String, run_at: String, attempts: i64, max_attempts: i64, payload: String, result: String, last_error: String, started_at: String, completed_at: String, created_at: String, updated_at: String }
    InboxStats "data.db" "inbox_stats" { id: String, date: String, capture_count_link: i64, capture_count_note: i64, capture_count_image: i64, capture_count_voice: i64, capture_count_clip: i64, capture_count_pdf: i64, capture_count_social: i64, processed_count: i64, archived_count: i64, capture_count_reminder: i64 }
    NoteBodySync "data.db" "note_body_sync" { note_id: String, last_sent_at: i64, last_confirmed_at: i64, last_failed_at: i64, last_rejected_at: i64, updated_at: i64, last_snapshot_at: i64, pushed_state_vector: String }
    NoteMetadata "data.db" "note_metadata" { id: String, path: String, title: String, emoji: String, file_type: String, mime_type: String, file_size: i64, attachment_id: String, attachment_references: String, local_only: i64, sync_policy: String, journal_date: String, property_definition_names: String, clock: String, synced_at: String, created_at: String, modified_at: String, stored_at: String, icon_color: String }
    NotePositions "data.db" "note_positions" { path: String, folder_path: String, position: i64 }
    NotesCreatedHere "data.db" "notes_created_here" { note_id: String, created_at: i64 }
    ProjectLinks "data.db" "project_links" { id: String, project_id: String, item_type: String, item_id: String, position: i64, created_at: String, pinned: i64 }
    Projects "data.db" "projects" { id: String, name: String, description: String, color: String, icon: String, position: i64, is_inbox: i64, created_at: String, modified_at: String, archived_at: String, clock: String, field_clocks: String, synced_at: String, home_note_id: String }
    PropertyDefinitions "data.db" "property_definitions" { name: String, r#type: String, options: String, default_value: String, color: String, created_at: String, clock: String, synced_at: String }
    ReadwiseHighlights "data.db" "readwise_highlights" { highlight_id: i64, book_id: i64, highlighted_at: String, created_at: String, deleted: i64 }
    ReadwiseLinks "data.db" "readwise_links" { id: i64, readwise_book_id: i64, reader_document_id: String, note_id: String, state: String, updated_at: String }
    RecentlyOpened "data.db" "recently_opened" { id: String, item_id: String, item_type: String, opened_at: String }
    Reminders "data.db" "reminders" { id: String, target_type: String, target_id: String, remind_at: String, highlight_text: String, highlight_start: i64, highlight_end: i64, title: String, note: String, status: String, triggered_at: String, dismissed_at: String, snoozed_until: String, created_at: String, modified_at: String, anchor_id: String, clock: String, synced_at: String }
    SavedFilters "data.db" "saved_filters" { id: String, name: String, config: String, position: i64, created_at: String, clock: String, synced_at: String, expression: String }
    SearchReasons "data.db" "search_reasons" { id: String, item_id: String, item_type: String, item_title: String, item_icon: String, search_query: String, visited_at: String }
    Settings "data.db" "settings" { key: String, value: String, modified_at: String }
    Statuses "data.db" "statuses" { id: String, project_id: String, name: String, color: String, position: i64, is_default: i64, is_done: i64, created_at: String }
    StickyDrafts "data.db" "sticky_drafts" { id: String, content: String, kind: String, created_at: String, modified_at: String, clock: String, synced_at: String }
    SuggestionFeedback "data.db" "suggestion_feedback" { id: String, item_id: String, item_type: String, suggested_to: String, actual_to: String, accepted: i64, confidence: i64, suggested_tags: String, actual_tags: String, created_at: String }
    SyncDevices "data.db" "sync_devices" { id: String, name: String, platform: String, os_version: String, app_version: String, linked_at: i64, last_sync_at: i64, is_current_device: i64, signing_public_key: String }
    SyncHistory "data.db" "sync_history" { id: String, r#type: String, item_count: i64, direction: String, details: String, duration_ms: i64, created_at: i64 }
    SyncIntents "data.db" "sync_intents" { seq: i64, r#type: String, item_id: String, op: String, args: String, attempts: i64, last_error: String, created_at: i64 }
    SyncPendingDeletes "data.db" "sync_pending_deletes" { r#type: String, item_id: String, payload: String, created_at: i64 }
    SyncQueue "data.db" "sync_queue" { id: String, r#type: String, item_id: String, operation: String, payload: String, priority: i64, attempts: i64, last_attempt: i64, error_message: String, created_at: i64 }
    SyncState "data.db" "sync_state" { key: String, value: String, updated_at: i64 }
    SyncTombstoneClocks "data.db" "sync_tombstone_clocks" { r#type: String, item_id: String, clock: String, updated_at: i64 }
    SyncUnknownFields "data.db" "sync_unknown_fields" { r#type: String, item_id: String, fields: String, updated_at: i64, nested_fields: String }
    TagCategories "data.db" "tag_categories" { id: String, name: String, sort_order: i64, clock: String, created_at: String, updated_at: String, deleted_at: String }
    TagDefinitions "data.db" "tag_definitions" { name: String, color: String, icon: String, clock: String, created_at: String, category_id: String, sort_order: i64, views: String, color_authored: i64, schema: String }
    TaskActivity "data.db" "task_activity" { id: String, task_id: String, action: String, field: String, old_value: String, new_value: String, actor: String, device_id: String, created_at: String, clock: String, synced_at: String }
    TaskCanvases "data.db" "task_canvases" { task_id: String, canvas_id: String, created_at: String }
    TaskNotes "data.db" "task_notes" { task_id: String, note_id: String, created_at: String }
    TaskTags "data.db" "task_tags" { task_id: String, tag: String }
    Tasks "data.db" "tasks" { id: String, project_id: String, status_id: String, parent_id: String, title: String, description: String, priority: i64, position: i64, due_date: String, due_time: String, start_date: String, repeat_config: String, repeat_from: String, source_note_id: String, completed_at: String, archived_at: String, clock: String, field_clocks: String, synced_at: String, created_at: String, modified_at: String, fields: String, duration_minutes: i64 }
    Templates "data.db" "templates" { id: String, name: String, description: String, icon: String, tags: String, properties: String, content: String, clock: String, synced_at: String, created_at: String, modified_at: String }
    VaultLockBaselines "data.db" "vault_lock_baselines" { note_id: String, content_hash: String, content: String, updated_at: String }
    VaultLockFileModes "data.db" "vault_lock_file_modes" { path: String, mode: i64, identity: String }
    VaultLocks "data.db" "vault_locks" { id: String, target_kind: String, target: String, locked: i64, created_at: String, updated_at: String, clock: String, synced_at: String }
    VaultMetadata "data.db" "vault_metadata" { id: String, vault_uuid: String, created_at: i64, updated_at: i64 }
    BlockLinkRefs "index.db" "block_link_refs" { source_note_id: String, target_key: String, anchor: String }
    ExtractedText "index.db" "extracted_text" { note_id: String, source: String, part: i64, method: String, text: String }
    FileTextJobs "index.db" "file_text_jobs" { note_id: String, source: String, signature: String, status: String, page_count: i64, error: String, app_version: String, updated_at: String, ocr_languages: String }
    GraphLayouts "index.db" "graph_layouts" { view_key: String, positions: String, updated_at: String }
    ImageEmbeddingState "index.db" "image_embedding_state" { note_id: String, source: String, signature: String, input_version: i64 }
    NoteCache "index.db" "note_cache" { id: String, path: String, title: String, file_type: String, mime_type: String, file_size: i64, attachment_id: String, emoji: String, local_only: i64, content_hash: String, word_count: i64, character_count: i64, snippet: String, date: String, clock: String, synced_at: String, created_at: String, modified_at: String, indexed_at: String, cover: String, task_ids: String, task_checks: String, pending_write_hash: String, frontmatter_hash: String, icon_color: String }
    NoteEmbeddingState "index.db" "note_embedding_state" { note_id: String, input_version: i64, chunk_count: i64, input_hash: String }
    NoteFoldChunks "index.db" "note_fold_chunks" { chunk_hash: String, language: String, model_id: String, payload: String, created_at: i64 }
    NoteLinks "index.db" "note_links" { source_id: String, target_id: String, target_title: String, target_key: String }
    NoteNames "index.db" "note_names" { note_id: String, key: String, display: String, kind: String }
    NoteProperties "index.db" "note_properties" { note_id: String, name: String, value: String, r#type: String, yaml_string: i64 }
    NoteSnapshots "index.db" "note_snapshots" { id: String, note_id: String, content: String, title: String, word_count: i64, content_hash: String, reason: String, created_at: String }
    NoteTags "index.db" "note_tags" { note_id: String, tag: String, position: i64, pinned_at: String, in_header: i64 }
    PortalRefs "index.db" "portal_refs" { host_note_id: String, ordinal: i64, source_note_id: String, anchor: String, root: i64, kind: String }
    IndexPropertyDefinitions "index.db" "property_definitions" { name: String, r#type: String, options: String, default_value: String, color: String, created_at: String, clock: String, synced_at: String }
    PropertyRefs "index.db" "property_refs" { source_note_id: String, property_name: String, target_type: String, target_id: String }
    FtsTasks "data.db" "fts_tasks" { id: String, title: String, description: String, tags: String }
    FtsInbox "data.db" "fts_inbox" { id: String, title: String, content: String, transcription: String, source_title: String }
    FtsNotes "index.db" "fts_notes" { id: String, title: String, content: String, tags: String }
    VecNotes "index.db" "vec_notes" { note_id: String, embedding: Vec<u8> }
    VecNoteChunks "index.db" "vec_note_chunks" { chunk_id: String, embedding: Vec<u8> }
    VecNoteSimilar "index.db" "vec_note_similar" { note_id: String, embedding: Vec<u8> }
    VecImages "index.db" "vec_images" { image_key: String, embedding: Vec<u8> }
    VecVoice "index.db" "vec_voice" { chunk_id: String, embedding: Vec<u8> }
    VoiceEmbeddingState "index.db" "voice_embedding_state" { item_id: String, source: String, input_version: i64, chunks: i64 }
}

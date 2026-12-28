//! Every integration test of this crate that does not need a process of its own, built as one
//! test binary. Each file under tests/ used to be a binary of its own that linked the crate and
//! its dependencies again: hundreds of links per CI run. A file that needs its own process (it
//! re-runs its binary, pins process-wide state, installs a global allocator, or a command names
//! it with `--test`) gets a `[[test]]` target in Cargo.toml instead. `every_test_file_is_built`
//! keeps a new file from being left out of both: with `autotests = false` it would never compile.

// The desktop record tests seed `vault_locks`, which exists only with `markdown` (desktop builds).
mod body_pack_server;
#[cfg(feature = "markdown")]
mod desktop_relay;
mod driver_fakes;
#[cfg(feature = "markdown")]
mod editor_support;
mod http_fakes;
#[cfg(feature = "markdown")]
mod note_identity_support;
mod stamp_gate;
mod support;

#[path = "account_setup.rs"]
mod account_setup;
#[path = "agent_envelope_vectors.rs"]
mod agent_envelope_vectors;
#[path = "agent_records_sync.rs"]
mod agent_records_sync;
#[path = "api_article_extract.rs"]
mod api_article_extract;
#[path = "api_attachment_fetch.rs"]
mod api_attachment_fetch;
#[path = "api_content_admin_templates.rs"]
mod api_content_admin_templates;
#[path = "api_file_text_search.rs"]
mod api_file_text_search;
#[path = "api_inbox.rs"]
mod api_inbox;
#[path = "api_inbox_attachments.rs"]
mod api_inbox_attachments;
#[path = "api_inbox_suggest.rs"]
mod api_inbox_suggest;
#[path = "api_journal.rs"]
mod api_journal;
#[path = "api_mention_tokens.rs"]
mod api_mention_tokens;
#[path = "api_note_attachment_queue.rs"]
mod api_note_attachment_queue;
#[path = "api_note_full_width.rs"]
mod api_note_full_width;
#[path = "api_note_previews.rs"]
mod api_note_previews;
#[path = "api_notes_write.rs"]
mod api_notes_write;
#[path = "api_search.rs"]
mod api_search;
#[path = "api_search_cjk.rs"]
mod api_search_cjk;
#[cfg(feature = "markdown")]
#[path = "api_search_file_text.rs"]
mod api_search_file_text;
#[path = "api_search_reindex_batches.rs"]
mod api_search_reindex_batches;
#[path = "api_sticky_store.rs"]
mod api_sticky_store;
#[path = "api_sync_declaration.rs"]
mod api_sync_declaration;
#[path = "api_sync_drain.rs"]
mod api_sync_drain;
#[path = "api_sync_oversized_update.rs"]
mod api_sync_oversized_update;
#[path = "api_sync_pass.rs"]
mod api_sync_pass;
#[path = "api_task_conformance.rs"]
mod api_task_conformance;
#[path = "api_task_location_options.rs"]
mod api_task_location_options;
#[path = "api_task_store.rs"]
mod api_task_store;
#[path = "api_task_tree.rs"]
mod api_task_tree;
#[path = "api_task_views.rs"]
mod api_task_views;
#[path = "api_tasks.rs"]
mod api_tasks;
#[path = "api_tasks_bounds.rs"]
mod api_tasks_bounds;
#[path = "api_typed_checklist.rs"]
mod api_typed_checklist;
#[path = "api_vault_reads.rs"]
mod api_vault_reads;
#[path = "api_vault_sync.rs"]
mod api_vault_sync;
#[path = "attachment_cache.rs"]
mod attachment_cache;
#[path = "attachment_delete_records.rs"]
mod attachment_delete_records;
#[path = "attachment_download.rs"]
mod attachment_download;
#[path = "attachment_holds.rs"]
mod attachment_holds;
#[path = "attachment_manifest_id.rs"]
mod attachment_manifest_id;
#[path = "attachment_manifest_vectors.rs"]
mod attachment_manifest_vectors;
#[path = "attachment_plan.rs"]
mod attachment_plan;
#[path = "attachment_runners.rs"]
mod attachment_runners;
#[path = "attachment_stream.rs"]
mod attachment_stream;
#[path = "attachment_sync_perf.rs"]
mod attachment_sync_perf;
#[path = "attachment_upload_wire.rs"]
mod attachment_upload_wire;
#[path = "auth_session.rs"]
mod auth_session;
#[path = "auth_sign_out_marker.rs"]
mod auth_sign_out_marker;
#[path = "auth_web_callback.rs"]
mod auth_web_callback;
#[path = "batch_hydration_perf_guards.rs"]
mod batch_hydration_perf_guards;
#[path = "binary_note_files.rs"]
mod binary_note_files;
#[path = "block_edit_vectors.rs"]
mod block_edit_vectors;
#[path = "block_refs.rs"]
mod block_refs;
#[path = "block_refs_untrusted.rs"]
mod block_refs_untrusted;
#[path = "body_edit_append.rs"]
mod body_edit_append;
#[path = "body_edit_columns.rs"]
mod body_edit_columns;
#[path = "body_edit_merge.rs"]
mod body_edit_merge;
#[path = "body_edit_ops.rs"]
mod body_edit_ops;
#[path = "body_edit_paste.rs"]
mod body_edit_paste;
#[path = "body_edit_replace_text.rs"]
mod body_edit_replace_text;
#[path = "body_edit_restore.rs"]
mod body_edit_restore;
#[path = "body_edit_split.rs"]
mod body_edit_split;
#[path = "body_tags_reindex.rs"]
mod body_tags_reindex;
#[path = "body_write_handles.rs"]
mod body_write_handles;
#[path = "bulk_write_transactions.rs"]
mod bulk_write_transactions;
#[path = "calendar_all_day_zone.rs"]
mod calendar_all_day_zone;
#[path = "calendar_caldav_merge_export.rs"]
mod calendar_caldav_merge_export;
#[path = "calendar_cursor_device_local.rs"]
mod calendar_cursor_device_local;
#[path = "calendar_desktop_reads.rs"]
mod calendar_desktop_reads;
#[path = "calendar_device_sources.rs"]
mod calendar_device_sources;
#[path = "calendar_event_alerts.rs"]
mod calendar_event_alerts;
#[path = "calendar_external_relation.rs"]
mod calendar_external_relation;
#[path = "calendar_feed_untrusted.rs"]
mod calendar_feed_untrusted;
#[path = "calendar_feeds.rs"]
mod calendar_feeds;
#[path = "calendar_google_access_role.rs"]
mod calendar_google_access_role;
#[path = "calendar_google_incremental.rs"]
mod calendar_google_incremental;
#[path = "calendar_google_memry.rs"]
mod calendar_google_memry;
#[path = "calendar_google_pull.rs"]
mod calendar_google_pull;
#[path = "calendar_ical_vectors.rs"]
mod calendar_ical_vectors;
#[path = "calendar_projection_perf_guards.rs"]
mod calendar_projection_perf_guards;
#[path = "calendar_provider_push.rs"]
mod calendar_provider_push;
#[path = "calendar_schema.rs"]
mod calendar_schema;
#[path = "calendar_series_provider_pull.rs"]
mod calendar_series_provider_pull;
#[path = "calendar_series_provider_push.rs"]
mod calendar_series_provider_push;
#[path = "calendar_series_writes.rs"]
mod calendar_series_writes;
#[path = "calendar_settings_sync.rs"]
mod calendar_settings_sync;
#[path = "calendar_source_error.rs"]
mod calendar_source_error;
#[path = "calendar_source_purge.rs"]
mod calendar_source_purge;
#[path = "calendar_vectors.rs"]
mod calendar_vectors;
#[path = "calendar_week_load.rs"]
mod calendar_week_load;
#[path = "calendar_write_vectors.rs"]
mod calendar_write_vectors;
#[path = "checklist_plain_proptest.rs"]
mod checklist_plain_proptest;
#[path = "checklist_plain_vectors.rs"]
mod checklist_plain_vectors;
#[path = "core_perf_parity.rs"]
mod core_perf_parity;
#[path = "corrupt_recovery.rs"]
mod corrupt_recovery;
#[path = "crdt_batch_replay_and_checkbox.rs"]
mod crdt_batch_replay_and_checkbox;
#[path = "crdt_blocks.rs"]
mod crdt_blocks;
#[path = "crdt_compact.rs"]
mod crdt_compact;
#[path = "crdt_convergence.rs"]
mod crdt_convergence;
#[path = "crdt_local_edit.rs"]
mod crdt_local_edit;
#[path = "crdt_snapshot_batch.rs"]
mod crdt_snapshot_batch;
#[path = "crdt_snapshot_covers_through.rs"]
mod crdt_snapshot_covers_through;
#[path = "crdt_snapshots.rs"]
mod crdt_snapshots;
#[path = "crdt_snapshots_mru_parallel_decode.rs"]
mod crdt_snapshots_mru_parallel_decode;
#[path = "crdt_vectors.rs"]
mod crdt_vectors;
#[path = "data_db_0063_perf_guards.rs"]
mod data_db_0063_perf_guards;
#[path = "data_db_0064_perf_guards.rs"]
mod data_db_0064_perf_guards;
#[path = "data_db_0065_perf_guards.rs"]
mod data_db_0065_perf_guards;
#[path = "data_db_0066_perf_guards.rs"]
mod data_db_0066_perf_guards;
#[path = "data_db_0067_perf_guards.rs"]
mod data_db_0067_perf_guards;
#[path = "delete_attestation_vectors.rs"]
mod delete_attestation_vectors;
#[path = "delete_keep.rs"]
mod delete_keep;
#[path = "delete_keep_vectors.rs"]
mod delete_keep_vectors;
#[cfg(feature = "markdown")]
#[path = "desktop_record_convergence.rs"]
mod desktop_record_convergence;
#[cfg(feature = "markdown")]
#[path = "desktop_record_deletes.rs"]
mod desktop_record_deletes;
#[cfg(feature = "markdown")]
#[path = "desktop_record_types.rs"]
mod desktop_record_types;
#[path = "peer_canvas_release.rs"]
mod peer_canvas_release;
// `deleted_page` and `count` are desktop only (`markdown`).
#[path = "device_link.rs"]
mod device_link;
#[path = "domain_bookmarks.rs"]
mod domain_bookmarks;
#[path = "domain_calendar_sync.rs"]
mod domain_calendar_sync;
#[path = "domain_custom_icons.rs"]
mod domain_custom_icons;
#[path = "domain_file_aliases.rs"]
mod domain_file_aliases;
#[path = "domain_file_cover.rs"]
mod domain_file_cover;
#[path = "domain_file_tags.rs"]
mod domain_file_tags;
#[path = "domain_folders.rs"]
mod domain_folders;
#[path = "domain_inbox_attachments.rs"]
mod domain_inbox_attachments;
#[path = "domain_inbox_ingest.rs"]
mod domain_inbox_ingest;
#[path = "domain_inbox_jobs.rs"]
mod domain_inbox_jobs;
#[path = "domain_inbox_queries.rs"]
mod domain_inbox_queries;
#[path = "domain_inbox_sync.rs"]
mod domain_inbox_sync;
#[path = "domain_inbox_write.rs"]
mod domain_inbox_write;
#[path = "domain_journal.rs"]
mod domain_journal;
#[path = "domain_journal_day_identity.rs"]
mod domain_journal_day_identity;
#[path = "domain_local_only.rs"]
mod domain_local_only;
#[path = "domain_note_app_move.rs"]
mod domain_note_app_move;
#[path = "domain_note_binary_files.rs"]
mod domain_note_binary_files;
#[path = "domain_note_files.rs"]
mod domain_note_files;
#[path = "domain_note_folder_delete.rs"]
mod domain_note_folder_delete;
#[path = "domain_note_folder_move.rs"]
mod domain_note_folder_move;
#[path = "domain_note_identity.rs"]
mod domain_note_identity;
#[path = "domain_note_identity_moves.rs"]
mod domain_note_identity_moves;
#[path = "domain_note_journal_change.rs"]
mod domain_note_journal_change;
#[path = "domain_note_new_files.rs"]
mod domain_note_new_files;
#[path = "domain_note_positions.rs"]
mod domain_note_positions;
#[path = "domain_note_tasks.rs"]
mod domain_note_tasks;
#[path = "domain_notes.rs"]
mod domain_notes;
#[path = "domain_notes_delete_project_links.rs"]
mod domain_notes_delete_project_links;
#[path = "domain_notes_removal_project_links.rs"]
mod domain_notes_removal_project_links;
#[path = "domain_project_name_units.rs"]
mod domain_project_name_units;
#[path = "domain_project_note_property.rs"]
mod domain_project_note_property;
#[path = "domain_projects.rs"]
mod domain_projects;
#[path = "domain_projects_links.rs"]
mod domain_projects_links;
#[path = "domain_projects_statuses.rs"]
mod domain_projects_statuses;
#[path = "domain_projects_write.rs"]
mod domain_projects_write;
#[path = "domain_related_items.rs"]
mod domain_related_items;
#[path = "domain_reminders_fire.rs"]
mod domain_reminders_fire;
#[path = "domain_reminders_fire_sync.rs"]
mod domain_reminders_fire_sync;
#[path = "domain_reminders_list.rs"]
mod domain_reminders_list;
#[path = "domain_reminders_note_dates.rs"]
mod domain_reminders_note_dates;
#[path = "domain_reminders_readers.rs"]
mod domain_reminders_readers;
#[path = "domain_reminders_task.rs"]
mod domain_reminders_task;
#[path = "domain_saved_filters.rs"]
mod domain_saved_filters;
#[path = "domain_search.rs"]
mod domain_search;
#[path = "domain_search_filter.rs"]
mod domain_search_filter;
#[path = "domain_search_inbox.rs"]
mod domain_search_inbox;
#[path = "domain_search_names.rs"]
mod domain_search_names;
#[path = "domain_search_query.rs"]
mod domain_search_query;
#[path = "domain_search_reindex.rs"]
mod domain_search_reindex;
#[path = "domain_search_rows.rs"]
mod domain_search_rows;
#[path = "domain_search_snippet.rs"]
mod domain_search_snippet;
#[path = "domain_tag_categories.rs"]
mod domain_tag_categories;
#[path = "domain_task_activity.rs"]
mod domain_task_activity;
#[path = "domain_task_links.rs"]
mod domain_task_links;
#[path = "domain_task_settings.rs"]
mod domain_task_settings;
#[path = "domain_task_superseded.rs"]
mod domain_task_superseded;
#[path = "domain_task_views.rs"]
mod domain_task_views;
#[path = "domain_tasks.rs"]
mod domain_tasks;
#[path = "domain_tasks_lifecycle.rs"]
mod domain_tasks_lifecycle;
#[path = "domain_tasks_list.rs"]
mod domain_tasks_list;
#[path = "domain_tasks_reopen.rs"]
mod domain_tasks_reopen;
#[path = "domain_tasks_spawn.rs"]
mod domain_tasks_spawn;
#[path = "domain_tasks_update.rs"]
mod domain_tasks_update;
#[path = "domain_tasks_write.rs"]
mod domain_tasks_write;
#[path = "domain_template_legacy.rs"]
mod domain_template_legacy;
#[path = "domain_template_store.rs"]
mod domain_template_store;
#[path = "domain_templates.rs"]
mod domain_templates;
#[path = "driver_imported_vault.rs"]
mod driver_imported_vault;
#[cfg(feature = "markdown")]
#[path = "driver_observers.rs"]
mod driver_observers;
#[path = "driver_rate_limit_pause.rs"]
mod driver_rate_limit_pause;
#[cfg(feature = "markdown")]
#[path = "driver_snapshots.rs"]
mod driver_snapshots;
#[cfg(feature = "markdown")]
#[path = "driver_unknown_signer.rs"]
mod driver_unknown_signer;
#[path = "driver_vault_header.rs"]
mod driver_vault_header;
#[path = "dryoc_parity.rs"]
mod dryoc_parity;
#[path = "editor_body_not_pulled.rs"]
mod editor_body_not_pulled;
#[path = "editor_compaction.rs"]
mod editor_compaction;
#[path = "editor_concurrency.rs"]
mod editor_concurrency;
#[path = "editor_every_writer.rs"]
mod editor_every_writer;
#[path = "editor_excluded_refuses.rs"]
mod editor_excluded_refuses;
#[path = "editor_fork_exact.rs"]
mod editor_fork_exact;
#[path = "editor_fork_merge.rs"]
mod editor_fork_merge;
#[path = "editor_large_file.rs"]
mod editor_large_file;
#[path = "editor_locked_refuses.rs"]
mod editor_locked_refuses;
#[path = "editor_open_apply.rs"]
mod editor_open_apply;
#[path = "editor_origin_fanout.rs"]
mod editor_origin_fanout;
#[cfg(feature = "markdown")]
#[path = "editor_search_stamp.rs"]
mod editor_search_stamp;
#[path = "embedding_input_vectors.rs"]
mod embedding_input_vectors;
#[path = "embedding_parity.rs"]
mod embedding_parity;
#[path = "external_feed.rs"]
mod external_feed;
#[path = "feedback_send.rs"]
mod feedback_send;
#[path = "field_merge_vectors.rs"]
mod field_merge_vectors;
#[path = "fold_chunks_store.rs"]
mod fold_chunks_store;
#[path = "header_tags.rs"]
mod header_tags;
#[path = "header_tags_untrusted.rs"]
mod header_tags_untrusted;
#[path = "hot_query_indexes.rs"]
mod hot_query_indexes;
#[path = "http_client.rs"]
mod http_client;
#[path = "icon_colors.rs"]
mod icon_colors;
#[path = "inbox_seed_sync.rs"]
mod inbox_seed_sync;
#[path = "inbox_suggest_vectors.rs"]
mod inbox_suggest_vectors;
#[path = "inbox_vectors.rs"]
mod inbox_vectors;
#[cfg(feature = "markdown")]
#[path = "index_migration_0017.rs"]
mod index_migration_0017;
#[cfg(feature = "markdown")]
#[path = "index_migration_0018.rs"]
mod index_migration_0018;
#[path = "ios_wave2_perf_regressions.rs"]
mod ios_wave2_perf_regressions;
#[path = "journal_body.rs"]
mod journal_body;
#[path = "journal_day_merge.rs"]
mod journal_day_merge;
#[path = "journal_day_merge_devices.rs"]
mod journal_day_merge_devices;
#[path = "journal_day_note_reads.rs"]
mod journal_day_note_reads;
#[path = "journal_day_pictures_devices.rs"]
mod journal_day_pictures_devices;
#[path = "journal_embedded_attachments.rs"]
mod journal_embedded_attachments;
#[path = "journal_field_merge.rs"]
mod journal_field_merge;
#[path = "journal_ghost_refs.rs"]
mod journal_ghost_refs;
#[path = "journal_links.rs"]
mod journal_links;
#[path = "journal_merge_vectors.rs"]
mod journal_merge_vectors;
#[path = "journal_metadata.rs"]
mod journal_metadata;
#[path = "journal_reads.rs"]
mod journal_reads;
#[path = "journal_reminders.rs"]
mod journal_reminders;
#[path = "journal_same_day.rs"]
mod journal_same_day;
#[path = "journal_same_day_reads.rs"]
mod journal_same_day_reads;
#[path = "journal_seed.rs"]
mod journal_seed;
#[path = "journal_settings.rs"]
mod journal_settings;
#[path = "journal_vectors.rs"]
mod journal_vectors;
#[path = "link_contexts_untrusted.rs"]
mod link_contexts_untrusted;
#[path = "link_reads.rs"]
mod link_reads;
#[path = "link_reads_load.rs"]
mod link_reads_load;
#[path = "link_rewrite_file.rs"]
mod link_rewrite_file;
#[path = "link_rewrite_text.rs"]
mod link_rewrite_text;
#[path = "linking_approver.rs"]
mod linking_approver;
#[path = "linking_vectors.rs"]
mod linking_vectors;
#[path = "local_device_writers.rs"]
mod local_device_writers;
#[path = "local_first_account.rs"]
mod local_first_account;
#[path = "markdown_atomic.rs"]
mod markdown_atomic;
#[path = "markdown_bn_parse_vectors.rs"]
mod markdown_bn_parse_vectors;
#[path = "markdown_class_vectors.rs"]
mod markdown_class_vectors;
#[path = "markdown_custom_callout_write.rs"]
mod markdown_custom_callout_write;
#[path = "markdown_depth.rs"]
mod markdown_depth;
#[path = "markdown_depth_untrusted.rs"]
mod markdown_depth_untrusted;
#[path = "markdown_doc_edit_vectors.rs"]
mod markdown_doc_edit_vectors;
#[path = "markdown_doc_vectors.rs"]
mod markdown_doc_vectors;
#[path = "markdown_escaped_tags.rs"]
mod markdown_escaped_tags;
#[path = "markdown_fail_closed.rs"]
mod markdown_fail_closed;
#[path = "markdown_frontmatter_edit.rs"]
mod markdown_frontmatter_edit;
#[path = "markdown_frontmatter_language.rs"]
mod markdown_frontmatter_language;
#[path = "markdown_frontmatter_vectors.rs"]
mod markdown_frontmatter_vectors;
#[path = "markdown_layer_blocks_vectors.rs"]
mod markdown_layer_blocks_vectors;
#[path = "markdown_layer_critic_vectors.rs"]
mod markdown_layer_critic_vectors;
#[path = "markdown_layer_markers_vectors.rs"]
mod markdown_layer_markers_vectors;
#[path = "markdown_link_mention_seed.rs"]
mod markdown_link_mention_seed;
#[path = "markdown_md_to_html_vectors.rs"]
mod markdown_md_to_html_vectors;
#[path = "markdown_memry_parse_vectors.rs"]
mod markdown_memry_parse_vectors;
#[path = "markdown_pm_vectors.rs"]
mod markdown_pm_vectors;
#[path = "markdown_seed_corpus_vectors.rs"]
mod markdown_seed_corpus_vectors;
#[path = "markdown_seed_desktop_shapes.rs"]
mod markdown_seed_desktop_shapes;
#[path = "markdown_seed_details_lines.rs"]
mod markdown_seed_details_lines;
#[path = "markdown_seed_escaped_tags.rs"]
mod markdown_seed_escaped_tags;
#[path = "markdown_seed_limits.rs"]
mod markdown_seed_limits;
#[path = "markdown_seed_link_cards.rs"]
mod markdown_seed_link_cards;
#[path = "markdown_seed_mask_leaks.rs"]
mod markdown_seed_mask_leaks;
#[path = "markdown_seed_nesting.rs"]
mod markdown_seed_nesting;
#[path = "markdown_seed_open_tags.rs"]
mod markdown_seed_open_tags;
#[path = "markdown_seed_raw_html.rs"]
mod markdown_seed_raw_html;
#[path = "markdown_seed_tag_comments.rs"]
mod markdown_seed_tag_comments;
#[path = "markdown_seed_vectors.rs"]
mod markdown_seed_vectors;
#[path = "markdown_serialize_vectors.rs"]
mod markdown_serialize_vectors;
#[path = "markdown_stale_mask_tokens.rs"]
mod markdown_stale_mask_tokens;
#[path = "markdown_yxml_linear_insert.rs"]
mod markdown_yxml_linear_insert;
#[path = "markdown_yxml_vectors.rs"]
mod markdown_yxml_vectors;
#[path = "mention_mask_untrusted.rs"]
mod mention_mask_untrusted;
#[path = "n1_query_regressions.rs"]
mod n1_query_regressions;
#[path = "note_aliases.rs"]
mod note_aliases;
#[path = "note_blocks_vectors.rs"]
mod note_blocks_vectors;
#[path = "note_body_stamp.rs"]
mod note_body_stamp;
#[path = "note_embedded_attachments.rs"]
mod note_embedded_attachments;
#[path = "note_header_status.rs"]
mod note_header_status;
#[path = "note_link_display.rs"]
mod note_link_display;
#[path = "note_list_files_vectors_0062.rs"]
mod note_list_files_vectors_0062;
#[path = "note_meta.rs"]
mod note_meta;
#[path = "note_refs_move.rs"]
mod note_refs_move;
#[path = "note_snapshots.rs"]
mod note_snapshots;
#[path = "note_stats_store.rs"]
mod note_stats_store;
#[path = "note_stats_vectors.rs"]
mod note_stats_vectors;
#[path = "offline_reconnect.rs"]
mod offline_reconnect;
#[path = "offset_kind.rs"]
mod offset_kind;
#[path = "open_keeping_clean_close.rs"]
mod open_keeping_clean_close;
#[path = "outbox_claim_load.rs"]
mod outbox_claim_load;
#[path = "outbox_crdt_batch_cap.rs"]
mod outbox_crdt_batch_cap;
#[path = "pack_vectors.rs"]
mod pack_vectors;
#[path = "portal_reads.rs"]
mod portal_reads;
#[path = "portal_vectors.rs"]
mod portal_vectors;
#[path = "projector_null_tolerance.rs"]
mod projector_null_tolerance;
// Folder views read the note index of files, desktop only (`markdown`).
#[cfg(feature = "markdown")]
#[path = "folder_view.rs"]
mod folder_view;
// `note_properties` is desktop only (`markdown`).
#[cfg(feature = "markdown")]
#[path = "property_reads_load.rs"]
mod property_reads_load;
#[path = "push_body_state.rs"]
mod push_body_state;
#[path = "push_bulk_upload_batching.rs"]
mod push_bulk_upload_batching;
#[path = "push_crdt_flush.rs"]
mod push_crdt_flush;
#[path = "push_crdt_pacing.rs"]
mod push_crdt_pacing;
#[path = "push_crdt_update_batching.rs"]
mod push_crdt_update_batching;
#[path = "push_crdt_update_cap.rs"]
mod push_crdt_update_cap;
#[path = "push_delete_wins.rs"]
mod push_delete_wins;
#[path = "push_seal.rs"]
mod push_seal;
#[path = "push_too_large_hook.rs"]
mod push_too_large_hook;
#[path = "read_your_writes.rs"]
mod read_your_writes;
#[path = "reader_pool_and_n1_regressions.rs"]
mod reader_pool_and_n1_regressions;
#[path = "recreate_clock_vectors.rs"]
mod recreate_clock_vectors;
#[path = "recurrence_vectors.rs"]
mod recurrence_vectors;
#[path = "reminder_repeat.rs"]
mod reminder_repeat;
#[path = "roundtrip_acceptance.rs"]
mod roundtrip_acceptance;
#[path = "scratch_dirs.rs"]
mod scratch_dirs;
#[path = "search_backlink_order.rs"]
mod search_backlink_order;
#[path = "search_body_cache.rs"]
mod search_body_cache;
#[path = "search_index_bounds.rs"]
mod search_index_bounds;
#[path = "search_perf_regressions.rs"]
mod search_perf_regressions;
#[path = "search_task_writes.rs"]
mod search_task_writes;
#[path = "session_refresh_errors.rs"]
mod session_refresh_errors;
#[path = "snapshot_embeds.rs"]
mod snapshot_embeds;
#[path = "stamp_inside_hold.rs"]
mod stamp_inside_hold;
#[path = "sync_account_key_republish.rs"]
mod sync_account_key_republish;
#[path = "sync_applied_records.rs"]
mod sync_applied_records;
#[path = "sync_batched_snapshot_pull.rs"]
mod sync_batched_snapshot_pull;
#[path = "sync_body_heal.rs"]
mod sync_body_heal;
#[path = "sync_body_observers.rs"]
mod sync_body_observers;
#[path = "sync_body_packs.rs"]
mod sync_body_packs;
#[path = "sync_body_pass_writer.rs"]
mod sync_body_pass_writer;
#[path = "sync_body_route_batch.rs"]
mod sync_body_route_batch;
#[path = "sync_body_step_budget.rs"]
mod sync_body_step_budget;
#[path = "sync_crypto_version.rs"]
mod sync_crypto_version;
#[path = "sync_cursor_repair.rs"]
mod sync_cursor_repair;
#[path = "sync_delete_wins.rs"]
mod sync_delete_wins;
#[path = "sync_diagnostics.rs"]
mod sync_diagnostics;
#[path = "sync_empty_body_first_sync.rs"]
mod sync_empty_body_first_sync;
#[path = "sync_empty_body_pull.rs"]
mod sync_empty_body_pull;
#[path = "sync_engine.rs"]
mod sync_engine;
#[path = "sync_engine_seed.rs"]
mod sync_engine_seed;
#[path = "sync_equal_clock.rs"]
mod sync_equal_clock;
#[path = "sync_first_sync.rs"]
mod sync_first_sync;
#[path = "sync_hardening_declined.rs"]
mod sync_hardening_declined;
#[path = "sync_hardening_deletes.rs"]
mod sync_hardening_deletes;
#[path = "sync_hardening_ledgers.rs"]
mod sync_hardening_ledgers;
#[path = "sync_hardening_orphans.rs"]
mod sync_hardening_orphans;
#[path = "sync_hardening_probe.rs"]
mod sync_hardening_probe;
#[cfg(feature = "markdown")]
#[path = "sync_hardening_purged.rs"]
mod sync_hardening_purged;
#[path = "sync_hardening_repairs.rs"]
mod sync_hardening_repairs;
#[cfg(feature = "markdown")]
#[path = "sync_journal_day_pictures.rs"]
mod sync_journal_day_pictures;
#[cfg(feature = "markdown")]
#[path = "sync_list_fields_union.rs"]
mod sync_list_fields_union;
#[path = "sync_manifest_watermark.rs"]
mod sync_manifest_watermark;
#[cfg(feature = "markdown")]
#[path = "sync_note_attachment_union.rs"]
mod sync_note_attachment_union;
#[path = "sync_note_body_feed.rs"]
mod sync_note_body_feed;
#[path = "sync_note_body_feed_revive.rs"]
mod sync_note_body_feed_revive;
#[path = "sync_outbox.rs"]
mod sync_outbox;
#[path = "sync_outbox_body_heal_perf.rs"]
mod sync_outbox_body_heal_perf;
#[cfg(feature = "markdown")]
#[path = "sync_project_nested_arrays.rs"]
mod sync_project_nested_arrays;
#[path = "sync_pull_search_stamp.rs"]
mod sync_pull_search_stamp;
#[path = "sync_realtime.rs"]
mod sync_realtime;
#[path = "sync_realtime_run.rs"]
mod sync_realtime_run;
#[path = "sync_record_packs.rs"]
mod sync_record_packs;
#[path = "sync_refused_items.rs"]
mod sync_refused_items;
#[cfg(feature = "markdown")]
#[path = "sync_repair_queued_delete.rs"]
mod sync_repair_queued_delete;
#[cfg(feature = "markdown")]
#[path = "sync_requeue_convergence.rs"]
mod sync_requeue_convergence;
#[cfg(feature = "markdown")]
#[path = "sync_requeue_delete.rs"]
mod sync_requeue_delete;
#[path = "sync_requeue_pass.rs"]
mod sync_requeue_pass;
#[path = "sync_revive_heal.rs"]
mod sync_revive_heal;
#[cfg(feature = "markdown")]
#[path = "sync_task_conflicts.rs"]
mod sync_task_conflicts;
#[path = "tag_definition_sync.rs"]
mod tag_definition_sync;
#[path = "tag_fields.rs"]
mod tag_fields;
#[path = "tag_fold_vectors.rs"]
mod tag_fold_vectors;
#[path = "tag_indexes_and_field_holders.rs"]
mod tag_indexes_and_field_holders;
#[path = "tag_mint.rs"]
mod tag_mint;
#[path = "tag_objects.rs"]
mod tag_objects;
#[path = "tag_pins.rs"]
mod tag_pins;
#[path = "tag_reads.rs"]
mod tag_reads;
#[path = "tag_schema_refs_vectors.rs"]
mod tag_schema_refs_vectors;
#[path = "task_duration.rs"]
mod task_duration;
#[path = "task_field_values.rs"]
mod task_field_values;
#[path = "task_filter_vectors.rs"]
mod task_filter_vectors;
#[path = "task_parse_vectors.rs"]
mod task_parse_vectors;
#[path = "task_store_scale.rs"]
mod task_store_scale;
#[path = "task_views_vectors.rs"]
mod task_views_vectors;
#[path = "telemetry_send.rs"]
mod telemetry_send;
#[path = "text_extract_vectors.rs"]
mod text_extract_vectors;
#[path = "token_manager_cache.rs"]
mod token_manager_cache;
#[path = "tombstone.rs"]
mod tombstone;
#[path = "tombstone_purge.rs"]
mod tombstone_purge;
#[path = "unknown_fields.rs"]
mod unknown_fields;
#[path = "unknown_signer_delete.rs"]
mod unknown_signer_delete;
#[path = "unlinked_mentions.rs"]
mod unlinked_mentions;
#[path = "vault_lock_sync.rs"]
mod vault_lock_sync;
#[path = "vault_locks.rs"]
mod vault_locks;
#[path = "vault_locks_schema.rs"]
mod vault_locks_schema;
#[path = "vault_locks_writers.rs"]
mod vault_locks_writers;
#[path = "vault_name_vectors.rs"]
mod vault_name_vectors;
#[path = "vector_store.rs"]
mod vector_store;
#[path = "vectors.rs"]
mod vectors;
#[path = "versioned_keys_carry.rs"]
mod versioned_keys_carry;
#[path = "versioned_values_vectors.rs"]
mod versioned_values_vectors;
#[path = "wiki_link_rewrite.rs"]
mod wiki_link_rewrite;
#[path = "wiki_name_keys.rs"]
mod wiki_name_keys;
#[path = "wiki_target_resolution_vectors.rs"]
mod wiki_target_resolution_vectors;

#[test]
fn every_test_file_is_built() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    let this =
        std::fs::read_to_string(root.join("tests/integration.rs")).expect("read integration.rs");
    let manifest = std::fs::read_to_string(root.join("Cargo.toml")).expect("read Cargo.toml");
    let mut missing = Vec::new();
    for entry in std::fs::read_dir(root.join("tests")).expect("list tests/") {
        let name = entry
            .expect("dir entry")
            .file_name()
            .into_string()
            .expect("utf-8 name");
        let Some(stem) = name.strip_suffix(".rs") else {
            continue;
        };
        let built = stem == "integration"
            || this.contains(&format!("#[path = \"{name}\"]"))
            || this.contains(&format!("mod {stem};"))
            || manifest.contains(&format!("path = \"tests/{name}\""));
        if !built {
            missing.push(name);
        }
    }
    assert!(
        missing.is_empty(),
        "add these to tests/integration.rs, or give them a [[test]] target in Cargo.toml: {missing:?}"
    );
}

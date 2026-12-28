//! Every integration test of this crate that does not need a process of its own, built as one
//! test binary. Each file under tests/ used to be a binary of its own that linked the crate and
//! its dependencies again: dozens of links per CI run. A file that needs its own process (it
//! re-runs its binary, pins process-wide state, installs a global allocator, or a command names
//! it with `--test`) gets a `[[test]]` target in Cargo.toml instead. `every_test_file_is_built`
//! keeps a new file from being left out of both: with `autotests = false` it would never compile.

mod search_support;
mod support;

#[path = "acl.rs"]
mod acl;
#[path = "agent_agy.rs"]
mod agent_agy;
#[path = "agent_backend_commands.rs"]
mod agent_backend_commands;
#[path = "agent_backends.rs"]
mod agent_backends;
#[path = "agent_canvas_tools.rs"]
mod agent_canvas_tools;
#[path = "agent_chat.rs"]
mod agent_chat;
#[path = "agent_chat_attachments.rs"]
mod agent_chat_attachments;
#[path = "agent_chat_compaction.rs"]
mod agent_chat_compaction;
#[path = "agent_chat_missing.rs"]
mod agent_chat_missing;
#[path = "agent_chat_titles.rs"]
mod agent_chat_titles;
#[path = "agent_codex.rs"]
mod agent_codex;
#[path = "agent_desktop_api.rs"]
mod agent_desktop_api;
#[path = "agent_events.rs"]
mod agent_events;
#[path = "agent_inbox_tools.rs"]
mod agent_inbox_tools;
#[path = "agent_local_provider.rs"]
mod agent_local_provider;
#[path = "agent_mcp.rs"]
mod agent_mcp;
#[path = "agent_note_actions.rs"]
mod agent_note_actions;
#[path = "agent_permissions.rs"]
mod agent_permissions;
#[path = "agent_preferences.rs"]
mod agent_preferences;
#[path = "agent_preview.rs"]
mod agent_preview;
#[path = "agent_project_tools.rs"]
mod agent_project_tools;
#[path = "agent_renderer_rpc.rs"]
mod agent_renderer_rpc;
#[path = "agent_task_tools.rs"]
mod agent_task_tools;
#[path = "agent_tools.rs"]
mod agent_tools;
#[path = "ai_inline.rs"]
mod ai_inline;
#[path = "ai_structured.rs"]
mod ai_structured;
#[path = "app_data_dir.rs"]
mod app_data_dir;
#[path = "attachment_errors.rs"]
mod attachment_errors;
#[path = "attachment_upload_perf.rs"]
mod attachment_upload_perf;
#[path = "binary.rs"]
mod binary;
#[path = "bindings.rs"]
mod bindings;
#[path = "bookmarks.rs"]
mod bookmarks;
#[path = "build_env.rs"]
mod build_env;
#[path = "calendar_google_events.rs"]
mod calendar_google_events;
#[path = "calendar_provider_lists.rs"]
mod calendar_provider_lists;
#[path = "calendar_source_changed.rs"]
mod calendar_source_changed;
#[path = "canvas.rs"]
mod canvas;
#[path = "capture_events.rs"]
mod capture_events;
#[path = "cli_entry.rs"]
mod cli_entry;
#[path = "crash_monitor.rs"]
mod crash_monitor;
#[path = "desktop_api_ops.rs"]
mod desktop_api_ops;
#[cfg(feature = "e2e")]
#[path = "e2e.rs"]
mod e2e;
#[cfg(feature = "e2e")]
#[path = "e2e_cli.rs"]
mod e2e_cli;
#[cfg(feature = "e2e")]
#[path = "e2e_terminal_command.rs"]
mod e2e_terminal_command;
#[path = "editor.rs"]
mod editor;
#[cfg(windows)]
#[path = "event_loop_runner.rs"]
mod event_loop_runner;
#[path = "events.rs"]
mod events;
#[path = "folders.rs"]
mod folders;
#[path = "import_catalog.rs"]
mod import_catalog;
#[path = "import_sources.rs"]
mod import_sources;
#[path = "import_start.rs"]
mod import_start;
#[path = "import_start_batch.rs"]
mod import_start_batch;
#[path = "inbox.rs"]
mod inbox;
#[path = "inbox_batch.rs"]
mod inbox_batch;
#[path = "inbox_calendar.rs"]
mod inbox_calendar;
#[path = "inbox_capture.rs"]
mod inbox_capture;
#[path = "inbox_capture_image.rs"]
mod inbox_capture_image;
#[path = "inbox_capture_voice.rs"]
mod inbox_capture_voice;
#[path = "inbox_convert.rs"]
mod inbox_convert;
#[path = "inbox_crud.rs"]
mod inbox_crud;
#[path = "inbox_deleted_vectors.rs"]
mod inbox_deleted_vectors;
#[path = "inbox_file.rs"]
mod inbox_file;
#[path = "inbox_file_binary.rs"]
mod inbox_file_binary;
#[path = "inbox_link.rs"]
mod inbox_link;
#[path = "inbox_query.rs"]
mod inbox_query;
#[path = "inbox_snooze.rs"]
mod inbox_snooze;
#[path = "inbox_suggest.rs"]
mod inbox_suggest;
#[path = "ipc_round_trip.rs"]
mod ipc_round_trip;
#[path = "journal.rs"]
mod journal;
#[path = "journal_calendar.rs"]
mod journal_calendar;
#[path = "migration.rs"]
mod migration;
#[path = "migration_telemetry.rs"]
mod migration_telemetry;
#[path = "ml_embedding_lane.rs"]
mod ml_embedding_lane;
#[path = "nav_input.rs"]
mod nav_input;
#[path = "note_frontmatter.rs"]
mod note_frontmatter;
#[path = "notes_carried_tasks.rs"]
mod notes_carried_tasks;
#[path = "notes_excluded.rs"]
mod notes_excluded;
#[path = "notes_export.rs"]
mod notes_export;
#[path = "notes_import.rs"]
mod notes_import;
#[path = "notes_link_mention.rs"]
mod notes_link_mention;
#[path = "notes_rename.rs"]
mod notes_rename;
#[path = "notes_similarity.rs"]
mod notes_similarity;
#[path = "notes_tag_mint.rs"]
mod notes_tag_mint;
#[path = "page_release.rs"]
mod page_release;
#[path = "post_reveal.rs"]
mod post_reveal;
#[path = "project_capture.rs"]
mod project_capture;
#[path = "properties.rs"]
mod properties;
#[path = "push_on_enqueue.rs"]
mod push_on_enqueue;
#[path = "quick_capture.rs"]
mod quick_capture;
#[path = "readwise.rs"]
mod readwise;
#[path = "readwise_books.rs"]
mod readwise_books;
#[path = "readwise_import.rs"]
mod readwise_import;
#[path = "readwise_preview.rs"]
mod readwise_preview;
#[path = "registration_layout.rs"]
mod registration_layout;
#[path = "runtime.rs"]
mod runtime;
#[path = "search.rs"]
mod search;
#[path = "search_model.rs"]
mod search_model;
#[path = "settings_ai.rs"]
mod settings_ai;
#[path = "startup.rs"]
mod startup;
#[path = "sync_account.rs"]
mod sync_account;
#[path = "sync_commands.rs"]
mod sync_commands;
#[path = "tag_schema.rs"]
mod tag_schema;
#[path = "tags.rs"]
mod tags;
#[path = "tags_pin.rs"]
mod tags_pin;
#[path = "tags_rename.rs"]
mod tags_rename;
#[path = "task_delete.rs"]
mod task_delete;
#[path = "task_header_status.rs"]
mod task_header_status;
#[path = "task_push.rs"]
mod task_push;
#[path = "task_search.rs"]
mod task_search;
#[path = "telemetry_shell.rs"]
mod telemetry_shell;
#[path = "terminal_shim.rs"]
mod terminal_shim;
#[path = "vault_config.rs"]
mod vault_config;
#[path = "vault_locks.rs"]
mod vault_locks;
#[path = "vault_reindex.rs"]
mod vault_reindex;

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

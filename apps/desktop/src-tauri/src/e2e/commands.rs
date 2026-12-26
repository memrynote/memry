//! The e2e command list. A domain step adds its module under `src/e2e/` and one line here.
//! The macro builds the handler and the name list from the same tokens, so
//! `e2e_commands_use_prefix` sees exactly what the dispatcher routes.

use tauri::Wry;
use tauri::ipc::Invoke;

macro_rules! e2e_commands {
    ($($module:ident => [$($command:ident),+ $(,)?]),+ $(,)?) => {
        /// Every registered command name.
        pub const NAMES: &[&str] = &[$($(stringify!($command)),+),+];

        pub fn handler() -> impl Fn(Invoke<Wry>) -> bool + Send + Sync + 'static {
            tauri::generate_handler![$($(crate::e2e::$module::$command),+),+]
        }
    };
}

e2e_commands! {
    ai => [e2e_ai_inline_seed_row, e2e_ai_inline_key_state],
    app => [e2e_app_info, e2e_request_quit, e2e_quit_on_page_start, e2e_emit],
    calendar => [e2e_seed_calendar_projection],
    clipboard => [
        e2e_clipboard_read,
        e2e_clipboard_read_image,
        e2e_clipboard_write,
        e2e_clipboard_write_files,
        e2e_webview_paste,
        e2e_webkitgtk_version
    ],
    crash => [e2e_trigger_crash, e2e_kill_page],
    debug => [e2e_debug_query, e2e_debug_index_query],
    editor => [
        e2e_writeback_debug_state,
        e2e_editor_hold_typing,
        e2e_get_crdt_doc_body,
        e2e_get_crdt_markdown_source
    ],
    inbox => [e2e_force_inbox_review_tick],
    os_drag => [e2e_os_drag],
    pdf_inspect => [e2e_pdf_inspect],
    perf => [e2e_perf_echo],
    dialog => [e2e_dialog_queue_push, e2e_dialog_queue_clear],
    reveal => [e2e_revealed_paths, e2e_os_opens],
    sticky => [
        e2e_open_sticky,
        e2e_sticky_window_state,
        e2e_tuck_and_open_sticky
    ],
    shell_integrations => [
        e2e_apply_login_item,
        e2e_close_window,
        e2e_fire_global_capture,
        e2e_flush_after_browser_exit,
        e2e_forget_spelled_word,
        e2e_global_shortcut_state,
        e2e_hide_to_tray,
        e2e_post_power_event,
        e2e_save_held_edit,
        e2e_send_session_end,
        e2e_slow_shutdown_step,
        e2e_spell_ready,
        e2e_tray_probe,
        e2e_request_flush,
        e2e_trigger_deep_link,
        e2e_trigger_shutdown_overrun
    ],
    shell => [
        e2e_translate_in_main,
        e2e_set_next_context_menu_selection,
        e2e_last_context_menu_items,
        e2e_menu_tree,
        e2e_menu_activate,
        e2e_menu_bar_visible
    ],
    sync => [
        e2e_bootstrap_sync_device,
        e2e_crdt_body_debts,
        e2e_crdt_pending_count,
        e2e_pull_sync,
        e2e_restart_sync_runtime,
        e2e_set_gate_inputs,
        e2e_set_network_online,
        e2e_sync_completed_pulls
    ],
    tasks => [e2e_delete_fixture_project],
    terminal_command => [e2e_terminal_command_dirs, e2e_terminal_command_refresh],
    updater => [e2e_updater_script, e2e_updater_hook_calls],
    vault_writeback => [
        e2e_app_terminate,
        e2e_note_body,
        e2e_note_edit,
        e2e_note_schedule,
        e2e_vault_config,
        e2e_vault_note_files,
        e2e_vault_read_file,
        e2e_vault_write_outside
    ],
    window => [
        e2e_windows,
        e2e_create_secondary_window,
        e2e_set_window_rect,
        e2e_traffic_lights,
        e2e_bare_alt_menu_mode
    ],
}

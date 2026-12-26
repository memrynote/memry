//! Shell services over Tauri that no single domain owns: native dialogs, the clipboard, and the
//! boot and recovery glue of the vault session.

pub mod account_sync;
pub mod agent;
pub mod agent_rpc;
pub mod agent_tools;
pub mod billing;
pub mod calendar_push;
pub mod capture;
pub mod clipboard;
pub mod dialogs;
pub mod drop_stage;
pub mod editor_boot;
pub mod external;
pub mod folder_sync;
pub mod inbox_jobs;
pub mod inbox_review;
pub mod journal_events;
pub mod lock_events;
pub mod loopback;
pub mod navigation_guard;
pub mod note_events;
pub mod option_renames;
pub mod pdf;
pub mod permissions;
pub mod readwise;
pub mod services;
pub mod telemetry_hooks;
pub mod telemetry_runtime;
pub mod terminal_shim;
pub mod test_origin;
pub mod vault_boot;
#[cfg(target_os = "linux")]
pub mod webview_locale;

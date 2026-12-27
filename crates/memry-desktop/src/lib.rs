//! Desktop services of MemryNote. This crate never depends on `tauri`; the Tauri adapters in
//! `apps/desktop/src-tauri` call it.

pub mod account;
pub mod agent;
pub mod ai;
pub mod billing;
pub mod bookmarks;
pub mod calendar;
pub mod calendar_providers;
pub mod canvas;
pub mod e2e;
pub mod electron_import;
pub mod embedding;
pub mod fold;
pub mod folder_view;
pub mod graph;
pub mod home;
pub mod import;
pub mod large_file;
pub mod onboarding;
pub mod pdf_highlights;
pub mod readwise;
pub mod recents;
pub mod search;
pub mod services;
pub mod sticky;
pub mod updater;

// The article extractor and the URI escapes live in their own crate (#7703); every
// `crate::web::…` and `memry_desktop::uri::…` path resolves through these.
pub use memry_web::{uri, web};

// The kernel lives in its own crate (#7714); every `crate::<kernel module>` and
// `memry_desktop::<kernel module>` path resolves through this re-export.
pub use memry_desktop_kernel::{
    attachments, command_failure, config, editor, error, export, http, i18n, journal, launch_env,
    launch_timeline, locale, locks, logging, notes, oauth, paths, redact, registry, sandbox, seams,
    session, settings, shell, startup_values, sync, tags, tasks, telemetry, templates, vault,
    web_fetch,
};

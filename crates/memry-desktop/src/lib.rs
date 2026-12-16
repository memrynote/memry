//! Desktop services of MemryNote. This crate never depends on `tauri`; the Tauri adapters in
//! `apps/desktop-tauri/src-tauri` call it.

pub mod account;
pub mod agent;
pub mod ai;
pub mod attachments;
pub mod billing;
pub mod bookmarks;
pub mod calendar;
pub mod calendar_providers;
pub mod canvas;
pub mod command_failure;
pub mod config;
pub mod e2e;
pub mod editor;
pub mod electron_import;
pub mod embedding;
pub mod error;
pub mod export;
pub mod fold;
pub mod folder_view;
pub mod graph;
pub mod home;
pub mod http;
pub mod i18n;
pub mod import;
pub mod journal;
pub mod large_file;
pub mod launch_env;
pub mod launch_timeline;
pub mod locale;
pub mod locks;
pub mod logging;
pub mod notes;
pub mod oauth;
pub mod onboarding;
pub mod paths;
pub mod readwise;
pub mod recents;
pub mod redact;
pub mod registry;
pub mod sandbox;
pub mod seams;
pub mod search;
pub mod services;
pub mod session;
pub mod settings;
pub mod shell;
pub mod startup_values;
pub mod sticky;
pub mod sync;
pub mod tags;
pub mod tasks;
pub mod telemetry;
pub mod templates;
pub mod updater;
pub mod vault;
pub mod web_fetch;

// The article extractor and the URI escapes live in their own crate (#7703); every
// `crate::web::…` and `memry_desktop::uri::…` path resolves through these.
pub use memry_web::{uri, web};

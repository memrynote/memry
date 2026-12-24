//! The kernel of the desktop services: the storage layer (vault, notes, session, sync, shell,
//! …) every app feature stands on. It never names a feature module; memry-desktop holds the
//! features and re-exports every module here, so `memry_desktop::<module>` paths resolve.

pub mod attachments;
pub mod command_failure;
pub mod config;
pub mod editor;
pub mod error;
pub mod export;
pub mod http;
pub mod i18n;
pub mod journal;
pub mod launch_env;
pub mod launch_timeline;
pub mod locale;
pub mod locks;
pub mod logging;
pub mod notes;
pub mod oauth;
pub mod paths;
pub mod redact;
pub mod registry;
pub mod sandbox;
pub mod seams;
pub mod session;
pub mod settings;
pub mod shell;
pub mod startup_values;
pub mod sync;
pub mod tags;
pub mod tasks;
pub mod telemetry;
pub mod templates;
pub mod vault;
pub mod web_fetch;

pub use memry_web::{uri, web};

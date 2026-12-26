//! Telemetry: the same event schema, opt-out and crash-marker behavior as the Electron app
//! (`apps/desktop/src/main/telemetry`). `telemetry.json` keeps the install id and opt-out flags,
//! a crash-durable journal keeps queued events, and every request goes to the sync server through
//! the pinned transport (`seams::transport`).

pub mod config;
pub mod crash;
pub mod diagnostics;
pub mod events;
pub mod flush_loop;
pub mod ios_beta;
pub mod journal;
mod journeys;
pub mod lifecycle;
pub mod logship;
mod logship_breadcrumbs;
pub mod main_warning;
pub mod memory;
pub mod report;
pub mod service;
pub mod ship_queue;
pub mod sink;
pub mod task_events;
pub mod time;

pub use config::TelemetryConfig;
pub use crash::{CrashKind, CrashMarker, CrashReport};
pub use events::{TelemetryEvent, sanitize_dimensions, sanitize_failure};
pub use lifecycle::LaunchKind;
pub use memory::{memory_sampled_event, record_memory_sample, sample_process_memory_rss_mb};
pub use service::{
    BearerFuture, BearerProvider, Context, FlushReason, FlushResult, RUNTIME, Sender, Service,
};

//! The sticky window's test commands (Step 31, #3548).

use std::sync::{Mutex, PoisonError};
use std::time::Instant;

use memry_desktop::sticky::session::OpenRequest;
use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime, Wry};

use crate::commands::error::CommandError;

/// Opens the sticky as its shortcut does (`draft_id` absent) or as the edge tab unfolds a draft:
/// the OS delivers the real key to nobody in a headless run.
#[tauri::command]
pub fn e2e_open_sticky(app: AppHandle<Wry>, unfold: bool, draft_id: Option<String>) {
    let request = if unfold {
        OpenRequest::Draft(draft_id)
    } else {
        OpenRequest::Shortcut
    };
    crate::windows::sticky::open(&app, request);
}

/// Tucks the sticky and presses its shortcut at once, as a user can before the quit that tucking
/// the last window started has ended.
#[tauri::command]
pub fn e2e_tuck_and_open_sticky(app: AppHandle<Wry>) {
    crate::windows::sticky::tuck(&app);
    crate::windows::sticky::open(&app, OpenRequest::Shortcut);
}

/// When the last sticky open was asked for and when the sticky then first stood visible and
/// focused, in ms since `base`. Managed only with an open gate.
pub struct OpenTimes {
    base: Instant,
    stamps: Mutex<(Option<Instant>, Option<Instant>)>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StickyWindowState {
    pub requested_ms: Option<f64>,
    pub shown_ms: Option<f64>,
}

impl OpenTimes {
    pub fn new(base: Instant) -> Self {
        Self {
            base,
            stamps: Mutex::new((None, None)),
        }
    }

    /// A new open starts a new measurement.
    pub fn requested(&self, at: Instant) {
        *self.stamps.lock().unwrap_or_else(PoisonError::into_inner) = (Some(at), None);
    }

    /// Only the first show after a request counts: a later reload or refocus is not the open.
    pub fn shown(&self, at: Instant) {
        let mut stamps = self.stamps.lock().unwrap_or_else(PoisonError::into_inner);
        if stamps.0.is_some() && stamps.1.is_none() {
            stamps.1 = Some(at);
        }
    }

    pub fn state(&self) -> StickyWindowState {
        let (requested, shown) = *self.stamps.lock().unwrap_or_else(PoisonError::into_inner);
        let ms = |at: Instant| at.duration_since(self.base).as_secs_f64() * 1000.0;
        StickyWindowState {
            requested_ms: requested.map(ms),
            shown_ms: shown.map(ms),
        }
    }
}

/// Stamps the open request. A no-op with a closed gate.
pub fn stamp_requested<R: Runtime>(app: &AppHandle<R>) {
    if let Some(times) = app.try_state::<OpenTimes>() {
        times.requested(Instant::now());
    }
}

/// Stamps the sticky visible and focused. A no-op with a closed gate.
pub fn stamp_shown<R: Runtime>(app: &AppHandle<R>) {
    if let Some(times) = app.try_state::<OpenTimes>() {
        times.shown(Instant::now());
    }
}

/// `sticky-open-perf.e2e.ts` reads the open latency here: `shownMs - requestedMs`.
#[tauri::command]
pub fn e2e_sticky_window_state<R: Runtime>(
    app: AppHandle<R>,
) -> Result<StickyWindowState, CommandError> {
    let times = app.try_state::<OpenTimes>().ok_or_else(super::disabled)?;
    Ok(times.state())
}

//! Showing the main window. Tauri has no `ready-to-show`: the renderer calls
//! `shell_first_paint` from the first animation frame after React mounted, and a 10 s timer
//! reveals anyway so a page that never paints cannot leave an invisible window.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use memry_desktop::launch_timeline::{self, LaunchPhase, RevealReason};
use memry_desktop::shell::heartbeat::{BEAT_INTERVAL_MS, HeartbeatMonitor, MISSED_BEATS};
use tauri::{AppHandle, Manager, WebviewWindow, Wry};

use super::MAIN_LABEL;
use super::bounds_store::BoundsPersister;
use crate::shell::services::{mark_phase, telemetry};
use crate::shell::telemetry_runtime;

const FALLBACK_MS: u64 = 10_000;

/// What to re-apply after `show`: Windows ignores `maximize` on a hidden window.
#[derive(Default)]
pub struct StartupMode {
    pub maximize: bool,
    pub full_screen: bool,
}

#[derive(Default)]
struct HeartbeatState {
    origin: Option<Instant>,
    monitor: HeartbeatMonitor,
    suspended: bool,
    watcher: Option<tauri::async_runtime::JoinHandle<()>>,
}

#[derive(Default)]
pub struct Reveal {
    shown: AtomicBool,
    mode: Mutex<StartupMode>,
    heartbeat: Mutex<HeartbeatState>,
}

fn state(app: &AppHandle<Wry>) -> Arc<Reveal> {
    if let Some(existing) = app.try_state::<Arc<Reveal>>() {
        return existing.inner().clone();
    }
    app.manage(Arc::new(Reveal::default()));
    app.state::<Arc<Reveal>>().inner().clone()
}

/// Pauses renderer heartbeat hang checks across system sleep so waking never triggers a false hang.
pub fn suspend(app: &AppHandle<Wry>) {
    if let Some(reveal) = app.try_state::<Arc<Reveal>>() {
        reveal
            .heartbeat
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .suspended = true;
    }
}

/// Resumes renderer heartbeat hang checks after system wake, re-arming the beat clock.
pub fn resume(app: &AppHandle<Wry>) {
    if let Some(reveal) = app.try_state::<Arc<Reveal>>() {
        let mut guard = reveal
            .heartbeat
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        guard.suspended = false;
        if let Some(origin) = guard.origin {
            let _ = guard.monitor.beat(elapsed_ms(origin));
        }
    }
}

/// Called once the main window exists: records what to apply at reveal and starts the timers.
/// A window rebuilt by a macOS Dock reopen is revealed again, as Electron keeps
/// `mainWindowShown` per window (`electron-final:src/main/index.ts:894`).
pub fn arm(app: &AppHandle<Wry>, mode: StartupMode) {
    let reveal = state(app);
    *reveal.mode.lock().unwrap_or_else(PoisonError::into_inner) = mode;
    reveal.shown.store(false, Ordering::SeqCst);
    let for_timer = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(FALLBACK_MS)).await;
        if !state(&for_timer).shown.load(Ordering::SeqCst) {
            tracing::warn!(
                scope = "Window",
                "ready-to-show did not fire within 10s; revealing window as fallback"
            );
            crate::guards::gpu::record_reveal_fallback(&for_timer);
            show(&for_timer, RevealReason::FallbackTimeout);
        }
    });
    let for_watch = app.clone();
    let handle = tauri::async_runtime::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_millis(BEAT_INTERVAL_MS));
        loop {
            tick.tick().await;
            let reveal = state(&for_watch);
            let unresponsive = {
                let mut guard = reveal
                    .heartbeat
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner);
                if guard.suspended {
                    false
                } else if let Some(origin) = guard.origin {
                    guard.monitor.poll(elapsed_ms(origin))
                } else {
                    false
                }
            };
            if unresponsive {
                tracing::warn!(scope = "Window", "main window renderer unresponsive");
                if let Some(service) = telemetry(&for_watch) {
                    telemetry_runtime::emit_hang_detected(
                        &service,
                        "unresponsive",
                        "renderer_unresponsive",
                        BEAT_INTERVAL_MS * MISSED_BEATS,
                        None,
                    );
                }
            }
        }
    });
    let mut guard = reveal
        .heartbeat
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    if let Some(previous) = guard.watcher.replace(handle) {
        previous.abort();
    }
}

fn elapsed_ms(origin: Instant) -> u64 {
    u64::try_from(origin.elapsed().as_millis()).unwrap_or(u64::MAX)
}

/// Shows the main window once.
pub fn show(app: &AppHandle<Wry>, reason: RevealReason) {
    super::close::activate(app, move |app| reveal_once(app, reason));
}

fn reveal_once(app: &AppHandle<Wry>, reason: RevealReason) {
    let reveal = state(app);
    if reveal.shown.swap(true, Ordering::SeqCst) {
        return;
    }
    let Some(window) = app.get_webview_window(MAIN_LABEL) else {
        return;
    };
    if let Err(error) = window.show() {
        tracing::error!(
            scope = "Window",
            "the main window could not be shown: {error}"
        );
    }
    if let Some(persister) = app.try_state::<Arc<BoundsPersister>>() {
        persister.observe(app);
    }
    apply_mode(&reveal, &window);
    mark_phase(app, LaunchPhase::WindowShown);
    crate::updater::on_window_shown(app);
    crate::post_reveal::on_window_shown();
    tracing::info!(scope = "Window", "main window shown ({})", reason.as_str());
    launch_timeline::global().report(reason);
}

fn apply_mode(reveal: &Reveal, window: &WebviewWindow<Wry>) {
    let mode = reveal.mode.lock().unwrap_or_else(PoisonError::into_inner);
    let result = if mode.full_screen {
        window.set_fullscreen(true)
    } else if mode.maximize {
        window.maximize()
    } else {
        Ok(())
    };
    if let Err(error) = result {
        tracing::warn!(
            scope = "Window",
            "the startup window mode was not applied: {error}"
        );
    }
}

/// The renderer painted its first frame (main window only).
pub fn first_paint(app: &AppHandle<Wry>, window: &WebviewWindow<Wry>) {
    if window.label() == MAIN_LABEL {
        mark_phase(app, LaunchPhase::WindowReadyToShow);
        show(app, RevealReason::ReadyToShow);
        // Links that arrived before the page could act on them are delivered now.
        crate::deep_link::on_first_paint(app);
    }
}

/// Liveness beat every 2 s from the main window's page.
pub fn heartbeat(app: &AppHandle<Wry>, window: &WebviewWindow<Wry>) {
    if window.label() != MAIN_LABEL {
        return;
    }
    let reveal = state(app);
    let recovered_ms = {
        let mut guard = reveal
            .heartbeat
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let origin = *guard.origin.get_or_insert_with(Instant::now);
        guard.monitor.beat(elapsed_ms(origin))
    };
    if let Some(duration_ms) = recovered_ms {
        tracing::warn!(
            scope = "Window",
            durationMs = duration_ms,
            "main window renderer responsive again"
        );
        if let Some(service) = telemetry(app) {
            telemetry_runtime::emit_hang_detected(
                &service,
                "recovered",
                "renderer_unresponsive",
                duration_ms,
                None,
            );
        }
    }
}

//! The quick capture window (`showQuickCaptureWindow` and the `quick-capture:*` handlers of
//! `apps/desktop/src/main/index.ts`): a frameless, always-on-top page centred on the primary
//! display, opened by the global capture shortcut. An open window is only focused; a closed one
//! is gone, so the next press builds a fresh page. It closes on Escape, after a capture, and
//! 100 ms after it loses focus.

use std::time::Duration;

use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Runtime, WebviewWindow, Wry};

use super::registry::WindowRegistry;
use super::sticky::floating_page;
use crate::events::{SettingsOpenSectionEvent, send_to};
use crate::shell::navigation_guard;
use crate::startup;

pub const LABEL: &str = "quick-capture";

const WIDTH: f64 = 480.0;
const INITIAL_HEIGHT: f64 = 82.0;
const MIN_HEIGHT: f64 = 120.0;
const MAX_HEIGHT: f64 = 400.0;
/// Electron's blur delay: a click inside the window lands before it closes.
const BLUR_CLOSE_DELAY: Duration = Duration::from_millis(100);

/// The height the window takes for a measured card (`quick-capture:resize`): rounded, then held
/// to 120..=400 logical pixels.
pub fn clamp_height(height: f64) -> f64 {
    height.round().clamp(MIN_HEIGHT, MAX_HEIGHT)
}

/// Opens the window, or focuses it when it is open. Callable from any thread, the shortcut
/// handler included: the window is built on the main thread from a runtime task, because a
/// window built inside an event-loop callback deadlocks on Windows.
pub fn open(app: &AppHandle<Wry>) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let target = app.clone();
        if let Err(error) = app.run_on_main_thread(move || open_on_main(&target)) {
            tracing::warn!(
                scope = "QuickCapture",
                "could not open quick capture: {error}"
            );
        }
    });
}

fn open_on_main(app: &AppHandle<Wry>) {
    if startup::shutdown_started() {
        tracing::info!(
            scope = "QuickCapture",
            "quick capture not opened: the app is quitting"
        );
        return;
    }
    let result = match app.get_webview_window(LABEL) {
        Some(window) => window.set_focus(),
        None => build(app).map(drop),
    };
    if let Err(error) = result {
        tracing::warn!(
            scope = "QuickCapture",
            "could not open quick capture: {error}"
        );
    }
}

fn build(app: &AppHandle<Wry>) -> tauri::Result<WebviewWindow<Wry>> {
    let mut builder = floating_page(app, LABEL, "quick-capture")
        .title("Quick Capture")
        .inner_size(WIDTH, INITIAL_HEIGHT)
        .shadow(true)
        .on_page_load(|window, payload| {
            if matches!(payload.event(), PageLoadEvent::Finished)
                && let Err(error) = window.show().and_then(|()| window.set_focus())
            {
                tracing::warn!(
                    scope = "QuickCapture",
                    "could not show quick capture: {error}"
                );
            }
        });
    if let Some(position) = centred(app) {
        builder = builder.position(position.x, position.y);
    }
    let window = builder.build()?;
    navigation_guard::install(app, &window);
    Ok(window)
}

/// Electron's placement: centred in the primary display's work area size, in logical pixels.
fn centred(app: &AppHandle<Wry>) -> Option<LogicalPosition<f64>> {
    let monitor = app.primary_monitor().ok().flatten()?;
    let area = monitor
        .work_area()
        .size
        .to_logical::<f64>(monitor.scale_factor());
    Some(LogicalPosition::new(
        ((area.width - WIDTH) / 2.0).round(),
        ((area.height - INITIAL_HEIGHT) / 2.0).round(),
    ))
}

/// The window lost focus: it closes 100 ms later, as Electron's `blur` handler does.
pub fn on_blur(app: &AppHandle<Wry>) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(BLUR_CLOSE_DELAY).await;
        close(&app);
    });
}

/// Closes the window when it is open (`closeQuickCaptureWindow`).
pub fn close<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window(LABEL)
        && let Err(error) = window.close()
    {
        tracing::warn!(
            scope = "QuickCapture",
            "could not close quick capture: {error}"
        );
    }
}

/// Fits the window to the card's measured height, keeping its width (`quick-capture:resize`).
pub fn resize<R: Runtime>(app: &AppHandle<R>, height: f64) -> tauri::Result<()> {
    let Some(window) = app.get_webview_window(LABEL) else {
        return Ok(());
    };
    let width = window
        .outer_size()?
        .to_logical::<f64>(window.scale_factor()?)
        .width;
    window.set_size(LogicalSize::new(width, clamp_height(height)))
}

/// Brings the main window forward on the settings `section` (`general` when none), then closes
/// the quick capture window (`quick-capture:open-settings`). With no main window it only closes.
pub fn open_settings<R: Runtime>(app: &AppHandle<R>, section: Option<String>) {
    if let Some(main) = WindowRegistry::main_window(app) {
        crate::tray::show_main_window(app);
        send_to(
            app,
            main.label(),
            SettingsOpenSectionEvent {
                section: section.unwrap_or_else(|| "general".to_owned()),
            },
        );
    }
    close(app);
}

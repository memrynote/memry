//! The quick capture window (`showQuickCaptureWindow` and the `quick-capture:*` handlers of
//! `electron-final:src/main/index.ts`): a frameless, always-on-top page centred on the primary
//! display, opened by the global capture shortcut. An open window is only focused ([`Press`]); a
//! closed one is gone, so the next press builds a fresh page. It closes on Escape, after a capture, and
//! 100 ms after it loses focus once shown ([`BlurRule`]).

use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Runtime, WebviewWindow, Wry};

use super::registry::WindowRegistry;
use super::sticky::floating_page;
use crate::events::{SettingsOpenSectionEvent, send_to};
use crate::shell::{navigation_guard, permissions};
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

/// What a press of the shortcut does, from whether the window exists and is visible. A window
/// still loading its page stays hidden: its page-load handler shows it, and Electron's `focus()`
/// does nothing for a hidden window (`native_window_views.cc`, `native_window_mac.mm` `Focus`).
#[derive(Debug, PartialEq, Eq)]
pub enum Press {
    Build,
    Focus,
    WaitForLoad,
}

impl Press {
    pub fn of(window_visible: Option<bool>) -> Self {
        match window_visible {
            None => Self::Build,
            Some(true) => Self::Focus,
            Some(false) => Self::WaitForLoad,
        }
    }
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
    let window = app.get_webview_window(LABEL);
    let result = window
        .as_ref()
        .map(WebviewWindow::is_visible)
        .transpose()
        .and_then(|visible| match (Press::of(visible), &window) {
            (Press::Focus, Some(window)) => super::show_focused(window),
            (Press::WaitForLoad, _) => Ok(()),
            _ => build(app).map(drop),
        });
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
            if !matches!(payload.event(), PageLoadEvent::Finished) {
                return;
            }
            blur_rule(window.app_handle(), BlurRule::shown);
            if let Err(error) = super::show_focused(&window) {
                tracing::warn!(
                    scope = "QuickCapture",
                    "could not show quick capture: {error}"
                );
            }
        });
    if let Some(position) = centred(app) {
        builder = builder.position(position.x, position.y);
    }
    blur_rule(app, BlurRule::opened);
    let window = builder.build()?;
    navigation_guard::install(app, &window);
    // The voice recorder asks for the microphone. Without the handler WebView2 asks with its own
    // prompt, which takes focus and so closes the window. The clipboard prefill is read by the
    // shell (`clipboard_read_image`, `shell_clipboard_read_text`), not by the page.
    permissions::install(&window, permissions::dev_origin(app));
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

/// When a lost focus closes the window. Electron's `blur` handler closes it 100 ms later, and its
/// `show: false` window takes no focus before `ready-to-show`. On Windows the hidden Tauri window
/// does: as it builds, WebView2 reports a focus, a blur and a focus again within a millisecond,
/// and that blur closed the window before its page loaded. So a blur counts only once the page is
/// shown, and a focus that comes back before the close runs cancels it.
#[derive(Debug, Default)]
pub struct BlurRule {
    shown: bool,
    /// Bumped by every event that cancels a pending close; a close runs only on its own ticket.
    generation: u64,
}

impl BlurRule {
    /// A new window was built: hidden, and a close still pending belongs to the window before it.
    pub fn opened(&mut self) {
        self.shown = false;
        self.generation += 1;
    }

    /// The loaded page was shown.
    pub fn shown(&mut self) {
        self.shown = true;
    }

    /// The window gained focus: a pending close is dropped.
    pub fn focused(&mut self) {
        self.generation += 1;
    }

    /// The window lost focus: the ticket of the close that runs after the delay, none while hidden.
    pub fn blurred(&mut self) -> Option<u64> {
        if !self.shown {
            return None;
        }
        self.generation += 1;
        Some(self.generation)
    }

    /// Whether the close of `ticket` still runs: no focus and no new window came in since.
    pub fn closes(&self, ticket: u64) -> bool {
        self.generation == ticket
    }
}

fn blur_rule<R: Runtime, T>(app: &AppHandle<R>, update: impl FnOnce(&mut BlurRule) -> T) -> T {
    let rule = app.state::<Mutex<BlurRule>>();
    let mut rule = rule.lock().unwrap_or_else(PoisonError::into_inner);
    update(&mut rule)
}

/// The window gained or lost focus. A blur that counts closes it 100 ms later, as Electron's
/// `blur` handler does, unless focus comes back first.
pub fn on_focus_changed(app: &AppHandle<Wry>, focused: bool) {
    let ticket = blur_rule(app, |rule| {
        if focused {
            rule.focused();
            None
        } else {
            rule.blurred()
        }
    });
    let Some(ticket) = ticket else {
        return;
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(BLUR_CLOSE_DELAY).await;
        if blur_rule(&app, |rule| rule.closes(ticket)) {
            close(&app);
        }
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

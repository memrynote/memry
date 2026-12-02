//! The quick capture window (`showQuickCaptureWindow` and the `quick-capture:*` handlers of
//! `apps/desktop/src/main/index.ts`): a frameless, always-on-top page centred on the primary
//! display, opened by the global capture shortcut. An open window is only focused; a closed one
//! is gone, so the next press builds a fresh page. It closes on Escape, after a capture, and
//! 100 ms after it loses focus once shown ([`BlurRule`]).

use std::sync::{Mutex, PoisonError};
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
            if !matches!(payload.event(), PageLoadEvent::Finished) {
                return;
            }
            blur_rule(window.app_handle(), BlurRule::shown);
            tracing::info!(
                scope = "QuickCapture",
                "QCWIN shown {}",
                qcwin_diag(window.app_handle())
            );
            let result = window.show();
            tracing::info!(
                scope = "QuickCapture",
                "QCWIN after show {}",
                qcwin_diag(window.app_handle())
            );
            if let Err(error) = result.and_then(|()| window.set_focus()) {
                tracing::warn!(
                    scope = "QuickCapture",
                    "could not show quick capture: {error}"
                );
            }
            tracing::info!(
                scope = "QuickCapture",
                "QCWIN after set_focus {}",
                qcwin_diag(window.app_handle())
            );
        });
    if let Some(position) = centred(app) {
        builder = builder.position(position.x, position.y);
    }
    blur_rule(app, BlurRule::opened);
    tracing::info!(scope = "QuickCapture", "QCWIN opened");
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

/// When a lost focus closes the window. Electron's `blur` handler closes it 100 ms later, and its
/// `show: false` window takes no focus before `ready-to-show`. On Windows the hidden Tauri window
/// does: WebView2 takes focus at build and gives it up again, so a blur counts only once the page
/// is shown. WebView2 also reports a lost and a gained focus when `set_focus` moves focus into the
/// shown window, so a focus that comes back before the close runs cancels it.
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
    tracing::info!(
        scope = "QuickCapture",
        "QCWIN focused={focused} ticket={ticket:?} {}",
        qcwin_diag(app)
    );
    let Some(ticket) = ticket else {
        return;
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(BLUR_CLOSE_DELAY).await;
        let closes = blur_rule(&app, |rule| rule.closes(ticket));
        tracing::info!(
            scope = "QuickCapture",
            "QCWIN close ticket={ticket} closes={closes} {}",
            qcwin_diag(&app)
        );
        if closes {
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

/// Temporary: the focus state of the quick capture and main windows, for the Windows e2e run.
#[allow(unused_mut)]
pub fn qcwin_diag(app: &AppHandle<Wry>) -> String {
    let qc = app.get_webview_window(LABEL);
    let main = app.get_webview_window(super::MAIN_LABEL);
    let mut out = format!(
        "qc.is_focused={:?} qc.visible={:?} main.is_focused={:?}",
        qc.as_ref().map(|w| w.is_focused()),
        qc.as_ref().map(|w| w.is_visible()),
        main.as_ref().map(|w| w.is_focused()),
    );
    #[cfg(windows)]
    {
        use windows::Win32::UI::Input::KeyboardAndMouse::{GetActiveWindow, GetFocus};
        use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowTextW};
        // SAFETY: plain Win32 queries on the main thread or any thread; no pointers kept.
        let (fg, active, focus) = unsafe { (GetForegroundWindow(), GetActiveWindow(), GetFocus()) };
        let mut title = [0u16; 128];
        // SAFETY: `title` outlives the call.
        let len = unsafe { GetWindowTextW(fg, &mut title) };
        let qc_hwnd = qc
            .as_ref()
            .and_then(|w| w.hwnd().ok())
            .map(|h| h.0 as usize);
        let main_hwnd = main
            .as_ref()
            .and_then(|w| w.hwnd().ok())
            .map(|h| h.0 as usize);
        out.push_str(&format!(
            " fg={:#x} fg_title={:?} active={:#x} focus={:#x} qc_hwnd={:x?} main_hwnd={:x?}",
            fg.0 as usize,
            String::from_utf16_lossy(&title[..len.max(0) as usize]),
            active.0 as usize,
            focus.0 as usize,
            qc_hwnd,
            main_hwnd,
        ));
    }
    out
}

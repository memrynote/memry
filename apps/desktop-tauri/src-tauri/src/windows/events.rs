//! The one app-level `on_window_event`. It feeds the bounds persister and the focus tracker,
//! then runs the close handlers other steps register. No other code installs its own window
//! event listener.

use std::sync::{Arc, Mutex, PoisonError};

use tauri::{AppHandle, CloseRequestApi, Manager, Window, WindowEvent, Wry};

use super::MAIN_LABEL;
use super::bounds_store::BoundsPersister;
use super::registry::WindowKind;
use crate::events::{WindowChromeStateChangedEvent, send_to};
use crate::shell::services;

/// Runs on `CloseRequested`; it may call `api.prevent_close()`.
pub type CloseRequestedHandler = Box<dyn Fn(&Window<Wry>, &CloseRequestApi) + Send + Sync>;

#[derive(Default)]
pub struct WindowEvents {
    close: Mutex<Vec<(Option<WindowKind>, CloseRequestedHandler)>>,
}

impl WindowEvents {
    /// Adds a close handler for windows of `kind` (every window when `None`). Handlers run in
    /// registration order.
    pub fn on_close_requested(&self, kind: Option<WindowKind>, handler: CloseRequestedHandler) {
        self.close
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push((kind, handler));
    }

    fn run_close(&self, window: &Window<Wry>, api: &CloseRequestApi) {
        let kind = WindowKind::of_label(window.label());
        let handlers = self.close.lock().unwrap_or_else(PoisonError::into_inner);
        for (wanted, handler) in handlers.iter() {
            if wanted.is_none() || *wanted == kind {
                handler(window, api);
            }
        }
    }
}

/// Manages the dispatcher's state. Runs at the `Handlers` stage, before any window exists.
pub fn manage(app: &AppHandle<Wry>) {
    app.manage(WindowEvents::default());
    app.manage(Arc::new(BoundsPersister::default()));
    app.manage(Mutex::new(super::quick_capture::BlurRule::default()));
}

pub fn dispatch(window: &Window<Wry>, event: &WindowEvent) {
    let app = window.app_handle();
    let is_main = window.label() == MAIN_LABEL;
    match event {
        WindowEvent::Focused(focused)
            if WindowKind::of_label(window.label()) == Some(WindowKind::QuickCapture) =>
        {
            super::quick_capture::on_focus_changed(app, *focused);
        }
        WindowEvent::Focused(focused) if is_main => {
            tracing::info!(
                scope = "QuickCapture",
                "QCWIN main focused={focused} {}",
                super::quick_capture::qcwin_diag(app)
            );
            services::on_focus(app, *focused);
            if *focused {
                crate::commands::calendar_google::on_focus(app);
            } else {
                crate::menu::hide_bar(app);
            }
        }
        WindowEvent::Resized(_) | WindowEvent::Moved(_) if is_main => {
            if matches!(event, WindowEvent::Resized(_)) {
                send_to(
                    app,
                    MAIN_LABEL,
                    WindowChromeStateChangedEvent {
                        fullscreen: window.is_fullscreen().unwrap_or(false),
                        maximized: window.is_maximized().unwrap_or(false),
                    },
                );
            }
            if let Some(persister) = app.try_state::<Arc<BoundsPersister>>() {
                // A minimized window reports a restored rectangle on Windows: write now,
                // while the last trustworthy state is still known.
                if window.is_minimized().unwrap_or(false) {
                    persister.flush(app);
                } else {
                    persister.changed(app);
                }
            }
        }
        WindowEvent::Destroyed => {
            crate::commands::editor::forget_window(app, window.label());
            crate::shutdown::on_window_destroyed(app, window.label());
        }
        WindowEvent::CloseRequested { api, .. } => {
            if is_main && let Some(persister) = app.try_state::<Arc<BoundsPersister>>() {
                persister.flush(app);
            }
            if let Some(events) = app.try_state::<WindowEvents>() {
                events.run_close(window, api);
            }
        }
        _ => {}
    }
}

//! Closing the main window: the renderer flushes its unsaved edits, the close hooks run, then
//! the window is destroyed. The close is held with `prevent_close` until then, so a window the
//! user closed never takes unwritten edits with it.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use memry_desktop::session::Session;
use memry_desktop::shell::close::CloseHooks;
use memry_desktop::shell::flush::FLUSH_WINDOW_TIMEOUT;
use memry_desktop::shell::shutdown::Deadline;
use memry_desktop::telemetry::diagnostics::Failure;
use memry_desktop::vault::consumer::VaultTier;
use tauri::{AppHandle, CloseRequestApi, Manager, Runtime, Window, Wry};

use super::registry::WindowKind;
use crate::commands::error::CommandError;
use crate::flush::{FlushOutcome, FlushService};
use crate::startup::{self, Stage};

/// A flush-and-close of the main window is in progress: a second request waits for it.
#[derive(Default)]
struct Closing(AtomicBool);

/// Serialize activation with CloseRequested on the UI thread. A background caller must
/// not queue a show behind the close's hide after checking the flag on another thread.
pub(crate) fn activate<R: Runtime>(
    app: &AppHandle<R>,
    show: impl FnOnce(&AppHandle<R>) + Send + 'static,
) {
    let handle = app.clone();
    if let Err(error) = app.run_on_main_thread(move || {
        if handle
            .try_state::<Closing>()
            .is_none_or(|closing| !closing.0.load(Ordering::SeqCst))
        {
            show(&handle);
        }
    }) {
        tracing::warn!(
            scope = "Window",
            "could not schedule main window activation: {error}"
        );
    }
}

/// Destroy is queued. Only the Destroyed event or a failed close releases the guard.
pub(super) fn finished(app: &AppHandle<Wry>) {
    if let Some(closing) = app.try_state::<Closing>() {
        closing.0.store(false, Ordering::SeqCst);
    }
}

pub fn register_stages() {
    startup::register(Stage::Handlers, "register main window close", register);
}

fn register(app: &AppHandle<Wry>) -> Result<(), CommandError> {
    app.manage(Closing::default());
    app.state::<super::events::WindowEvents>()
        .on_close_requested(Some(WindowKind::Main), Box::new(on_close_requested));
    Ok(())
}

fn on_close_requested(window: &Window<Wry>, api: &CloseRequestApi) {
    // The app is quitting: the sequence already flushed every window. A window the tray hides
    // is not closing, so nothing is flushed or destroyed.
    if startup::shutdown_started() || crate::tray::hides_on_close(window.app_handle()) {
        return;
    }
    api.prevent_close();
    let app = window.app_handle().clone();
    if app.state::<Closing>().0.swap(true, Ordering::SeqCst) {
        return;
    }
    let close = app
        .try_state::<Arc<VaultTier>>()
        .and_then(|tier| tier.window_close());
    let window = window.clone();
    tauri::async_runtime::spawn(async move {
        let deadline = Deadline::after(FLUSH_WINDOW_TIMEOUT);
        let flush = app.state::<FlushService>();
        let first = flush.request(&app, window.label(), deadline).await;
        let mut restore = match first {
            FlushOutcome::Saved => false,
            FlushOutcome::SaveFailed => true,
            // A page that never subscribed or lost its process has no editor to recover.
            FlushOutcome::Unanswered => flush.is_listening(window.label()),
        };
        let mut failures = app.state::<CloseHooks>().run_all().await;
        if let Some(error) = first.failure() {
            failures.push(error.to_owned());
        }
        if !restore && let Some(close) = close {
            // Stop input before draining edits accepted while the hooks ran. A switch
            // already drained the old writer; don't flush the replacement vault.
            if let Err(error) = window.hide() {
                failures.push(format!("could not hide the closing window: {error}"));
                restore = true;
            } else if first == FlushOutcome::Saved
                && close.still_current(&app.state::<Session>())
                && let Some(error) = flush
                    .request(&app, window.label(), Deadline::after(FLUSH_WINDOW_TIMEOUT))
                    .await
                    .failure()
            {
                failures.push(format!("final flush: {error}"));
                restore = true;
            } else {
                #[cfg(feature = "e2e")]
                if let Err(error) = crate::e2e::before_close_version(&app).await {
                    failures.push(error);
                }
                if let Err(error) = close.finish().await {
                    failures.push(error);
                }
            }
        }
        if !failures.is_empty() {
            let detail = failures.join("; ");
            tracing::error!(scope = "Shell", "window close flush failed: {detail}");
            if let Some(service) = crate::shell::services::telemetry(&app) {
                service.track_main_error(
                    "main_process",
                    "window_close_flush_failed",
                    &Failure::new(None, detail),
                );
            }
        }
        if !restore && let Err(error) = window.destroy() {
            tracing::error!(scope = "Shell", "could not destroy the window: {error}");
            restore = true;
        }
        if restore {
            if !startup::shutdown_started()
                && let Err(error) = window.show().and_then(|()| window.set_focus())
            {
                tracing::error!(
                    scope = "Shell",
                    "could not restore the main window: {error}"
                );
            }
            finished(&app);
        }
    });
}

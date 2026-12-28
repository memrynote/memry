//! The steps this step owns: `flush-windows`, `close-vault` and `flush-telemetry`, plus Step 17's
//! `stop-sync-runtime` and Step 28's `stop-chat-server` and agent CLI kill-all in
//! `stop-utility-processes`. Every other step belongs to the owner of the thing it stops and
//! registers in its own PR.

use std::sync::Arc;
use std::time::Duration;

use memry_desktop::session::Session;
use memry_desktop::shell::shutdown::{Deadline, ShutdownContext, StepFn, TELEMETRY_FLUSH};
use memry_desktop::telemetry::logship::LogShip;
use memry_desktop::telemetry::service::{FlushReason, Service};
use memry_desktop::telemetry::ship_queue::SHUTDOWN_MAX_BATCHES;
use tauri::{AppHandle, Manager, Wry};

use super::ShutdownService;
use crate::commands::error::{CommandError, ErrorKind};

fn step(
    app: &AppHandle<Wry>,
    run: impl Fn(
        AppHandle<Wry>,
        ShutdownContext,
        Deadline,
    ) -> memry_desktop::shell::shutdown::StepFuture
    + Send
    + Sync
    + 'static,
) -> StepFn {
    let app = app.clone();
    Arc::new(move |ctx, deadline| run(app.clone(), ctx, deadline))
}

pub fn register(app: &AppHandle<Wry>) -> Result<(), CommandError> {
    let service = app.state::<ShutdownService>();
    let to_error = |error: memry_desktop::shell::shutdown::UnknownStep| {
        CommandError::new(ErrorKind::Internal, "shutdown_step", error.to_string())
    };
    service
        .register(
            "flush-windows",
            step(app, |app, _, deadline| {
                Box::pin(flush_windows(app, deadline))
            }),
        )
        .map_err(to_error)?;
    service
        .register(
            "stop-chat-server",
            step(app, |app, ctx, deadline| {
                match app.try_state::<Arc<memry_desktop::agent::runtime::AgentService>>() {
                    Some(agent) => memry_desktop::agent::runtime::stop_chat_server(
                        agent.inner().clone(),
                    )(ctx, deadline),
                    None => Box::pin(async { Ok(()) }),
                }
            }),
        )
        .map_err(to_error)?;
    service
        .register(
            "stop-utility-processes",
            step(app, |app, ctx, deadline| {
                match app.try_state::<Arc<memry_desktop::agent::backends::CliBackends>>() {
                    Some(backends) => memry_desktop::agent::backends::stop_agent_clis(
                        backends.inner().clone(),
                    )(ctx, deadline),
                    None => Box::pin(async { Ok(()) }),
                }
            }),
        )
        .map_err(to_error)?;
    service
        .register(
            "stop-sync-runtime",
            step(app, |app, ctx, deadline| match app.try_state::<Session>() {
                Some(session) => memry_desktop::sync::shutdown::stop_sync_runtime(
                    session.inner().clone(),
                )(ctx, deadline),
                None => Box::pin(async { Ok(()) }),
            }),
        )
        .map_err(to_error)?;
    service
        .register(
            "close-vault",
            step(app, |app, _, _| Box::pin(close_vault(app))),
        )
        .map_err(to_error)?;
    service
        .register(
            "flush-telemetry",
            step(app, |app, _, deadline| {
                Box::pin(flush_telemetry(app, deadline))
            }),
        )
        .map_err(to_error)
}

/// Renderer edits still sitting in an editor reach main. Every window is asked at once.
async fn flush_windows(app: AppHandle<Wry>, deadline: Deadline) -> Result<(), String> {
    crate::flush::flush_app_windows(&app, deadline).await;
    Ok(())
}

async fn close_vault(app: AppHandle<Wry>) -> Result<(), String> {
    // On Windows WebView2 batches `localStorage` commits to LevelDB on a 5 s timer until the
    // controller closes cleanly. Destroying open webviews here — after `stop-sync-runtime` so an
    // update's "Installing" screen stays up during shutdown, and before `session.close()` and
    // `flush-telemetry` — triggers `ICoreWebView2Controller::Close()` while the remaining teardown
    // runs, preventing `app.exit(0)` from dropping quit-time tab state writes.
    #[cfg(target_os = "windows")]
    for window in app.webview_windows().values() {
        if let Err(error) = window.destroy() {
            tracing::warn!(
                scope = "Shutdown",
                label = window.label(),
                "could not destroy webview during shutdown: {error}"
            );
        }
    }
    // A startup that failed before the vault stage has no session.
    tauri::async_runtime::spawn_blocking(move || match app.try_state::<Session>() {
        Some(session) => session.close(),
        None => tracing::debug!(scope = "Shutdown", "no vault session to close"),
    })
    .await
    .map_err(|error| error.to_string())
}

/// Last, and bounded: both queues are mirrored to disk and drain on the next launch, so a flush
/// cut short delays events instead of losing them.
async fn flush_telemetry(app: AppHandle<Wry>, deadline: Deadline) -> Result<(), String> {
    let Some(service) = crate::shell::services::telemetry(&app) else {
        return Ok(());
    };
    let ship = app.try_state::<Arc<LogShip>>().map(|s| s.inner().clone());
    flush_telemetry_queues(&service, ship.as_deref(), deadline.cap(TELEMETRY_FLUSH)).await;
    Ok(())
}

/// Drains up to [`SHUTDOWN_MAX_BATCHES`] from both queues within `budget`.
pub async fn flush_telemetry_queues(
    service: &Service,
    ship: Option<&LogShip>,
    budget: Duration,
) -> bool {
    let (events, logs) = match ship {
        Some(ship) => {
            let (events, logs) = tokio::join!(
                service.flush_bounded(FlushReason::Shutdown, SHUTDOWN_MAX_BATCHES, budget),
                ship.flush_bounded(FlushReason::Shutdown, SHUTDOWN_MAX_BATCHES, budget),
            );
            (events, Some(logs))
        }
        None => (
            service
                .flush_bounded(FlushReason::Shutdown, SHUTDOWN_MAX_BATCHES, budget)
                .await,
            None,
        ),
    };
    events.success && logs.is_none_or(|result| result.success)
}

//! Canvas and canvas folder events, with Electron's payloads (`CanvasChannels.events`,
//! `CanvasFolderChannels.events`), and the per-canvas coalescing of [`CanvasUpdatedEvent`].

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use memry_desktop::canvas::folders::CanvasFolderView;
use memry_desktop::canvas::service::CanvasSummaryView;
use memry_desktop::session::Session;
use memry_desktop::shell::shutdown::StepFn;
use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime};

use super::broadcast;

/// At most one [`CanvasUpdatedEvent`] per canvas in this window (#3547 Events): an editor
/// autosaving 20 times a second would otherwise re-list the sidebar and graph on every save.
pub const CANVAS_UPDATED_WINDOW: Duration = Duration::from_millis(250);

/// The canvases whose update window is open, each with the newest summary held back in it.
pub struct CanvasUpdates {
    window: Duration,
    held: Mutex<HashMap<String, Option<CanvasSummaryView>>>,
}

impl Default for CanvasUpdates {
    fn default() -> Self {
        Self::with_window(CANVAS_UPDATED_WINDOW)
    }
}

impl CanvasUpdates {
    pub fn with_window(window: Duration) -> Self {
        Self {
            window,
            held: Mutex::new(HashMap::new()),
        }
    }

    fn held(&self) -> std::sync::MutexGuard<'_, HashMap<String, Option<CanvasSummaryView>>> {
        self.held.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

fn updates<R: Runtime>(app: &AppHandle<R>) -> tauri::State<'_, CanvasUpdates> {
    app.manage(CanvasUpdates::default());
    app.state::<CanvasUpdates>()
}

/// Announces a saved canvas: at once when its window is closed, else the newest summary when the
/// window ends, so the last save always reaches the renderer.
pub fn announce_canvas_updated<R: Runtime>(app: &AppHandle<R>, canvas: CanvasSummaryView) {
    let updates = updates(app);
    {
        let mut held = updates.held();
        if let Some(slot) = held.get_mut(&canvas.id) {
            *slot = Some(canvas);
            return;
        }
        held.insert(canvas.id.clone(), None);
    }
    let (id, window) = (canvas.id.clone(), updates.window);
    broadcast(app, CanvasUpdatedEvent { canvas });
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(window).await;
            let next = {
                let updates = app.state::<CanvasUpdates>();
                let mut held = updates.held();
                match held.get_mut(&id).map(Option::take) {
                    Some(Some(canvas)) => canvas,
                    Some(None) => {
                        held.remove(&id);
                        return;
                    }
                    // Deleted inside the window.
                    None => return,
                }
            };
            broadcast(&app, CanvasUpdatedEvent { canvas: next });
        }
    });
}

/// Sends every held update now and closes every window, so none is lost to a quit or crosses
/// into the next vault. A window's timer then finds nothing and ends.
pub fn flush_canvas_updates<R: Runtime>(app: &AppHandle<R>) {
    let held: Vec<_> = updates(app)
        .held()
        .drain()
        .filter_map(|(_, held)| held)
        .collect();
    for canvas in held {
        broadcast(app, CanvasUpdatedEvent { canvas });
    }
}

/// Flushes the held updates at each vault close, before a switch opens the next vault, and
/// returns the quit's `stop-schedulers` step that flushes them after `flush-windows` has saved
/// the open editors.
pub fn watch_canvas_updates<R: Runtime>(app: &AppHandle<R>, session: &Session) -> StepFn {
    let closing = app.clone();
    session.on_close(
        "canvas-updates",
        Arc::new(move |_| flush_canvas_updates(&closing)),
    );
    let quitting = app.clone();
    Arc::new(move |_, _| {
        flush_canvas_updates(&quitting);
        Box::pin(async { Ok(()) })
    })
}

/// Announces a deleted canvas and drops its held update, so no update follows the delete.
pub fn announce_canvas_deleted<R: Runtime>(app: &AppHandle<R>, id: String) {
    updates(app).held().remove(&id);
    broadcast(app, CanvasDeletedEvent { id });
}

/// A canvas was created, duplicated or kept as a conflict copy (`canvas:created`).
#[derive(Debug, Clone, Serialize, specta::Type, tauri_specta::Event)]
pub struct CanvasCreatedEvent {
    pub canvas: CanvasSummaryView,
}

/// A canvas was saved, renamed or moved (`canvas:updated`).
#[derive(Debug, Clone, Serialize, specta::Type, tauri_specta::Event)]
pub struct CanvasUpdatedEvent {
    pub canvas: CanvasSummaryView,
}

/// A canvas was deleted, alone or with its folder (`canvas:deleted`).
#[derive(Debug, Clone, Serialize, specta::Type, tauri_specta::Event)]
pub struct CanvasDeletedEvent {
    pub id: String,
}

/// A canvas was saved here and held back from sync: its scene is over the cap
/// (`canvas:too-large`).
#[derive(Debug, Clone, Serialize, specta::Type, tauri_specta::Event)]
pub struct CanvasTooLargeEvent {
    pub id: String,
}

/// `canvasFolder:created`.
#[derive(Debug, Clone, Serialize, specta::Type, tauri_specta::Event)]
pub struct CanvasFolderCreatedEvent {
    pub folder: CanvasFolderView,
}

/// `canvasFolder:updated`: `previousPath` on a rename or move, so a listener re-keys state filed
/// under the old path.
#[derive(Debug, Clone, Serialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct CanvasFolderUpdatedEvent {
    pub folder: CanvasFolderView,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub previous_path: Option<String>,
}

/// `canvasFolder:deleted`.
#[derive(Debug, Clone, Serialize, specta::Type, tauri_specta::Event)]
pub struct CanvasFolderDeletedEvent {
    pub path: String,
}

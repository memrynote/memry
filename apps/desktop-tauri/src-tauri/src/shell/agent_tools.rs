//! The note, folder and journal writes of the open vault's agent (Step 28, #3545). Electron's
//! `startAgentMcpLifecycle` (`agent/mcp/lifecycle.ts:20-31`) registers `buildReadTools` and
//! `buildWriteTools`; here the write tools the notes owner serves run over the owner the app's
//! own commands use, and every window hears a write's effects as it hears them from those
//! commands.

use std::sync::Arc;

use memry_desktop::agent::tools::{
    CanvasWriteApp, DesktopToolHost, FileViewer, InboxWriteEvents, NoteWriteEvents, NoteWrites,
    TaskWriteEvents,
};
use memry_desktop::canvas::service::Written;
use memry_desktop::import::task_writes::ImportWriteEvent;
use memry_desktop::journal::update::DayUpdated;
use memry_desktop::notes::service::NotesService;
use memry_desktop::services::inbox_items::{InboxItems, Wrote};
use memry_desktop::session::OpenVault;
use memry_desktop::tasks::service::TaskEvent;
use memry_desktop::vault::config::VaultConfig;
use tauri::{AppHandle, Manager, Runtime};

use crate::commands::canvas::{announce_created, live};
use crate::commands::import::announce_import_write;
use crate::commands::inbox::announce_and_sync;
use crate::commands::inbox_crud::publish;
use crate::commands::journal::{Landed, announce, told};
use crate::commands::task_writes::track_events;
use crate::commands::tasks::announce_event;
use crate::events::{NoteTagsChangedEvent, VaultConfigChangedEvent, broadcast};
use crate::shell::agent_rpc::AppRpc;
use crate::windows::MAIN_LABEL;

/// `tools` as the open vault's agent gets them: `vault_view_file` over `viewer`, the note and
/// folder writes over the app's notes owner, the editor tools over the app's windows, the task
/// and inbox writes, which every window hears as it hears the `tasks_*` and `inbox_*` commands,
/// and the canvas writes, sent to the window that has the canvas open. `shell::agent` and the
/// tests build the agent's host through here only.
pub fn with_app_tools<R: Runtime>(
    app: &AppHandle<R>,
    tools: DesktopToolHost,
    viewer: FileViewer,
) -> DesktopToolHost {
    let tools = tools
        .with_file_view(viewer)
        .with_renderer(Arc::new(AppRpc(app.clone())))
        .with_task_writes(Arc::new(Announce(app.clone())))
        .with_inbox_writes(Arc::new(Announce(app.clone())))
        .with_canvas_writes(Arc::new(Announce(app.clone())));
    with_app_writes(app, tools)
}

/// `tools` with the note and folder writes over the app's notes owner.
fn with_app_writes<R: Runtime>(app: &AppHandle<R>, tools: DesktopToolHost) -> DesktopToolHost {
    let Some(notes) = app.try_state::<Arc<NotesService>>() else {
        tracing::warn!(
            scope = "AgentRuntime",
            "no notes owner; the agent's note writes stay off"
        );
        return tools;
    };
    tools.with_note_writes(NoteWrites {
        notes: notes.inner().clone(),
        events: Arc::new(Announce(app.clone())),
    })
}

/// What the app's commands announce after the same owner calls.
struct Announce<R: Runtime>(AppHandle<R>);

impl<R: Runtime> NoteWriteEvents for Announce<R> {
    fn tags_changed(&self) {
        broadcast(&self.0, NoteTagsChangedEvent);
    }

    fn settings_changed(&self, settings: &VaultConfig) {
        broadcast(&self.0, VaultConfigChangedEvent(settings.clone()));
    }

    fn app_settings_changed(&self, group: &str, fields: Vec<String>) {
        crate::commands::settings::notify(&self.0, group, fields);
    }

    fn checklist_written(&self, event: ImportWriteEvent) {
        announce_import_write(&self.0, event);
    }

    fn day_saved(
        &self,
        open: &OpenVault,
        before: &VaultConfig,
        rewrites_file: bool,
        saved: &DayUpdated,
    ) {
        told(&self.0, open, before, rewrites_file, saved);
    }

    fn day_deleted(&self, date: &str, deleted: bool) {
        let date = date.to_owned();
        announce(
            &self.0,
            Landed::Deleted {
                date,
                success: deleted,
            },
        );
    }
}

impl<R: Runtime> TaskWriteEvents for Announce<R> {
    /// What `commands::task_writes::tracked` sends after the same service call.
    fn task_written(&self, events: &[TaskEvent]) {
        for event in events {
            announce_event(&self.0, event);
        }
        track_events(&self.0, events);
    }
}

impl<R: Runtime> InboxWriteEvents for Announce<R> {
    fn captured(&self, items: &InboxItems, id: &str) {
        announce_and_sync(&self.0, items, id);
    }

    fn wrote(&self, wrote: Wrote) {
        publish(&self.0, [wrote]);
    }
}

impl<R: Runtime> CanvasWriteApp for Announce<R> {
    fn live_window(&self, canvas_id: &str) -> Option<String> {
        live(&self.0).window_of(canvas_id)
    }

    fn main_window(&self) -> String {
        MAIN_LABEL.to_owned()
    }

    fn canvas_created(&self, written: &Written) {
        announce_created(&self.0, written);
    }
}

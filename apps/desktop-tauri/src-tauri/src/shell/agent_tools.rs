//! The note, folder and journal writes of the open vault's agent (Step 28, #3545). Electron's
//! `startAgentMcpLifecycle` (`agent/mcp/lifecycle.ts:20-31`) registers `buildReadTools` and
//! `buildWriteTools`; here the write tools the notes owner serves run over the owner the app's
//! own commands use, and every window hears a write's effects as it hears them from those
//! commands. The note exports of `vault_desktop_write` run the headless exports of
//! `commands::export` (#3551).

use std::path::PathBuf;
use std::sync::Arc;

use memry_desktop::agent::mcp::{ToolError, ToolErrorCode};
use memry_desktop::agent::tools::{
    DesktopToolHost, ExportFormat, ExportReply, FileViewer, NoteExports, NoteWriteEvents,
    NoteWrites, VAULT_CLOSED,
};
use memry_desktop::import::task_writes::ImportWriteEvent;
use memry_desktop::journal::update::DayUpdated;
use memry_desktop::notes::service::NotesService;
use memry_desktop::session::{OpenVault, Session};
use memry_desktop::vault::config::VaultConfig;
use serde_json::Value;
use tauri::{AppHandle, Manager, Runtime, Wry};

use crate::commands::export::{ExportNoteInput, export_html_to, export_pdf_to};
use crate::commands::import::announce_import_write;
use crate::commands::journal::told;
use crate::commands::tasks::request_push;
use crate::events::{NoteTagsChangedEvent, VaultConfigChangedEvent, broadcast};

/// `tools` as the open vault's agent gets them: `vault_view_file` over `viewer`, the note and
/// folder writes over the app's notes owner, and the note exports of `vault_desktop_write` over
/// the app's export, the PDF printed by `printer`. `shell::agent` and the tests build the agent's
/// host through here only.
pub fn with_app_tools<R: Runtime>(
    app: &AppHandle<R>,
    tools: DesktopToolHost,
    viewer: FileViewer,
    printer: Option<AppHandle<Wry>>,
) -> DesktopToolHost {
    let exports = Arc::new(AppExports {
        app: app.clone(),
        printer,
    });
    with_app_writes(app, tools.with_file_view(viewer).with_note_exports(exports))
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

/// The headless exports of `commands::export`, which the agent reaches after its card was
/// allowed. Without `printer` (a mock app) a PDF export is not available.
struct AppExports<R: Runtime> {
    app: AppHandle<R>,
    printer: Option<AppHandle<Wry>>,
}

impl<R: Runtime> NoteExports for AppExports<R> {
    fn export(
        &self,
        vault_id: String,
        format: ExportFormat,
        input: Value,
        target: PathBuf,
    ) -> ExportReply<'_> {
        Box::pin(async move {
            let input: ExportNoteInput = serde_json::from_value(input).map_err(|error| {
                ToolError::new(
                    ToolErrorCode::Validation,
                    format!("{error}. Nothing was run."),
                )
            })?;
            let open = self.app.state::<Session>().current();
            if open.is_none_or(|open| open.vault_id != vault_id) {
                return Err(ToolError::new(
                    ToolErrorCode::PermissionDenied,
                    VAULT_CLOSED,
                ));
            }
            let result = match format {
                ExportFormat::Html => {
                    let app = self.app.clone();
                    tauri::async_runtime::spawn_blocking(move || {
                        export_html_to(&app, input, &target)
                    })
                    .await
                    .map_err(internal)?
                }
                ExportFormat::Pdf => {
                    let Some(printer) = &self.printer else {
                        return Err(ToolError::new(
                            ToolErrorCode::Internal,
                            "notes.exportPdf is not available in this build yet.",
                        ));
                    };
                    export_pdf_to(printer, input, &target).await
                }
            };
            serde_json::to_value(result).map_err(internal)
        })
    }
}

fn internal(error: impl std::fmt::Display) -> ToolError {
    ToolError::new(ToolErrorCode::Internal, error.to_string())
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

    fn rows_landed(&self) {
        request_push(&self.0);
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
}

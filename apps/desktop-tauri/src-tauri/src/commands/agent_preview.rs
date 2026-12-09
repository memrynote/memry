//! `agent:previewDiff` (`ipc/agent-handlers.ts:263`): the preview of a card on screen, which the
//! chat's approval card, its in-page review pointer and the note or journal page's body review
//! draw.

use std::sync::Arc;

use memry_desktop::agent::mcp::ToolErrorCode;
use memry_desktop::agent::runtime::AgentService;
use memry_desktop::agent::tools::preview::{
    PreviewDiffResponse, PreviewError, is_canvas_write, is_inbox_write, is_project_write,
    is_task_write, preview_canvas_diff, preview_desktop_write, preview_diff, preview_inbox_diff,
    preview_project_diff, preview_task_diff,
};
use memry_desktop::paths::AppPaths;
use memry_desktop::seams::secure_store::DeviceIdentityStore;
use memry_desktop::session::Session;
use tauri::{AppHandle, Manager, Runtime};

use super::error::{CommandError, ErrorKind};
use super::{blocking, notes};

/// The card `tool_call_id` of `conversation_id`, previewed over the open vault. A card that
/// settled, belongs to another conversation or has no preview kind is refused with Electron's
/// message.
#[tauri::command]
#[specta::specta]
pub async fn agent_preview_diff<R: Runtime>(
    app: AppHandle<R>,
    conversation_id: String,
    tool_call_id: String,
) -> Result<PreviewDiffResponse, CommandError> {
    blocking("agent_preview_diff", move || {
        let agent = app
            .try_state::<Arc<AgentService>>()
            .and_then(|service| service.current());
        let pending = agent
            .as_ref()
            .and_then(|agent| agent.gate().pending_approval(&tool_call_id))
            .filter(|pending| pending.conversation_id == conversation_id)
            .ok_or_else(|| {
                CommandError::new(
                    ErrorKind::NotFound,
                    "agent_preview_not_pending",
                    "No pending approval found for diff preview",
                )
            })?;
        if !pending.requires_diff {
            return Err(CommandError::new(
                ErrorKind::Invalid,
                "agent_preview_unavailable",
                format!("No preview is available for {} approvals", pending.name),
            ));
        }
        let previewed = if is_task_write(&pending.name, &pending.args) {
            let tasks = super::tasks::tasks_service(&app)?;
            preview_task_diff(&tasks, &pending.name, &pending.args)
        } else if is_project_write(&pending.name) {
            let tasks = super::tasks::tasks_service(&app)?;
            let open = notes::open_vault(&app)?;
            preview_project_diff(&tasks, &open, &pending.name, &pending.args)
        } else if is_inbox_write(&pending.name) {
            let open = notes::open_vault(&app)?;
            let identity = app.state::<Arc<DeviceIdentityStore>>().inner().clone();
            preview_inbox_diff(&open, identity, &pending.name, &pending.args)
        } else if is_canvas_write(&pending.name) {
            let open = notes::open_vault(&app)?;
            let store = app.state::<Arc<DeviceIdentityStore>>().inner().clone();
            preview_canvas_diff(&open, store, &pending.name, &pending.args)
        } else if pending.name == "vault_desktop_write" {
            let open = notes::open_vault(&app)?;
            let data_dir = &app.state::<AppPaths>().data_dir;
            let session = app.state::<Session>();
            preview_desktop_write(&open, session.registry(), data_dir, &pending.args)
        } else {
            let open = notes::open_vault(&app)?;
            let service = notes::service(&app)?;
            preview_diff(&open, &service, &pending.name, &pending.args)
        };
        previewed.map_err(|error| match error {
            PreviewError::Read(error) => notes::failed(&error),
            PreviewError::NoteNotFound(_) => CommandError::new(
                ErrorKind::NotFound,
                "agent_preview_note_not_found",
                error.to_string(),
            ),
            PreviewError::Listing(refused) => CommandError::new(
                match refused.code {
                    ToolErrorCode::NotFound => ErrorKind::NotFound,
                    _ => ErrorKind::Internal,
                },
                "agent_preview_folder_unlisted",
                refused.message,
            ),
            PreviewError::TaskRead(error) => CommandError::from_core(&error),
            PreviewError::InboxRead(refused) => CommandError::new(
                ErrorKind::Internal,
                "agent_preview_inbox_unread",
                refused.message,
            ),
            PreviewError::Canvas(refused) => CommandError::new(
                match refused.code {
                    ToolErrorCode::NotFound => ErrorKind::NotFound,
                    _ => ErrorKind::Invalid,
                },
                "agent_preview_canvas_refused",
                refused.message,
            ),
            PreviewError::Refused(refused) => CommandError::new(
                ErrorKind::Invalid,
                "agent_preview_export_refused",
                refused.message,
            ),
            PreviewError::NotPorted(_) => CommandError::new(
                ErrorKind::Invalid,
                "agent_preview_not_ported",
                error.to_string(),
            ),
        })
    })
    .await
}

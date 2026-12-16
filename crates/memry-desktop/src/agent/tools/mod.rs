//! `DesktopToolHost`: the vault tools behind the agent's [`ToolRegistry`], the Rust twin of
//! Electron's `tools/read-tools.ts` and `tools/write-tools.ts` over `tools/handles-adapter.ts`
//! (Step 28, #3545). The registry has already validated the arguments and, for a write tool,
//! passed the write gate. The note write tools run only on a host given the app's notes owner
//! ([`DesktopToolHost::with_note_writes`]), the task write tools only on one given the app's
//! task events ([`DesktopToolHost::with_task_writes`]), the project and status writes only on
//! one given both, the inbox write tools only on one given the app's inbox events
//! ([`DesktopToolHost::with_inbox_writes`]), and the canvas writes only on one given the app's
//! canvas routes ([`DesktopToolHost::with_canvas_writes`]); without them they answer "not
//! available". The desktop API tools run in the turn's window over the renderer of
//! [`DesktopToolHost::with_renderer`].
//!
//! The host belongs to one vault: every call reads the session's open vault and refuses when it
//! is not the vault the agent was built for, so a tool never reads another vault's data after a
//! switch. Tools not ported yet answer `INTERNAL` with "not available in this build yet".
//!
//! [`ToolRegistry`]: crate::agent::mcp::ToolRegistry

mod desktop_api;
mod desktop_describe;
mod desktop_export;
mod desktop_readback;
mod desktop_write;
mod editor;
mod note_sync;
pub mod preview;
mod read_canvas;
mod read_help;
mod read_inbox;
mod read_journal;
mod read_note;
mod read_notes;
mod read_tasks;
mod view_file;
mod write_canvas;
mod write_inbox;
mod write_journal;
mod write_note_actions;
mod write_notes;
mod write_projects;
mod write_tasks;

use std::fmt::Display;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use async_trait::async_trait;
use memry_core::seams::secure_store::SecureStore;
use serde_json::Value;

use crate::agent::mcp::{
    CallContext, RendererRpc, ToolError, ToolErrorCode, ToolReply, VaultToolHost,
};
use crate::session::{OpenVault, Session};
use crate::sync::ops::sync_eligible;

pub use desktop_export::{
    ExportFormat, ExportReply, ExportRequest, FILE_EXPORTS, NoteExports, export_request,
    file_export, vault_roots,
};
pub use read_canvas::CANVAS_DISABLED;
pub use view_file::FileViewer;
pub use write_canvas::CanvasWriteApp;
pub use write_inbox::InboxWriteEvents;
pub use write_notes::{NoteWriteEvents, NoteWrites};
pub use write_tasks::TaskWriteEvents;

/// The refusal of a call that reaches the host after its vault closed.
pub const VAULT_CLOSED: &str = "The vault this agent was opened for is no longer open.";

pub struct DesktopToolHost {
    session: Session,
    vault_id: String,
    identity: Arc<dyn SecureStore>,
    viewer: Option<FileViewer>,
    note_writes: Option<NoteWrites>,
    /// The note exports and the app's data folder they never write into.
    exports: Option<(Arc<dyn NoteExports>, std::path::PathBuf)>,
    renderer: Option<Arc<dyn RendererRpc>>,
    task_events: Option<Arc<dyn TaskWriteEvents>>,
    inbox_events: Option<Arc<dyn InboxWriteEvents>>,
    canvas_app: Option<Arc<dyn CanvasWriteApp>>,
}

impl DesktopToolHost {
    /// The tools of the vault `vault_id`; `identity` signs the reads that open a synced store.
    pub fn new(session: Session, vault_id: String, identity: Arc<dyn SecureStore>) -> Self {
        Self {
            session,
            vault_id,
            identity,
            viewer: None,
            note_writes: None,
            exports: None,
            renderer: None,
            task_events: None,
            inbox_events: None,
            canvas_app: None,
        }
    }

    /// The tools that ask the turn's window for its open editor, over `renderer`.
    pub fn with_renderer(mut self, renderer: Arc<dyn RendererRpc>) -> Self {
        self.renderer = Some(renderer);
        self
    }

    /// The note and folder write tools, over the notes owner the app's commands use.
    pub fn with_note_writes(mut self, writes: NoteWrites) -> Self {
        self.note_writes = Some(writes);
        self
    }

    /// The task write tools, over the vault's [`crate::tasks::service::TasksService`];
    /// `events` hears what each landed write changed.
    pub fn with_task_writes(mut self, events: Arc<dyn TaskWriteEvents>) -> Self {
        self.task_events = Some(events);
        self
    }

    /// The inbox write tools, over the vault's
    /// [`crate::services::inbox_items::InboxItems`]; `events` hears what each landed write did.
    pub fn with_inbox_writes(mut self, events: Arc<dyn InboxWriteEvents>) -> Self {
        self.inbox_events = Some(events);
        self
    }

    /// The canvas writes: a create over the vault's canvases, the card and element writes over
    /// the windows of [`DesktopToolHost::with_renderer`]; `app` routes them and hears a create.
    pub fn with_canvas_writes(mut self, app: Arc<dyn CanvasWriteApp>) -> Self {
        self.canvas_app = Some(app);
        self
    }

    fn open_vault(&self) -> Result<OpenVault, ToolError> {
        self.session
            .current()
            .filter(|open| open.vault_id == self.vault_id)
            .ok_or_else(|| ToolError::new(ToolErrorCode::PermissionDenied, VAULT_CLOSED))
    }
}

#[async_trait]
impl VaultToolHost for DesktopToolHost {
    async fn call(
        &self,
        tool: &str,
        args: Value,
        ctx: &CallContext,
    ) -> Result<ToolReply, ToolError> {
        let window = ctx.window.as_deref();
        match tool {
            editor::CURRENT_NOTE => {
                let renderer = self
                    .renderer
                    .as_deref()
                    .ok_or_else(|| not_available(tool))?;
                Ok(ToolReply::new(editor::current_note(renderer, window).await))
            }
            editor::INSERT_AT_CURSOR => {
                let renderer = self
                    .renderer
                    .as_deref()
                    .ok_or_else(|| not_available(tool))?;
                let open = self.open_vault()?;
                let request =
                    tokio::task::spawn_blocking(move || editor::insert_request(&args, &open))
                        .await
                        .map_err(internal)??;
                editor::insert_at_cursor(renderer, window, request)
                    .await
                    .map(ToolReply::new)
            }
            "memry_help_search" => Ok(ToolReply::new(read_help::search(&args))),
            "memry_help_read" => read_help::read(&args).map(ToolReply::new),
            desktop_describe::TOOL => desktop_describe::call(&args).map(ToolReply::new),
            _ if read_tasks::TOOLS.contains(&tool) => {
                let open = self.open_vault()?;
                let identity = Arc::clone(&self.identity);
                let tool = tool.to_owned();
                tokio::task::spawn_blocking(move || read_tasks::call(&tool, &args, &open, identity))
                    .await
                    .map_err(internal)?
                    .map(ToolReply::new)
            }
            _ if read_canvas::TOOLS.contains(&tool) => {
                let open = self.open_vault()?;
                let identity = Arc::clone(&self.identity);
                let tool = tool.to_owned();
                tokio::task::spawn_blocking(move || {
                    read_canvas::call(&tool, &args, &open, identity)
                })
                .await
                .map_err(internal)?
                .map(ToolReply::new)
            }
            _ if read_inbox::TOOLS.contains(&tool) => {
                let open = self.open_vault()?;
                let identity = Arc::clone(&self.identity);
                let tool = tool.to_owned();
                let now = now_ms();
                tokio::task::spawn_blocking(move || {
                    read_inbox::call(&tool, &args, &open, identity, now)
                })
                .await
                .map_err(internal)?
                .map(ToolReply::new)
            }
            read_note::TOOL => {
                let open = self.open_vault()?;
                let eligible = sync_eligible(&self.session);
                tokio::task::spawn_blocking(move || {
                    let mut items = [read_note::call(&args, &open)?];
                    note_sync::with_note_sync(&open, eligible, &mut items, |_| true);
                    let [note] = items;
                    Ok(note)
                })
                .await
                .map_err(internal)?
                .map(ToolReply::new)
            }
            _ if read_notes::TOOLS.contains(&tool) || read_journal::TOOLS.contains(&tool) => {
                let open = self.open_vault()?;
                let eligible = sync_eligible(&self.session);
                let identity = Arc::clone(&self.identity);
                let tool = tool.to_owned();
                tokio::task::spawn_blocking(move || {
                    note_reads(&tool, &args, &open, identity, eligible)
                })
                .await
                .map_err(internal)?
                .map(ToolReply::new)
            }
            view_file::TOOL => self.view_file(args).await,
            desktop_api::READ => self.desktop_api(tool, args, window).await,
            desktop_export::TOOL => self.desktop_write(args, window).await,
            _ if write_notes::TOOLS.contains(&tool)
                || (write_note_actions::TOOLS.contains(&tool) && !is_task_tag(tool, &args))
                || [
                    write_journal::TOOL,
                    write_journal::CREATE,
                    write_journal::DELETE,
                ]
                .contains(&tool) =>
            {
                let Some(writes) = self.note_writes.clone() else {
                    return Err(not_available(tool));
                };
                let open = self.open_vault()?;
                let identity = Arc::clone(&self.identity);
                let tool = tool.to_owned();
                tokio::task::spawn_blocking(move || match tool.as_str() {
                    write_journal::TOOL => write_journal::call(&args, &open, &writes, identity),
                    write_journal::CREATE => write_journal::create(&args, &open, &writes, identity),
                    write_journal::DELETE => write_journal::delete(&args, &open, &writes),
                    tool if write_note_actions::TOOLS.contains(&tool) => {
                        write_note_actions::call(tool, &args, &open, &writes)
                    }
                    _ => write_notes::call(&tool, &args, &open, &writes, identity),
                })
                .await
                .map_err(internal)?
                .map(ToolReply::new)
            }
            _ if write_tasks::TOOLS.contains(&tool) || is_task_tag(tool, &args) => {
                let Some(events) = self.task_events.clone() else {
                    return Err(not_available(tool));
                };
                let open = self.open_vault()?;
                let identity = Arc::clone(&self.identity);
                let tool = tool.to_owned();
                tokio::task::spawn_blocking(move || {
                    write_tasks::call(&tool, &args, &open, identity, &*events)
                })
                .await
                .map_err(internal)?
                .map(ToolReply::new)
            }
            _ if write_projects::TOOLS.contains(&tool) => {
                let (Some(writes), Some(events)) =
                    (self.note_writes.clone(), self.task_events.clone())
                else {
                    return Err(not_available(tool));
                };
                let open = self.open_vault()?;
                let identity = Arc::clone(&self.identity);
                let tool = tool.to_owned();
                let session = self.session.clone();
                tokio::task::spawn_blocking(move || {
                    session
                        .with_open(&open, || {
                            let writes = write_projects::ProjectWrites {
                                open: &open,
                                notes: &writes.notes,
                                events: &*events,
                            };
                            write_projects::call(&tool, &args, identity, &writes)
                        })
                        .ok_or_else(|| {
                            ToolError::new(ToolErrorCode::PermissionDenied, VAULT_CLOSED)
                        })?
                })
                .await
                .map_err(internal)?
                .map(ToolReply::new)
            }
            _ if write_inbox::TOOLS.contains(&tool) => {
                let Some(events) = self.inbox_events.clone() else {
                    return Err(not_available(tool));
                };
                let open = self.open_vault()?;
                let identity = Arc::clone(&self.identity);
                let tool = tool.to_owned();
                let now = now_ms();
                tokio::task::spawn_blocking(move || {
                    write_inbox::call(&tool, &args, &open, identity, &*events, now)
                })
                .await
                .map_err(internal)?
                .map(ToolReply::new)
            }
            _ if write_canvas::TOOLS.contains(&tool) => self.write_canvas(tool, args, window).await,
            _ => Err(not_available(tool)),
        }
    }
}

impl DesktopToolHost {
    async fn write_canvas(
        &self,
        tool: &str,
        args: Value,
        window: Option<&str>,
    ) -> Result<ToolReply, ToolError> {
        let Some(app) = self.canvas_app.clone() else {
            return Err(not_available(tool));
        };
        let open = self.open_vault()?;
        let identity = Arc::clone(&self.identity);
        let (name, routes) = (tool.to_owned(), Arc::clone(&app));
        let prepared = tokio::task::spawn_blocking(move || {
            write_canvas::prepare(&name, &args, &open, identity, &*routes)
        })
        .await
        .map_err(internal)??;
        let answer = match prepared {
            write_canvas::Prepared::Done(answer) => answer,
            write_canvas::Prepared::Send(request) => {
                let renderer = self
                    .renderer
                    .as_deref()
                    .ok_or_else(|| not_available(tool))?;
                write_canvas::send(renderer, &*app, tool, window, request).await?
            }
        };
        Ok(ToolReply::new(answer))
    }
}

/// The note and journal reads, each note item with its sync state (`withNoteSync`). A day's
/// entry answers itself, or `null` when the day has no file; the lists answer arrays.
fn note_reads(
    tool: &str,
    args: &Value,
    open: &OpenVault,
    identity: Arc<dyn SecureStore>,
    eligible: bool,
) -> Result<Value, ToolError> {
    let mut items = if read_journal::TOOLS.contains(&tool) {
        read_journal::call(tool, args, open, identity)?
    } else {
        read_notes::call(tool, args, open)?
    };
    note_sync::with_note_sync(open, eligible, &mut items, |item| {
        read_notes::is_note(tool, item)
    });
    if tool == "vault_get_journal_entry" {
        return Ok(items.pop().unwrap_or(Value::Null));
    }
    Ok(Value::Array(items))
}

/// `vault_add_tag` or `vault_remove_tag` on a task (`kind: "task"`): a task write, over the
/// task owner; on a note it is a note write.
fn is_task_tag(tool: &str, args: &Value) -> bool {
    matches!(tool, "vault_add_tag" | "vault_remove_tag") && arg(args, "kind") == Some("task")
}

fn arg<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key).and_then(Value::as_str)
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| {
            i64::try_from(elapsed.as_millis()).unwrap_or(i64::MAX)
        })
}

fn not_available(tool: &str) -> ToolError {
    ToolError::new(
        ToolErrorCode::Internal,
        format!("{tool} is not available in this build yet."),
    )
}

fn internal(error: impl Display) -> ToolError {
    ToolError::new(ToolErrorCode::Internal, error.to_string())
}

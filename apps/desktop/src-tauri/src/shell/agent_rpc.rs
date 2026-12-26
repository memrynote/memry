//! The main to renderer request channel of the Agent MCP tools (Step 28, #3545), Electron's
//! `mainToRendererInvoke` (`electron-final:src/main/lib/window-rpc.ts:21-78`) over Tauri: a tool
//! asks a window by its label, the window hears `AgentMcpRequestedEvent { requestId, channel }`,
//! fetches the payload with `agent_mcp_get_request` and answers with `agent_mcp_respond`. The
//! pending table and its rules (only the asked window reads and answers, a dropped wait forgets its
//! request) are `memry_desktop::agent::mcp::rpc`.

use std::sync::Arc;
use std::time::Duration;

use memry_desktop::agent::mcp::{AskFuture, RendererRpc, RpcTable, WindowReply};
use serde_json::Value;
use tauri::{AppHandle, Manager, Runtime};

use crate::events::{AgentMcpRequestedEvent, send_to};

/// The app's pending table, managed on first use.
pub fn table<R: Runtime>(app: &AppHandle<R>) -> Arc<RpcTable> {
    if let Some(table) = app.try_state::<Arc<RpcTable>>() {
        return table.inner().clone();
    }
    app.manage(Arc::new(RpcTable::default()));
    app.state::<Arc<RpcTable>>().inner().clone()
}

/// The page of window `label` went away (closed, reloaded, lost its process): its requests
/// settle unanswered now instead of at their deadline (`window-rpc.ts:62-65`).
pub fn release_page<R: Runtime>(app: &AppHandle<R>, label: &str) {
    if let Some(table) = app.try_state::<Arc<RpcTable>>() {
        let settled = table.page_gone(label);
        if settled > 0 {
            tracing::info!(
                scope = "AgentMcp",
                "the page of window {label} went away; {settled} agent request(s) to it end unanswered"
            );
        }
    }
}

/// Asks this app's windows.
pub struct AppRpc<R: Runtime>(pub AppHandle<R>);

impl<R: Runtime> RendererRpc for AppRpc<R> {
    fn ask<'a>(
        &'a self,
        window: &'a str,
        channel: &'a str,
        payload: Value,
        timeout: Duration,
    ) -> AskFuture<'a> {
        Box::pin(async move {
            let table = table(&self.0);
            // Registered before the window is looked up, so a close in between settles it.
            let ticket = table.begin(window, payload);
            if self.0.get_webview_window(window).is_none() {
                table.cancel(&ticket.id);
                return WindowReply::NoWindow;
            }
            send_to(
                &self.0,
                window,
                AgentMcpRequestedEvent {
                    request_id: ticket.id.clone(),
                    channel: channel.to_owned(),
                },
            );
            match table.wait(ticket, timeout).await {
                Some(answer) => WindowReply::Answered(answer),
                None => {
                    tracing::warn!(
                        scope = "AgentMcp",
                        "window {window} did not answer the agent request on {channel}"
                    );
                    WindowReply::NoAnswer
                }
            }
        })
    }
}

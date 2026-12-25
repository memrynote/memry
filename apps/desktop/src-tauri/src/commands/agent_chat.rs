//! Agent Chat (Step 28, #3545): the conversation, turn and stream channels of Electron's
//! `ipc/agent-handlers.ts`. Every command answers for the open vault's agent only, so a
//! conversation of another vault is not found here after a switch. Without an open vault the
//! commands answer as Electron's `registerUnavailableAgentHandlers`. No command logs a message,
//! a tool argument or a tool result.

use std::sync::Arc;

use memry_desktop::agent::chat::{
    AgentBackendId, AgentBackendOptions, AgentTurnPermissions, AttachmentInput, ChatBackends,
    ChatNotice, ChatSink, ConversationView, DEFAULT_CONVERSATION_TITLE, MessageView, StreamEvent,
    StreamTargets, TurnInput, run_turn, snapshot_attachments,
};
use memry_desktop::agent::runtime::{AgentService, ApproveToolDecision, TurnError, VaultAgent};
use memry_desktop::agent::store::{
    AgentError, AgentStore, ConversationPatch, NewConversation, NewMessage,
};
use memry_desktop::ai::local_provider::LocalProviderStore;
use memry_desktop::session::Session;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, Runtime, Window};

use super::blocking;
use super::error::{CommandError, ErrorKind};
use crate::events::{
    AgentConversationUpdatedEvent, AgentConversationsChangedEvent, AgentMessageUpsertedEvent,
    AgentTurnEndedEvent, broadcast,
};

pub(super) const UNAVAILABLE: &str = "Agent runtime unavailable: no vault is open.";

/// `SendTurnRequestSchema`.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SendTurnRequest {
    pub conversation_id: String,
    pub source_window_id: String,
    pub text: String,
    pub attachments: Vec<AttachmentInput>,
    #[serde(default)]
    #[specta(optional)]
    pub backend_options: Option<AgentBackendOptions>,
    #[serde(default)]
    #[specta(optional)]
    pub permissions: Option<AgentTurnPermissions>,
}

/// `SendTurnResponseSchema`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SendTurnResponse {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub turn_id: Option<String>,
    /// `turn_in_flight` when another turn holds the conversation, `conversation_missing` when it
    /// is not live in the open vault.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub reason: Option<String>,
}

impl SendTurnResponse {
    fn refused(error: impl Into<String>, reason: Option<&str>) -> Self {
        Self {
            ok: false,
            error: Some(error.into()),
            turn_id: None,
            reason: reason.map(str::to_owned),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct AgentOk {
    pub ok: bool,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct LoadedConversation {
    pub conversation: Option<ConversationView>,
    pub messages: Vec<MessageView>,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AgentWindowId {
    pub window_id: Option<String>,
}

pub(super) fn store_error(error: AgentError) -> CommandError {
    CommandError::new(ErrorKind::Storage, "agent_store", error.to_string())
}

pub(super) fn unavailable() -> CommandError {
    CommandError::new(ErrorKind::Invalid, "agent_unavailable", UNAVAILABLE)
}

/// The open vault's agent and its records, started on the first use; `None` without a vault.
async fn open_agent<R: Runtime>(
    app: &AppHandle<R>,
    command: &'static str,
) -> Result<Option<(Arc<VaultAgent>, Arc<AgentStore>)>, CommandError> {
    let app = app.clone();
    blocking(command, move || {
        let Some(service) = app.try_state::<Arc<AgentService>>() else {
            return Ok(None);
        };
        Ok(service
            .ensure_started(&app.state::<Session>())
            .and_then(|agent| {
                let store = Arc::clone(agent.store()?);
                Some((agent, store))
            }))
    })
    .await
}

pub(super) async fn required<R: Runtime>(
    app: &AppHandle<R>,
    command: &'static str,
) -> Result<(Arc<VaultAgent>, Arc<AgentStore>), CommandError> {
    open_agent(app, command).await?.ok_or_else(unavailable)
}

/// Delivers a turn's notices to every window and its stream to the windows that show it.
struct AppSink<R: Runtime> {
    app: AppHandle<R>,
    targets: Option<Arc<StreamTargets>>,
}

impl<R: Runtime> ChatSink for AppSink<R> {
    fn notice(&self, notice: ChatNotice) {
        notify(&self.app, notice);
    }

    fn stream(&self, event: StreamEvent) {
        if let Some(targets) = &self.targets {
            targets.send(&event);
        }
    }
}

pub(super) fn notify<R: Runtime>(app: &AppHandle<R>, notice: ChatNotice) {
    match notice {
        ChatNotice::MessageUpserted {
            conversation_id,
            message_id,
        } => broadcast(
            app,
            AgentMessageUpsertedEvent {
                conversation_id,
                message_id,
            },
        ),
        ChatNotice::ConversationUpdated { conversation_id } => {
            broadcast(app, AgentConversationUpdatedEvent { conversation_id });
        }
        ChatNotice::ConversationsChanged { conversation_id } => {
            broadcast(app, AgentConversationsChangedEvent { conversation_id });
        }
        ChatNotice::TurnEnded {
            conversation_id,
            turn_id,
            outcome,
            message,
        } => broadcast(
            app,
            AgentTurnEndedEvent {
                conversation_id,
                turn_id,
                outcome,
                message,
            },
        ),
    }
}

/// `agent:listConversations`. Without an open vault: an empty list.
#[tauri::command]
#[specta::specta]
pub async fn agent_list_conversations<R: Runtime>(
    app: AppHandle<R>,
    vault_id: Option<String>,
) -> Result<Vec<ConversationView>, CommandError> {
    let Some((agent, store)) = open_agent(&app, "agent_list_conversations").await? else {
        return Ok(Vec::new());
    };
    let vault_id = vault_id.unwrap_or_else(|| agent.vault_id().to_owned());
    blocking("agent_list_conversations", move || {
        let conversations = store.records().conversations(&vault_id);
        conversations
            .map(|rows| rows.into_iter().map(ConversationView::from).collect())
            .map_err(store_error)
    })
    .await
}

/// `agent:createConversation`. Every window hears `AgentConversationsChangedEvent`.
#[tauri::command]
#[specta::specta]
pub async fn agent_create_conversation<R: Runtime>(
    app: AppHandle<R>,
    vault_id: Option<String>,
    backend: Option<AgentBackendId>,
    backend_model: Option<String>,
) -> Result<ConversationView, CommandError> {
    let (agent, store) = required(&app, "agent_create_conversation").await?;
    let vault_id = vault_id.unwrap_or_else(|| agent.vault_id().to_owned());
    let backend = backend.unwrap_or(AgentBackendId::ClaudeCli);
    let conversation = blocking("agent_create_conversation", move || {
        let created = store.records().create_conversation(&NewConversation {
            vault_id: &vault_id,
            title: DEFAULT_CONVERSATION_TITLE,
            backend: backend.as_str(),
            backend_model: backend_model.as_deref(),
        });
        created.map_err(store_error)
    })
    .await?;
    notify(
        &app,
        ChatNotice::ConversationsChanged {
            conversation_id: conversation.id.clone(),
        },
    );
    crate::shell::telemetry_hooks::track_agent_chat(
        &app,
        "agent_chat_started",
        "started",
        backend.as_str(),
    );
    Ok(conversation.into())
}

/// `agent:loadConversation`: the conversation (`null` when it is not this vault's) and its
/// messages, oldest first.
#[tauri::command]
#[specta::specta]
pub async fn agent_load_conversation<R: Runtime>(
    app: AppHandle<R>,
    id: String,
) -> Result<LoadedConversation, CommandError> {
    let (_, store) = required(&app, "agent_load_conversation").await?;
    blocking("agent_load_conversation", move || {
        let records = store.records();
        let conversation = records.conversation(&id).map_err(store_error)?;
        let messages = match &conversation {
            Some(_) => records.messages(&id).map_err(store_error)?,
            None => Vec::new(),
        };
        Ok(LoadedConversation {
            conversation: conversation.map(ConversationView::from),
            messages: messages.into_iter().map(MessageView::from).collect(),
        })
    })
    .await
}

pub(super) fn not_found(what: &str) -> CommandError {
    CommandError::new(
        ErrorKind::NotFound,
        "agent_not_found",
        format!("No such {what} in the open vault."),
    )
}

/// The conversation an `AgentConversationUpdatedEvent` names.
#[tauri::command]
#[specta::specta]
pub async fn agent_get_conversation<R: Runtime>(
    app: AppHandle<R>,
    conversation_id: String,
) -> Result<ConversationView, CommandError> {
    let (_, store) = required(&app, "agent_get_conversation").await?;
    blocking("agent_get_conversation", move || {
        let conversation = store.records().conversation(&conversation_id);
        conversation
            .map_err(store_error)?
            .map(ConversationView::from)
            .ok_or_else(|| not_found("conversation"))
    })
    .await
}

/// The message an `AgentMessageUpsertedEvent` names.
#[tauri::command]
#[specta::specta]
pub async fn agent_get_message<R: Runtime>(
    app: AppHandle<R>,
    conversation_id: String,
    message_id: String,
) -> Result<MessageView, CommandError> {
    let (_, store) = required(&app, "agent_get_message").await?;
    blocking("agent_get_message", move || {
        let messages = store.records().messages(&conversation_id);
        messages
            .map_err(store_error)?
            .into_iter()
            .find(|message| message.id == message_id)
            .map(MessageView::from)
            .ok_or_else(|| not_found("message"))
    })
    .await
}

/// `backendModelFromOptions`: a CLI runs the model it names; the local engine falls back to the
/// configured one.
fn backend_model<R: Runtime>(app: &AppHandle<R>, options: &AgentBackendOptions) -> Option<String> {
    if options.model.is_some() || options.backend != AgentBackendId::LocalOpenaiCompatible {
        return options.model.clone();
    }
    let configured = app.try_state::<Arc<LocalProviderStore>>()?.settings().model;
    (!configured.is_empty()).then_some(configured)
}

/// The conversation moves to the turn's backend; a conversation with history records the switch
/// as a `backend_changed` system message. A conversation that is not live is not found.
fn switch_backend<R: Runtime>(
    app: &AppHandle<R>,
    store: &AgentStore,
    conversation_id: &str,
    options: &AgentBackendOptions,
) -> Result<(), CommandError> {
    let records = store.records();
    let conversation = records.conversation(conversation_id).map_err(store_error)?;
    let Some(conversation) = conversation else {
        return Err(not_found("conversation"));
    };
    let model = backend_model(app, options);
    let backend = options.backend.as_str();
    if conversation.backend == backend && conversation.backend_model == model {
        return Ok(());
    }
    let had_messages = !records
        .messages(conversation_id)
        .map_err(store_error)?
        .is_empty();
    let patch = ConversationPatch {
        backend: Some(backend),
        backend_model: Some(model.as_deref()),
        ..ConversationPatch::default()
    };
    records
        .update_conversation(conversation_id, &patch)
        .map_err(store_error)?;
    if had_messages {
        let payload = json!({ "from": conversation.backend, "to": backend, "model": model });
        let content = json!({
            "role": "system",
            "data": { "kind": "backend_changed", "payload": payload },
        });
        let system = records.append_message(&NewMessage {
            id: None,
            conversation_id,
            role: "system",
            content: &content,
            attachments: &json!([]),
            tool_call_id: None,
            status: "completed",
        });
        let system = system.map_err(store_error)?;
        notify(
            app,
            ChatNotice::MessageUpserted {
                conversation_id: conversation_id.to_owned(),
                message_id: system.id,
            },
        );
    }
    notify(
        app,
        ChatNotice::ConversationUpdated {
            conversation_id: conversation_id.to_owned(),
        },
    );
    Ok(())
}

/// `agent:sendTurn`: takes the conversation's turn lock and starts the turn; its progress
/// arrives as events. A refusal is the response envelope the composer renders.
#[tauri::command]
#[specta::specta]
pub async fn agent_send_turn<R: Runtime>(
    app: AppHandle<R>,
    request: SendTurnRequest,
) -> Result<SendTurnResponse, CommandError> {
    let Some((agent, store)) = open_agent(&app, "agent_send_turn").await? else {
        return Ok(SendTurnResponse::refused(UNAVAILABLE, None));
    };
    let Some(backends) = app.try_state::<Arc<dyn ChatBackends>>() else {
        return Ok(SendTurnResponse::refused(UNAVAILABLE, None));
    };
    let backends = Arc::clone(&backends);
    let attachments = match snapshot_attachments(&request.attachments) {
        Ok(attachments) => attachments,
        Err(refusal) => {
            tracing::warn!(
                conversation_id = %request.conversation_id,
                %refusal,
                "agent turn refused: an attachment kind Agent Chat does not take"
            );
            return Ok(SendTurnResponse::refused(refusal, None));
        }
    };
    let turn = match agent.begin_turn(&request.conversation_id) {
        Ok(turn) => turn,
        Err(error @ TurnError::Busy(_)) => {
            return Ok(SendTurnResponse::refused(
                error.to_string(),
                Some("turn_in_flight"),
            ));
        }
        Err(error @ TurnError::Missing(_)) => {
            return Ok(SendTurnResponse::refused(
                error.to_string(),
                Some("conversation_missing"),
            ));
        }
        Err(error @ (TurnError::Closed | TurnError::Unreadable)) => {
            return Ok(SendTurnResponse::refused(error.to_string(), None));
        }
    };
    let options = request
        .backend_options
        .unwrap_or_else(AgentBackendOptions::default_backend);
    let switched = {
        let (app, store, options) = (app.clone(), Arc::clone(&store), options.clone());
        let id = request.conversation_id.clone();
        blocking("agent_send_turn", move || {
            switch_backend(&app, &store, &id, &options)
        })
        .await
    };
    if let Err(error) = switched {
        return Ok(SendTurnResponse::refused(error.message, None));
    }

    let turn_id = uuid::Uuid::new_v4().to_string();
    let input = TurnInput {
        conversation_id: request.conversation_id,
        window_id: request.source_window_id,
        text: request.text,
        attachments,
        options,
        permissions: request.permissions.unwrap_or_default(),
        turn_id: turn_id.clone(),
    };
    let backend_name = input.options.backend.as_str();
    crate::shell::telemetry_hooks::track_agent_chat(
        &app,
        "agent_chat_message_sent",
        "message_sent",
        backend_name,
    );
    let sink = Arc::new(AppSink {
        targets: app
            .try_state::<Arc<StreamTargets>>()
            .map(|t| Arc::clone(&t)),
        app,
    });
    tauri::async_runtime::spawn(run_turn(agent, store, turn, backends, sink, input));
    Ok(SendTurnResponse {
        ok: true,
        error: None,
        turn_id: Some(turn_id),
        reason: None,
    })
}

/// `agent:cancelTurn`: stops the backend, revokes the turn's write grant and denies its open
/// cards. The turn then ends as `cancelled`.
#[tauri::command]
#[specta::specta]
pub async fn agent_cancel_turn<R: Runtime>(
    app: AppHandle<R>,
    conversation_id: String,
) -> Result<AgentOk, CommandError> {
    let (agent, _) = required(&app, "agent_cancel_turn").await?;
    agent.cancel_turn(&conversation_id);
    Ok(AgentOk { ok: true })
}

/// `agent:approveTool`: the answer to an approval card. A card that already settled, or that
/// belongs to another conversation, is left alone.
#[tauri::command]
#[specta::specta]
pub async fn agent_approve_tool<R: Runtime>(
    app: AppHandle<R>,
    conversation_id: String,
    tool_call_id: String,
    decision: ApproveToolDecision,
) -> Result<AgentOk, CommandError> {
    let (agent, _) = required(&app, "agent_approve_tool").await?;
    let gate = agent.gate();
    let owned = gate
        .pending_approval(&tool_call_id)
        .is_some_and(|pending| pending.conversation_id == conversation_id);
    if owned {
        gate.resolve_approval(&tool_call_id, decision);
    }
    Ok(AgentOk { ok: true })
}

/// `agent:getWindowId`: the label of the calling window.
#[tauri::command]
#[specta::specta]
pub async fn agent_get_window_id<R: Runtime>(window: Window<R>) -> AgentWindowId {
    AgentWindowId {
        window_id: Some(window.label().to_owned()),
    }
}

/// `agent:setStreamTarget`: the calling window shows `conversation_id` (`null`: Agent Chat with
/// none selected) and takes that conversation's deltas and tool calls over `channel`.
#[tauri::command]
#[specta::specta]
pub async fn agent_set_stream_target<R: Runtime>(
    app: AppHandle<R>,
    window: Window<R>,
    conversation_id: Option<String>,
    channel: Channel<StreamEvent>,
) -> Result<AgentOk, CommandError> {
    let targets = app
        .try_state::<Arc<StreamTargets>>()
        .ok_or_else(unavailable)?;
    targets.set(
        window.label(),
        conversation_id,
        Arc::new(move |event| channel.send(event.clone()).is_ok()),
    );
    Ok(AgentOk { ok: true })
}

/// The page of window `label` started a new document or its window closed: its stream channel
/// is dead, and a new page reports its own (Electron prunes dead windows, `event-bus.ts:79`).
pub fn release_page<R: Runtime>(app: &AppHandle<R>, label: &str) {
    if let Some(targets) = app.try_state::<Arc<StreamTargets>>() {
        targets.remove(label);
    }
}

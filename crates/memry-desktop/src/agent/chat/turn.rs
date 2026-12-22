//! One chat turn (`runTurn`, `runtime/turn.ts`). Order on every path: the user message, the
//! streaming assistant message, the deltas and tool calls, the final assistant message, then the
//! end of the turn. The turn lock and its write grant go before the end is announced, so a
//! window that answers the end with the next turn finds the conversation free.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Instant;

use futures_util::StreamExt as _;
use serde_json::{Map, Value, json};
use tokio_util::sync::CancellationToken;

use super::coalesce::{Coalescer, json_char_len};
use super::compaction::{COMPACTION_THRESHOLD, Compaction, compact, estimate_tokens};
use super::prompt::{AssembleInput, PromptContext, assemble};
use super::sources::{SourceRef, extract_source_refs};
use super::title::{TitleRun, should_title};
use super::{
    AgentBackendOptions, AgentTurnPermissions, BackendEvent, BackendRun, ChatBackends, ChatNotice,
    ChatSink, MessageAttachment, OneShotRun, StreamEvent, TurnOutcome,
};
use crate::agent::backends::is_model_rejected_error;
use crate::agent::runtime::{AgentEventError, Turn, TurnError, VaultAgent};
use crate::agent::store::{AgentError, AgentStore, MessageEdit, NewMessage};
use crate::ai::local_agent::ToolError;

const SCOPE: &str = "AgentRuntime:Turn";
// `tool-activity.ts`: a tool row names what was touched, never what was moved.
const MAX_ARG_KEYS: usize = 12;
const MAX_ARG_CHARS: usize = 200;
const MAX_ERROR_CHARS: usize = 500;
/// The JSON size of the error a turn's end carries. Every window hears the end, and the
/// all-window events stay under 1 KiB (#3545 Events); the stored reply keeps the whole error.
const MAX_END_MESSAGE_BYTES: usize = 768;

pub struct TurnInput {
    pub conversation_id: String,
    pub window_id: String,
    pub text: String,
    /// The references the turn attaches, kept on its user message (`snapshot_attachments`).
    pub attachments: Vec<MessageAttachment>,
    pub options: AgentBackendOptions,
    pub permissions: AgentTurnPermissions,
    pub turn_id: String,
}

/// Runs the turn `turn` holds to its end, then releases it and announces the end, then waits for
/// the title run a first turn starts. Electron waits for it before it releases the turn
/// (`turn.ts:421`, `runtime.ts:300`), so a send right after `turn_completed` can be refused.
pub async fn run_turn(
    agent: Arc<VaultAgent>,
    store: Arc<AgentStore>,
    turn: Turn,
    backends: Arc<dyn ChatBackends>,
    sink: Arc<dyn ChatSink>,
    input: TurnInput,
) {
    let conversation_id = input.conversation_id.clone();
    let turn_id = input.turn_id.clone();
    let mut title = None;
    let driven = drive(&agent, &store, &turn, &*backends, &sink, input, &mut title).await;
    let (outcome, message) = match driven {
        Ok(end) => end,
        // The store logged the refusal; the pane gets the same sentence a refused send gets.
        Err(AgentError::ConversationGone(id)) => {
            (TurnOutcome::Error, Some(TurnError::Missing(id).to_string()))
        }
        Err(error) => {
            tracing::error!(scope = SCOPE, %error, "the agent turn failed");
            (TurnOutcome::Error, Some(error.to_string()))
        }
    };
    drop(turn);
    sink.notice(ChatNotice::TurnEnded {
        conversation_id,
        turn_id,
        outcome,
        message: message.map(end_message),
    });
    if let Some(title) = title
        && let Err(error) = title.await
    {
        tracing::error!(scope = SCOPE, %error, "the conversation title run failed");
    }
}

/// `message` cut to [`MAX_END_MESSAGE_BYTES`] of JSON, with an ellipsis when cut.
fn end_message(message: String) -> String {
    if message.chars().map(json_char_len).sum::<usize>() <= MAX_END_MESSAGE_BYTES {
        return message;
    }
    let mut used = '…'.len_utf8();
    let end = message
        .char_indices()
        .find(|&(_, ch)| {
            used += json_char_len(ch);
            used > MAX_END_MESSAGE_BYTES
        })
        .map_or(message.len(), |(at, _)| at);
    format!("{}…", &message[..end])
}

async fn drive(
    agent: &Arc<VaultAgent>,
    store: &Arc<AgentStore>,
    turn: &Turn,
    backends: &dyn ChatBackends,
    sink: &Arc<dyn ChatSink>,
    input: TurnInput,
    title: &mut Option<tokio::task::JoinHandle<()>>,
) -> Result<(TurnOutcome, Option<String>), AgentError> {
    let conversation_id = input.conversation_id.as_str();
    let backend_id = input.options.backend;
    let Some(backend) = backends.get(backend_id) else {
        let message = format!("Unknown agent backend: {}", backend_id.as_str());
        return Ok((TurnOutcome::Error, Some(message)));
    };
    // Listed before this turn's own message. Tool rows are for the transcript only: a backend
    // carries its own tool context inside a turn, so replaying them would feed them twice.
    let mut history = store.records().messages(conversation_id)?;
    history.retain(|message| message.role != "tool_call");
    let titled = should_title(
        store.records().conversation(conversation_id)?.as_ref(),
        &history,
    );
    let user = store.records().append_message(&NewMessage {
        id: None,
        conversation_id,
        role: "user",
        content: &json!({ "role": "user", "data": { "text": input.text } }),
        attachments: &json!(input.attachments),
        tool_call_id: None,
        status: "completed",
    })?;
    sink.notice(upserted(conversation_id, &user.id));
    if titled {
        *title = Some(tokio::spawn(super::title::generate(TitleRun {
            agent: Arc::clone(agent),
            store: Arc::clone(store),
            backend: Arc::clone(&backend),
            sink: Arc::clone(sink),
            conversation_id: input.conversation_id.clone(),
            text: input.text.clone(),
            attachments: input.attachments.clone(),
            options: input.options.clone(),
        })));
    }

    let cancel = CancellationToken::new();
    let kill = cancel.clone();
    // Tracked before the run starts: a stop pressed while it starts cancels it at once.
    let _tracked = agent.track_backend(conversation_id, Arc::new(move || kill.cancel()));
    // A backend's tool probe that hangs still yields to stop, close and quit.
    let tools_available = tokio::select! {
        biased;
        () = cancel.cancelled() => return Ok((TurnOutcome::Cancelled, None)),
        has = backend.turn_has_tools(&input.options) => has,
    };
    let permissions = input.permissions.effective(input.options.backend);
    let context = PromptContext::now();
    let prompt_of = |history: &[_]| {
        assemble(&AssembleInput {
            history,
            user_message: &input.text,
            attachments: &input.attachments,
            permissions,
            backend: input.options.backend,
            context: &context,
            tools_available,
        })
    };
    let mut prompt = prompt_of(&history);
    // `turn.ts:141-181`: the summary weighs the whole transcript, this turn's message included;
    // the prompt shows that message on its own, so only the marker joins `history`.
    if estimate_tokens(&prompt) >= COMPACTION_THRESHOLD {
        let mut weighed = history.clone();
        weighed.push(user);
        let compaction = Compaction {
            store,
            backend: &*backend,
            conversation_id,
            run: OneShotRun {
                prompt: String::new(),
                vault_id: agent.vault_id().to_owned(),
                options: input.options.clone(),
                cancel: cancel.clone(),
            },
        };
        if let Some(marker) = compact(compaction, &weighed).await {
            history.push(marker);
            prompt = prompt_of(&history);
        }
    }
    drop(history);
    let run = BackendRun {
        prompt,
        vault_id: agent.vault_id().to_owned(),
        conversation_id: input.conversation_id.clone(),
        window_id: input.window_id.clone(),
        write_grant: turn.grant().to_owned(),
        permissions,
        options: input.options,
        cancel: cancel.clone(),
    };
    // A backend that hangs while it starts still yields to stop, close and quit.
    let started = tokio::select! {
        biased;
        () = cancel.cancelled() => return Ok((TurnOutcome::Cancelled, None)),
        started = backend.run_turn(run) => started,
    };
    let mut events = match started {
        Ok(events) => events,
        Err(message) => return Ok((TurnOutcome::Error, Some(message))),
    };

    let assistant = store.records().append_message(&NewMessage {
        id: None,
        conversation_id,
        role: "assistant",
        content: &assistant_content("", Map::new()),
        attachments: &json!([]),
        tool_call_id: None,
        status: "streaming",
    })?;
    sink.notice(upserted(conversation_id, &assistant.id));

    let mut reply = Reply::new(conversation_id, &assistant.id);
    let mut coalescer = Coalescer::default();
    loop {
        let due = coalescer.due();
        let event = tokio::select! {
            biased;
            () = cancel.cancelled() => break,
            () = async {
                match due {
                    Some(at) => tokio::time::sleep_until(at).await,
                    None => std::future::pending().await,
                }
            } => {
                coalescer.flush(&**sink);
                continue;
            }
            next = events.next() => match next {
                Some(event) => event,
                None => break,
            },
        };
        let boundary = matches!(
            event,
            BackendEvent::MessageStop | BackendEvent::Error { .. }
        );
        if let Some(event) = reply.apply(event, store) {
            coalescer.offer(event, &**sink);
        }
        if boundary {
            coalescer.flush(&**sink);
        }
        if reply.display_changed {
            coalescer.flush(&**sink);
            reply.display_changed = false;
            let content = assistant_content(&reply.text, reply.display());
            let edit = MessageEdit {
                content: Some(&content),
                ..MessageEdit::default()
            };
            store.records().update_streaming(&assistant.id, &edit)?;
            sink.notice(upserted(conversation_id, &assistant.id));
        }
    }
    drop(events);
    coalescer.flush(&**sink);

    let (status, outcome, text, message) = if cancel.is_cancelled() {
        (
            "cancelled",
            TurnOutcome::Cancelled,
            reply.text.clone(),
            None,
        )
    } else if let Some(error) = reply.backend_error.clone() {
        if is_model_rejected_error(&error) {
            backends.on_model_rejected(backend_id);
        }
        ("error", TurnOutcome::Error, error.clone(), Some(error))
    } else {
        (
            "completed",
            TurnOutcome::Completed,
            reply.text.clone(),
            None,
        )
    };
    // `turn.ts:383-389`: only a completed reply keeps its sources, before the display fields.
    let mut kept = Map::new();
    if outcome == TurnOutcome::Completed && !reply.sources.is_empty() {
        let sources = serde_json::to_value(&reply.sources).unwrap_or_default();
        kept.insert("sources".into(), sources);
    }
    kept.extend(reply.display());
    let content = assistant_content(&text, kept);
    let edit = MessageEdit {
        content: Some(&content),
        ..MessageEdit::default()
    };
    store
        .records()
        .finalize_message(&assistant.id, status, &edit)?;
    sink.notice(upserted(conversation_id, &assistant.id));
    Ok((outcome, message))
}

fn upserted(conversation_id: &str, message_id: &str) -> ChatNotice {
    ChatNotice::MessageUpserted {
        conversation_id: conversation_id.to_owned(),
        message_id: message_id.to_owned(),
    }
}

fn assistant_content(text: &str, display: Map<String, Value>) -> Value {
    let mut data = Map::from_iter([("text".to_owned(), Value::from(text))]);
    data.extend(display);
    json!({ "role": "assistant", "data": data })
}

/// What the assistant message holds so far.
struct Reply {
    conversation_id: String,
    message_id: String,
    text: String,
    /// Display only: kept beside the answer, never prompted again.
    reasoning: String,
    reasoning_break_pending: bool,
    reasoning_duration_ms: u128,
    reasoning_clock: Instant,
    tools_unavailable: Option<Value>,
    step_limit_reached: bool,
    /// Set when the stored message must show a new tools-off notice before the turn ends.
    display_changed: bool,
    backend_error: Option<String>,
    tool_calls: HashMap<String, (String, Value)>,
    /// A `tool_use` repeated after its result would reopen a finished row.
    settled: HashSet<String>,
    /// The items the turn's tool results named, one per `href`; a later one replaces an earlier
    /// one in its place, as `Map.set` does.
    sources: Vec<SourceRef>,
}

impl Reply {
    fn new(conversation_id: &str, message_id: &str) -> Self {
        Self {
            conversation_id: conversation_id.to_owned(),
            message_id: message_id.to_owned(),
            text: String::new(),
            reasoning: String::new(),
            reasoning_break_pending: false,
            reasoning_duration_ms: 0,
            reasoning_clock: Instant::now(),
            tools_unavailable: None,
            step_limit_reached: false,
            display_changed: false,
            backend_error: None,
            tool_calls: HashMap::new(),
            settled: HashSet::new(),
            sources: Vec::new(),
        }
    }

    /// `displayData`.
    fn display(&self) -> Map<String, Value> {
        let mut data = Map::new();
        if !self.reasoning.trim().is_empty() {
            data.insert("reasoning".into(), Value::from(self.reasoning.as_str()));
            let duration = u64::try_from(self.reasoning_duration_ms).unwrap_or(u64::MAX);
            data.insert("reasoningDurationMs".into(), Value::from(duration));
        }
        if let Some(off) = &self.tools_unavailable {
            data.insert("toolsUnavailable".into(), off.clone());
        }
        if self.step_limit_reached {
            data.insert("stepLimitReached".into(), Value::Bool(true));
        }
        data
    }

    /// Folds `event` in (`handleBackendEvent`) and returns what to stream.
    fn apply(&mut self, event: BackendEvent, store: &AgentStore) -> Option<StreamEvent> {
        let conversation_id = self.conversation_id.clone();
        match event {
            BackendEvent::AssistantDelta { text } => {
                self.text.push_str(&text);
                Some(StreamEvent::AssistantTextDelta {
                    conversation_id,
                    message_id: self.message_id.clone(),
                    text,
                })
            }
            BackendEvent::ReasoningDelta { text, starts_block } => {
                if starts_block && !self.reasoning.is_empty() {
                    self.reasoning_break_pending = true;
                }
                if text.is_empty() {
                    return None;
                }
                let piece = if self.reasoning_break_pending {
                    format!("\n\n{text}")
                } else {
                    text
                };
                self.reasoning_break_pending = false;
                self.reasoning.push_str(&piece);
                self.reasoning_duration_ms = self.reasoning_clock.elapsed().as_millis();
                Some(StreamEvent::AssistantReasoningDelta {
                    conversation_id,
                    message_id: self.message_id.clone(),
                    text: piece,
                })
            }
            BackendEvent::ToolUse {
                tool_use_id,
                name,
                args,
            } => {
                if self.settled.contains(&tool_use_id) {
                    return None;
                }
                self.tool_calls
                    .insert(tool_use_id.clone(), (name.clone(), args.clone()));
                Some(StreamEvent::ToolCallStarted {
                    conversation_id,
                    tool_call_id: tool_use_id,
                    name,
                    args,
                })
            }
            BackendEvent::ToolResult {
                tool_use_id,
                ok,
                data,
                error,
            } => {
                self.settled.insert(tool_use_id.clone());
                if let Some((name, args)) = self.tool_calls.get(&tool_use_id) {
                    let failure = (!ok).then_some(error.as_ref());
                    persist_tool_activity(
                        store,
                        &conversation_id,
                        &tool_use_id,
                        name,
                        args,
                        failure,
                    );
                    if ok {
                        let found =
                            extract_source_refs(name, args, data.as_ref().unwrap_or(&Value::Null));
                        for source in found {
                            match self
                                .sources
                                .iter_mut()
                                .find(|kept| kept.href == source.href)
                            {
                                Some(kept) => *kept = source,
                                None => self.sources.push(source),
                            }
                        }
                    }
                }
                Some(if ok {
                    StreamEvent::ToolCallCompleted {
                        conversation_id,
                        tool_call_id: tool_use_id,
                        result: without_image_bytes(data.unwrap_or(Value::Null)),
                    }
                } else {
                    let error = error.unwrap_or_else(|| ToolError {
                        code: "INTERNAL".into(),
                        message: "unknown".into(),
                    });
                    StreamEvent::ToolCallFailed {
                        conversation_id,
                        tool_call_id: tool_use_id,
                        error: AgentEventError {
                            code: error.code,
                            message: error.message,
                        },
                    }
                })
            }
            BackendEvent::Error { message } => {
                self.backend_error.get_or_insert(message);
                None
            }
            BackendEvent::ToolsUnavailable { reason, detail } => {
                self.tools_unavailable = Some(json!({ "detail": detail, "reason": reason }));
                self.display_changed = true;
                None
            }
            BackendEvent::StepLimit => {
                self.step_limit_reached = true;
                None
            }
            BackendEvent::MessageStop | BackendEvent::Noop | BackendEvent::Unknown { .. } => None,
        }
    }
}

/// `persistToolActivity`: a settled call as a transcript row with the identifying scalars of its
/// arguments. Never fails the turn.
fn persist_tool_activity(
    store: &AgentStore,
    conversation_id: &str,
    tool_call_id: &str,
    name: &str,
    args: &Value,
    failure: Option<Option<&ToolError>>,
) {
    let status = match failure {
        None => "output-available",
        Some(Some(error)) if error.code == "PERMISSION_DENIED" => "output-denied",
        Some(_) => "output-error",
    };
    let mut data = json!({ "tool": name, "args": summarize_args(args), "status": status });
    if let Some(Some(error)) = failure {
        data["error"] = json!({
            "code": error.code,
            "message": error.message.chars().take(MAX_ERROR_CHARS).collect::<String>(),
        });
    }
    let id = format!("tool-call-{tool_call_id}");
    let appended = store.records().append_message(&NewMessage {
        id: Some(&id),
        conversation_id,
        role: "tool_call",
        content: &json!({ "role": "tool_call", "data": data }),
        attachments: &json!([]),
        tool_call_id: Some(tool_call_id),
        status: if failure.is_none() {
            "completed"
        } else {
            "error"
        },
    });
    if let Err(error) = appended {
        tracing::warn!(scope = "AgentRuntime:ToolActivity", %error, "could not keep the tool row");
    }
}

/// `summarizeToolArgs`: up to 12 scalars, long strings cut, nested payloads dropped.
fn summarize_args(args: &Value) -> Value {
    let mut summary = Map::new();
    for (key, value) in args.as_object().into_iter().flatten() {
        if summary.len() >= MAX_ARG_KEYS {
            break;
        }
        match value {
            Value::String(text) if text.chars().count() > MAX_ARG_CHARS => {
                let cut: String = text.chars().take(MAX_ARG_CHARS).collect();
                summary.insert(key.clone(), Value::from(format!("{cut}…")));
            }
            Value::String(_) | Value::Number(_) | Value::Bool(_) | Value::Null => {
                summary.insert(key.clone(), value.clone());
            }
            Value::Array(_) | Value::Object(_) => {}
        }
    }
    Value::Object(summary)
}

/// `withoutImageBytes`: every `{ type: 'image', data }` part loses its base64.
fn without_image_bytes(value: Value) -> Value {
    match value {
        Value::Array(items) => Value::Array(items.into_iter().map(without_image_bytes).collect()),
        Value::Object(record) => {
            if record.get("type").and_then(Value::as_str) == Some("image")
                && record.get("data").is_some_and(Value::is_string)
            {
                let mime = record.get("mimeType").cloned().unwrap_or(Value::Null);
                return json!({ "type": "image", "mimeType": mime, "dataOmitted": true });
            }
            Value::Object(
                record
                    .into_iter()
                    .map(|(key, entry)| (key, without_image_bytes(entry)))
                    .collect(),
            )
        }
        other => other,
    }
}

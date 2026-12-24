//! The built-in engine as an Agent Chat backend (Step 28e, #3545): a chat turn on
//! `local_openai_compatible` through the backends registry, against a scripted provider. Its
//! tool calls reach the vault's tool registry in process with the turn's write grant and the
//! write gate, as `local-openai-compatible-backend.ts` reached them over the MCP server; the
//! step limit, stop, the Ollama reason and the title run end the turn as Electron's do.

use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use axum::http::StatusCode;
use memry_core::api::vault::Vault;
use memry_desktop::agent::backends::{CliBackends, CliConfig, LocalBackend, VaultTools};
use memry_desktop::agent::chat::{
    AgentBackendId, AgentBackendOptions, AgentTurnPermissions, ChatBackends, ChatNotice, ChatSink,
    DEFAULT_CONVERSATION_TITLE, StreamEvent, TurnInput, TurnOutcome, run_turn,
};
use memry_desktop::agent::mcp::{
    CallContext, McpEndpoint, McpEndpoints, ToolError, ToolRegistry, ToolReply, VaultToolHost,
    catalog,
};
use memry_desktop::agent::runtime::{
    ApprovalLabel, ApproveToolDecision, GateHost, PendingApproval, ToolApprovalMode, VaultAgent,
};
use memry_desktop::agent::store::gate::EntitlementGate;
use memry_desktop::agent::store::{AgentStore, Message, NewConversation, StoreParts};
use memry_desktop::ai::local_agent::{LocalAgent, STEP_LIMIT};
use memry_desktop::ai::local_provider::AgentLocalProviderPreset;
use memry_desktop::session::at_rest_key::AtRestKeys;
use serde_json::{Value, json};
use tokio::sync::{broadcast, mpsc, watch};

use crate::ai_local_agent::{Fixed, provider};
use crate::device_key;
use crate::local_agent_server::{
    Fake, MODEL, Recorded, Reply, answer, chunk, client, hold_open, json_reply, models,
    probe_reply, serve, sse,
};

const VAULT: &str = "vault-uuid-local";
const WINDOW: &str = "window-1";
const ASK: &str = "list my tags";
const TITLE: &str = "Tag review";
const ANSWER: &str = "You have no tags.";

/// The vault's tools: every call is recorded with its context and answers `{"tags": []}`.
#[derive(Default)]
struct VaultCalls {
    calls: Mutex<Vec<(String, Value, CallContext)>>,
}

#[async_trait]
impl VaultToolHost for VaultCalls {
    async fn call(
        &self,
        tool: &str,
        args: Value,
        ctx: &CallContext,
    ) -> Result<ToolReply, ToolError> {
        self.calls
            .lock()
            .unwrap()
            .push((tool.to_owned(), args, ctx.clone()));
        Ok(ToolReply::new(json!({ "tags": [] })))
    }
}

/// Every conversation is known and trusts nothing, so a write raises a card in `Ask` mode.
struct Cards(mpsc::UnboundedSender<PendingApproval>, ToolApprovalMode);

impl GateHost for Cards {
    fn conversation_trust_list(&self, _: &str) -> Option<Vec<String>> {
        Some(Vec::new())
    }
    fn add_to_trust_list(&self, _: &str, _: &str) -> Result<(), String> {
        Ok(())
    }
    fn vault_trust_list(&self) -> Vec<String> {
        Vec::new()
    }
    fn grant_vault_tool(&self, _: &str) -> Result<(), String> {
        Ok(())
    }
    fn approval_mode(&self) -> ToolApprovalMode {
        self.1
    }
    fn approval_requested(&self, approval: &PendingApproval) {
        let _ = self.0.send(approval.clone());
    }
    fn approval_failed(&self, _: &PendingApproval, _: &str, _: &str) {}
    fn approval_decided(&self, _: ApprovalLabel) {}
}

#[derive(Default)]
struct Sink(Mutex<Vec<ChatNotice>>);

impl ChatSink for Sink {
    fn notice(&self, notice: ChatNotice) {
        self.0.lock().unwrap().push(notice);
    }
    fn stream(&self, _: StreamEvent) {}
}

struct OneVault(Arc<VaultAgent>);

impl VaultTools for OneVault {
    fn registry(&self, vault_id: &str) -> Option<Arc<ToolRegistry>> {
        (self.0.vault_id() == vault_id).then(|| Arc::clone(self.0.registry()))
    }
}

struct NoMcp;

impl McpEndpoints for NoMcp {
    fn endpoint(&self) -> Option<McpEndpoint> {
        None
    }
}

struct Chat {
    _dir: tempfile::TempDir,
    agent: Arc<VaultAgent>,
    store: Arc<AgentStore>,
    backends: Arc<dyn ChatBackends>,
    vault: Arc<VaultCalls>,
    cards: mpsc::UnboundedReceiver<PendingApproval>,
    sink: Arc<Sink>,
    conversation: String,
}

/// A vault agent whose registry serves [`VaultCalls`], and the app's backends with the local engine
/// on `base_url`. A conversation titled `title` (the default one asks for a title run).
fn chat(preset: AgentLocalProviderPreset, base_url: &str, title: &str) -> Chat {
    chat_in(ToolApprovalMode::Ask, preset, base_url, title)
}

fn chat_in(
    mode: ToolApprovalMode,
    preset: AgentLocalProviderPreset,
    base_url: &str,
    title: &str,
) -> Chat {
    let dir = tempfile::tempdir().unwrap();
    let core = dir.path().join("vault/.memry/core");
    std::fs::create_dir_all(&core).unwrap();
    let store = AgentStore::open(
        StoreParts {
            vault: Arc::new(Vault::open("v1".into(), core.to_string_lossy().into_owned()).unwrap()),
            vault_id: VAULT.to_owned(),
            keys: AtRestKeys::new(device_key::with_device_key()),
            device_id: "device-a".to_owned(),
            gate: EntitlementGate::new(watch::Sender::new(false).subscribe()),
            keychain_recovered: broadcast::Sender::new(1).subscribe(),
            vault_recovery: Arc::new(|_| {}),
        },
        &tokio::runtime::Handle::current(),
    );
    let conversation = store
        .records()
        .create_conversation(&NewConversation {
            vault_id: VAULT,
            title,
            backend: "local_openai_compatible",
            backend_model: None,
        })
        .unwrap()
        .id;
    let vault = Arc::new(VaultCalls::default());
    let (sender, cards) = mpsc::unbounded_channel();
    let registry = Arc::new(ToolRegistry::new(vault.clone()));
    let agent = Arc::new(VaultAgent::new(
        VAULT.to_owned(),
        registry,
        Arc::new(Cards(sender, mode)),
    ));
    let engine = LocalAgent::new(Arc::new(Fixed(provider(preset, base_url, MODEL))), client());
    let config = CliConfig {
        workdirs: dir.path().join("agent-workdirs"),
        path: Some(Default::default()),
        claude_config: None,
        agy: None,
    };
    let local = LocalBackend::new(engine, Arc::new(OneVault(Arc::clone(&agent))));
    let backends = CliBackends::new(config, Arc::new(NoMcp)).with_local(local);
    Chat {
        _dir: dir,
        agent,
        store,
        backends: Arc::new(backends),
        vault,
        cards,
        sink: Arc::new(Sink::default()),
        conversation,
    }
}

impl Chat {
    /// Starts a turn; the task ends with the turn's title run.
    fn send(&self, tools_enabled: Option<bool>) -> (String, tokio::task::JoinHandle<()>) {
        let turn = self.agent.begin_turn(&self.conversation).unwrap();
        let grant = turn.grant().to_owned();
        let input = TurnInput {
            conversation_id: self.conversation.clone(),
            window_id: WINDOW.to_owned(),
            text: ASK.to_owned(),
            attachments: Vec::new(),
            options: AgentBackendOptions {
                backend: AgentBackendId::LocalOpenaiCompatible,
                model: None,
                claude_effort: None,
                reasoning_effort: None,
                tools_enabled,
            },
            permissions: AgentTurnPermissions::default(),
            turn_id: "turn-1".to_owned(),
        };
        let sink: Arc<dyn ChatSink> = self.sink.clone();
        let run = run_turn(
            Arc::clone(&self.agent),
            Arc::clone(&self.store),
            turn,
            Arc::clone(&self.backends),
            sink,
            input,
        );
        (grant, tokio::spawn(run))
    }

    fn ended(&self) -> (TurnOutcome, Option<String>) {
        self.sink
            .0
            .lock()
            .unwrap()
            .iter()
            .find_map(|notice| match notice {
                ChatNotice::TurnEnded {
                    outcome, message, ..
                } => Some((*outcome, message.clone())),
                _ => None,
            })
            .expect("the turn ended")
    }

    fn messages(&self, role: &str) -> Vec<Message> {
        let mut messages = self.store.records().messages(&self.conversation).unwrap();
        messages.retain(|message| message.role == role);
        messages
    }

    fn reply(&self) -> Message {
        self.messages("assistant")
            .pop()
            .expect("an assistant reply")
    }
}

fn call_chunks(name: &str, arguments: &Value) -> Reply {
    let call = json!({
        "index": 0,
        "id": "call-1",
        "type": "function",
        "function": { "name": name, "arguments": arguments.to_string() },
    });
    sse(&[
        chunk(json!({ "role": "assistant", "content": "" }), None),
        chunk(json!({ "tool_calls": [call] }), None),
        chunk(json!({}), Some("tool_calls")),
    ])
}

/// The provider: models, the tool probe, a title for the title run, and `step` for each step
/// of the turn.
async fn provider_with(step: impl Fn(&Recorded) -> Reply + Send + Sync + 'static) -> Fake {
    serve(move |request| {
        if request.path.ends_with("/models") {
            return models(MODEL);
        }
        if !request.is_stream() {
            return probe_reply(request);
        }
        if request.mentions("Generate a short title") {
            return answer(TITLE, false);
        }
        step(request)
    })
    .await
}

fn turn_steps(fake: &Fake) -> Vec<Recorded> {
    let mut steps = fake.requests();
    steps.retain(|r| r.is_stream() && r.mentions(ASK) && !r.mentions("Generate a short title"));
    steps
}

#[tokio::test]
async fn a_local_turn_reads_through_the_vault_registry_and_titles_the_chat() {
    let fake = provider_with(|request| {
        if request.has_tool_message() {
            answer(ANSWER, false)
        } else {
            call_chunks("vault_get_tags", &json!({}))
        }
    })
    .await;
    let chat = chat(
        AgentLocalProviderPreset::Custom,
        &fake.base_url,
        DEFAULT_CONVERSATION_TITLE,
    );
    let (grant, run) = chat.send(None);
    run.await.unwrap();

    assert_eq!(chat.ended(), (TurnOutcome::Completed, None));
    let reply = chat.reply();
    assert_eq!(reply.status, "completed");
    assert_eq!(reply.content["data"]["text"], ANSWER);
    let calls = chat.vault.calls.lock().unwrap().clone();
    let expected = CallContext {
        write_grant: Some(grant),
        window: Some(WINDOW.to_owned()),
    };
    assert_eq!(calls, [("vault_get_tags".to_owned(), json!({}), expected)]);
    assert_eq!(chat.messages("tool_call").len(), 1);
    let steps = turn_steps(&fake);
    assert_eq!(steps.len(), 2);
    assert_eq!(
        steps[0].body["tools"].as_array().map(Vec::len),
        Some(catalog().tools().count())
    );
    let tool = steps[1]
        .messages()
        .into_iter()
        .find(|message| message["role"] == "tool")
        .unwrap();
    let result: Value = serde_json::from_str(tool["content"].as_str().unwrap()).unwrap();
    assert_eq!(result, json!({ "ok": true, "data": { "tags": [] } }));
    // The title run is one-shot: no tools.
    let conversation = chat
        .store
        .records()
        .conversation(&chat.conversation)
        .unwrap();
    assert_eq!(conversation.unwrap().title, TITLE);
    let titled = fake
        .requests()
        .into_iter()
        .find(|r| r.mentions("Generate a short title"))
        .unwrap();
    assert!(titled.body.get("tools").is_none(), "{}", titled.body);
}

#[tokio::test]
async fn a_local_write_waits_for_the_user_and_a_denial_reaches_the_model() {
    for decision in [ApproveToolDecision::Deny, ApproveToolDecision::Allow] {
        let fake = provider_with(|request| {
            if request.has_tool_message() {
                answer(ANSWER, false)
            } else {
                call_chunks("vault_create_task", &json!({ "title": "Buy milk" }))
            }
        })
        .await;
        let mut chat = chat(AgentLocalProviderPreset::Custom, &fake.base_url, "Chat");
        let (grant, mut run) = chat.send(None);
        let card = tokio::select! {
            card = chat.cards.recv() => card.expect("an approval card"),
            _ = &mut run => panic!("the turn ended without a card: {:?}", chat.ended()),
        };
        assert_eq!(card.name, "vault_create_task");
        assert!(
            chat.agent
                .gate()
                .resolve_approval(&card.tool_call_id, decision.clone())
        );
        run.await.unwrap();

        assert_eq!(chat.ended(), (TurnOutcome::Completed, None));
        let writes = chat.vault.calls.lock().unwrap().clone();
        let tool = turn_steps(&fake)[1]
            .messages()
            .into_iter()
            .find(|message| message["role"] == "tool")
            .unwrap();
        let result: Value = serde_json::from_str(tool["content"].as_str().unwrap()).unwrap();
        if decision == ApproveToolDecision::Deny {
            assert!(writes.is_empty());
            let error = json!({ "code": "PERMISSION_DENIED", "message": "User denied request." });
            assert_eq!(result, json!({ "ok": false, "error": error }));
        } else {
            assert_eq!(writes.len(), 1);
            assert_eq!(writes[0].0, "vault_create_task");
            assert_eq!(writes[0].2.write_grant.as_deref(), Some(grant.as_str()));
            assert_eq!(result["ok"], true);
        }
    }
}

#[tokio::test]
async fn the_step_limit_is_kept_on_the_local_reply() {
    let fake = provider_with(|request| {
        if request.body.get("tools").is_some() {
            call_chunks("vault_get_tags", &json!({}))
        } else {
            answer("Done so far: tags read.", false)
        }
    })
    .await;
    let chat = chat(AgentLocalProviderPreset::Custom, &fake.base_url, "Chat");
    let (_, run) = chat.send(None);
    run.await.unwrap();

    assert_eq!(chat.ended(), (TurnOutcome::Completed, None));
    assert_eq!(turn_steps(&fake).len(), STEP_LIMIT);
    assert_eq!(chat.vault.calls.lock().unwrap().len(), STEP_LIMIT - 1);
    let reply = chat.reply();
    assert_eq!(reply.content["data"]["stepLimitReached"], true);
    assert_eq!(reply.content["data"]["text"], "Done so far: tags read.");
}

#[tokio::test]
async fn the_ollama_reason_ends_the_local_turn_in_chat() {
    let fake = serve(|request| {
        if request.path.ends_with("/api/chat") {
            json_reply(
                StatusCode::BAD_REQUEST,
                json!({ "error": "gemma does not support tools" }),
            )
        } else {
            answer("unexpected", false)
        }
    })
    .await;
    let chat = chat(AgentLocalProviderPreset::Ollama, &fake.base_url, "Chat");
    let (_, run) = chat.send(Some(false));
    run.await.unwrap();

    let reason = "Bad Request: gemma does not support tools";
    assert_eq!(chat.ended(), (TurnOutcome::Error, Some(reason.to_owned())));
    let reply = chat.reply();
    assert_eq!(reply.status, "error");
    assert_eq!(reply.content["data"]["text"], reason);
    // Tools off: no probe, and the one request carries no tools.
    let requests = fake.requests();
    assert_eq!(requests.len(), 1);
    assert!(requests[0].body.get("tools").is_none());
}

#[tokio::test]
async fn stop_ends_a_local_turn_and_closes_the_request() {
    let mut held = hold_open(Vec::new()).await;
    let chat = chat(AgentLocalProviderPreset::Custom, &held.base_url, "Chat");
    let (_, mut run) = chat.send(Some(false));
    tokio::select! {
        arrived = &mut held.arrived => arrived.unwrap(),
        _ = &mut run => panic!("the turn ended before its request: {:?}", chat.ended()),
    }
    chat.agent.cancel_turn(&chat.conversation);
    run.await.unwrap();

    assert_eq!(chat.ended(), (TurnOutcome::Cancelled, None));
    assert_eq!(chat.reply().status, "cancelled");
    held.closed.await.unwrap();
}

/// A provider whose model calls `tool` with `args` once, then answers.
async fn calls_once(tool: &'static str, args: Value) -> Fake {
    provider_with(move |request| {
        if request.has_tool_message() {
            answer(ANSWER, false)
        } else {
            call_chunks(tool, &args)
        }
    })
    .await
}

/// The tool result the model got on the step after its call.
fn tool_result(fake: &Fake) -> Value {
    let tool = turn_steps(fake)[1]
        .messages()
        .into_iter()
        .find(|message| message["role"] == "tool")
        .unwrap();
    serde_json::from_str(tool["content"].as_str().unwrap()).unwrap()
}

#[tokio::test]
async fn under_always_accept_a_local_delete_still_asks_and_a_denial_writes_nothing() {
    // The control: auto-accept runs a create with no card.
    let fake = calls_once("vault_create_task", json!({ "title": "Buy milk" })).await;
    let mut chat = chat_in(
        ToolApprovalMode::AlwaysAccept,
        AgentLocalProviderPreset::Custom,
        &fake.base_url,
        "Chat",
    );
    let (_, run) = chat.send(None);
    run.await.unwrap();
    assert!(chat.cards.try_recv().is_err());
    assert_eq!(chat.vault.calls.lock().unwrap().len(), 1);

    let fake = calls_once("vault_delete_note", json!({ "id": "note-1" })).await;
    let mut chat = chat_in(
        ToolApprovalMode::AlwaysAccept,
        AgentLocalProviderPreset::Custom,
        &fake.base_url,
        "Chat",
    );
    let (_, mut run) = chat.send(None);
    let card = tokio::select! {
        card = chat.cards.recv() => card.expect("an approval card"),
        _ = &mut run => panic!("the delete ran without a card: {:?}", chat.vault.calls.lock().unwrap()),
    };
    assert_eq!(card.name, "vault_delete_note");
    assert!(chat.vault.calls.lock().unwrap().is_empty());
    assert!(
        chat.agent
            .gate()
            .resolve_approval(&card.tool_call_id, ApproveToolDecision::Deny)
    );
    run.await.unwrap();

    assert_eq!(chat.ended(), (TurnOutcome::Completed, None));
    assert!(chat.vault.calls.lock().unwrap().is_empty());
    let error = json!({ "code": "PERMISSION_DENIED", "message": "User denied request." });
    assert_eq!(tool_result(&fake), json!({ "ok": false, "error": error }));
}

#[tokio::test]
async fn stop_with_a_local_delete_card_open_denies_it_and_writes_nothing() {
    let fake = calls_once("vault_delete_note", json!({ "id": "note-1" })).await;
    let mut chat = chat_in(
        ToolApprovalMode::AlwaysAccept,
        AgentLocalProviderPreset::Custom,
        &fake.base_url,
        "Chat",
    );
    let (_, mut run) = chat.send(None);
    let card = tokio::select! {
        card = chat.cards.recv() => card.expect("an approval card"),
        _ = &mut run => panic!("the delete ran without a card: {:?}", chat.vault.calls.lock().unwrap()),
    };
    chat.agent.cancel_turn(&chat.conversation);
    run.await.unwrap();

    assert_eq!(chat.ended(), (TurnOutcome::Cancelled, None));
    // The card settled with the stop: a late Allow finds nothing to approve.
    assert!(
        !chat
            .agent
            .gate()
            .resolve_approval(&card.tool_call_id, ApproveToolDecision::Allow)
    );
    assert!(chat.vault.calls.lock().unwrap().is_empty());
    assert_eq!(turn_steps(&fake).len(), 1);
}

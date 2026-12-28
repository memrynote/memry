//! Agent Chat through the IPC a renderer calls, on a mock app over a real vault, with a fake
//! model backend (#3545): a turn streams in Electron's order and keeps its reply, the stream
//! reaches only the window that shows the conversation, the all-window events carry ids only,
//! stop ends the turn and frees the conversation, and a vault switch leaves the old vault's
//! conversations out of reach. An approval card answers only to its own conversation, and a
//! window's stream channel goes with its page.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use async_trait::async_trait;
use futures_util::StreamExt as _;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_desktop::agent::chat::{
    AgentBackendId, AgentBackendOptions, BackendEvent, BackendEvents, BackendRun, ChatBackend,
    ChatBackends, OneShotRun, StreamTargets,
};
use memry_desktop::agent::mcp::{CallContext, ToolError, ToolRegistry, ToolReply, VaultToolHost};
use memry_desktop::agent::runtime::{
    AgentEvent, AgentService, HostParts, VaultAgent, VaultGateHost,
};
use memry_desktop::agent::store::gate::EntitlementGate;
use memry_desktop::agent::store::{AgentStore, StoreParts};
use memry_desktop::session::at_rest_key::AtRestKeys;
use memry_desktop::session::{OpenSource, OpenVault, Session};
use memry_tauri::commands::agent_backends::*;
use memry_tauri::commands::agent_chat::*;
use memry_tauri::commands::agent_mcp::*;
use memry_tauri::commands::agent_preview::*;
use memry_tauri::events::{
    AgentConversationUpdatedEvent, AgentConversationsChangedEvent, AgentMessageUpsertedEvent,
    AgentTurnEndedEvent,
};
use memry_tauri::guards::process_gone::release_page_resources;
use serde_json::{Value, json};
use tauri::ipc::{CallbackFn, InvokeBody, InvokeResponseBody};
use tauri::test::{INVOKE_KEY, MockRuntime, get_ipc_response};
use tauri::webview::InvokeRequest;
use tauri::{AppHandle, Listener, Manager};
use tauri_specta::{ErrorHandlingMode, Event, collect_commands};
use tokio::sync::{broadcast, watch};

use crate::support::{LOCAL_ORIGIN, Mocked, WAIT};

/// Every write that got through the gate, as `(tool, args)`.
#[derive(Default)]
struct Writes(Mutex<Vec<(String, Value)>>);

#[async_trait]
impl VaultToolHost for Writes {
    async fn call(&self, tool: &str, args: Value, _: &CallContext) -> Result<ToolReply, ToolError> {
        self.0.lock().unwrap().push((tool.to_owned(), args));
        Ok(ToolReply::new(json!({ "ok": true })))
    }
}

/// What the fake model does on its next run.
pub(crate) enum Script {
    Events(Vec<BackendEvent>),
    /// One delta, then nothing until the turn is stopped.
    Hang,
    /// Calls the write tool with the turn's grant, as a CLI does over MCP, then says whether
    /// the write went through.
    Write(&'static str, Value),
}

#[derive(Default)]
struct Fake {
    scripts: Mutex<VecDeque<Script>>,
    runs: Mutex<Vec<BackendRun>>,
    /// The open vault's tool registry.
    registry: Mutex<Option<Arc<ToolRegistry>>>,
    /// What each [`Script::Write`] call answered.
    results: Arc<Mutex<Vec<Value>>>,
    /// The model takes no tools this turn, as a local model that failed its probe.
    tools_off: AtomicBool,
    /// What the model does on its next one-shot run; none queued fails the run.
    oneshot_scripts: Mutex<VecDeque<Script>>,
    oneshot_runs: Mutex<Vec<OneShotRun>>,
}

#[async_trait]
impl ChatBackend for Fake {
    async fn turn_has_tools(&self, _: &AgentBackendOptions) -> bool {
        !self.tools_off.load(Ordering::SeqCst)
    }

    async fn run_turn(&self, run: BackendRun) -> Result<BackendEvents, String> {
        let script = self.scripts.lock().unwrap().pop_front().expect("a script");
        let ctx = CallContext {
            write_grant: Some(run.write_grant.clone()),
            window: Some(run.window_id.clone()),
        };
        self.runs.lock().unwrap().push(run);
        Ok(match script {
            Script::Write(tool, args) => {
                let registry = self
                    .registry
                    .lock()
                    .unwrap()
                    .clone()
                    .expect("an open vault");
                let results = Arc::clone(&self.results);
                Box::pin(futures_util::stream::once(async move {
                    let result = registry.call(tool, args.as_object().cloned(), &ctx).await;
                    let answer = serde_json::to_value(&result).unwrap();
                    results.lock().unwrap().push(answer);
                    delta(if result.is_error == Some(true) {
                        "refused"
                    } else {
                        "written"
                    })
                }))
            }
            Script::Events(events) => events_of(events),
            Script::Hang => hang(),
        })
    }

    async fn run_oneshot(&self, run: OneShotRun) -> Result<BackendEvents, String> {
        let script = self.oneshot_scripts.lock().unwrap().pop_front();
        self.oneshot_runs.lock().unwrap().push(run);
        match script {
            Some(Script::Events(events)) => Ok(events_of(events)),
            Some(Script::Hang) => Ok(hang()),
            Some(Script::Write(..)) => unreachable!("a one-shot run has no tools"),
            None => Err("Claude Code is not installed".into()),
        }
    }
}

fn events_of(events: Vec<BackendEvent>) -> BackendEvents {
    Box::pin(futures_util::stream::iter(events))
}

/// One delta, then nothing until the run is stopped.
fn hang() -> BackendEvents {
    Box::pin(futures_util::stream::iter([delta("partial")]).chain(futures_util::stream::pending()))
}

/// Runs Claude Code only: any other backend is unknown.
struct Backends(Arc<Fake>);

impl ChatBackends for Backends {
    fn get(&self, backend: AgentBackendId) -> Option<Arc<dyn ChatBackend>> {
        (backend == AgentBackendId::ClaudeCli).then(|| Arc::clone(&self.0) as Arc<dyn ChatBackend>)
    }
}

pub(crate) fn delta(text: &str) -> BackendEvent {
    BackendEvent::AssistantDelta { text: text.into() }
}

type Log = Arc<Mutex<Vec<(String, Value)>>>;

pub(crate) struct Chat {
    pub(crate) mocked: Mocked,
    fake: Arc<Fake>,
    notices: Log,
    pub(crate) streams: Log,
    pub(crate) cards: Arc<Mutex<Vec<AgentEvent>>>,
    writes: Arc<Writes>,
    /// The account's paid verdict; while set, final agent records are queued for sync.
    pub(crate) paid: Arc<watch::Sender<bool>>,
    /// Every turn a send started, as `(conversation, turn id)`.
    turns: Mutex<Vec<(String, String)>>,
}

pub(crate) fn chat() -> Chat {
    chat_with(|_, _| None)
}

/// [`chat`] whose turns run on the backends `backends` builds, when it builds them, instead of
/// the fake model.
pub(crate) fn chat_with(
    backends: impl FnOnce(&Arc<AgentService>, &Session) -> Option<Arc<dyn ChatBackends>>,
) -> Chat {
    chat_on(None, backends)
}

/// The tools of the open vault's agent, built from the app, the vault and the device store.
pub(crate) type Tools = Box<
    dyn Fn(&AppHandle<MockRuntime>, &OpenVault, Arc<dyn SecureStore>) -> Arc<dyn VaultToolHost>
        + Send
        + Sync,
>;

/// [`chat_with`] whose agent calls the tools `tools` builds, when given, instead of recording
/// each write in [`Writes`].
pub(crate) fn chat_on(
    tools: Option<Tools>,
    backends: impl FnOnce(&Arc<AgentService>, &Session) -> Option<Arc<dyn ChatBackends>>,
) -> Chat {
    let commands = tauri_specta::Builder::<MockRuntime>::new()
        .error_handling(ErrorHandlingMode::Throw)
        .commands(collect_commands![
            agent_approve_tool::<MockRuntime>,
            agent_clear_memory::<MockRuntime>,
            agent_get_backend_statuses::<MockRuntime>,
            agent_list_backend_models::<MockRuntime>,
            agent_cancel_turn::<MockRuntime>,
            agent_create_conversation::<MockRuntime>,
            agent_get_conversation::<MockRuntime>,
            agent_get_message::<MockRuntime>,
            agent_list_conversations::<MockRuntime>,
            agent_load_conversation::<MockRuntime>,
            agent_send_turn::<MockRuntime>,
            agent_set_stream_target::<MockRuntime>,
            agent_mcp_get_request::<MockRuntime>,
            agent_mcp_get_status::<MockRuntime>,
            agent_mcp_respond::<MockRuntime>,
            agent_mcp_rotate_token::<MockRuntime>,
            agent_preview_diff::<MockRuntime>,
        ]);
    let mocked = Mocked::open(&[], commands);
    let app = mocked.webview.app_handle().clone();
    let keys = AtRestKeys::new(mocked.store.clone());
    let runtime = tauri::async_runtime::handle().inner().clone();
    let config = mocked.session().registry().config().clone();
    let fake = Arc::new(Fake::default());
    let cards: Arc<Mutex<Vec<AgentEvent>>> = Arc::default();
    let writes = Arc::new(Writes::default());
    let paid = Arc::new(watch::Sender::new(false));
    let agent_paid = Arc::clone(&paid);
    let (agent_fake, agent_cards, agent_writes) =
        (Arc::clone(&fake), Arc::clone(&cards), Arc::clone(&writes));
    let (tools_app, tools_store) = (app.clone(), mocked.store.clone());
    let service = AgentService::new(Arc::new(move |open| {
        let store = AgentStore::open(
            StoreParts {
                vault: open.vault.clone(),
                vault_id: open.vault_id.clone(),
                keys: keys.clone(),
                device_id: "device-a".into(),
                gate: EntitlementGate::new(agent_paid.subscribe()),
                keychain_recovered: broadcast::Sender::new(1).subscribe(),
                vault_recovery: Arc::new(|_| {}),
            },
            &runtime,
        );
        let host = VaultGateHost::new(HostParts {
            vault_id: open.vault_id.clone(),
            config: config.clone(),
            store: Arc::clone(&store),
            events: {
                let cards = Arc::clone(&agent_cards);
                Arc::new(move |event| cards.lock().unwrap().push(event))
            },
            track: Arc::new(|_| {}),
        });
        let tool_host: Arc<dyn VaultToolHost> = match &tools {
            Some(tools) => tools(&tools_app, open, tools_store.clone()),
            None => agent_writes.clone(),
        };
        let registry = Arc::new(ToolRegistry::new(tool_host));
        *agent_fake.registry.lock().unwrap() = Some(Arc::clone(&registry));
        Some(VaultAgent::new(open.vault_id.clone(), registry, Arc::new(host)).with_store(store))
    }));
    service.attach(&app.state::<Session>());
    let backends = backends(&service, &app.state::<Session>())
        .unwrap_or_else(|| Arc::new(Backends(Arc::clone(&fake))));
    app.manage(service);
    app.manage::<Arc<dyn ChatBackends>>(backends);

    let notices: Log = Arc::default();
    for name in [
        AgentMessageUpsertedEvent::NAME,
        AgentConversationUpdatedEvent::NAME,
        AgentConversationsChangedEvent::NAME,
        AgentTurnEndedEvent::NAME,
    ] {
        let sink = Arc::clone(&notices);
        app.listen_any(name, move |event| {
            let payload = serde_json::from_str(event.payload()).unwrap();
            sink.lock().unwrap().push((name.to_owned(), payload));
        });
    }
    // Window "main" shows nothing yet; "other" shows a conversation of its own.
    let targets = Arc::new(StreamTargets::default());
    let streams: Log = Arc::default();
    let sink = Arc::clone(&streams);
    targets.set(
        "other",
        Some("someone-else".into()),
        Arc::new(move |event| {
            let payload = serde_json::to_value(event).unwrap();
            sink.lock().unwrap().push(("other".into(), payload));
            true
        }),
    );
    app.manage(targets);
    Chat {
        mocked,
        fake,
        notices,
        streams,
        cards,
        writes,
        paid,
        turns: Mutex::default(),
    }
}

impl Chat {
    pub(crate) fn invoke(&self, cmd: &str, args: Value) -> Result<Value, Value> {
        self.mocked.invoke(cmd, args)
    }

    pub(crate) fn create(&self) -> String {
        let created = self.invoke("agent_create_conversation", json!({})).unwrap();
        created["id"].as_str().unwrap().to_owned()
    }

    /// Window "main" shows `conversation` and records its stream.
    pub(crate) fn show(&self, conversation: &str) {
        let sink = Arc::clone(&self.streams);
        self.mocked.webview.state::<Arc<StreamTargets>>().set(
            "main",
            Some(conversation.to_owned()),
            Arc::new(move |event| {
                let payload = serde_json::to_value(event).unwrap();
                sink.lock().unwrap().push(("main".into(), payload));
                true
            }),
        );
    }

    pub(crate) fn send(&self, conversation: &str, backend: &str, script: Option<Script>) -> Value {
        if let Some(script) = script {
            self.fake.scripts.lock().unwrap().push_back(script);
        }
        self.send_text(conversation, json!({ "backend": backend }), "plan my week")
    }

    /// Sends `text` from window "main" with `backend_options`.
    pub(crate) fn send_text(
        &self,
        conversation: &str,
        backend_options: Value,
        text: &str,
    ) -> Value {
        let request = json!({
            "conversationId": conversation,
            "sourceWindowId": "main",
            "text": text,
            "attachments": [],
            "backendOptions": backend_options,
        });
        let sent = self
            .invoke("agent_send_turn", json!({ "request": request }))
            .unwrap();
        if let Some(turn_id) = sent["turnId"].as_str() {
            let turn = (conversation.to_owned(), turn_id.to_owned());
            self.turns.lock().unwrap().push(turn);
        }
        sent
    }

    /// Waits until every turn started in `conversation` has ended. A turn's lock goes before its
    /// end is announced (`run_turn`), so a send after this cannot be refused as `turn_in_flight`.
    /// The model's answer to a card lands before its turn ends: a send right after it races the
    /// lock, and a refused send raises no card.
    pub(crate) fn settled(&self, conversation: &str) {
        let open = |chat: &Self| {
            let ended = chat.named(AgentTurnEndedEvent::NAME);
            let turns = chat.turns.lock().unwrap();
            let mut turns = turns.iter().filter(|(owner, _)| owner == conversation);
            turns.any(|(_, id)| !ended.iter().any(|end| end["turnId"] == *id))
        };
        self.wait("the earlier turns of the conversation to end", |chat| {
            !open(chat)
        });
    }

    pub(crate) fn named(&self, name: &str) -> Vec<Value> {
        let notices = self.notices.lock().unwrap();
        let named = notices.iter().filter(|(n, _)| n == name);
        named.map(|(_, payload)| payload.clone()).collect()
    }

    pub(crate) fn wait(&self, what: &str, done: impl Fn(&Self) -> bool) {
        let deadline = Instant::now() + WAIT;
        while !done(self) {
            assert!(Instant::now() < deadline, "timed out waiting for {what}");
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    }

    /// The end of the turn `turn_id`.
    pub(crate) fn ended(&self, turn_id: &str) -> Value {
        let ended = |chat: &Self| {
            chat.named(AgentTurnEndedEvent::NAME)
                .into_iter()
                .find(|end| end["turnId"] == turn_id)
        };
        self.wait("the end of the turn", |chat| ended(chat).is_some());
        ended(self).unwrap()
    }

    /// The id of the first approval card raised.
    pub(crate) fn card(&self) -> String {
        let card = |chat: &Self| {
            chat.cards
                .lock()
                .unwrap()
                .iter()
                .find_map(|event| match event {
                    AgentEvent::ToolCallPendingApproval { tool_call_id, .. } => {
                        Some(tool_call_id.clone())
                    }
                    AgentEvent::ToolCallFailed { .. } => None,
                })
        };
        self.wait("an approval card", |chat| card(chat).is_some());
        card(self).unwrap()
    }

    fn pending(&self, card: &str) -> bool {
        let service = self.mocked.webview.state::<Arc<AgentService>>();
        let agent = service.current().expect("an open vault");
        agent.gate().pending_approval(card).is_some()
    }

    pub(crate) fn approve(&self, conversation: &str, card: &str) {
        let answer = self.invoke(
            "agent_approve_tool",
            json!({
                "conversationId": conversation,
                "toolCallId": card,
                "decision": { "kind": "allow" },
            }),
        );
        assert_eq!(answer.unwrap(), json!({ "ok": true }));
    }

    /// Data a page's channel would fetch: the event a large send queued under `id`, or the
    /// error when nothing was queued.
    fn fetch_channel_data(&self, id: u32) -> Result<Value, Value> {
        let mut headers = tauri::http::HeaderMap::new();
        headers.insert("Tauri-Channel-Id", id.into());
        let request = InvokeRequest {
            cmd: "plugin:__TAURI_CHANNEL__|fetch".into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: LOCAL_ORIGIN.parse().unwrap(),
            body: InvokeBody::default(),
            headers,
            invoke_key: INVOKE_KEY.to_string(),
        };
        get_ipc_response(&self.mocked.webview, request).map(|body| match body {
            InvokeResponseBody::Json(json) => serde_json::from_str(&json).unwrap(),
            InvokeResponseBody::Raw(_) => panic!("channel data came as raw bytes"),
        })
    }

    /// What each [`Script::Write`] call answered, oldest first.
    pub(crate) fn results(&self) -> Vec<Value> {
        self.fake.results.lock().unwrap().clone()
    }

    /// Queues what the fake model does on its next turn.
    pub(crate) fn queue(&self, script: Script) {
        self.fake.scripts.lock().unwrap().push_back(script);
    }

    /// Queues what the fake model does on its next one-shot run.
    pub(crate) fn oneshot(&self, script: Script) {
        self.fake.oneshot_scripts.lock().unwrap().push_back(script);
    }

    /// The prompt and the cancel state of every one-shot run so far.
    pub(crate) fn oneshot_runs(&self) -> Vec<(String, AgentBackendId, bool)> {
        let runs = self.fake.oneshot_runs.lock().unwrap();
        let runs = runs.iter();
        runs.map(|run| {
            (
                run.prompt.clone(),
                run.options.backend,
                run.cancel.is_cancelled(),
            )
        })
        .collect()
    }

    /// The prompt of every turn run so far.
    pub(crate) fn turn_prompts(&self) -> Vec<String> {
        let runs = self.fake.runs.lock().unwrap();
        runs.iter().map(|run| run.prompt.clone()).collect()
    }

    /// The conversation's title as a window reads it.
    pub(crate) fn title(&self, conversation: &str) -> String {
        let fetched = self.invoke(
            "agent_get_conversation",
            json!({ "conversationId": conversation }),
        );
        fetched.unwrap()["title"].as_str().unwrap().to_owned()
    }

    pub(crate) fn messages(&self, conversation: &str) -> Vec<Value> {
        let loaded = self.invoke("agent_load_conversation", json!({ "id": conversation }));
        loaded.unwrap()["messages"].as_array().unwrap().clone()
    }
}

#[test]
fn a_turn_streams_in_electrons_order_and_keeps_its_reply() {
    let chat = chat();
    let conversation = chat.create();
    assert_eq!(
        chat.named(AgentConversationsChangedEvent::NAME),
        [json!({ "conversationId": conversation })]
    );
    chat.show(&conversation);
    let image = json!({ "type": "image", "data": "QUJD", "mimeType": "image/png" });
    let script = Script::Events(vec![
        BackendEvent::ReasoningDelta {
            text: "think".into(),
            starts_block: true,
        },
        delta("Hel"),
        BackendEvent::ToolUse {
            tool_use_id: "t1".into(),
            name: "vault_search".into(),
            args: json!({ "query": "week", "body": { "long": "payload" } }),
        },
        BackendEvent::ToolResult {
            tool_use_id: "t1".into(),
            ok: true,
            data: Some(json!({ "content": [image] })),
            error: None,
        },
        delta("lo"),
    ]);
    let sent = chat.send(&conversation, "claude_cli", Some(script));
    assert_eq!(sent["ok"], true);
    let turn_id = sent["turnId"].as_str().unwrap();
    let end = chat.ended(turn_id);
    assert_eq!(end["outcome"], "completed");

    let messages = chat.messages(&conversation);
    let roles: Vec<&str> = messages
        .iter()
        .map(|m| m["role"].as_str().unwrap())
        .collect();
    assert_eq!(roles, ["user", "assistant", "tool_call"]);
    let (user, assistant, tool) = (&messages[0], &messages[1], &messages[2]);
    assert_eq!(user["content"]["data"]["text"], "plan my week");
    assert_eq!(assistant["status"], "completed");
    assert_eq!(assistant["content"]["data"]["text"], "Hello");
    assert_eq!(assistant["content"]["data"]["reasoning"], "think");
    assert_eq!(tool["id"], "tool-call-t1");
    assert_eq!(tool["content"]["data"]["args"], json!({ "query": "week" }));
    assert_eq!(tool["content"]["data"]["status"], "output-available");

    // Every window hears ids in Electron's order: user, streaming assistant, final assistant.
    let upserts: Vec<Value> = chat.named(AgentMessageUpsertedEvent::NAME);
    let ids: Vec<&str> = upserts
        .iter()
        .map(|u| u["messageId"].as_str().unwrap())
        .collect();
    let (user_id, assistant_id) = (
        user["id"].as_str().unwrap(),
        assistant["id"].as_str().unwrap(),
    );
    assert_eq!(ids, [user_id, assistant_id, assistant_id]);
    for notice in chat.notices.lock().unwrap().iter() {
        let keys: Vec<&String> = notice.1.as_object().unwrap().keys().collect();
        for key in keys {
            assert!(
                [
                    "conversationId",
                    "messageId",
                    "turnId",
                    "outcome",
                    "message"
                ]
                .contains(&key.as_str()),
                "an all-window event carried `{key}`"
            );
        }
    }
    let fetched = chat.invoke(
        "agent_get_message",
        json!({ "conversationId": conversation, "messageId": assistant_id }),
    );
    assert_eq!(fetched.unwrap()["content"]["data"]["text"], "Hello");

    // The stream reaches the window that shows the conversation, in the backend's order.
    let streams = chat.streams.lock().unwrap().clone();
    assert!(streams.iter().all(|(window, _)| window == "main"));
    let kinds: Vec<&str> = streams
        .iter()
        .map(|(_, e)| e["kind"].as_str().unwrap())
        .collect();
    assert_eq!(
        kinds,
        [
            "assistant_reasoning_delta",
            "assistant_text_delta",
            "tool_call_started",
            "tool_call_completed",
            "assistant_text_delta",
        ]
    );
    let result = &streams[3].1["result"]["content"][0];
    assert_eq!(
        result,
        &json!({ "type": "image", "mimeType": "image/png", "dataOmitted": true })
    );
    // The backend ran under the turn's grant, which no longer exists.
    let runs = chat.fake.runs.lock().unwrap();
    assert_eq!(runs[0].write_grant.len(), 64);
    assert!(runs[0].prompt.starts_with("# Identity\n"));
    assert!(runs[0].prompt.ends_with("\n\nUser: plan my week"));
}

/// `assemblePrompt` in `runTurn`: the backend gets the whole conversation under Electron's
/// header, the turn's own message last, and never the turn's grant or a tool row.
#[test]
fn each_turn_sends_the_backend_the_assembled_prompt_with_the_turns_before_it() {
    let chat = chat();
    let conversation = chat.create();
    let first = Script::Events(vec![
        delta("Hel"),
        BackendEvent::ToolUse {
            tool_use_id: "t1".into(),
            name: "vault_search_notes".into(),
            args: json!({ "query": "week" }),
        },
        BackendEvent::ToolResult {
            tool_use_id: "t1".into(),
            ok: true,
            data: Some(json!({ "items": [] })),
            error: None,
        },
        delta("lo"),
    ]);
    let sent = chat.send(&conversation, "claude_cli", Some(first));
    chat.ended(sent["turnId"].as_str().unwrap());
    chat.fake.tools_off.store(true, Ordering::SeqCst);
    let sent = chat.send(&conversation, "claude_cli", Some(Script::Events(vec![])));
    chat.ended(sent["turnId"].as_str().unwrap());

    let runs = chat.fake.runs.lock().unwrap();
    let (first, second) = (&runs[0].prompt, &runs[1].prompt);
    assert!(first.starts_with(
        "# Identity\nYou are the memrynote agent. You help the user understand and act"
    ));
    assert!(first.contains("\n\n# Context\nDate: "));
    assert!(!first.contains("--- Prior turns ---"));
    assert!(first.ends_with(
        "# Active Permissions\nVault-only access for this turn.\nWeb search is off for this turn.\n\
         Use only tools exposed by this runtime. If a requested capability is not available, say \
         so instead of pretending it ran.\n\nUser: plan my week"
    ));
    // The tool row stays in the transcript but out of the prompt.
    assert!(second.contains(
        "\n--- Prior turns ---\nUser: plan my week\nAssistant: Hello\n\n# Active Permissions\n"
    ));
    assert!(!second.contains("vault_search_notes\nArgs"));
    assert!(second.contains("Tools are off for this turn."));
    assert!(second.ends_with("Web search is off for this turn.\n\nUser: plan my week"));
    for run in runs.iter() {
        assert!(!run.prompt.contains(&run.write_grant));
    }
}

#[test]
fn a_backend_error_ends_the_turn_with_its_message() {
    let chat = chat();
    let conversation = chat.create();
    let script = Script::Events(vec![
        delta("half"),
        BackendEvent::Error {
            message: "model overloaded".into(),
        },
    ]);
    let sent = chat.send(&conversation, "claude_cli", Some(script));
    let end = chat.ended(sent["turnId"].as_str().unwrap());
    assert_eq!(end["outcome"], "error");
    assert_eq!(end["message"], "model overloaded");
    let assistant = &chat.messages(&conversation)[1];
    assert_eq!(assistant["status"], "error");
    assert_eq!(assistant["content"]["data"]["text"], "model overloaded");
}

#[test]
fn an_unknown_backend_ends_the_turn_before_the_user_message() {
    let chat = chat();
    let conversation = chat.create();
    let sent = chat.send(&conversation, "codex_cli", None);
    assert_eq!(sent["ok"], true);
    let end = chat.ended(sent["turnId"].as_str().unwrap());
    assert_eq!(end["outcome"], "error");
    assert_eq!(end["message"], "Unknown agent backend: codex_cli");
    assert!(chat.messages(&conversation).is_empty());
    let updated = chat.invoke(
        "agent_get_conversation",
        json!({ "conversationId": conversation }),
    );
    assert_eq!(updated.unwrap()["backend"], "codex_cli");
}

#[test]
fn stop_ends_the_turn_cancelled_and_frees_the_conversation() {
    let chat = chat();
    let conversation = chat.create();
    let sent = chat.send(&conversation, "claude_cli", Some(Script::Hang));
    let turn_id = sent["turnId"].as_str().unwrap().to_owned();
    chat.wait("the streaming reply", |chat| {
        chat.named(AgentMessageUpsertedEvent::NAME).len() == 2
    });

    let busy = chat.send(&conversation, "claude_cli", None);
    assert_eq!(busy["ok"], false);
    assert_eq!(busy["reason"], "turn_in_flight");

    let stopped = chat.invoke(
        "agent_cancel_turn",
        json!({ "conversationId": conversation }),
    );
    assert_eq!(stopped.unwrap(), json!({ "ok": true }));
    assert_eq!(chat.ended(&turn_id)["outcome"], "cancelled");
    assert!(chat.fake.runs.lock().unwrap()[0].cancel.is_cancelled());
    let assistant = &chat.messages(&conversation)[1];
    assert_eq!(assistant["status"], "cancelled");

    let next = chat.send(
        &conversation,
        "claude_cli",
        Some(Script::Events(vec![delta("ok")])),
    );
    assert_eq!(next["ok"], true);
    assert_eq!(
        chat.ended(next["turnId"].as_str().unwrap())["outcome"],
        "completed"
    );
}

#[test]
fn a_vault_switch_stops_the_turn_and_hides_the_old_vaults_chats() {
    let chat = chat();
    let conversation = chat.create();
    let sent = chat.send(&conversation, "claude_cli", Some(Script::Hang));
    chat.wait("the streaming reply", |chat| {
        chat.named(AgentMessageUpsertedEvent::NAME).len() == 2
    });
    let assistant_id = chat.named(AgentMessageUpsertedEvent::NAME)[1]["messageId"].clone();

    let other = chat.mocked.vault.parent().unwrap().join("other");
    std::fs::create_dir_all(&other).unwrap();
    // A switch closes the open vault first.
    chat.mocked.session().close();
    chat.mocked
        .session()
        .open(&other, OpenSource::Select)
        .unwrap();
    assert_eq!(
        chat.ended(sent["turnId"].as_str().unwrap())["outcome"],
        "cancelled"
    );
    assert!(chat.fake.runs.lock().unwrap()[0].cancel.is_cancelled());

    let loaded = chat.invoke("agent_load_conversation", json!({ "id": conversation }));
    assert_eq!(
        loaded.unwrap(),
        json!({ "conversation": null, "messages": [] })
    );
    let message = chat.invoke(
        "agent_get_message",
        json!({ "conversationId": conversation, "messageId": assistant_id }),
    );
    assert_eq!(message.unwrap_err()["code"], "agent_not_found");
    let listed = chat.invoke("agent_list_conversations", json!({ "vaultId": null }));
    assert_eq!(listed.unwrap(), json!([]));
}

#[test]
fn without_a_vault_the_commands_answer_as_electrons_unavailable_handlers() {
    let chat = chat();
    chat.mocked.session().close();
    let listed = chat.invoke("agent_list_conversations", json!({ "vaultId": null }));
    assert_eq!(listed.unwrap(), json!([]));
    let sent = chat.send("c1", "claude_cli", None);
    assert_eq!(
        sent,
        json!({ "ok": false, "error": "Agent runtime unavailable: no vault is open." })
    );
    let created = chat.invoke("agent_create_conversation", json!({}));
    assert_eq!(created.unwrap_err()["code"], "agent_unavailable");
    let stopped = chat.invoke("agent_cancel_turn", json!({ "conversationId": "c1" }));
    assert_eq!(stopped.unwrap_err()["code"], "agent_unavailable");
}

#[test]
fn an_approval_card_answers_only_to_its_own_conversation() {
    let chat = chat();
    let (own, other) = (chat.create(), chat.create());
    let task = json!({ "title": "Plan the week" });
    let script = Script::Write("vault_create_task", task.clone());
    let sent = chat.send(&own, "claude_cli", Some(script));
    let card = chat.card();

    // Another conversation's window answers the card: it stays open and nothing is written.
    chat.approve(&other, &card);
    assert!(chat.pending(&card), "another conversation settled the card");
    assert!(chat.writes.0.lock().unwrap().is_empty());

    // Its own conversation's answer runs the write and the turn goes on.
    chat.approve(&own, &card);
    assert_eq!(
        chat.ended(sent["turnId"].as_str().unwrap())["outcome"],
        "completed"
    );
    assert!(!chat.pending(&card));
    let writes = chat.writes.0.lock().unwrap().clone();
    assert_eq!(writes, [("vault_create_task".to_owned(), task)]);
    let assistant = &chat.messages(&own)[1];
    assert_eq!(assistant["content"]["data"]["text"], "written");
}

#[test]
fn a_windows_stream_channel_takes_its_conversation_until_the_page_goes() {
    let chat = chat();
    let conversation = chat.create();
    let reported = chat.invoke(
        "agent_set_stream_target",
        json!({ "conversationId": conversation, "channel": "__CHANNEL__:7" }),
    );
    assert_eq!(reported.unwrap(), json!({ "ok": true }));
    // An event this large is queued for the page to fetch, so the test can read what the
    // channel sent; a small one is evaluated into the page, which a mock webview drops. A tool
    // result, since deltas go out in pieces of at most 1 KiB.
    let long = "x".repeat(9000);
    let run = |chat: &Chat| {
        let script = Script::Events(vec![BackendEvent::ToolResult {
            tool_use_id: "t1".into(),
            ok: true,
            data: Some(json!({ "text": long })),
            error: None,
        }]);
        let sent = chat.send(&conversation, "claude_cli", Some(script));
        chat.ended(sent["turnId"].as_str().unwrap());
    };

    run(&chat);
    let streamed = chat.fetch_channel_data(0).unwrap();
    assert_eq!(streamed["kind"], "tool_call_completed");
    assert_eq!(streamed["conversationId"], conversation);
    assert_eq!(streamed["result"]["text"], long);

    // The page reloads or its window closes: its channel takes no more of the stream.
    release_page_resources(chat.mocked.webview.app_handle(), "main");
    run(&chat);
    assert_eq!(chat.fetch_channel_data(1).unwrap_err(), "data not found");
}

#[test]
fn a_conversation_survives_vault_reopen_and_a_follow_up_keeps_its_context() {
    let chat = chat();
    chat.mocked
        .store
        .set(SecureStoreKey::MasterKey, vec![9u8; 32])
        .unwrap();

    let first = chat.create();
    chat.queue(Script::Events(vec![delta("Noted: 4271.")]));
    let turn1 = chat.send_text(
        &first,
        json!({ "backend": "claude_cli" }),
        "Remember the secret code is 4271",
    );
    assert_eq!(
        chat.ended(turn1["turnId"].as_str().unwrap())["outcome"],
        "completed"
    );

    // Ensure distinct millisecond timestamps between conversations and follow-up turns.
    std::thread::sleep(std::time::Duration::from_millis(2));
    let second = chat.create();
    chat.queue(Script::Events(vec![delta("Okay.")]));
    let turn_other = chat.send_text(
        &second,
        json!({ "backend": "claude_cli" }),
        "Unrelated chat",
    );
    assert_eq!(
        chat.ended(turn_other["turnId"].as_str().unwrap())["outcome"],
        "completed"
    );

    // A follow-up in the first conversation makes it the most recently active chat.
    std::thread::sleep(std::time::Duration::from_millis(2));
    chat.queue(Script::Events(vec![delta("Still 4271.")]));
    let turn2 = chat.send_text(
        &first,
        json!({ "backend": "claude_cli" }),
        "Confirm the code",
    );
    assert_eq!(
        chat.ended(turn2["turnId"].as_str().unwrap())["outcome"],
        "completed"
    );

    // Simulate app quit and reopen of the same vault.
    let vault_path = chat.mocked.vault.clone();
    chat.mocked.session().close();
    chat.mocked
        .session()
        .open(&vault_path, OpenSource::Select)
        .unwrap();

    // The reopened vault lists the most recently active conversation first.
    let listed = chat
        .invoke("agent_list_conversations", json!({ "vaultId": null }))
        .unwrap();
    let ids: Vec<&str> = listed
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, vec![first.as_str(), second.as_str()]);

    // The full transcript is recovered from SQLite.
    let messages = chat.messages(&first);
    let texts: Vec<&str> = messages
        .iter()
        .map(|m| m["content"]["data"]["text"].as_str().unwrap())
        .collect();
    assert_eq!(
        texts,
        vec![
            "Remember the secret code is 4271",
            "Noted: 4271.",
            "Confirm the code",
            "Still 4271.",
        ]
    );

    // A follow-up after reopen carries the prior transcript in its prompt and stays isolated
    // from the other conversation.
    chat.queue(Script::Events(vec![delta("The code is 4271.")]));
    let turn3 = chat.send_text(
        &first,
        json!({ "backend": "claude_cli" }),
        "What was the code?",
    );
    assert_eq!(
        chat.ended(turn3["turnId"].as_str().unwrap())["outcome"],
        "completed"
    );
    let prompts = chat.turn_prompts();
    let follow_up_prompt = prompts.last().unwrap();
    assert!(follow_up_prompt.contains("--- Prior turns ---"));
    assert!(follow_up_prompt.contains("User: Remember the secret code is 4271"));
    assert!(follow_up_prompt.contains("Assistant: Noted: 4271."));
    assert!(follow_up_prompt.contains("User: Confirm the code"));
    assert!(follow_up_prompt.contains("Assistant: Still 4271."));
    assert!(follow_up_prompt.ends_with("User: What was the code?"));
    assert!(!follow_up_prompt.contains("Unrelated chat"));
}

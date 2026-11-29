//! Agent Chat through the IPC a renderer calls, on a mock app over a real vault, with a fake
//! model backend (#3545): a turn streams in Electron's order and keeps its reply, the stream
//! reaches only the window that shows the conversation, the all-window events carry ids only,
//! stop ends the turn and frees the conversation, and a vault switch leaves the old vault's
//! conversations out of reach.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use async_trait::async_trait;
use futures_util::StreamExt as _;
use memry_desktop::agent::chat::{
    AgentBackendId, BackendEvent, BackendEvents, BackendRun, ChatBackend, ChatBackends,
    StreamTargets,
};
use memry_desktop::agent::mcp::{CallContext, ToolError, ToolRegistry, ToolReply, VaultToolHost};
use memry_desktop::agent::runtime::{AgentService, HostParts, VaultAgent, VaultGateHost};
use memry_desktop::agent::store::gate::EntitlementGate;
use memry_desktop::agent::store::{AgentStore, StoreParts};
use memry_desktop::session::at_rest_key::AtRestKeys;
use memry_desktop::session::{OpenSource, Session};
use memry_tauri::commands::agent_chat::*;
use memry_tauri::events::{
    AgentConversationUpdatedEvent, AgentConversationsChangedEvent, AgentMessageUpsertedEvent,
    AgentTurnEndedEvent,
};
use serde_json::{Value, json};
use tauri::test::MockRuntime;
use tauri::{Listener, Manager};
use tauri_specta::{ErrorHandlingMode, Event, collect_commands};
use tokio::sync::{broadcast, watch};

use crate::support::{Mocked, WAIT};

struct NoTools;

#[async_trait]
impl VaultToolHost for NoTools {
    async fn call(&self, tool: &str, _: Value, _: &CallContext) -> Result<ToolReply, ToolError> {
        panic!("no tool runs in these tests: {tool}");
    }
}

/// What the fake model does on its next run.
enum Script {
    Events(Vec<BackendEvent>),
    /// One delta, then nothing until the turn is stopped.
    Hang,
}

#[derive(Default)]
struct Fake {
    scripts: Mutex<VecDeque<Script>>,
    runs: Mutex<Vec<BackendRun>>,
}

#[async_trait]
impl ChatBackend for Fake {
    async fn run_turn(&self, run: BackendRun) -> Result<BackendEvents, String> {
        let script = self.scripts.lock().unwrap().pop_front().expect("a script");
        self.runs.lock().unwrap().push(run);
        Ok(match script {
            Script::Events(events) => Box::pin(futures_util::stream::iter(events)),
            Script::Hang => Box::pin(
                futures_util::stream::iter([delta("partial")])
                    .chain(futures_util::stream::pending()),
            ),
        })
    }
}

/// Runs Claude Code only: any other backend is unknown.
struct Backends(Arc<Fake>);

impl ChatBackends for Backends {
    fn get(&self, backend: AgentBackendId) -> Option<Arc<dyn ChatBackend>> {
        (backend == AgentBackendId::ClaudeCli).then(|| Arc::clone(&self.0) as Arc<dyn ChatBackend>)
    }
}

fn delta(text: &str) -> BackendEvent {
    BackendEvent::AssistantDelta { text: text.into() }
}

type Log = Arc<Mutex<Vec<(String, Value)>>>;

struct Chat {
    mocked: Mocked,
    fake: Arc<Fake>,
    notices: Log,
    streams: Log,
}

fn chat() -> Chat {
    let commands = tauri_specta::Builder::<MockRuntime>::new()
        .error_handling(ErrorHandlingMode::Throw)
        .commands(collect_commands![
            agent_approve_tool::<MockRuntime>,
            agent_cancel_turn::<MockRuntime>,
            agent_create_conversation::<MockRuntime>,
            agent_get_conversation::<MockRuntime>,
            agent_get_message::<MockRuntime>,
            agent_list_conversations::<MockRuntime>,
            agent_load_conversation::<MockRuntime>,
            agent_send_turn::<MockRuntime>,
        ]);
    let mocked = Mocked::open(&[], commands);
    let app = mocked.webview.app_handle().clone();
    let keys = AtRestKeys::new(mocked.store.clone());
    let runtime = tauri::async_runtime::handle().inner().clone();
    let config = mocked.session().registry().config().clone();
    let service = AgentService::new(Arc::new(move |open| {
        let store = AgentStore::open(
            StoreParts {
                vault: open.vault.clone(),
                keys: keys.clone(),
                device_id: "device-a".into(),
                gate: EntitlementGate::new(watch::Sender::new(false).subscribe()),
                keychain_recovered: broadcast::Sender::new(1).subscribe(),
            },
            &runtime,
        );
        let host = VaultGateHost::new(HostParts {
            vault_id: open.vault_id.clone(),
            config: config.clone(),
            store: Arc::clone(&store),
            events: Arc::new(|_| {}),
            track: Arc::new(|_| {}),
        });
        let registry = Arc::new(ToolRegistry::new(Arc::new(NoTools)));
        Some(VaultAgent::new(open.vault_id.clone(), registry, Arc::new(host)).with_store(store))
    }));
    service.attach(&app.state::<Session>());
    app.manage(service);
    let fake = Arc::new(Fake::default());
    app.manage::<Arc<dyn ChatBackends>>(Arc::new(Backends(Arc::clone(&fake))));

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
    }
}

impl Chat {
    fn invoke(&self, cmd: &str, args: Value) -> Result<Value, Value> {
        self.mocked.invoke(cmd, args)
    }

    fn create(&self) -> String {
        let created = self.invoke("agent_create_conversation", json!({})).unwrap();
        created["id"].as_str().unwrap().to_owned()
    }

    /// Window "main" shows `conversation` and records its stream.
    fn show(&self, conversation: &str) {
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

    fn send(&self, conversation: &str, backend: &str, script: Option<Script>) -> Value {
        if let Some(script) = script {
            self.fake.scripts.lock().unwrap().push_back(script);
        }
        let request = json!({
            "conversationId": conversation,
            "sourceWindowId": "main",
            "text": "plan my week",
            "attachments": [],
            "backendOptions": { "backend": backend },
        });
        self.invoke("agent_send_turn", json!({ "request": request }))
            .unwrap()
    }

    fn named(&self, name: &str) -> Vec<Value> {
        let notices = self.notices.lock().unwrap();
        let named = notices.iter().filter(|(n, _)| n == name);
        named.map(|(_, payload)| payload.clone()).collect()
    }

    fn wait(&self, what: &str, done: impl Fn(&Self) -> bool) {
        let deadline = Instant::now() + WAIT;
        while !done(self) {
            assert!(Instant::now() < deadline, "timed out waiting for {what}");
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    }

    /// The end of the turn `turn_id`.
    fn ended(&self, turn_id: &str) -> Value {
        let ended = |chat: &Self| {
            chat.named(AgentTurnEndedEvent::NAME)
                .into_iter()
                .find(|end| end["turnId"] == turn_id)
        };
        self.wait("the end of the turn", |chat| ended(chat).is_some());
        ended(self).unwrap()
    }

    fn messages(&self, conversation: &str) -> Vec<Value> {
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
    assert_eq!(runs[0].prompt, "plan my week");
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

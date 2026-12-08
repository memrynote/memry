//! A turn's deltas reach the windows coalesced (#3545 Events: "Delta batches coalesce at most once
//! per 16 ms per conversation"; Performance: "2000 deltas in a turn produce at most 125 renderer
//! updates per second per window"). A real turn over a real `data.db`, with a scripted backend on
//! tokio's paused clock, so stream time is exact: at most one flush per 16 ms, nothing lost or
//! reordered around tool calls, a flush on stop and at the end, and every event within 1 KiB.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use futures_util::StreamExt as _;
use memry_core::api::vault::Vault;
use memry_desktop::agent::chat::{
    AgentBackendId, AgentBackendOptions, AgentTurnPermissions, BackendEvent, BackendEvents,
    BackendRun, ChatBackend, ChatBackends, ChatNotice, ChatSink, StreamEvent, TurnInput, run_turn,
};
use memry_desktop::agent::mcp::{CallContext, ToolError, ToolRegistry, ToolReply, VaultToolHost};
use memry_desktop::agent::runtime::{
    ApprovalLabel, GateHost, PendingApproval, ToolApprovalMode, VaultAgent,
};
use memry_desktop::agent::store::gate::EntitlementGate;
use memry_desktop::agent::store::{AgentStore, NewConversation, StoreParts};
use memry_desktop::session::at_rest_key::AtRestKeys;
use serde_json::{Value, json};
use tokio::sync::{broadcast, watch};
use tokio::time::Instant;

use crate::device_key;

const VAULT: &str = "vault-uuid-coalesce";
const MS: Duration = Duration::from_millis(1);

struct NoTools;

#[async_trait]
impl VaultToolHost for NoTools {
    async fn call(&self, _: &str, _: Value, _: &CallContext) -> Result<ToolReply, ToolError> {
        Ok(ToolReply::new(json!({})))
    }
}

struct Host;

impl GateHost for Host {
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
        ToolApprovalMode::Ask
    }
    fn approval_requested(&self, _: &PendingApproval) {}
    fn approval_failed(&self, _: &PendingApproval, _: &str, _: &str) {}
    fn approval_decided(&self, _: ApprovalLabel) {}
}

/// Each backend event after its gap of stream time.
type Script = Vec<(Duration, BackendEvent)>;

/// Streams its script once, then ends, or hangs until stopped when `hang` is set.
struct Scripted {
    script: Mutex<Option<(Script, bool)>>,
}

#[async_trait]
impl ChatBackend for Scripted {
    async fn run_turn(&self, run: BackendRun) -> Result<BackendEvents, String> {
        let (script, hang) = self.script.lock().unwrap().take().expect("one run");
        let events = futures_util::stream::iter(script).then(|(gap, event)| async move {
            tokio::time::sleep(gap).await;
            event
        });
        let cancel = run.cancel;
        let rest = futures_util::stream::once(async move {
            if hang {
                cancel.cancelled().await;
            }
            None
        });
        Ok(Box::pin(
            events
                .map(Some)
                .chain(rest)
                .filter_map(|event| async move { event }),
        ))
    }
}

struct One(Arc<Scripted>);

impl ChatBackends for One {
    fn get(&self, _: AgentBackendId) -> Option<Arc<dyn ChatBackend>> {
        Some(self.0.clone())
    }
}

#[derive(Debug)]
enum Heard {
    /// A stream event and the stream time it went out at.
    Stream(Duration, StreamEvent),
    Notice(ChatNotice),
}

struct Sink {
    start: Instant,
    heard: Mutex<Vec<Heard>>,
}

impl ChatSink for Sink {
    fn notice(&self, notice: ChatNotice) {
        self.heard.lock().unwrap().push(Heard::Notice(notice));
    }
    fn stream(&self, event: StreamEvent) {
        let at = self.start.elapsed();
        self.heard.lock().unwrap().push(Heard::Stream(at, event));
    }
}

struct Turn {
    _dir: tempfile::TempDir,
    agent: Arc<VaultAgent>,
    store: Arc<AgentStore>,
    conversation: String,
    sink: Arc<Sink>,
    turn: Option<tokio::task::JoinHandle<()>>,
}

/// Starts a turn on `script`; `hang` keeps the backend open until the turn is stopped.
fn start(script: Script, hang: bool) -> Turn {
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
            title: "Planning",
            backend: "claude_cli",
            backend_model: None,
        })
        .unwrap()
        .id;
    let registry = Arc::new(ToolRegistry::new(Arc::new(NoTools)));
    let agent = Arc::new(VaultAgent::new(VAULT.to_owned(), registry, Arc::new(Host)));
    let backend = Arc::new(Scripted {
        script: Mutex::new(Some((script, hang))),
    });
    let sink = Arc::new(Sink {
        start: Instant::now(),
        heard: Mutex::default(),
    });
    let input = TurnInput {
        conversation_id: conversation.clone(),
        window_id: "window-1".to_owned(),
        text: "plan my week".to_owned(),
        attachments: Vec::new(),
        options: AgentBackendOptions::default_backend(),
        permissions: AgentTurnPermissions::default(),
        turn_id: "turn-1".to_owned(),
    };
    let chat_sink: Arc<dyn ChatSink> = sink.clone();
    let turn = Some(tokio::spawn(run_turn(
        Arc::clone(&agent),
        Arc::clone(&store),
        agent.begin_turn(&conversation).unwrap(),
        Arc::new(One(backend)),
        chat_sink,
        input,
    )));
    Turn {
        _dir: dir,
        agent,
        store,
        conversation,
        sink,
        turn,
    }
}

impl Turn {
    async fn end(&mut self) {
        self.turn.take().expect("a running turn").await.unwrap();
    }

    /// The stream events in order, with their stream time.
    fn streamed(&self) -> Vec<(Duration, StreamEvent)> {
        let heard = self.sink.heard.lock().unwrap();
        heard
            .iter()
            .filter_map(|heard| match heard {
                Heard::Stream(at, event) => Some((*at, event.clone())),
                Heard::Notice(_) => None,
            })
            .collect()
    }

    /// Every event as `kind:text`, notices as their kind, in the order the turn sent them.
    fn trace(&self) -> Vec<String> {
        let heard = self.sink.heard.lock().unwrap();
        heard
            .iter()
            .map(|heard| match heard {
                Heard::Stream(_, StreamEvent::AssistantTextDelta { text, .. }) => {
                    format!("text:{text}")
                }
                Heard::Stream(_, StreamEvent::AssistantReasoningDelta { text, .. }) => {
                    format!("reasoning:{text}")
                }
                Heard::Stream(_, StreamEvent::ToolCallStarted { tool_call_id, .. }) => {
                    format!("started:{tool_call_id}")
                }
                Heard::Stream(_, StreamEvent::ToolCallCompleted { tool_call_id, .. }) => {
                    format!("completed:{tool_call_id}")
                }
                Heard::Stream(_, StreamEvent::ToolCallFailed { tool_call_id, .. }) => {
                    format!("failed:{tool_call_id}")
                }
                Heard::Notice(ChatNotice::MessageUpserted { .. }) => "upserted".into(),
                Heard::Notice(ChatNotice::TurnEnded { outcome, .. }) => format!("end:{outcome:?}"),
                Heard::Notice(other) => format!("{other:?}"),
            })
            .collect()
    }

    fn reply_text(&self) -> String {
        let messages = self.store.records().messages(&self.conversation).unwrap();
        let reply = messages
            .iter()
            .find(|message| message.role == "assistant")
            .expect("the reply is kept");
        reply.content["data"]["text"].as_str().unwrap().to_owned()
    }
}

fn delta(text: &str) -> BackendEvent {
    BackendEvent::AssistantDelta { text: text.into() }
}

fn text_of(events: &[(Duration, StreamEvent)]) -> String {
    events
        .iter()
        .map(|(_, event)| match event {
            StreamEvent::AssistantTextDelta { text, .. } => text.as_str(),
            other => panic!("not a text delta: {other:?}"),
        })
        .collect()
}

#[tokio::test(start_paused = true)]
async fn two_thousand_deltas_go_out_at_most_63_times_a_second_and_lose_nothing() {
    let tokens: Vec<String> = (0..2000).map(|index| format!("t{index} ")).collect();
    let script = tokens.iter().map(|token| (MS, delta(token))).collect();
    let mut turn = start(script, false);
    turn.end().await;

    let streamed = turn.streamed();
    let input = tokens.concat();
    assert!(
        text_of(&streamed) == input,
        "the stream lost or reordered text"
    );
    assert_eq!(turn.reply_text(), input);
    // Any second of stream time holds at most 63 events (1000 / 16, rounded up), whatever the
    // display's rate: the renderer commits at most one frame per event it hears.
    for (index, (at, _)) in streamed.iter().enumerate() {
        let in_second = streamed[index..]
            .iter()
            .take_while(|(later, _)| *later < *at + Duration::from_secs(1))
            .count();
        assert!(
            in_second <= 63,
            "{in_second} events in the second from {at:?}"
        );
    }
    // A token waits at most one window: about 2 s / 16 ms flushes.
    assert!(streamed.len() >= 120, "{} events", streamed.len());
}

#[tokio::test(start_paused = true)]
async fn a_tool_call_sends_the_waiting_deltas_first_and_the_end_sends_the_rest() {
    let script = vec![
        (
            MS,
            BackendEvent::ReasoningDelta {
                text: "think".into(),
                starts_block: true,
            },
        ),
        (MS, delta("Hel")),
        (MS, delta("lo")),
        (
            MS,
            BackendEvent::ToolUse {
                tool_use_id: "t1".into(),
                name: "vault_search_notes".into(),
                args: json!({ "query": "week" }),
            },
        ),
        (
            MS,
            BackendEvent::ToolResult {
                tool_use_id: "t1".into(),
                ok: true,
                data: Some(json!({ "results": [] })),
                error: None,
            },
        ),
        (MS, delta(" there")),
    ];
    let mut turn = start(script, false);
    turn.end().await;

    assert_eq!(
        turn.trace(),
        [
            "upserted",
            "upserted",
            "reasoning:think",
            "text:Hello",
            "started:t1",
            "completed:t1",
            "text: there",
            "upserted",
            "end:Completed",
        ]
    );
    assert_eq!(turn.reply_text(), "Hello there");
}

#[tokio::test(start_paused = true)]
async fn stop_sends_the_waiting_deltas_before_the_turn_ends() {
    let mut turn = start(vec![(MS, delta("par")), (MS, delta("tial"))], true);
    // "tial" waits for the window that closes at 17 ms; stop comes first.
    tokio::time::sleep(5 * MS).await;
    turn.agent.cancel_turn(&turn.conversation);
    turn.end().await;

    assert_eq!(
        turn.trace(),
        [
            "upserted",
            "upserted",
            "text:par",
            "text:tial",
            "upserted",
            "end:Cancelled",
        ]
    );
    let streamed = turn.streamed();
    assert!(streamed[1].0 < 17 * MS, "sent at {:?}", streamed[1].0);
    assert_eq!(turn.reply_text(), "partial");
}

#[tokio::test(start_paused = true)]
async fn a_long_run_goes_out_as_events_of_at_most_one_kib() {
    // Quotes, a newline and a control character escape in JSON; the cup is three bytes.
    let long = "answer ☕ \"q\"\n\u{1b} ".repeat(50 * 1024 / 16);
    let mut turn = start(vec![(MS, delta(&long))], false);
    turn.end().await;

    let streamed = turn.streamed();
    assert!(text_of(&streamed) == long);
    assert!(streamed.len() > 50, "{} events", streamed.len());
    for (_, event) in &streamed {
        let json = serde_json::to_string(event).unwrap();
        assert!(json.len() <= 1024, "{} bytes", json.len());
    }
    assert_eq!(turn.trace().last().unwrap(), "end:Completed");
}

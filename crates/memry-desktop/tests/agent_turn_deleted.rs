//! A conversation another device deletes while a turn runs here takes none of that turn's
//! later messages (#7306, #3545 Design). The delete lands through the pull's own tombstone
//! apply after `begin_turn` and the user message, while the assistant reply streams. The reply
//! is refused when it would be finalized, nothing more is queued for the paid account, and the
//! turn ends with the error. A live conversation still writes and queues both messages.

use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use futures_util::StreamExt as _;
use memry_core::api::vault::Vault;
use memry_core::seams::secure_store::SecureStoreKey;
use memry_core::storage::repositories::sync_items;
use memry_core::sync::apply::apply_pulled_delete;
use memry_core::sync::clock::VectorClock;
use memry_core::sync::delete_keep::VaultFiles;
use memry_desktop::agent::chat::{
    AgentBackendId, AgentBackendOptions, AgentTurnPermissions, BackendEvent, BackendEvents,
    BackendRun, ChatBackend, ChatBackends, ChatNotice, ChatSink, StreamEvent, TurnInput,
    TurnOutcome, run_turn,
};
use memry_desktop::agent::mcp::{CallContext, ToolError, ToolRegistry, ToolReply, VaultToolHost};
use memry_desktop::agent::runtime::{
    ApprovalLabel, GateHost, PendingApproval, ToolApprovalMode, VaultAgent,
};
use memry_desktop::agent::store::gate::EntitlementGate;
use memry_desktop::agent::store::{
    AgentError, AgentStore, NewConversation, NewMessage, StoreParts,
};
use memry_desktop::session::at_rest_key::AtRestKeys;
use serde_json::{Value, json};
use tokio::sync::{broadcast, oneshot, watch};

use crate::device_key;

const VAULT: &str = "vault-uuid-midturn";
const GONE: &str =
    "This conversation no longer exists. It may have been deleted on another device.";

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

/// Streams one delta, says it is mid-reply, and ends the reply once released.
struct Paused {
    mid_reply: Mutex<Option<oneshot::Sender<()>>>,
    release: Mutex<Option<oneshot::Receiver<()>>>,
}

#[async_trait]
impl ChatBackend for Paused {
    async fn run_turn(&self, _: BackendRun) -> Result<BackendEvents, String> {
        let mid_reply = self.mid_reply.lock().unwrap().take().expect("one run");
        let release = self.release.lock().unwrap().take().expect("one run");
        let first = futures_util::stream::iter([Some(BackendEvent::AssistantDelta {
            text: "partial".into(),
        })]);
        // Polled only after the assistant row exists: the turn appends it before it reads events.
        let rest = futures_util::stream::once(async move {
            mid_reply.send(()).unwrap();
            release.await.unwrap();
            None
        });
        Ok(Box::pin(
            first.chain(rest).filter_map(|event| async move { event }),
        ))
    }
}

struct One(Arc<Paused>);

impl ChatBackends for One {
    fn get(&self, _: AgentBackendId) -> Option<Arc<dyn ChatBackend>> {
        Some(self.0.clone())
    }
}

#[derive(Default)]
struct Sink(Mutex<Vec<ChatNotice>>);

impl ChatSink for Sink {
    fn notice(&self, notice: ChatNotice) {
        self.0.lock().unwrap().push(notice);
    }
    fn stream(&self, _: StreamEvent) {}
}

fn count(vault: &Vault, sql: &'static str) -> i64 {
    vault
        .db_handle()
        .call_blocking(move |conn| Ok(conn.query_row(sql, [], |row| row.get(0)).unwrap()))
        .unwrap()
}

fn queued_messages(vault: &Vault) -> i64 {
    count(
        vault,
        "SELECT COUNT(*) FROM outbox WHERE item_type = 'agent_message'",
    )
}

/// A peer's delete of `id`, applied as the pull applies a tombstone: its clock follows the one
/// this device holds, so the delete wins.
fn pulled_delete(vault: &Vault, root: std::path::PathBuf, id: &str) {
    let id = id.to_owned();
    vault
        .db_handle()
        .call_blocking(move |conn| {
            let row = sync_items::load(conn, "agent_conversation", &id)?.expect("the record");
            let mut clock: VectorClock = row
                .clock
                .map(|clock| serde_json::from_str(&clock).unwrap())
                .unwrap_or_default();
            clock.insert("peer".into(), 1);
            let later = row.updated_at + 1_000;
            let files = VaultFiles {
                root,
                own_writes: None,
            };
            apply_pulled_delete(
                conn,
                "agent_conversation",
                &id,
                later,
                &clock,
                later,
                "device-a",
                files,
            )
        })
        .unwrap();
}

/// A paid vault's agent store with one live conversation.
struct Opened {
    dir: tempfile::TempDir,
    vault: Arc<Vault>,
    store: Arc<AgentStore>,
    conversation: String,
}

impl Opened {
    fn root(&self) -> std::path::PathBuf {
        self.dir.path().join("vault")
    }
}

fn open() -> Opened {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    let core = root.join(".memry/core");
    std::fs::create_dir_all(&core).unwrap();
    let keychain = device_key::with_device_key();
    keychain
        .set(SecureStoreKey::MasterKey, vec![9u8; 32])
        .unwrap();
    let vault = Arc::new(Vault::open("v1".into(), core.to_string_lossy().into_owned()).unwrap());
    let store = AgentStore::open(
        StoreParts {
            vault: Arc::clone(&vault),
            vault_id: VAULT.to_owned(),
            keys: AtRestKeys::new(keychain),
            device_id: "device-a".to_owned(),
            gate: EntitlementGate::new(watch::Sender::new(true).subscribe()),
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
    Opened {
        dir,
        vault,
        store,
        conversation,
    }
}

/// Runs one paid turn to its end; `deleted` has a peer delete the conversation mid-reply.
/// Returns the vault, the end notice, and the `agent_message` rows queued mid-reply.
async fn turn(deleted: bool) -> (Arc<Vault>, ChatNotice, i64) {
    let opened = open();
    let (vault, store, conversation) = (
        Arc::clone(&opened.vault),
        Arc::clone(&opened.store),
        opened.conversation.clone(),
    );
    let registry = Arc::new(ToolRegistry::new(Arc::new(NoTools)));
    let agent = Arc::new(
        VaultAgent::new(VAULT.to_owned(), registry, Arc::new(Host)).with_store(Arc::clone(&store)),
    );
    let (mid_reply, at_mid_reply) = oneshot::channel();
    let (release, released) = oneshot::channel();
    let backend = Arc::new(Paused {
        mid_reply: Mutex::new(Some(mid_reply)),
        release: Mutex::new(Some(released)),
    });
    let sink = Arc::new(Sink::default());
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
    let running = tokio::spawn(run_turn(
        Arc::clone(&agent),
        store,
        agent.begin_turn(&conversation).unwrap(),
        Arc::new(One(backend)),
        chat_sink,
        input,
    ));

    at_mid_reply.await.unwrap();
    let queued_mid_reply = queued_messages(&vault);
    if deleted {
        pulled_delete(&vault, opened.root(), &conversation);
    }
    release.send(()).unwrap();
    running.await.unwrap();
    let end = sink
        .0
        .lock()
        .unwrap()
        .iter()
        .find(|notice| matches!(notice, ChatNotice::TurnEnded { .. }))
        .cloned()
        .expect("the turn ended");
    drop(opened);
    (vault, end, queued_mid_reply)
}

fn ended(notice: ChatNotice) -> (TurnOutcome, Option<String>) {
    match notice {
        ChatNotice::TurnEnded {
            outcome, message, ..
        } => (outcome, message),
        other => panic!("not an end: {other:?}"),
    }
}

#[tokio::test]
async fn a_reply_to_a_conversation_deleted_mid_turn_is_refused_and_not_queued() {
    let (vault, end, mid_reply) = turn(true).await;
    assert_eq!(
        mid_reply, 1,
        "the user message was queued before the delete"
    );
    assert_eq!(
        queued_messages(&vault),
        1,
        "the reply to a deleted conversation is not queued"
    );
    assert_eq!(
        count(
            &vault,
            "SELECT COUNT(*) FROM agent_messages WHERE status = 'streaming'"
        ),
        0,
        "the refused reply leaves no stranded streaming row"
    );
    assert_eq!(ended(end), (TurnOutcome::Error, Some(GONE.to_owned())));
}

#[tokio::test]
async fn a_message_appended_after_the_delete_is_refused_and_not_queued() {
    let opened = open();
    pulled_delete(&opened.vault, opened.root(), &opened.conversation);
    for status in ["completed", "streaming"] {
        let refused = opened.store.records().append_message(&NewMessage {
            id: None,
            conversation_id: &opened.conversation,
            role: "user",
            content: &json!({ "role": "user", "data": { "text": "late" } }),
            attachments: &json!([]),
            tool_call_id: None,
            status,
        });
        assert!(
            matches!(&refused, Err(AgentError::ConversationGone(id)) if *id == opened.conversation),
            "{status}: {refused:?}"
        );
    }
    assert_eq!(queued_messages(&opened.vault), 0);
    assert_eq!(
        count(&opened.vault, "SELECT COUNT(*) FROM agent_messages"),
        0
    );
}

#[tokio::test]
async fn a_reply_to_a_live_conversation_is_written_and_queued() {
    let (vault, end, mid_reply) = turn(false).await;
    assert_eq!(mid_reply, 1);
    assert_eq!(queued_messages(&vault), 2);
    assert_eq!(
        count(
            &vault,
            "SELECT COUNT(*) FROM agent_messages WHERE status = 'completed'"
        ),
        2
    );
    assert_eq!(ended(end), (TurnOutcome::Completed, None));
}

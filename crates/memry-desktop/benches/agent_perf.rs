//! The agent's Performance budgets (Step 28, #3545): "`tools/list` answers in under 5 ms p99 and a
//! read call overhead (outside the tool body) under 2 ms p99 over 1000 calls; opening a
//! conversation of 500 messages loads in under 50 ms".
//!
//! - `tools/list` and `vault_read_note` go to the real [`McpServer`] and [`ToolRegistry`] over a
//!   loopback socket, from one keep-alive client as an agent CLI holds it. The host answers the
//!   read with a fixed 4 KB note and times its own body; the overhead row is each call's round
//!   trip minus that body: bearer, JSON-RPC, schema check, reply cut and rendering, and HTTP.
//! - Opening a conversation is `agent_load_conversation`'s store reads (`conversation`, then
//!   `messages`) of 500 sealed messages in a real `data.db` under the vault key. The Tauri
//!   command's mapping to `MessageView` and its IPC answer are not timed.
//!
//! `cargo bench -p memry-desktop --bench agent_perf`.

#[path = "../tests/device_key/mod.rs"]
mod device_key;

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use async_trait::async_trait;
use memry_core::api::vault::Vault;
use memry_core::seams::secure_store::SecureStoreKey;
use memry_desktop::agent::mcp::{
    CallContext, McpServer, ToolError, ToolRegistry, ToolReply, VaultToolHost, catalog,
};
use memry_desktop::agent::store::gate::EntitlementGate;
use memry_desktop::agent::store::{AgentStore, NewConversation, NewMessage, StoreParts};
use memry_desktop::session::at_rest_key::AtRestKeys;
use serde_json::{Value, json};
use tokio::sync::{broadcast, watch};

const CALLS: usize = 1_000;
const WARM_UP: usize = 100;
const MESSAGES: usize = 500;
const OPENS: usize = 200;

/// The p50, p95 and p99 of `samples`, nearest rank.
fn percentiles(mut samples: Vec<Duration>) -> [Duration; 3] {
    samples.sort_unstable();
    let at = |pct: usize| samples[(samples.len() * pct).div_ceil(100).max(1) - 1];
    [at(50), at(95), at(99)]
}

fn ms(duration: Duration) -> f64 {
    duration.as_secs_f64() * 1000.0
}

/// The process's user and system CPU time, client and server threads together; `None` off unix.
fn cpu_time() -> Option<Duration> {
    #[cfg(unix)]
    {
        let mut usage = std::mem::MaybeUninit::<libc::rusage>::zeroed();
        // SAFETY: `getrusage` fills the struct it is given.
        let usage = unsafe {
            assert_eq!(libc::getrusage(libc::RUSAGE_SELF, usage.as_mut_ptr()), 0);
            usage.assume_init()
        };
        let of = |t: libc::timeval| {
            Duration::from_secs(t.tv_sec as u64) + Duration::from_micros(t.tv_usec as u64)
        };
        Some(of(usage.ru_utime) + of(usage.ru_stime))
    }
    #[cfg(not(unix))]
    None
}

/// The CPU time `calls` calls took each, on average, when `cpu_time` can tell.
fn cpu_per_call(step: &str, calls: usize, before: Option<Duration>, after: Option<Duration>) {
    if let (Some(before), Some(after)) = (before, after) {
        let per_call = (after - before) / u32::try_from(calls).unwrap();
        println!("  {step}: {:.3} ms CPU per call", ms(per_call));
    }
}

fn row(step: &str, calls: usize, samples: Vec<Duration>, budget: &str) {
    let [p50, p95, p99] = percentiles(samples);
    println!(
        "{step:<40} {calls:>6} {:>9.3} {:>9.3} {:>9.3}  {budget}",
        ms(p50),
        ms(p95),
        ms(p99)
    );
}

/// A markdown body of about 4 KB, the size of a typical note.
fn note_markdown() -> String {
    let paragraph = "The relaunch plan moves the beta to the first week of the month, after the \
                     sync server migration lands and the import budget is met on real vaults. ";
    let mut text = String::from("# Relaunch plan\n\n");
    while text.len() < 4_096 {
        text.push_str(paragraph);
        text.push_str("\n\n- [ ] confirm the date\n- [x] draft the announcement\n\n");
    }
    text
}

/// Answers `vault_read_note` with one note and records how long each answer took to build.
struct NoteHost {
    reply: ToolReply,
    bodies: Mutex<Vec<Duration>>,
}

#[async_trait]
impl VaultToolHost for NoteHost {
    async fn call(&self, tool: &str, _: Value, _: &CallContext) -> Result<ToolReply, ToolError> {
        let started = Instant::now();
        assert_eq!(tool, "vault_read_note");
        let reply = self.reply.clone();
        self.bodies.lock().unwrap().push(started.elapsed());
        Ok(reply)
    }
}

async fn post(client: &reqwest::Client, url: &str, token: &str, body: &str) -> String {
    let resp = client
        .post(url)
        .bearer_auth(token)
        .header("Content-Type", "application/json")
        .header("Accept", "application/json, text/event-stream")
        .body(body.to_owned())
        .send()
        .await
        .expect("the MCP request");
    assert_eq!(resp.status(), 200);
    resp.text().await.expect("the MCP answer")
}

/// The JSON-RPC result of a stateless streamable HTTP answer (one SSE `data:` line).
fn rpc_result(sse: &str) -> Value {
    let data = sse
        .lines()
        .filter_map(|line| line.strip_prefix("data:"))
        .find(|data| !data.trim().is_empty())
        .unwrap_or_else(|| panic!("no data line in {sse}"));
    let message: Value = serde_json::from_str(data.trim()).expect("a JSON-RPC message");
    message["result"].clone()
}

fn mcp(runtime: &tokio::runtime::Runtime) {
    let note = json!({
        "id": "note-1",
        "title": "Relaunch plan",
        "content_markdown": note_markdown(),
        "tags": ["launch", "beta"],
        "folder_path": "Projects/Launch",
        "frontmatter": { "status": "draft" }
    });
    let host = Arc::new(NoteHost {
        reply: ToolReply::new(note),
        bodies: Mutex::default(),
    });
    let registry = Arc::new(ToolRegistry::new(host.clone()));
    let (list, read, cpu, in_process) = runtime.block_on(async {
        let server = McpServer::start(registry.clone()).unwrap();
        let (url, token) = (format!("{}/mcp", server.url()), server.token());
        let client = memry_desktop::http::builder().no_proxy().build().unwrap();
        let list_body = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }).to_string();
        let read_body = json!({
            "jsonrpc": "2.0", "id": 2, "method": "tools/call",
            "params": { "name": "vault_read_note", "arguments": { "id": "note-1" } }
        })
        .to_string();

        let tools = rpc_result(&post(&client, &url, &token, &list_body).await);
        let listed = tools["tools"].as_array().expect("the tool list").len();
        assert_eq!(listed, catalog().tools().count(), "every tool is listed");
        let read = rpc_result(&post(&client, &url, &token, &read_body).await);
        assert_eq!(read["structuredContent"]["id"], "note-1", "{read}");
        for _ in 0..WARM_UP {
            post(&client, &url, &token, &list_body).await;
            post(&client, &url, &token, &read_body).await;
        }

        let mut cpu = [cpu_time(), None, None];
        let mut list = Vec::with_capacity(CALLS);
        for _ in 0..CALLS {
            let started = Instant::now();
            post(&client, &url, &token, &list_body).await;
            list.push(started.elapsed());
        }
        cpu[1] = cpu_time();
        host.bodies.lock().unwrap().clear();
        let mut read = Vec::with_capacity(CALLS);
        for _ in 0..CALLS {
            let started = Instant::now();
            post(&client, &url, &token, &read_body).await;
            read.push(started.elapsed());
        }
        cpu[2] = cpu_time();
        server.stop().await;

        // The built-in engine's path: the same registry call in process, no HTTP.
        let Value::Object(args) = json!({ "id": "note-1" }) else {
            unreachable!()
        };
        let ctx = CallContext::default();
        let mut in_process = Vec::with_capacity(CALLS);
        for _ in 0..CALLS {
            let args = Some(args.clone());
            let started = Instant::now();
            let result = registry.call("vault_read_note", args, &ctx).await;
            in_process.push(started.elapsed());
            assert_ne!(result.is_error, Some(true));
        }
        (list, read, cpu, in_process)
    });
    let in_process_bodies = host.bodies.lock().unwrap().split_off(CALLS);
    let bodies = host.bodies.lock().unwrap().clone();
    assert_eq!(bodies.len(), CALLS, "one body per timed call");
    let overhead = read
        .iter()
        .zip(&bodies)
        .map(|(call, body)| call.saturating_sub(*body))
        .collect();
    row("tools/list round trip", CALLS, list, "p99 < 5 ms");
    row("vault_read_note overhead", CALLS, overhead, "p99 < 2 ms");
    row("vault_read_note tool body", CALLS, bodies, "-");
    let in_process = in_process
        .iter()
        .zip(&in_process_bodies)
        .map(|(call, body)| call.saturating_sub(*body))
        .collect();
    row(
        "vault_read_note overhead, in process",
        CALLS,
        in_process,
        "-",
    );
    cpu_per_call("tools/list", CALLS, cpu[0], cpu[1]);
    cpu_per_call("vault_read_note", CALLS, cpu[1], cpu[2]);
}

fn message_text(i: usize) -> String {
    let sentence = "Here is the next step of the plan, with the reasons and the notes it touches. ";
    sentence.repeat(4 + i % 12)
}

fn conversation_open(runtime: &tokio::runtime::Runtime) {
    let keychain = device_key::with_device_key();
    keychain
        .set(SecureStoreKey::MasterKey, vec![9u8; 32])
        .unwrap();
    let keys = AtRestKeys::new(keychain);
    let dir = tempfile::tempdir().unwrap();
    let core = dir.path().join("vault").join(".memry").join("core");
    std::fs::create_dir_all(&core).unwrap();
    let (paid, _) = watch::channel(false);
    let (recovered, _) = broadcast::channel::<()>(4);
    let open_store = || {
        let vault =
            Arc::new(Vault::open("v1".into(), core.to_string_lossy().into_owned()).unwrap());
        let _entered = runtime.enter();
        let store = AgentStore::open(
            StoreParts {
                vault: Arc::clone(&vault),
                vault_id: "v1".to_owned(),
                keys: Arc::clone(&keys),
                device_id: "device-a".to_owned(),
                gate: EntitlementGate::new(paid.subscribe()),
                keychain_recovered: recovered.subscribe(),
                vault_recovery: Arc::new(|_| {}),
            },
            runtime.handle(),
        );
        assert!(store.history_persisted(), "the store is on disk");
        (vault, store)
    };

    let (vault, store) = open_store();
    let conversation = store
        .records()
        .create_conversation(&NewConversation {
            vault_id: "v1",
            title: "Relaunch plan",
            backend: "claude_cli",
            backend_model: None,
        })
        .unwrap();
    let attachments = Value::Array(Vec::new());
    let mut seeded_bytes = 0;
    for i in 0..MESSAGES {
        let role = if i % 2 == 0 { "user" } else { "assistant" };
        let content = json!({ "role": role, "data": { "text": message_text(i) } });
        seeded_bytes += content.to_string().len();
        store
            .records()
            .append_message(&NewMessage {
                id: None,
                conversation_id: &conversation.id,
                role,
                content: &content,
                attachments: &attachments,
                tool_call_id: None,
                status: "completed",
            })
            .unwrap();
    }
    drop(store);
    drop(vault);

    let load = |store: &AgentStore| {
        let records = store.records();
        let found = records.conversation(&conversation.id).unwrap();
        assert!(found.is_some(), "the conversation");
        let messages = records.messages(&conversation.id).unwrap();
        assert_eq!(messages.len(), MESSAGES);
    };
    let (_vault, store) = open_store();
    let started = Instant::now();
    load(&store);
    let first = started.elapsed();
    let mut opens = Vec::with_capacity(OPENS);
    for _ in 0..OPENS {
        let started = Instant::now();
        load(&store);
        opens.push(started.elapsed());
    }
    println!(
        "{:<40} {:>6} {:>9.3}  < 50 ms",
        "open 500 messages, first after reopen",
        1,
        ms(first)
    );
    row("open 500 messages", OPENS, opens, "< 50 ms");
    println!("  ({MESSAGES} sealed messages, {seeded_bytes} bytes of content JSON)");
}

fn main() {
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap();
    println!(
        "\nagent_perf: {CALLS} calls after {WARM_UP} warm-up, {OPENS} opens; nearest-rank percentiles"
    );
    println!(
        "{:<40} {:>6} {:>9} {:>9} {:>9}  budget",
        "step", "calls", "p50 ms", "p95 ms", "p99 ms"
    );
    mcp(&runtime);
    conversation_open(&runtime);
}

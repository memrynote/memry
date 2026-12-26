//! The stdio to HTTP bridge between the Antigravity CLI and the vault MCP server: the port of
//! `cli/agy-mcp-bridge.ts`, run by the app executable as `<app> --mcp-bridge`, the entry
//! [`super::agy_config`] writes into agy's `mcp_config.json`. Other programs (agy, and a user's
//! own agy session reading the same file) launch it, so the flag and its stdio behaviour are a
//! shipped contract.
//!
//! agy's config is static and its header values are not environment-expanded, but an stdio MCP
//! child inherits the environment of the `agy` process the app spawns. So the turn's server,
//! bearer and capability arrive here as `MEMRY_MCP_URL`, `MEMRY_AGENT_TOKEN`,
//! `MEMRY_AGENT_TURN` and `MEMRY_AGENT_WINDOW`, and nothing secret is written to disk.

use serde_json::{Value, json};
use tokio::io::{AsyncBufRead, AsyncBufReadExt as _, AsyncWrite, AsyncWriteExt as _};

/// Where one bridge process forwards to. An empty variable counts as unset, as in Electron.
#[derive(Debug, Clone, Default)]
pub struct BridgeTarget {
    pub url: Option<String>,
    pub bearer: Option<String>,
    pub write_grant: Option<String>,
    pub window_id: Option<String>,
}

impl BridgeTarget {
    pub fn from_env() -> Self {
        let var = |name| std::env::var(name).ok().filter(|value| !value.is_empty());
        Self {
            url: var("MEMRY_MCP_URL"),
            bearer: var("MEMRY_AGENT_TOKEN"),
            write_grant: var("MEMRY_AGENT_TURN"),
            window_id: var("MEMRY_AGENT_WINDOW"),
        }
    }
}

/// `<app> --mcp-bridge`: relays stdin to the server until stdin closes. Its stdout carries
/// JSON-RPC only; failures go to stderr.
pub fn run_mcp_bridge() -> i32 {
    let runtime = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(error) => {
            eprintln!("memry mcp bridge: {error}");
            return 1;
        }
    };
    let target = BridgeTarget::from_env();
    let stdin = tokio::io::BufReader::new(tokio::io::stdin());
    match runtime.block_on(relay(&target, stdin, tokio::io::stdout())) {
        Ok(()) => 0,
        Err(error) => {
            eprintln!("memry mcp bridge: {error}");
            1
        }
    }
}

/// Forwards each JSON-RPC line of `input` and writes the replies to `output`, one JSON message
/// per line. Strictly in order: the MCP client pipelines requests, and an out-of-order
/// `initialize` reply makes it abort the handshake (`agy-mcp-bridge.ts:143-150`).
pub async fn relay(
    target: &BridgeTarget,
    mut input: impl AsyncBufRead + Unpin,
    mut output: impl AsyncWrite + Unpin,
) -> std::io::Result<()> {
    // reqwest's TLS stack refuses to build without a provider, even for plain HTTP.
    let _already_installed = rustls::crypto::ring::default_provider().install_default();
    // Loopback only: a system proxy must not see the bearer or carry the request.
    let client = reqwest::Client::builder()
        .no_proxy()
        .build()
        .map_err(std::io::Error::other)?;
    let mut line = String::new();
    loop {
        line.clear();
        if input.read_line(&mut line).await? == 0 {
            return Ok(());
        }
        match handle(&client, target, &line).await {
            Reply::Messages(messages) => {
                for message in messages {
                    write(&mut output, &message).await?;
                }
            }
            Reply::Stream(response) => relay_sse(response, &mut output).await?,
        }
    }
}

/// What answers one line: messages, or an event stream relayed frame by frame as it arrives.
enum Reply {
    Messages(Vec<Value>),
    Stream(reqwest::Response),
}

async fn write(output: &mut (impl AsyncWrite + Unpin), message: &Value) -> std::io::Result<()> {
    let mut text = message.to_string();
    text.push('\n');
    output.write_all(text.as_bytes()).await?;
    output.flush().await
}

/// `createBridge(...).handle`: the messages that answer one line.
async fn handle(client: &reqwest::Client, target: &BridgeTarget, line: &str) -> Reply {
    let line = line.trim();
    if line.is_empty() {
        return Reply::Messages(Vec::new());
    }
    let Ok(payload) = serde_json::from_str::<Value>(line) else {
        return Reply::Messages(vec![
            json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32700, "message": "Parse error" } }),
        ]);
    };
    let id = payload.get("id").filter(|id| !id.is_null()).cloned();
    forward(client, target, &payload, id).await
}

/// A `-32000` error for a request; a notification (no id) expects no reply at all.
fn error(id: Option<Value>, message: String) -> Reply {
    Reply::Messages(
        id.map(|id| json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32000, "message": message } }))
            .into_iter()
            .collect(),
    )
}

/// `forward` (`agy-mcp-bridge.ts:44-93`). The server runs the stateless Streamable HTTP
/// transport, so each message is its own POST, answered by a JSON body or an event stream.
async fn forward(
    client: &reqwest::Client,
    target: &BridgeTarget,
    payload: &Value,
    id: Option<Value>,
) -> Reply {
    let (Some(url), Some(bearer)) = (&target.url, &target.bearer) else {
        return error(
            id,
            "Memry is not running an agent turn, so its vault tools are unavailable in this session."
                .to_owned(),
        );
    };
    let mut request = client
        .post(url)
        .header("content-type", "application/json")
        .header("accept", "application/json, text/event-stream")
        .header("authorization", format!("Bearer {bearer}"))
        .body(payload.to_string());
    if let Some(grant) = &target.write_grant {
        request = request.header("x-memry-turn", grant);
    }
    if let Some(window) = &target.window_id {
        request = request.header("x-memry-window", window);
    }
    let response = match request.send().await {
        Ok(response) => response,
        Err(failure) => return error(id, format!("Could not reach Memry: {failure}")),
    };
    if !response.status().is_success() {
        return error(
            id,
            format!("Memry responded {}", response.status().as_u16()),
        );
    }
    let event_stream = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.contains("text/event-stream"));
    if event_stream {
        return Reply::Stream(response);
    }
    let text = response.text().await.unwrap_or_default();
    let text = text.trim();
    if text.is_empty() {
        return Reply::Messages(Vec::new());
    }
    match serde_json::from_str(text) {
        Ok(message) => Reply::Messages(vec![message]),
        Err(_) => error(id, "Memry returned a malformed MCP response".to_owned()),
    }
}

/// `relaySse`: writes every `data:` frame as it arrives. A frame that does not parse is skipped,
/// not worth ending the session over; a line not ended by a newline is dropped, as in Electron.
async fn relay_sse(
    mut response: reqwest::Response,
    output: &mut (impl AsyncWrite + Unpin),
) -> std::io::Result<()> {
    let mut buffer = Vec::new();
    while let Ok(Some(chunk)) = response.chunk().await {
        buffer.extend_from_slice(&chunk);
        while let Some(end) = buffer.iter().position(|byte| *byte == b'\n') {
            let line: Vec<u8> = buffer.drain(..=end).collect();
            let line = String::from_utf8_lossy(&line);
            let Some(data) = line.trim_end().strip_prefix("data:") else {
                continue;
            };
            if let Ok(message) = serde_json::from_str::<Value>(data.trim()) {
                write(output, &message).await?;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "agy_bridge_tests.rs"]
mod tests;

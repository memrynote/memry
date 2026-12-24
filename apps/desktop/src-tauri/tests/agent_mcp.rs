//! The Agent MCP panel of Settings through the IPC the renderer calls (#3545), on a mock app over
//! a real vault and the real loopback server: `agent_mcp_get_status` starts the vault's agent and
//! answers Electron's `{ url, token, toolCount }`, `agent_mcp_rotate_token` swaps the bearer the
//! server accepts, and without a vault or a server both answer as Electron's handlers.

use memry_desktop::agent::mcp::McpEndpoint;
use serde_json::{Value, json};

use crate::agent_backends::health;
use crate::agent_chat::{Chat, chat_with};

/// A chat whose agents serve their registry on a loopback MCP server, as the app's do.
fn served() -> Chat {
    chat_with(|service, _| {
        service.serve_mcp(tauri::async_runtime::handle().inner().clone());
        None
    })
}

fn endpoint(status: &Value) -> McpEndpoint {
    let [url, token] = ["url", "token"].map(|name| status[name].as_str().unwrap().to_owned());
    McpEndpoint { url, token }
}

/// The tools Electron's server lists: every entry of the shared tool contract.
fn contract_tool_count() -> u64 {
    let file = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../packages/contracts/test-vectors/agent-mcp/tools.json"
    );
    let tools: Value = serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
    tools["tools"].as_array().unwrap().len() as u64
}

#[test]
fn get_status_starts_the_agent_and_reports_its_running_server() {
    let chat = served();
    let status = chat.invoke("agent_mcp_get_status", json!({})).unwrap();

    let url = status["url"].as_str().unwrap();
    assert!(url.starts_with("http://127.0.0.1:"), "{url}");
    assert!(!url.ends_with("/mcp"), "the base URL, as Electron's: {url}");
    assert!(!status["token"].as_str().unwrap().is_empty());
    assert_eq!(status["toolCount"].as_u64(), Some(contract_tool_count()));
    assert_eq!(health(&endpoint(&status)), Some(200));

    let again = chat.invoke("agent_mcp_get_status", json!({})).unwrap();
    assert_eq!(again, status, "the same server answers every call");
}

#[test]
fn rotate_token_swaps_the_bearer_the_server_accepts() {
    let chat = served();
    let before = chat.invoke("agent_mcp_get_status", json!({})).unwrap();

    let rotated = chat.invoke("agent_mcp_rotate_token", json!({})).unwrap();

    assert_eq!(rotated["url"], before["url"]);
    assert_eq!(rotated["toolCount"], before["toolCount"]);
    assert_ne!(rotated["token"], before["token"]);
    assert_eq!(
        health(&endpoint(&before)),
        Some(401),
        "the old bearer is refused"
    );
    assert_eq!(health(&endpoint(&rotated)), Some(200));
    let after = chat.invoke("agent_mcp_get_status", json!({})).unwrap();
    assert_eq!(after, rotated);
}

#[test]
fn without_a_vault_the_status_is_stopped_and_rotation_fails() {
    let chat = served();
    chat.mocked.session().close();

    let status = chat.invoke("agent_mcp_get_status", json!({})).unwrap();
    assert_eq!(
        status,
        json!({ "url": null, "token": null, "toolCount": 0 })
    );

    let rotated = chat
        .invoke("agent_mcp_rotate_token", json!({}))
        .unwrap_err();
    assert_eq!(rotated["code"], "agent_unavailable");
    assert_eq!(rotated["message"], "No vault is open");
}

#[test]
fn an_agent_without_a_server_reports_stopped_and_cannot_rotate() {
    let chat = chat_with(|_, _| None);

    let status = chat.invoke("agent_mcp_get_status", json!({})).unwrap();
    assert_eq!(
        status,
        json!({ "url": null, "token": null, "toolCount": 0 })
    );

    let rotated = chat
        .invoke("agent_mcp_rotate_token", json!({}))
        .unwrap_err();
    assert_eq!(rotated["code"], "agent_mcp_not_running");
    assert_eq!(rotated["message"], "Agent MCP server not running");
}

//! Ported from `cli/__tests__/agy-mcp-bridge.test.ts`, over a real loopback HTTP server.

use std::sync::{Arc, Mutex};

use axum::Router;
use axum::http::{HeaderMap, StatusCode, header::CONTENT_TYPE};
use axum::response::{IntoResponse as _, Response};
use axum::routing::post;
use serde_json::{Value, json};

use super::*;

type Captured = Arc<Mutex<Vec<(HeaderMap, String)>>>;

/// A server at `<url>/mcp` that records each request and answers it with `reply()`.
async fn server(reply: fn() -> Response) -> (String, Captured) {
    let captured: Captured = Arc::default();
    let seen = Arc::clone(&captured);
    let app = Router::new().route(
        "/mcp",
        post(move |headers: HeaderMap, body: String| {
            let seen = Arc::clone(&seen);
            async move {
                seen.lock().unwrap().push((headers, body));
                reply()
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/mcp", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (url, captured)
}

fn target(url: &str, bearer: &str) -> BridgeTarget {
    BridgeTarget {
        url: Some(url.to_owned()),
        bearer: Some(bearer.to_owned()),
        ..BridgeTarget::default()
    }
}

/// Relays `input` and returns every line written to stdout, parsed.
async fn bridge(target: &BridgeTarget, input: &str) -> Vec<Value> {
    let mut output = Vec::new();
    relay(target, input.as_bytes(), &mut output).await.unwrap();
    String::from_utf8(output)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}

fn header<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name).map(|value| value.to_str().unwrap())
}

#[tokio::test]
async fn carries_the_turn_credentials_as_headers_and_relays_a_json_reply() {
    let (url, captured) = server(|| {
        (
            [(CONTENT_TYPE, "application/json")],
            json!({ "jsonrpc": "2.0", "id": 1, "result": { "tools": [] } }).to_string(),
        )
            .into_response()
    })
    .await;
    let target = BridgeTarget {
        write_grant: Some("turn-grant-1".to_owned()),
        window_id: Some("window-1".to_owned()),
        ..target(&url, "session-token")
    };

    let written = bridge(
        &target,
        "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/list\"}\n",
    )
    .await;

    let captured = captured.lock().unwrap();
    let (headers, body) = &captured[0];
    assert_eq!(
        header(headers, "authorization"),
        Some("Bearer session-token")
    );
    assert_eq!(header(headers, "x-memry-turn"), Some("turn-grant-1"));
    assert_eq!(header(headers, "x-memry-window"), Some("window-1"));
    assert_eq!(
        serde_json::from_str::<Value>(body).unwrap(),
        json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" })
    );
    assert_eq!(
        written,
        [json!({ "jsonrpc": "2.0", "id": 1, "result": { "tools": [] } })]
    );
}

#[tokio::test]
async fn relays_every_frame_of_an_sse_reply() {
    let (url, _) = server(|| {
        let body = format!(
            "event: message\ndata: {}\n\ndata: {}\n\ndata: not json\n\n",
            json!({ "jsonrpc": "2.0", "id": 2, "result": { "ok": true } }),
            json!({ "jsonrpc": "2.0", "method": "notifications/x" })
        );
        ([(CONTENT_TYPE, "text/event-stream")], body).into_response()
    })
    .await;

    let written = bridge(
        &target(&url, "session-token"),
        "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\"}\n",
    )
    .await;

    assert_eq!(
        written,
        [
            json!({ "jsonrpc": "2.0", "id": 2, "result": { "ok": true } }),
            json!({ "jsonrpc": "2.0", "method": "notifications/x" }),
        ]
    );
}

#[tokio::test]
async fn omits_the_write_grant_header_when_the_run_has_none() {
    let (url, captured) = server(|| StatusCode::ACCEPTED.into_response()).await;

    let written = bridge(
        &target(&url, "session-token"),
        "{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"ping\"}\n",
    )
    .await;

    assert_eq!(header(&captured.lock().unwrap()[0].0, "x-memry-turn"), None);
    assert!(written.is_empty());
}

#[tokio::test]
async fn answers_with_an_explanation_when_no_turn_is_running() {
    let written = bridge(
        &BridgeTarget::default(),
        "{\"jsonrpc\":\"2.0\",\"id\":4,\"method\":\"tools/list\"}\n",
    )
    .await;

    assert_eq!(
        written,
        [json!({
            "jsonrpc": "2.0",
            "id": 4,
            "error": {
                "code": -32000,
                "message": "Memry is not running an agent turn, so its vault tools are unavailable in this session."
            }
        })]
    );
}

#[tokio::test]
async fn stays_silent_for_a_notification_it_cannot_forward() {
    let written = bridge(
        &BridgeTarget::default(),
        "{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}\n\n",
    )
    .await;

    assert!(written.is_empty());
}

#[tokio::test]
async fn reports_an_http_failure_as_a_json_rpc_error() {
    let (url, _) = server(|| {
        (
            StatusCode::UNAUTHORIZED,
            [(CONTENT_TYPE, "application/json")],
            "{\"error\":\"unauthorized\"}",
        )
            .into_response()
    })
    .await;

    let written = bridge(
        &target(&url, "stale"),
        "{\"jsonrpc\":\"2.0\",\"id\":5,\"method\":\"tools/list\"}\n",
    )
    .await;

    assert_eq!(
        written,
        [
            json!({ "jsonrpc": "2.0", "id": 5, "error": { "code": -32000, "message": "Memry responded 401" } })
        ]
    );
}

#[tokio::test]
async fn reports_a_malformed_reply() {
    let (url, _) = server(|| ([(CONTENT_TYPE, "application/json")], "{nope").into_response()).await;

    let written = bridge(
        &target(&url, "session-token"),
        "{\"jsonrpc\":\"2.0\",\"id\":7,\"method\":\"tools/list\"}\n",
    )
    .await;

    assert_eq!(
        written[0]["error"]["message"],
        "Memry returned a malformed MCP response"
    );
}

#[tokio::test]
async fn reports_an_unreachable_app_instead_of_exiting() {
    let written = bridge(
        &target("http://127.0.0.1:1/mcp", "session-token"),
        "{\"jsonrpc\":\"2.0\",\"id\":6,\"method\":\"tools/list\"}\n",
    )
    .await;

    assert_eq!(written.len(), 1);
    assert_eq!(written[0]["id"], 6);
    assert_eq!(written[0]["error"]["code"], -32000);
    let message = written[0]["error"]["message"].as_str().unwrap();
    assert!(message.starts_with("Could not reach Memry: "), "{message}");
}

#[tokio::test]
async fn reports_an_unparseable_line_as_a_parse_error_and_keeps_going() {
    let written = bridge(
        &BridgeTarget::default(),
        "not json\n{\"jsonrpc\":\"2.0\",\"id\":8,\"method\":\"ping\"}",
    )
    .await;

    assert_eq!(
        written[0],
        json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32700, "message": "Parse error" } })
    );
    assert_eq!(written[1]["id"], 8);
}

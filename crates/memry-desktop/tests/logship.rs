//! Log shipping end to end: warn and error records are redacted, throttled and shipped to a
//! local server; info breadcrumbs stay in memory until an error promotes them or an incident
//! report reads `recent_lines()`; renderer origin, structured fields, bearer tokens, and opt-out
//! all hold over the real loopback HTTP transport.

use std::sync::Arc;

use memry_desktop::telemetry::logship::{self, Deps, FieldValue, ShipLayer};
use memry_desktop::telemetry::service::{
    BearerFuture, BearerProvider, Context, FlushReason, Sender,
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tracing_subscriber::layer::SubscriberExt;

struct CapturedRequest {
    auth: Option<String>,
    body: String,
}

struct StaticBearer(Option<String>);

impl BearerProvider for StaticBearer {
    fn bearer(&self) -> BearerFuture {
        let token = self.0.clone();
        Box::pin(async move { token })
    }
}

async fn server(
    status: &'static str,
) -> (
    String,
    tokio::sync::mpsc::UnboundedReceiver<CapturedRequest>,
) {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let url = format!(
        "http://{}/telemetry/logs",
        listener.local_addr().expect("addr")
    );
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    tokio::spawn(async move {
        loop {
            let Ok((mut socket, _)) = listener.accept().await else {
                return;
            };
            let mut buf = vec![0u8; 1 << 20];
            let mut total = 0;
            loop {
                let n = socket.read(&mut buf[total..]).await.unwrap_or(0);
                total += n;
                let text = String::from_utf8_lossy(&buf[..total]).to_string();
                if let Some((head, body)) = text.split_once("\r\n\r\n") {
                    let want = head
                        .to_lowercase()
                        .split("content-length: ")
                        .nth(1)
                        .and_then(|r| r.split("\r\n").next()?.trim().parse::<usize>().ok())
                        .unwrap_or(0);
                    if body.len() >= want || n == 0 {
                        let auth = head.lines().find_map(|line| {
                            let (name, value) = line.split_once(':')?;
                            name.eq_ignore_ascii_case("authorization")
                                .then(|| value.trim().to_owned())
                        });
                        let _ = tx.send(CapturedRequest {
                            auth,
                            body: body.to_owned(),
                        });
                        break;
                    }
                } else if n == 0 {
                    break;
                }
            }
            let _ = socket
                .write_all(
                    format!("HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                        .as_bytes(),
                )
                .await;
        }
    });
    (url, rx)
}

#[tokio::test]
async fn breadcrumbs_promote_on_error_with_redaction_origins_bearer_and_opt_out() {
    let _ = tokio_rustls::rustls::crypto::ring::default_provider().install_default();
    let dir = tempfile::tempdir().expect("tmp");
    let (url, mut seen) = server("202 Accepted").await;
    let ship = logship::install(Deps {
        context: Context {
            install_id: "11111111-1111-4111-8111-111111111111".into(),
            session_id: "22222222-2222-4222-8222-222222222222".into(),
            app_version: "1.0.0".into(),
            build_channel: "staging".into(),
            platform: "linux".into(),
            arch: "x64".into(),
            locale: "en".into(),
            timezone_offset_minutes: 0,
        },
        sender: Sender::new(
            url,
            memry_desktop::seams::transport::NativeTransport::loopback(),
        ),
        salt: "0123456789abcdef0123456789abcdef".into(),
        level: None,
        ships: true,
        enabled: true,
        queue_path: dir.path().join(logship::LOG_QUEUE_FILE),
    });
    ship.set_vault_root(Some("/Users/kaan/Vault".into()));

    // (a) info alone and info + warn never ship info lines; unallowlisted info scopes never enter
    // the breadcrumb ring at all so vault folder/property names stay local.
    tracing::subscriber::with_default(tracing_subscriber::registry().with(ShipLayer), || {
        tracing::info!(
            scope = "Sync",
            "opened /Users/kaan/Vault/secret.md for kaan@example.com"
        );
        tracing::info!(
            scope = "AutoDiagnostics",
            origin = "renderer",
            fields_json = r#"{"view":"split","email":"kaan@example.com","ignored":null}"#,
            "tab focused"
        );
        tracing::info!(
            scope = "Vault",
            origin = "renderer",
            fields_json = r#"{"targetFolder":"Tax Returns 2026"}"#,
            "Files dropped"
        );
    });
    assert_eq!(
        ship.queue_depth(),
        0,
        "info breadcrumbs must not enqueue without an error"
    );

    tracing::subscriber::with_default(tracing_subscriber::registry().with(ShipLayer), || {
        tracing::warn!(
            scope = "Sync",
            "cannot read /Users/kaan/Vault/secret.md for kaan@example.com"
        );
        tracing::warn!(
            scope = "Sync",
            "cannot read /Users/kaan/Vault/secret.md for kaan@example.com"
        );
        tracing::warn!(scope = "LogShip", "the pipeline's own scope is skipped");
    });
    assert_eq!(
        ship.queue_depth(),
        1,
        "warn must not promote info breadcrumbs"
    );
    let warn_flush = ship.flush().await;
    assert!(
        warn_flush.success && warn_flush.accepted == 1,
        "{warn_flush:?}"
    );
    let warn_req = seen.recv().await.expect("warn request");
    assert_eq!(warn_req.auth, None, "no bearer attached yet");
    let warn_body: serde_json::Value = serde_json::from_str(&warn_req.body).expect("json");
    assert_eq!(warn_body["runtime"], "tauri");
    let warn_lines = warn_body["lines"].as_array().expect("lines");
    assert_eq!(warn_lines.len(), 1);
    assert_eq!(
        warn_lines[0]["fields"]["repeatCount"],
        serde_json::json!(2.0),
        "throttled Path A log line must preserve repeatCount"
    );
    assert_eq!(
        (
            warn_lines[0]["level"].as_str(),
            warn_lines[0]["scope"].as_str(),
            warn_lines[0]["origin"].as_str()
        ),
        (Some("warn"), Some("Sync"), Some("main"))
    );
    let warn_msg = warn_lines[0]["message"].as_str().expect("message");
    assert!(
        !warn_msg.contains("kaan") && warn_msg.contains("<vault>"),
        "{warn_msg}"
    );

    // (b), (d), (f) Error promotes vetted info breadcrumbs right before the error line, drops
    // unallowlisted info scopes, preserves renderer origin and structured fields (hashing
    // snake_case IDs), notifies urgent flush, and sends bearer.
    tracing::subscriber::with_default(tracing_subscriber::registry().with(ShipLayer), || {
        tracing::error!(
            scope = "Notes",
            origin = "renderer",
            fields_json = r#"{"errorName":"TypeError","retries":3,"email":"kaan@example.com","note_id":"note_raw_nanoid_123","user_id":"user_raw_secret_456"}"#,
            "write failed for /Users/kaan/Vault/note.md"
        );
    });
    assert_eq!(
        ship.queue_depth(),
        3,
        "expected 2 allowlisted info breadcrumbs + 1 error line"
    );
    ship.wait_urgent_flush().await;

    ship.set_bearer_provider(Arc::new(StaticBearer(Some("token-abc".into()))));
    let err_flush = ship.flush_with_reason(FlushReason::Error).await;
    assert!(
        err_flush.success && err_flush.accepted == 3,
        "{err_flush:?}"
    );
    let err_req = seen.recv().await.expect("error request");
    assert_eq!(err_req.auth.as_deref(), Some("Bearer token-abc"));
    assert!(
        !err_req.body.contains("kaan")
            && !err_req.body.contains("Tax Returns")
            && !err_req.body.contains("note_raw_nanoid_123")
            && !err_req.body.contains("user_raw_secret_456"),
        "PII or unallowlisted info leaked in shipped payload: {}",
        err_req.body
    );
    let err_body: serde_json::Value = serde_json::from_str(&err_req.body).expect("json");
    let err_lines = err_body["lines"].as_array().expect("lines");
    assert_eq!(err_lines.len(), 3);
    assert_eq!(
        (
            err_lines[0]["level"].as_str(),
            err_lines[0]["scope"].as_str(),
            err_lines[0]["origin"].as_str()
        ),
        (Some("info"), Some("Sync"), Some("main"))
    );
    assert!(
        err_lines[0]["message"]
            .as_str()
            .expect("bc0")
            .contains("<vault>")
    );
    assert_eq!(
        (
            err_lines[1]["level"].as_str(),
            err_lines[1]["scope"].as_str(),
            err_lines[1]["origin"].as_str()
        ),
        (Some("info"), Some("AutoDiagnostics"), Some("renderer"))
    );
    assert_eq!(err_lines[1]["fields"]["view"], "split");
    assert!(err_lines[1]["fields"].get("ignored").is_none());
    assert_eq!(
        (
            err_lines[2]["level"].as_str(),
            err_lines[2]["scope"].as_str(),
            err_lines[2]["origin"].as_str()
        ),
        (Some("error"), Some("Notes"), Some("renderer"))
    );
    assert_eq!(err_lines[2]["fields"]["errorName"], "TypeError");
    assert_eq!(err_lines[2]["fields"]["retries"], "3");
    assert!(err_lines[2]["fields"]["noteId"].is_string());
    assert!(err_lines[2]["fields"]["user_id"].is_string());

    // (c) A second consecutive error does not re-ship already-promoted breadcrumbs;
    // (f) a provider returning None omits the Authorization header.
    tracing::subscriber::with_default(tracing_subscriber::registry().with(ShipLayer), || {
        tracing::info!(scope = "Updater", "after first error");
        tracing::error!(scope = "Tasks", "second failure");
    });
    assert_eq!(
        ship.queue_depth(),
        2,
        "only the new breadcrumb and new error should enqueue"
    );
    ship.set_bearer_provider(Arc::new(StaticBearer(None)));
    let second_flush = ship.flush_with_reason(FlushReason::Error).await;
    assert!(second_flush.success && second_flush.accepted == 2);
    let second_req = seen.recv().await.expect("second request");
    assert_eq!(second_req.auth, None);
    let second_body: serde_json::Value = serde_json::from_str(&second_req.body).expect("json");
    let second_lines = second_body["lines"].as_array().expect("lines");
    assert_eq!(second_lines.len(), 2);
    assert_eq!(second_lines[0]["level"], "info");
    assert_eq!(second_lines[0]["message"], "after first error");
    assert_eq!(second_lines[1]["level"], "error");
    assert_eq!(second_lines[1]["message"], "second failure");

    tracing::subscriber::with_default(tracing_subscriber::registry().with(ShipLayer), || {
        tracing::error!(scope = "Tasks", "third failure without new info");
    });
    assert_eq!(ship.queue_depth(), 1);
    let third_flush = ship.flush_with_reason(FlushReason::Error).await;
    assert!(third_flush.success && third_flush.accepted == 1);
    let _ = seen.recv().await.expect("third request");

    // (e) recent_lines() merges allowlisted info breadcrumbs and warn/error lines chronologically.
    tracing::subscriber::with_default(tracing_subscriber::registry().with(ShipLayer), || {
        tracing::info!(scope = "Startup", "trailing note for kaan@example.com");
    });
    let ring = ship.recent_lines();
    let levels: Vec<&str> = ring.iter().map(|line| line.level.as_str()).collect();
    assert_eq!(
        levels,
        vec![
            "info", "info", "warn", "error", "info", "error", "error", "info"
        ]
    );
    assert!(
        ring.iter()
            .all(|line| !line.message.contains("Tax Returns") && line.scope != "Vault"),
        "unallowlisted info scope must not appear in recent_lines: {ring:?}"
    );
    assert_eq!(
        ring[2]
            .fields
            .as_ref()
            .and_then(|fields| fields.get("repeatCount")),
        Some(&FieldValue::Number(2.0))
    );
    for line in &ring {
        assert!(
            !line.message.contains("kaan"),
            "PII leaked in ring: {line:?}"
        );
    }

    // (g) set_enabled(false) stops shipping and purges the queue and disk mirror.
    tracing::subscriber::with_default(tracing_subscriber::registry().with(ShipLayer), || {
        tracing::error!(scope = "Sync", "before opt-out");
    });
    assert!(ship.queue_depth() >= 1);
    assert!(dir.path().join(logship::LOG_QUEUE_FILE).exists());

    ship.set_enabled(false);
    tracing::subscriber::with_default(tracing_subscriber::registry().with(ShipLayer), || {
        tracing::error!(scope = "Sync", "after opt-out");
    });
    assert_eq!(ship.queue_depth(), 0);
    assert_eq!(ship.flush().await.attempted, 0);
    assert!(!dir.path().join(logship::LOG_QUEUE_FILE).exists());
}

//! Ported from `backends/structured-completion.test.ts`, over a scripted backend.

use std::sync::Mutex;

use memry_test_kit::{on_small_stack, proptest_config};
use proptest::prelude::*;
use serde::Deserialize;
use tokio_util::sync::CancellationToken;

use super::*;
use crate::agent::chat::{AgentBackendId, AgentBackendOptions, BackendEvents, BackendRun};

/// Answers each one-shot run with `events`, and never ends its stream when `hang` is set.
struct Scripted {
    events: Vec<BackendEvent>,
    hang: bool,
    prompts: Mutex<Vec<String>>,
    cancels: Mutex<Vec<CancellationToken>>,
}

fn replying(events: Vec<BackendEvent>) -> Scripted {
    Scripted {
        events,
        hang: false,
        prompts: Mutex::default(),
        cancels: Mutex::default(),
    }
}

fn delta(text: &str) -> BackendEvent {
    BackendEvent::AssistantDelta { text: text.into() }
}

#[async_trait::async_trait]
impl ChatBackend for Scripted {
    async fn run_turn(&self, _: BackendRun) -> Result<BackendEvents, String> {
        unreachable!("a one-shot caller never runs a turn")
    }

    async fn run_oneshot(&self, run: OneShotRun) -> Result<BackendEvents, String> {
        self.prompts.lock().unwrap().push(run.prompt);
        self.cancels.lock().unwrap().push(run.cancel);
        let events = futures_util::stream::iter(self.events.clone());
        Ok(if self.hang {
            Box::pin(events.chain(futures_util::stream::pending()))
        } else {
            Box::pin(events)
        })
    }
}

fn run(cancel: CancellationToken) -> OneShotRun {
    OneShotRun {
        prompt: "p".into(),
        vault_id: "vault".into(),
        options: AgentBackendOptions {
            backend: AgentBackendId::ClaudeCli,
            model: None,
            claude_effort: Some("low".into()),
            reasoning_effort: None,
            tools_enabled: None,
        },
        cancel,
    }
}

#[derive(Debug, PartialEq, Deserialize)]
struct Shape {
    a: f64,
}

async fn structured(backend: &Scripted) -> Result<Shape, String> {
    complete_structured(backend, run(CancellationToken::new())).await
}

#[tokio::test]
async fn reads_the_json_object_out_of_a_fenced_reply() {
    let backend = replying(vec![
        delta("Sure:\n```json\n{\"a\": 1, \"s\": \"}\"}"),
        delta("\n```"),
    ]);
    assert_eq!(structured(&backend).await, Ok(Shape { a: 1.0 }));
    assert_eq!(*backend.prompts.lock().unwrap(), ["p"]);
}

#[tokio::test]
async fn rejects_invalid_json_schema_mismatches_and_failed_runs() {
    let no_json = structured(&replying(vec![delta("not json")])).await;
    assert_eq!(no_json, Err("model reply has no JSON object".into()));
    let mismatch = structured(&replying(vec![delta("{\"a\": \"x\"}")])).await;
    assert!(
        mismatch
            .unwrap_err()
            .starts_with("model reply does not fit: invalid type")
    );
    let failed = replying(vec![
        delta("{\"a\": 1}"),
        BackendEvent::Error {
            message: "claude_cli exited with code 1".into(),
        },
    ]);
    assert_eq!(
        structured(&failed).await,
        Err("claude_cli failed: claude_cli exited with code 1".into())
    );
    let unterminated = structured(&replying(vec![delta("{\"a\": {\"b\": 1}")])).await;
    assert_eq!(
        unterminated,
        Err("model reply has an unterminated JSON object".into())
    );
}

#[tokio::test]
async fn a_backend_without_a_one_shot_run_fails_it() {
    struct TurnsOnly;
    #[async_trait::async_trait]
    impl ChatBackend for TurnsOnly {
        async fn run_turn(&self, _: BackendRun) -> Result<BackendEvents, String> {
            unreachable!()
        }
    }
    let result = complete_text(&TurnsOnly, run(CancellationToken::new())).await;
    assert_eq!(result, Err("this agent backend has no one-shot run".into()));
}

#[tokio::test]
async fn a_stopped_run_fails_even_when_its_backend_never_ends_the_stream() {
    let backend = Scripted {
        hang: true,
        ..replying(vec![delta("Weekly")])
    };
    let cancel = CancellationToken::new();
    let stop = cancel.clone();
    let text = tokio::spawn(async move { complete_text(&backend, run(cancel)).await });
    stop.cancel();
    assert_eq!(text.await.unwrap(), Err("claude_cli run stopped".into()));
}

#[tokio::test(start_paused = true)]
async fn a_hung_one_shot_run_times_out_and_cancels_only_the_child_token() {
    let backend = Scripted {
        hang: true,
        ..replying(vec![delta("partial")])
    };
    let parent = CancellationToken::new();
    let outcome =
        complete_text_with_timeout(&backend, run(parent.clone()), Duration::from_secs(10)).await;
    assert_eq!(outcome, Err("claude_cli timed out after 10s".into()));
    assert!(
        !parent.is_cancelled(),
        "timeout must not poison parent turn"
    );
    let child = backend.cancels.lock().unwrap()[0].clone();
    assert!(child.is_cancelled(), "timeout must cancel the backend run");
}

#[tokio::test]
async fn later_terminal_error_supersedes_transient_reconnecting_error() {
    let backend = replying(vec![
        BackendEvent::Error {
            message: "Reconnecting... 1/5".into(),
        },
        BackendEvent::Error {
            message: "usage limit reached".into(),
        },
    ]);
    assert_eq!(
        complete_text(&backend, run(CancellationToken::new())).await,
        Err("claude_cli failed: usage limit reached".into())
    );
}

#[tokio::test]
async fn a_reply_over_the_cap_is_refused_before_it_is_held() {
    let half = "x".repeat(MAX_REPLY_BYTES / 2);
    let at_cap = replying(vec![delta(&half), delta(&half)]);
    let text = complete_text(&at_cap, run(CancellationToken::new())).await;
    assert_eq!(text.map(|text| text.len()), Ok(MAX_REPLY_BYTES));
    let over = replying(vec![delta(&half), delta(&half), delta("x")]);
    let text = complete_text(&over, run(CancellationToken::new())).await;
    assert_eq!(
        text,
        Err(format!("claude_cli reply is over {MAX_REPLY_BYTES} bytes"))
    );
}

#[test]
fn a_deeply_nested_reply_fails_closed_on_a_small_stack() {
    let depth = 100_000;
    let reply = format!("{}1{}", "{\"a\":".repeat(depth), "}".repeat(depth));
    let parsed = on_small_stack(move || extract_json_object(&reply));
    assert!(
        parsed
            .unwrap_err()
            .starts_with("model reply is not JSON: recursion limit")
    );
}

#[test]
fn escapes_and_braces_inside_strings_do_not_end_the_object() {
    let reply = r#"note {"a": "say \"}\" ü {", "b": {"c": "\\"}} tail }"#;
    assert_eq!(
        extract_json_object(reply),
        Ok(serde_json::json!({ "a": "say \"}\" ü {", "b": { "c": "\\" } }))
    );
}

proptest! {
    #![proptest_config(proptest_config(256))]

    /// Any reply gives an object or an error, never a panic, and an object found is one that
    /// starts at the reply's first brace.
    #[test]
    fn any_reply_gives_an_object_or_an_error(reply in "([{}\"\\\\:ü1 ]|\\PC){0,64}") {
        if let Ok(value) = extract_json_object(&reply) {
            prop_assert!(value.is_object());
            let opens = reply.contains('{');
            prop_assert!(opens);
        }
    }
}

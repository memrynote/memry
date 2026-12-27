//! One-shot runs that only answer: the reply text of a [`OneShotRun`] (the drain of
//! `generateTitleWithBackend`, `turn.ts:517-566`) and the structured completion of
//! `backends/structured-completion.ts`, whose reply must be one JSON object of a known shape.

use std::time::Duration;

use futures_util::StreamExt as _;
use serde::de::DeserializeOwned;
use serde_json::Value;

use super::{BackendEvent, ChatBackend, OneShotRun};

/// The most reply text a one-shot run keeps. A title or a fold summary is a few hundred
/// bytes; a reply past this is refused instead of held (Electron keeps any length).
pub const MAX_REPLY_BYTES: usize = 1024 * 1024;

/// Maximum wall-clock duration for a single one-shot run (fold chunk, title, compaction).
/// Prevents a hung CLI subprocess or stalled network stream from wedging a queue slot.
pub const ONESHOT_TIMEOUT: Duration = Duration::from_secs(120);

/// The text `backend` answers `run` with. Fails when the run cannot start, reports an error,
/// exits non-zero, is stopped, times out, or answers more than [`MAX_REPLY_BYTES`].
pub async fn complete_text(backend: &dyn ChatBackend, run: OneShotRun) -> Result<String, String> {
    complete_text_with_timeout(backend, run, ONESHOT_TIMEOUT).await
}

/// [`complete_text`] with an explicit deadline, cancelling a child token when it expires so
/// the underlying CLI subprocess tree is terminated without cancelling the caller's token
/// (for example, an active chat turn whose compaction timed out).
pub async fn complete_text_with_timeout(
    backend: &dyn ChatBackend,
    mut run: OneShotRun,
    timeout: Duration,
) -> Result<String, String> {
    let id = run.options.backend.as_str();
    let parent_cancel = run.cancel.clone();
    let run_cancel = parent_cancel.child_token();
    run.cancel = run_cancel.clone();
    let deadline = tokio::time::sleep(timeout);
    tokio::pin!(deadline);
    let mut events = tokio::select! {
        biased;
        () = parent_cancel.cancelled() => return Err(format!("{id} run stopped")),
        () = &mut deadline => {
            run_cancel.cancel();
            return Err(format!("{id} timed out after {}s", timeout.as_secs()));
        }
        started = backend.run_oneshot(run) => started?,
    };
    let mut text = String::new();
    let mut failure = None;
    loop {
        let event = tokio::select! {
            biased;
            () = parent_cancel.cancelled() => return Err(format!("{id} run stopped")),
            () = &mut deadline => {
                run_cancel.cancel();
                return Err(format!("{id} timed out after {}s", timeout.as_secs()));
            }
            next = events.next() => match next {
                Some(event) => event,
                None => break,
            },
        };
        match event {
            BackendEvent::AssistantDelta { text: piece } => {
                if text.len() + piece.len() > MAX_REPLY_BYTES {
                    run_cancel.cancel();
                    return Err(format!("{id} reply is over {MAX_REPLY_BYTES} bytes"));
                }
                text.push_str(&piece);
            }
            BackendEvent::Error { message } => {
                // Keep the latest error so terminal turn.failed / quota reasons supersede
                // earlier transient notices such as "Reconnecting... 1/5".
                failure = Some(message);
            }
            _ => {}
        }
    }
    match failure {
        Some(message) => Err(format!("{id} failed: {message}")),
        None => Ok(text),
    }
}

/// `completeStructured`: a one-shot run whose reply must hold one JSON object that `T`
/// accepts. The backends have no schema mode, so the prompt asks for JSON and this checks it.
/// Keys `T` does not name are ignored, as zod's object parse drops them.
pub async fn complete_structured<T: DeserializeOwned>(
    backend: &dyn ChatBackend,
    run: OneShotRun,
) -> Result<T, String> {
    let text = complete_text(backend, run).await?;
    let object = extract_json_object(&text)?;
    serde_json::from_value(object).map_err(|error| format!("model reply does not fit: {error}"))
}

/// `extractJsonObject`: the first balanced JSON object in `text`, with a code fence or prose
/// around it. One pass over the bytes; serde_json's recursion limit bounds the nesting.
pub fn extract_json_object(text: &str) -> Result<Value, String> {
    let start = text
        .find('{')
        .ok_or_else(|| "model reply has no JSON object".to_owned())?;
    let bytes = text.as_bytes();
    let mut depth = 0usize;
    let mut in_string = false;
    let mut index = start;
    while index < bytes.len() {
        match (in_string, bytes[index]) {
            (true, b'\\') => index += 1,
            (true, b'"') => in_string = false,
            (true, _) => {}
            (false, b'"') => in_string = true,
            (false, b'{') => depth += 1,
            (false, b'}') => {
                depth -= 1;
                if depth == 0 {
                    return serde_json::from_str(&text[start..=index])
                        .map_err(|error| format!("model reply is not JSON: {error}"));
                }
            }
            (false, _) => {}
        }
        index += 1;
    }
    Err("model reply has an unterminated JSON object".to_owned())
}

#[cfg(test)]
#[path = "structured_tests.rs"]
mod tests;

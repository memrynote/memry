//! One-shot runs that only answer: the reply text of a [`OneShotRun`] (the drain of
//! `generateTitleWithBackend`, `turn.ts:517-566`) and the structured completion of
//! `backends/structured-completion.ts`, whose reply must be one JSON object of a known shape.

use futures_util::StreamExt as _;
use serde::de::DeserializeOwned;
use serde_json::Value;

use super::{BackendEvent, ChatBackend, OneShotRun};

/// The most reply text a one-shot run keeps. A title or a fold summary is a few hundred
/// bytes; a reply past this is refused instead of held (Electron keeps any length).
pub const MAX_REPLY_BYTES: usize = 1024 * 1024;

/// The text `backend` answers `run` with. Fails when the run cannot start, reports an error,
/// exits non-zero, is stopped, or answers more than [`MAX_REPLY_BYTES`].
pub async fn complete_text(backend: &dyn ChatBackend, run: OneShotRun) -> Result<String, String> {
    let id = run.options.backend.as_str();
    let cancel = run.cancel.clone();
    let mut events = backend.run_oneshot(run).await?;
    let mut text = String::new();
    let mut failure = None;
    loop {
        let event = tokio::select! {
            biased;
            () = cancel.cancelled() => return Err(format!("{id} run stopped")),
            next = events.next() => match next {
                Some(event) => event,
                None => break,
            },
        };
        match event {
            BackendEvent::AssistantDelta { text: piece } => {
                if text.len() + piece.len() > MAX_REPLY_BYTES {
                    return Err(format!("{id} reply is over {MAX_REPLY_BYTES} bytes"));
                }
                text.push_str(&piece);
            }
            BackendEvent::Error { message } => {
                failure.get_or_insert(message);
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

//! Conversation compaction (`runtime/compactor.ts`, `runtime/token-estimator.ts`, called from
//! `runtime/turn.ts:141-181`). A turn whose prompt reaches [`COMPACTION_THRESHOLD`] estimated
//! tokens asks its backend, in a one-shot run, to summarize the older half of what the prompt
//! shows. The summary is kept as a `system` message of kind `compacted`, which the prompt shows
//! in place of the messages it covers ([`super::prompt`]'s `compaction_view`). The covered
//! messages stay in the store and the transcript.
//!
//! The marker's payload is a synced format that Electron reads: `summary`,
//! `summarizedThroughId`, `summarizedAt` (ms) and `summarizedFromStart: true`. A run that fails,
//! is stopped or answers nothing writes no marker, and the turn runs on the whole prompt: a bad
//! summary would replace the history it covers in every later prompt.

use serde_json::{Value, json};

use super::prompt::{compaction_payload, compaction_view, stringify};
use super::structured::complete_text;
use super::{ChatBackend, OneShotRun};
use crate::agent::store::{AgentStore, Message, NewMessage};

const SCOPE: &str = "AgentRuntime:Compaction";

/// `COMPACTION_THRESHOLD` (`token-estimator.ts:1`).
pub const COMPACTION_THRESHOLD: usize = 100_000;

/// `COMPACT_PROMPT` (`compactor.ts:5-6`).
pub const COMPACT_PROMPT: &str = "Summarize the following conversation history concisely. Begin your output with \"Earlier in this conversation:\" and preserve the user's intents, decisions, and any task ids or note ids that were created. Skip pleasantries.";

/// Assistant fields that are display only (`compactor.ts:62-72`). A stored tools-off note
/// would tell later turns that tools are off after the probe passes again.
const DISPLAY_ONLY: [&str; 4] = [
    "reasoning",
    "reasoningDurationMs",
    "toolsUnavailable",
    "stepLimitReached",
];

/// `estimateTokens` (`token-estimator.ts:3-9`): a quarter of the JavaScript length (UTF-16
/// units), rounded up.
pub fn estimate_tokens(text: &str) -> usize {
    text.encode_utf16().count().div_ceil(4)
}

/// What one summary run is asked for.
#[derive(Debug, PartialEq, Eq)]
pub(super) struct SummaryRequest {
    pub prompt: String,
    /// The last message the summary covers.
    pub through_id: String,
}

/// `maybeCompact`'s choice (`compactor.ts:26-39`). The new summary starts from the start of
/// the conversation: it takes every summary and uncovered message the prompt shows before the
/// cut, so it replaces them without loss. The cut is half of the messages after the last
/// summary, rounded down; with fewer than two of them there is nothing to compact.
pub(super) fn summary_request(history: &[Message]) -> Option<SummaryRequest> {
    let view = compaction_view(history);
    let first_active = view
        .iter()
        .rposition(|message| compaction_payload(message).is_some())
        .map_or(0, |at| at + 1);
    let active = view.len() - first_active;
    if active < 2 {
        return None;
    }
    let covered = &view[..first_active + active / 2];
    let dump: Vec<String> = covered.iter().map(|message| render(message)).collect();
    Some(SummaryRequest {
        prompt: format!("{COMPACT_PROMPT}\n\n{}", dump.join("\n")),
        through_id: covered.last()?.id.clone(),
    })
}

/// `renderForSummary` (`compactor.ts:61-79`).
fn render(message: &Message) -> String {
    let content = &message.content;
    let data = content.get("data");
    if content.get("role").and_then(Value::as_str) == Some("assistant")
        && let Some(Value::Object(data)) = data
    {
        let mut kept = data.clone();
        for key in DISPLAY_ONLY {
            kept.shift_remove(key);
        }
        return format!("[{}] {}", message.role, Value::Object(kept));
    }
    let summary = compaction_payload(message)
        .and_then(|payload| payload.get("summary"))
        .and_then(Value::as_str);
    if let Some(summary) = summary {
        return format!("[summary] {summary}");
    }
    format!("[{}] {}", message.role, stringify(data))
}

/// The marker's content (`compactor.ts:44-55`).
pub(super) fn marker_content(summary: &str, through_id: &str, summarized_at_ms: i64) -> Value {
    json!({
        "role": "system",
        "data": {
            "kind": "compacted",
            "payload": {
                "summary": summary,
                "summarizedThroughId": through_id,
                "summarizedAt": summarized_at_ms,
                "summarizedFromStart": true,
            },
        },
    })
}

/// One turn's compaction.
pub(super) struct Compaction<'a> {
    pub store: &'a AgentStore,
    pub backend: &'a dyn ChatBackend,
    pub conversation_id: &'a str,
    /// The run of the turn that asked: its vault, options and cancel token, so stop, vault
    /// close and quit end the summary run as they end the turn (`trackRunHandle`).
    pub run: OneShotRun,
}

/// Summarizes `history` (the turn's own message included) and keeps the marker. `None` when
/// there was nothing to compact or the summary failed; a failure is logged and the turn goes on.
pub(super) async fn compact(compaction: Compaction<'_>, history: &[Message]) -> Option<Message> {
    let Compaction {
        store,
        backend,
        conversation_id,
        mut run,
    } = compaction;
    let request = summary_request(history)?;
    let backend_id = run.options.backend.as_str();
    run.prompt = request.prompt;
    let summary = match complete_text(backend, run).await {
        Ok(reply) if !reply.trim().is_empty() => reply.trim().to_owned(),
        Ok(_) => {
            tracing::warn!(
                scope = SCOPE,
                conversation_id,
                backend = backend_id,
                "the conversation summary was empty; the turn runs uncompacted"
            );
            return None;
        }
        Err(error) => {
            // The reason can carry the CLI's stderr, which can echo the prompt; it stays out.
            tracing::warn!(
                scope = SCOPE,
                conversation_id,
                backend = backend_id,
                reason_bytes = error.len(),
                "the conversation summary failed; the turn runs uncompacted"
            );
            return None;
        }
    };
    let now = jiff::Timestamp::now().as_millisecond();
    let content = marker_content(&summary, &request.through_id, now);
    let appended = store.records().append_message(&NewMessage {
        id: None,
        conversation_id,
        role: "system",
        content: &content,
        attachments: &json!([]),
        tool_call_id: None,
        status: "completed",
    });
    match appended {
        Ok(marker) => Some(marker),
        Err(error) => {
            tracing::warn!(
                scope = SCOPE,
                conversation_id,
                %error,
                "could not keep the conversation summary; the turn runs uncompacted"
            );
            None
        }
    }
}

#[cfg(test)]
#[path = "compaction_tests.rs"]
mod tests;

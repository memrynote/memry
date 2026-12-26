//! Conversation titles (`maybeGenerateConversationTitle`, `runtime/turn.ts:478-616`). The first
//! turn of a conversation still named [`DEFAULT_CONVERSATION_TITLE`] asks the turn's backend for
//! a short title in a one-shot run beside the turn. A run that fails, is stopped or answers
//! nothing usable gives way to the first words of the user's message.

use std::sync::Arc;

use super::structured::complete_text;
use super::{
    AgentBackendOptions, ChatBackend, ChatNotice, ChatSink, DEFAULT_CONVERSATION_TITLE,
    MessageAttachment, OneShotRun,
};
use crate::agent::runtime::VaultAgent;
use crate::agent::store::{AgentStore, Conversation, ConversationPatch, Message};

const SCOPE: &str = "AgentRuntime:Title";
/// The longest title, in UTF-16 units (`sanitizeGeneratedTitle`, `turn.ts:611`).
const MAX_TITLE_UTF16: usize = 80;
/// How many words of the message a fallback title takes (`deterministicTitle`, `turn.ts:615`).
const FALLBACK_WORDS: usize = 6;

/// `shouldGenerateTitle` (`turn.ts:86-88`): the conversation still has its default title and
/// `history`, read before this turn's message, holds no user message.
pub(super) fn should_title(conversation: Option<&Conversation>, history: &[Message]) -> bool {
    conversation.is_some_and(|conversation| {
        conversation.title.trim_matches(is_js_space) == DEFAULT_CONVERSATION_TITLE
    }) && !history.iter().any(|message| message.role == "user")
}

/// What a title run needs; the turn hands it over once its user message is in.
pub(super) struct TitleRun {
    pub agent: Arc<VaultAgent>,
    pub store: Arc<AgentStore>,
    pub backend: Arc<dyn ChatBackend>,
    pub sink: Arc<dyn ChatSink>,
    pub conversation_id: String,
    pub text: String,
    pub attachments: Vec<MessageAttachment>,
    pub options: AgentBackendOptions,
}

/// Titles the conversation and tells every window. Stop, vault close and quit kill the run as
/// they kill the turn's (`trackRunHandle`), and the title falls back.
pub(super) async fn generate(run: TitleRun) {
    let TitleRun {
        agent,
        store,
        backend,
        sink,
        conversation_id,
        text,
        attachments,
        options,
    } = run;
    let backend_id = options.backend.as_str();
    let cancel = tokio_util::sync::CancellationToken::new();
    let kill = cancel.clone();
    let _tracked = agent.track_backend(&conversation_id, Arc::new(move || kill.cancel()));
    let oneshot = OneShotRun {
        prompt: title_prompt(&text, &attachments),
        vault_id: agent.vault_id().to_owned(),
        options,
        cancel,
    };
    let title = match complete_text(&*backend, oneshot).await {
        Ok(reply) => sanitize(&reply).or_else(|| fallback(&text)),
        Err(error) => {
            // The reason can carry the CLI's stderr, which can echo the prompt; it stays out.
            let reason_bytes = error.len();
            tracing::warn!(
                scope = SCOPE,
                conversation_id = %conversation_id,
                backend = backend_id,
                reason_bytes,
                "conversation title generation failed; titling from the message"
            );
            fallback(&text)
        }
    };
    let Some(title) = title else {
        return;
    };
    let patch = ConversationPatch {
        title: Some(&title),
        ..ConversationPatch::default()
    };
    let updated = store
        .records()
        .update_conversation(&conversation_id, &patch);
    match updated {
        Ok(_) => sink.notice(ChatNotice::ConversationUpdated { conversation_id }),
        Err(error) => tracing::warn!(
            scope = SCOPE,
            conversation_id = %conversation_id,
            %error,
            "could not keep the conversation title"
        ),
    }
}

/// `assembleTitlePrompt` (`turn.ts:575-595`).
pub(super) fn title_prompt(text: &str, attachments: &[MessageAttachment]) -> String {
    let mut lines: Vec<String> = [
        "Generate a short title for this memrynote Agent Chat conversation.",
        "Rules:",
        "- Use 2 to 6 words.",
        "- Preserve the user language.",
        "- Do not use quotes or trailing punctuation.",
        "- Return only the title.",
        "",
    ]
    .map(str::to_owned)
    .into();
    lines.push(format!("User message: {text}"));
    if !attachments.is_empty() {
        lines.extend([String::new(), "Attached references:".to_owned()]);
        for attachment in attachments {
            lines.push(format!("- {}: {}", attachment.kind, attachment.label));
        }
    }
    lines.join("\n")
}

/// `sanitizeGeneratedTitle` (`turn.ts:597-612`): the first non-blank line without surrounding
/// quotes, trailing punctuation or runs of spaces, at most [`MAX_TITLE_UTF16`] units. `None`
/// for nothing left or the default title.
pub(super) fn sanitize(value: &str) -> Option<String> {
    let first = value
        .split('\n')
        .map(|line| line.trim_matches(is_js_space))
        .find(|line| !line.is_empty())?;
    let unquoted = first
        .trim_start_matches(is_quote)
        .trim_end_matches(is_quote)
        .trim_end_matches(['.', '!', '?', ':', ';']);
    let title = unquoted
        .split(is_js_space)
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if title.is_empty() || title == DEFAULT_CONVERSATION_TITLE {
        return None;
    }
    if title.encode_utf16().count() <= MAX_TITLE_UTF16 {
        return Some(title);
    }
    let mut units = 0;
    let cut: String = title
        .chars()
        .take_while(|c| {
            units += c.len_utf16();
            units <= MAX_TITLE_UTF16
        })
        .collect();
    Some(cut.trim_matches(is_js_space).to_owned())
}

/// `deterministicTitle` (`turn.ts:614-616`): the message's first six words. Like JavaScript's
/// `split(/\s+/)`, leading space counts as an empty first word.
pub(super) fn fallback(text: &str) -> Option<String> {
    let words = FALLBACK_WORDS - usize::from(text.starts_with(is_js_space));
    let first: Vec<&str> = text
        .split(is_js_space)
        .filter(|word| !word.is_empty())
        .take(words)
        .collect();
    sanitize(&first.join(" "))
}

fn is_quote(c: char) -> bool {
    matches!(c, '"' | '\'' | '`')
}

/// JavaScript's `\s` and `trim()`: Unicode white space without U+0085, plus U+FEFF.
pub(super) fn is_js_space(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

#[cfg(test)]
#[path = "title_tests.rs"]
mod tests;

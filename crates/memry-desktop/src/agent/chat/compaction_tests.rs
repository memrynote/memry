//! Electron's `compactor.test.ts`, `compaction-chain.test.ts` and `token-estimator.test.ts`,
//! with the same expectations. The summary run and the store write are proven through a turn in
//! `src-tauri/tests/agent_chat_compaction.rs`.

use std::collections::BTreeSet;

use serde_json::{Value, json};

use super::{
    COMPACT_PROMPT, COMPACTION_THRESHOLD, SummaryRequest, estimate_tokens, marker_content,
    summary_request,
};
use crate::agent::chat::prompt::{AssembleInput, PromptContext, assemble};
use crate::agent::chat::{AgentBackendId, AgentTurnPermissions};
use crate::agent::store::Message;

fn message(id: &str, role: &str, content: Value, created_at: i64) -> Message {
    Message {
        id: id.to_owned(),
        conversation_id: "c1".to_owned(),
        role: role.to_owned(),
        content,
        attachments: json!([]),
        tool_call_id: None,
        status: "completed".to_owned(),
        created_at,
        updated_at: created_at,
    }
}

fn user(id: &str, text: &str, created_at: i64) -> Message {
    message(
        id,
        "user",
        json!({ "role": "user", "data": { "text": text } }),
        created_at,
    )
}

#[test]
fn estimates_a_quarter_of_the_javascript_length_rounded_up() {
    assert_eq!(estimate_tokens(&"a".repeat(4)), 1);
    assert_eq!(estimate_tokens(&"a".repeat(40)), 10);
    assert_eq!(estimate_tokens(&"a".repeat(5)), 2);
    assert_eq!(estimate_tokens(""), 0);
    // UTF-16 units, as `String.length`: a character outside the BMP is two.
    assert_eq!(estimate_tokens("😀😀"), 1);
    assert_eq!(estimate_tokens("ééé"), 1);
    assert_eq!(COMPACTION_THRESHOLD, 100_000);
}

#[test]
fn summarizes_the_oldest_half() {
    let history: Vec<Message> = (0..6)
        .map(|at| user(&format!("m{at}"), &format!("msg-{at}"), at))
        .collect();
    let SummaryRequest { prompt, through_id } = summary_request(&history).unwrap();
    assert!(prompt.starts_with(&format!("{COMPACT_PROMPT}\n\n")));
    assert!(prompt.contains("msg-0") && prompt.contains("msg-2"));
    assert!(!prompt.contains("msg-3"));
    assert_eq!(through_id, "m2");
    assert_eq!(
        prompt,
        format!(
            "{COMPACT_PROMPT}\n\n[user] {{\"text\":\"msg-0\"}}\n[user] {{\"text\":\"msg-1\"}}\n\
             [user] {{\"text\":\"msg-2\"}}"
        )
    );
}

#[test]
fn fewer_than_two_messages_after_the_last_summary_is_nothing_to_compact() {
    assert_eq!(summary_request(&[]), None);
    assert_eq!(summary_request(&[user("m1", "one", 1)]), None);
    let marker = message("s1", "system", marker_content("Earlier: one", "m1", 3), 3);
    let history = [user("m1", "one", 1), user("m2", "two", 2), marker];
    assert_eq!(summary_request(&history), None);
}

#[test]
fn the_marker_is_electrons_compacted_system_content() {
    assert_eq!(
        marker_content("Earlier in this conversation: x", "m2", 1_700_000_000_000),
        json!({
            "role": "system",
            "data": {
                "kind": "compacted",
                "payload": {
                    "summary": "Earlier in this conversation: x",
                    "summarizedThroughId": "m2",
                    "summarizedAt": 1_700_000_000_000_i64,
                    "summarizedFromStart": true
                }
            }
        })
    );
}

#[test]
fn keeps_display_only_assistant_notes_out_of_the_summary_prompt() {
    let assistant = message(
        "m0",
        "assistant",
        json!({ "role": "assistant", "data": {
            "text": "Plain answer",
            "reasoning": "Thinking it over.",
            "reasoningDurationMs": 900,
            "toolsUnavailable": { "detail": "HTTP 400" },
            "stepLimitReached": true
        }}),
        0,
    );
    let history = [assistant, user("m1", "m1", 1)];
    assert_eq!(
        summary_request(&history).unwrap().prompt,
        format!("{COMPACT_PROMPT}\n\n[assistant] {{\"text\":\"Plain answer\"}}")
    );
}

#[test]
fn the_compact_prompt_asks_for_the_summary_opening() {
    assert!(COMPACT_PROMPT.contains("Earlier in this conversation"));
}

/// The fake store of `compaction-chain.test.ts`: ids `m1`, `m2`... in append order.
#[derive(Default)]
struct Chain(Vec<Message>);

impl Chain {
    fn add(&mut self, role: &str, content: Value) -> String {
        let at = i64::try_from(self.0.len()).unwrap() + 1;
        let id = format!("m{at}");
        self.0.push(message(&id, role, content, at));
        id
    }

    fn add_user(&mut self, text: &str) {
        self.add("user", json!({ "role": "user", "data": { "text": text } }));
    }

    /// A marker an older build wrote: no `summarizedFromStart`.
    fn add_legacy_marker(&mut self, summary: &str, through: &str) {
        let content = json!({ "role": "system", "data": { "kind": "compacted", "payload": {
            "summary": summary, "summarizedThroughId": through, "summarizedAt": 1
        }}});
        self.add("system", content);
    }

    /// A lossless summary run: it keeps every fact token it was given.
    fn compact(&mut self) -> bool {
        let Some(request) = summary_request(&self.0) else {
            return false;
        };
        let facts = facts(&request.prompt).into_iter().collect::<Vec<_>>();
        let summary = format!("Earlier in this conversation: {}", facts.join(" "));
        self.add("system", marker_content(&summary, &request.through_id, 0));
        true
    }

    fn prompt(&self) -> String {
        assemble(&AssembleInput {
            history: &self.0,
            user_message: "next",
            attachments: &[],
            permissions: AgentTurnPermissions::default(),
            backend: AgentBackendId::ClaudeCli,
            context: &PromptContext {
                now: jiff::Timestamp::UNIX_EPOCH,
                timezone: "UTC".to_owned(),
            },
            tools_available: true,
        })
    }
}

fn facts(text: &str) -> BTreeSet<String> {
    let mut found = BTreeSet::new();
    for (at, _) in text.match_indices("fact-") {
        let digits: String = text[at + 5..]
            .chars()
            .take_while(char::is_ascii_digit)
            .collect();
        if !digits.is_empty() {
            found.insert(format!("fact-{digits}"));
        }
    }
    found
}

#[test]
fn keeps_every_message_in_the_prompt_across_three_compactions() {
    let mut chain = Chain::default();
    let mut written = BTreeSet::new();
    for round in 0..3 {
        for index in 0..10 {
            let fact = format!("fact-{}", round * 10 + index);
            chain.add_user(&fact);
            written.insert(fact);
        }
        assert!(chain.compact());
        assert_eq!(facts(&chain.prompt()), written);
    }
}

#[test]
fn brings_back_what_two_legacy_markers_dropped_then_merges_it_into_one_summary() {
    let mut chain = Chain::default();
    for index in 1..=4 {
        chain.add_user(&format!("fact-{index}")); // m1..m4
    }
    chain.add_legacy_marker("Earlier in this conversation: fact-1 fact-2", "m2"); // m5
    for index in 5..=8 {
        chain.add_user(&format!("fact-{index}")); // m6..m9
    }
    // An older build started its window after m5 and summarized m6..m7 without S1.
    chain.add_legacy_marker("Earlier in this conversation: fact-5 fact-6", "m7"); // m10
    chain.add_user("fact-9"); // m11

    let before = chain.prompt();
    let all: BTreeSet<String> = (1..=9).map(|n| format!("fact-{n}")).collect();
    assert_eq!(facts(&before), all);
    let order: Vec<usize> = [1, 3, 4, 5, 7, 8, 9]
        .iter()
        .map(|n| before.find(&format!("fact-{n}")).unwrap())
        .collect();
    assert!(order.is_sorted(), "{order:?}");

    assert!(chain.compact());
    let after = chain.prompt();
    assert_eq!(facts(&after), facts(&before));
    assert_eq!(after.matches("Earlier in this conversation").count(), 1);
}

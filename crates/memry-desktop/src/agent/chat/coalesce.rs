//! A turn's text and reasoning deltas, coalesced before they reach the windows (#3545 Events:
//! "Delta batches coalesce at most once per 16 ms per conversation"). A backend streams one delta
//! per token and a window commits what it heard once per frame, so per-token events put a display
//! above 125 Hz over the Performance budget of 125 renderer updates per second per window.
//!
//! A delta waits at most one [`WINDOW`] after the previous flush. Deltas of one kind in a row join
//! into one event and a change of kind starts the next, so the backend's order holds. Any other
//! stream event (a tool call) goes out after what waits, and the turn flushes before it upserts
//! the message and at its end. An event's JSON stays within [`MAX_EVENT_BYTES`] (the 1 KiB rule
//! of #3545 Events): a longer run goes out as several events of one flush.

use std::time::Duration;

use tokio::time::Instant;

use super::{ChatSink, StreamEvent};

pub(super) const WINDOW: Duration = Duration::from_millis(16);
const MAX_EVENT_BYTES: usize = 1024;

#[derive(Default)]
pub(super) struct Coalescer {
    /// Delta runs not sent yet, oldest first.
    pending: Vec<StreamEvent>,
    last_flush: Option<Instant>,
}

impl Coalescer {
    /// Holds a delta until its window closes; sends any other event after what waits.
    pub(super) fn offer(&mut self, event: StreamEvent, sink: &dyn ChatSink) {
        match (self.pending.last_mut(), event) {
            (
                Some(StreamEvent::AssistantTextDelta { text: run, .. }),
                StreamEvent::AssistantTextDelta { text, .. },
            )
            | (
                Some(StreamEvent::AssistantReasoningDelta { text: run, .. }),
                StreamEvent::AssistantReasoningDelta { text, .. },
            ) => run.push_str(&text),
            (
                _,
                delta @ (StreamEvent::AssistantTextDelta { .. }
                | StreamEvent::AssistantReasoningDelta { .. }),
            ) => self.pending.push(delta),
            (_, other) => {
                self.flush(sink);
                sink.stream(other);
                return;
            }
        }
        if self.due().is_some_and(|at| Instant::now() >= at) {
            self.flush(sink);
        }
    }

    /// When the waiting deltas must go out; `None` when none wait.
    pub(super) fn due(&self) -> Option<Instant> {
        if self.pending.is_empty() {
            return None;
        }
        Some(self.last_flush.map_or_else(Instant::now, |at| at + WINDOW))
    }

    /// Sends every waiting delta, in order.
    pub(super) fn flush(&mut self, sink: &dyn ChatSink) {
        if self.pending.is_empty() {
            return;
        }
        for run in std::mem::take(&mut self.pending) {
            send_cut(run, sink);
        }
        self.last_flush = Some(Instant::now());
    }
}

/// Sends the delta `run` as events whose JSON fits [`MAX_EVENT_BYTES`], cut between characters.
fn send_cut(mut run: StreamEvent, sink: &dyn ChatSink) {
    let (StreamEvent::AssistantTextDelta { text, .. }
    | StreamEvent::AssistantReasoningDelta { text, .. }) = &mut run
    else {
        sink.stream(run);
        return;
    };
    let whole = std::mem::take(text);
    let frame = serde_json::to_string(&run).map_or(0, |json| json.len());
    let room = MAX_EVENT_BYTES.saturating_sub(frame);
    let piece = |text: &str| {
        let mut event = run.clone();
        if let StreamEvent::AssistantTextDelta { text: slot, .. }
        | StreamEvent::AssistantReasoningDelta { text: slot, .. } = &mut event
        {
            text.clone_into(slot);
        }
        event
    };
    let (mut start, mut used) = (0, 0);
    for (at, ch) in whole.char_indices() {
        let len = json_char_len(ch);
        // Each event carries at least one character, whatever its ids leave room for.
        if used + len > room && at > start {
            sink.stream(piece(&whole[start..at]));
            (start, used) = (at, 0);
        }
        used += len;
    }
    if start < whole.len() || whole.is_empty() {
        sink.stream(piece(&whole[start..]));
    }
}

/// The bytes `ch` takes inside a JSON string as serde_json writes it: two for a quote, a
/// backslash and the short control escapes, six for any other control character.
pub(super) fn json_char_len(ch: char) -> usize {
    match ch {
        '"' | '\\' | '\n' | '\r' | '\t' | '\u{8}' | '\u{c}' => 2,
        ch if ch < ' ' => 6,
        ch => ch.len_utf8(),
    }
}

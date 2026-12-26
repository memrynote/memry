//! Which conversation each window shows, and the delivery of [`StreamEvent`]s to those windows
//! only (`event-bus.ts`, `setAgentStreamTarget`). A window that never reported gets no stream:
//! the finalised message reaches every window through a notice, so nothing is lost by dropping
//! a delta nobody shows.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};

use super::StreamEvent;

/// Delivers one event to a window; `false` when the window is gone.
pub type StreamSink = Arc<dyn Fn(&StreamEvent) -> bool + Send + Sync>;

#[derive(Default)]
pub struct StreamTargets(Mutex<HashMap<String, (Option<String>, StreamSink)>>);

impl StreamTargets {
    fn targets(&self) -> MutexGuard<'_, HashMap<String, (Option<String>, StreamSink)>> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Window `window` shows `conversation` now (`None`: Agent Chat with no conversation), and
    /// takes its events through `sink`. Replaces what the window reported before.
    pub fn set(&self, window: &str, conversation: Option<String>, sink: StreamSink) {
        self.targets()
            .insert(window.to_owned(), (conversation, sink));
    }

    pub fn remove(&self, window: &str) {
        self.targets().remove(window);
    }

    /// Sends `event` to every window that shows its conversation. A window that is gone is
    /// forgotten; the turn goes on.
    pub fn send(&self, event: &StreamEvent) {
        let sinks: Vec<(String, StreamSink)> = self
            .targets()
            .iter()
            .filter(|(_, (shown, _))| shown.as_deref() == Some(event.conversation_id()))
            .map(|(window, (_, sink))| (window.clone(), Arc::clone(sink)))
            .collect();
        for (window, sink) in sinks {
            if !sink(event) {
                tracing::warn!(
                    scope = "AgentEventBus",
                    window,
                    "a window stopped taking the agent stream"
                );
                let mut targets = self.targets();
                // Only the sink that failed: the window may have reported a new one meanwhile.
                if targets
                    .get(&window)
                    .is_some_and(|(_, current)| Arc::ptr_eq(current, &sink))
                {
                    targets.remove(&window);
                }
            }
        }
    }
}

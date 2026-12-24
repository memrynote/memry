//! The main to renderer request channel the Agent MCP tools that need a window use, the port of
//! Electron's `mainToRendererInvoke` (`apps/desktop/src/main/lib/window-rpc.ts:21-78`). A tool
//! asks the window its turn came from (`X-Memry-Window`) on a channel; the shell tells that window
//! a request is waiting, the window fetches the payload and answers with the request id. The
//! pending table here decides which reply counts:
//!
//! - only the window that was asked can read the payload or settle the request (`:54-60`), so
//!   another window cannot read a request or null out a call meant for someone else;
//! - a window whose page goes away (closed, reloaded, lost its process) settles its requests at
//!   once as unanswered (`:62-65`);
//! - an unanswered request settles at its deadline (`:69`), and a waiter that is dropped (the
//!   tool call was cancelled) takes its request out of the table.

use std::collections::HashMap;
use std::pin::Pin;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde_json::Value;
use tokio::sync::oneshot;

/// Electron's default deadline (`window-rpc.ts:36`), which the current-note and insert-at-cursor
/// calls use (`tools/current-note.ts:21,42`).
pub const RENDERER_RPC_TIMEOUT: Duration = Duration::from_millis(2_000);

/// How a request to a window ended.
#[derive(Debug, Clone, PartialEq)]
pub enum WindowReply {
    /// No window has that label (`BrowserWindow.fromId` found none).
    NoWindow,
    /// The window did not answer: its page went away or the deadline passed.
    NoAnswer,
    /// What the window answered, `null` included.
    Answered(Value),
}

/// What [`RendererRpc::ask`] resolves to.
pub type AskFuture<'a> = Pin<Box<dyn Future<Output = WindowReply> + Send + 'a>>;

/// Asks a window of this app on `channel` and waits at most `timeout` for its answer.
pub trait RendererRpc: Send + Sync {
    fn ask<'a>(
        &'a self,
        window: &'a str,
        channel: &'a str,
        payload: Value,
        timeout: Duration,
    ) -> AskFuture<'a>;
}

struct Pending {
    window: String,
    payload: Value,
    reply: oneshot::Sender<Value>,
}

/// The requests waiting on a window's answer, keyed by request id.
#[derive(Default)]
pub struct RpcTable {
    pending: Mutex<HashMap<String, Pending>>,
}

/// An issued request: tell the window `id`, then [`RpcTable::wait`] on it.
pub struct RpcTicket {
    pub id: String,
    reply: oneshot::Receiver<Value>,
}

impl RpcTable {
    /// Registers a request to window `window` carrying `payload`.
    pub fn begin(&self, window: &str, payload: Value) -> RpcTicket {
        let id = uuid::Uuid::new_v4().to_string();
        let (reply, receiver) = oneshot::channel();
        let pending = Pending {
            window: window.to_owned(),
            payload,
            reply,
        };
        self.lock().insert(id.clone(), pending);
        RpcTicket {
            id,
            reply: receiver,
        }
    }

    /// The payload of request `id`, for the window it went to only.
    pub fn payload(&self, from: &str, id: &str) -> Option<Value> {
        self.lock()
            .get(id)
            .filter(|pending| pending.window == from)
            .map(|pending| pending.payload.clone())
    }

    /// Settles request `id` with `answer` when `from` is the window it went to. Returns whether
    /// it did.
    pub fn respond(&self, from: &str, id: &str, answer: Value) -> bool {
        let mut pending = self.lock();
        if pending.get(id).is_none_or(|asked| asked.window != from) {
            return false;
        }
        pending.remove(id).is_some_and(|asked| {
            // The waiter may have given up already; the answer is then moot, not wrong.
            let _ = asked.reply.send(answer);
            true
        })
    }

    /// Forgets request `id` before it was sent.
    pub fn cancel(&self, id: &str) {
        self.lock().remove(id);
    }

    /// The page of window `label` went away: every request to it settles unanswered now.
    /// Returns how many it settled.
    pub fn page_gone(&self, label: &str) -> usize {
        let mut pending = self.lock();
        let before = pending.len();
        // Dropping a sender fails its receiver, which ends the wait.
        pending.retain(|_, asked| asked.window != label);
        before - pending.len()
    }

    /// Waits for the answer to `ticket` for at most `timeout`. `None` when the window did not
    /// answer. The request leaves the table on every exit, a dropped wait included.
    pub async fn wait(&self, ticket: RpcTicket, timeout: Duration) -> Option<Value> {
        let _forget = Forget {
            table: self,
            id: &ticket.id,
        };
        tokio::time::timeout(timeout, ticket.reply)
            .await
            .ok()
            .and_then(Result::ok)
    }

    pub fn len(&self) -> usize {
        self.lock().len()
    }

    pub fn is_empty(&self) -> bool {
        self.lock().is_empty()
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<String, Pending>> {
        self.pending.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Takes a request out of the table when its wait ends, however it ends.
struct Forget<'a> {
    table: &'a RpcTable,
    id: &'a str,
}

impl Drop for Forget<'_> {
    fn drop(&mut self) {
        self.table.cancel(self.id);
    }
}

#[cfg(test)]
mod tests {
    use futures_util::FutureExt as _;
    use serde_json::json;

    use super::*;

    #[tokio::test]
    async fn only_the_asked_window_reads_and_settles_its_request() {
        let table = RpcTable::default();
        let ticket = table.begin("main", json!({ "noteId": "n1" }));
        let id = ticket.id.clone();

        assert_eq!(table.payload("other", &id), None);
        assert!(!table.respond("other", &id, json!(null)));
        assert_eq!(table.payload("main", &id), Some(json!({ "noteId": "n1" })));
        assert!(table.respond("main", &id, json!({ "ok": true })));
        // A second answer finds nothing to settle.
        assert!(!table.respond("main", &id, json!({ "ok": false })));

        let answer = table.wait(ticket, RENDERER_RPC_TIMEOUT).await;
        assert_eq!(answer, Some(json!({ "ok": true })));
        assert!(table.is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn an_unanswered_request_settles_at_its_deadline_and_leaves_the_table() {
        let table = RpcTable::default();
        let ticket = table.begin("main", Value::Null);
        let id = ticket.id.clone();

        assert_eq!(table.wait(ticket, RENDERER_RPC_TIMEOUT).await, None);
        assert!(table.is_empty());
        assert!(!table.respond("main", &id, json!(null)));
    }

    #[tokio::test(start_paused = true)]
    async fn a_page_that_goes_away_settles_only_its_own_requests() {
        let table = RpcTable::default();
        let gone = table.begin("aux", Value::Null);
        let kept = table.begin("main", Value::Null);

        assert_eq!(table.page_gone("aux"), 1);
        assert_eq!(table.wait(gone, Duration::from_secs(3600)).await, None);
        assert_eq!(table.payload("main", &kept.id), Some(Value::Null));
        assert!(table.respond("main", &kept.id, json!(1)));
        assert_eq!(table.wait(kept, RENDERER_RPC_TIMEOUT).await, Some(json!(1)));
    }

    #[tokio::test]
    async fn a_cancelled_wait_takes_its_request_out_of_the_table() {
        let table = RpcTable::default();
        let ticket = table.begin("main", Value::Null);
        let id = ticket.id.clone();
        {
            let mut wait = std::pin::pin!(table.wait(ticket, RENDERER_RPC_TIMEOUT));
            // Polled once, then dropped, as a cancelled tool call drops it.
            assert!(wait.as_mut().now_or_never().is_none());
        }
        assert!(table.is_empty());
        assert_eq!(table.payload("main", &id), None);
    }
}

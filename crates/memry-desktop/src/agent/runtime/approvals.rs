//! Approvals waiting on the user, the approval map of Electron's `runtime/runtime.ts`
//! (`waitForApproval`, `settleApproval`, `expireApproval`). Each entry is a `oneshot` sender keyed
//! by tool call id; the single exit is [`Approvals::settle`], which drops the entry and resolves.

use std::collections::HashMap;
use std::collections::hash_map;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::oneshot;

use super::gate::{PreviewKind, ReviewTarget};
use super::write_gate::{ApprovalLabel, GateHost};

/// How long an approval may sit unanswered. Half an hour, as in Electron: an expiry tells the
/// model the call did not go through, so it must not fire under a reader's hands.
pub const APPROVAL_TIMEOUT: Duration = Duration::from_secs(30 * 60);

/// Shown to the user and handed to the model. It says "expired", never "denied".
pub const APPROVAL_EXPIRED_MESSAGE: &str = "Approval request expired after 30 minutes with no \
                                            answer. This was not a denial — the tool did not run; \
                                            ask again if it is still needed.";
pub const APPROVAL_EXPIRED_CODE: &str = "APPROVAL_EXPIRED";

/// Clears the card of a request that went away unanswered (tool timeout, disconnect, server
/// stop). Nobody denied it, so it never reads as a denial.
pub const APPROVAL_ABANDONED_MESSAGE: &str =
    "The tool call ended before an answer. Nothing was written.";
pub const APPROVAL_ABANDONED_CODE: &str = "APPROVAL_ABANDONED";

/// How far a standing "always allow" reaches (`AlwaysAllowScopeSchema`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum AlwaysAllowScope {
    #[default]
    Conversation,
    Vault,
}

/// `ApproveToolDecisionSchema` (`ipc-agent.ts:570`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ApproveToolDecision {
    Allow,
    AllowAlways {
        #[serde(default)]
        scope: AlwaysAllowScope,
    },
    // Absent or null `editedArgs` keep the parsed arguments, as `decision.args ?? parsedArgs`.
    EditAllow {
        #[serde(rename = "editedArgs", default)]
        edited_args: Option<Value>,
    },
    Deny,
}

/// A write on screen: what the approval card shows and what `agent_get_tool_call` serves.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingApproval {
    pub conversation_id: String,
    pub tool_call_id: String,
    pub name: String,
    /// The parsed arguments the write runs with when approved, kept whole: the preview is built
    /// from them. The deadline bounds how long they are held.
    pub args: Value,
    pub requires_diff: bool,
    pub preview_kind: PreviewKind,
    pub review_target: Option<ReviewTarget>,
    /// Whether the card offers "Allow always": false for a call no standing approval covers
    /// (`gate::standing_approval_covers`), so the button never records nothing.
    pub can_always_allow: bool,
}

/// What a pending approval settles as. `Expired` is never a user decision.
#[derive(Debug, Clone, PartialEq)]
pub(super) enum Outcome {
    Decided(ApproveToolDecision),
    Expired,
}

struct Entry {
    /// Which wait owns the entry: a waiter removes only its own, never a later wait on its id.
    ticket: u64,
    approval: PendingApproval,
    settle: oneshot::Sender<Outcome>,
}

#[derive(Default)]
pub(super) struct Approvals {
    pending: Mutex<HashMap<String, Entry>>,
    next_ticket: AtomicU64,
}

impl Approvals {
    fn pending(&self) -> MutexGuard<'_, HashMap<String, Entry>> {
        self.pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Removes the entry of `id` only while the wait holding `ticket` owns it.
    fn take_own(&self, id: &str, ticket: u64) -> Option<Entry> {
        let mut pending = self.pending();
        if pending.get(id)?.ticket != ticket {
            return None;
        }
        pending.remove(id)
    }

    /// Shows `approval` and waits for its outcome. A request dropped while waiting (its HTTP
    /// call ended, the server stopped) takes its entry and its card with it. A second wait on an
    /// id that is still waiting is denied and leaves the first wait and its card alone.
    pub(super) async fn wait(&self, approval: PendingApproval, host: &dyn GateHost) -> Outcome {
        let id = approval.tool_call_id.clone();
        let ticket = self.next_ticket.fetch_add(1, Ordering::Relaxed);
        let (settle, mut outcome) = oneshot::channel();
        match self.pending().entry(id.clone()) {
            hash_map::Entry::Occupied(_) => {
                tracing::warn!(
                    scope = "AgentRuntime",
                    "approval {id} is already waiting; the duplicate request is denied"
                );
                return Outcome::Decided(ApproveToolDecision::Deny);
            }
            hash_map::Entry::Vacant(slot) => {
                slot.insert(Entry {
                    ticket,
                    approval: approval.clone(),
                    settle,
                });
            }
        }
        let _abandoned = Abandoned {
            approvals: self,
            id: &id,
            ticket,
            host,
        };
        host.approval_requested(&approval);
        if let Ok(settled) = tokio::time::timeout(APPROVAL_TIMEOUT, &mut outcome).await {
            return settled.unwrap_or(Outcome::Decided(ApproveToolDecision::Deny));
        }
        let expired = self.take_own(&id, ticket);
        match expired {
            Some(entry) => {
                tracing::warn!(
                    scope = "AgentRuntime",
                    "approval {id} expired with no decision"
                );
                host.approval_failed(
                    &entry.approval,
                    APPROVAL_EXPIRED_CODE,
                    APPROVAL_EXPIRED_MESSAGE,
                );
                Outcome::Expired
            }
            // Settled at the deadline: the decision is already in the channel.
            None => outcome
                .await
                .unwrap_or(Outcome::Decided(ApproveToolDecision::Deny)),
        }
    }

    pub(super) fn settle(&self, tool_call_id: &str, outcome: Outcome) -> Option<PendingApproval> {
        let entry = self.pending().remove(tool_call_id)?;
        // The waiter may be gone already; the entry is dropped either way.
        let _ = entry.settle.send(outcome);
        Some(entry.approval)
    }

    pub(super) fn get(&self, tool_call_id: &str) -> Option<PendingApproval> {
        self.pending()
            .get(tool_call_id)
            .map(|entry| entry.approval.clone())
    }

    /// Settles every approval `matches` selects and returns them.
    pub(super) fn settle_where(
        &self,
        matches: impl Fn(&PendingApproval) -> bool,
        outcome: &Outcome,
    ) -> Vec<PendingApproval> {
        let ids: Vec<String> = self
            .pending()
            .iter()
            .filter(|(_, entry)| matches(&entry.approval))
            .map(|(id, _)| id.clone())
            .collect();
        ids.iter()
            .filter_map(|id| self.settle(id, outcome.clone()))
            .collect()
    }
}

/// Clears a card whose request went away before an outcome.
struct Abandoned<'a> {
    approvals: &'a Approvals,
    id: &'a str,
    ticket: u64,
    host: &'a dyn GateHost,
}

impl Drop for Abandoned<'_> {
    fn drop(&mut self) {
        let entry = self.approvals.take_own(self.id, self.ticket);
        if let Some(entry) = entry {
            self.host.approval_failed(
                &entry.approval,
                APPROVAL_ABANDONED_CODE,
                APPROVAL_ABANDONED_MESSAGE,
            );
            self.host.approval_decided(ApprovalLabel::Abandoned);
        }
    }
}

#[cfg(test)]
mod tests {
    use std::pin::pin;

    use futures_util::FutureExt;

    use super::super::gate::ToolApprovalMode;
    use super::*;

    #[derive(Default)]
    struct Host {
        requested: Mutex<Vec<String>>,
        failed: Mutex<Vec<(String, String)>>,
    }

    impl GateHost for Host {
        fn conversation_trust_list(&self, _: &str) -> Option<Vec<String>> {
            Some(Vec::new())
        }
        fn add_to_trust_list(&self, _: &str, _: &str) -> Result<(), String> {
            Ok(())
        }
        fn vault_trust_list(&self) -> Vec<String> {
            Vec::new()
        }
        fn grant_vault_tool(&self, _: &str) -> Result<(), String> {
            Ok(())
        }
        fn approval_mode(&self) -> ToolApprovalMode {
            ToolApprovalMode::Ask
        }
        fn approval_requested(&self, approval: &PendingApproval) {
            self.requested
                .lock()
                .unwrap()
                .push(approval.tool_call_id.clone());
        }
        fn approval_failed(&self, approval: &PendingApproval, code: &str, _: &str) {
            self.failed
                .lock()
                .unwrap()
                .push((approval.tool_call_id.clone(), code.to_owned()));
        }
        fn approval_decided(&self, _: ApprovalLabel) {}
    }

    fn approval(tool_call_id: &str) -> PendingApproval {
        PendingApproval {
            conversation_id: "conversation".to_owned(),
            tool_call_id: tool_call_id.to_owned(),
            name: "vault_write_note".to_owned(),
            args: Value::Null,
            requires_diff: false,
            preview_kind: PreviewKind::Fields,
            review_target: None,
            can_always_allow: true,
        }
    }

    const ALLOW: Outcome = Outcome::Decided(ApproveToolDecision::Allow);

    #[tokio::test]
    async fn a_second_wait_on_a_live_id_does_not_clear_the_first() {
        let approvals = Approvals::default();
        let host = Host::default();
        let mut first = pin!(approvals.wait(approval("call"), &host));
        assert_eq!(first.as_mut().now_or_never(), None);

        let second = approvals.wait(approval("call"), &host).now_or_never();

        assert_eq!(
            second,
            Some(Outcome::Decided(ApproveToolDecision::Deny)),
            "the duplicate is refused at once"
        );
        assert_eq!(*host.requested.lock().unwrap(), ["call"]);
        assert!(host.failed.lock().unwrap().is_empty(), "no card cleared");
        assert_eq!(approvals.settle("call", ALLOW), Some(approval("call")));
        assert_eq!(first.await, ALLOW, "the first wait gets the user's answer");
        assert!(host.failed.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_settled_wait_leaves_a_new_wait_on_its_id_alone() {
        let approvals = Approvals::default();
        let host = Host::default();
        let mut first = pin!(approvals.wait(approval("call"), &host));
        assert_eq!(first.as_mut().now_or_never(), None);
        approvals.settle("call", ALLOW);
        let mut second = pin!(approvals.wait(approval("call"), &host));
        assert_eq!(second.as_mut().now_or_never(), None);

        assert_eq!(first.await, ALLOW);

        assert_eq!(approvals.get("call"), Some(approval("call")));
        assert!(host.failed.lock().unwrap().is_empty(), "no card cleared");
        approvals.settle("call", ALLOW);
        assert_eq!(second.await, ALLOW);
    }
}

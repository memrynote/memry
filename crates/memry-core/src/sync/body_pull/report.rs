use crate::seams::diagnostics::{DiagnosticItemType, UnopenedCause};
use std::collections::BTreeMap;

/// What one body pull did. A per-document stop is **not** an error: it is an
/// entry in `stopped`, and the next pass retries it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BodyPullReport {
    pub documents: usize,
    /// Documents that took a snapshot baseline (§7.8).
    pub baselines: usize,
    /// Updates stored, each already durable with its cursor.
    pub updates: usize,
    /// Updates at or below the cursor, skipped as replays (§7.9).
    pub replays: usize,
    /// Documents whose pull stopped at an update this client could not open
    /// (§7.9). The cursor did **not** advance past it.
    pub stopped: Vec<String>,
    pub(crate) causes: BTreeMap<(DiagnosticItemType, UnopenedCause), u32>,
    /// Documents whose durable log gained at least one update on this pull, so
    /// a **resident** `Document` for one of these is now behind its own log.
    ///
    /// The storage tier cannot fix that itself: it holds no
    /// [`crate::crdt::registry::DocumentRegistry`], and an update lands in
    /// `yjs_updates` rather than in whatever `Doc` a shell is currently
    /// showing. Without this list the divergence is invisible — the next
    /// `load_plan` replay quietly repairs it, so a shell that never reloads
    /// shows a note that stopped receiving remote edits and reports nothing.
    ///
    /// The same shape as [`crate::sync::pull::PullReport::purged_documents`]:
    /// name the ids, let the caller that owns the registry act.
    pub advanced_documents: Vec<String>,
    /// Documents whose pull yielded at [`super::MAX_PAGES_PER_DOCUMENT`] with the
    /// server still reporting `hasMore`. Nothing was skipped, but the log does
    /// not reach the server's head yet, so a body debt is not settled. Also
    /// documents purged mid-pull (#5356): what was fetched was the purged
    /// body's and is dropped, and the next pass pulls the new one.
    pub incomplete: Vec<String>,
    /// Requests this pull sent, so a caller can hold a per-pass budget.
    pub requests: usize,
}

impl BodyPullReport {
    pub(super) fn stop(&mut self, id: &str, kind: DiagnosticItemType, cause: UnopenedCause) {
        self.stopped.push(id.to_owned());
        let count = self.causes.entry((kind, cause)).or_default();
        *count = count.saturating_add(1);
    }

    pub fn absorb(&mut self, other: BodyPullReport) {
        self.documents += other.documents;
        self.baselines += other.baselines;
        self.updates += other.updates;
        self.replays += other.replays;
        self.stopped.extend(other.stopped);
        for (key, count) in other.causes {
            let total = self.causes.entry(key).or_default();
            *total = total.saturating_add(count);
        }
        self.advanced_documents.extend(other.advanced_documents);
        self.incomplete.extend(other.incomplete);
        self.requests += other.requests;
    }

    /// Whether every document this report covers reached the server's head
    /// and stored everything on the way: the only pull that settles a debt.
    pub fn merged(&self) -> bool {
        self.stopped.is_empty() && self.incomplete.is_empty()
    }
}

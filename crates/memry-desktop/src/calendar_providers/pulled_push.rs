//! Pulled calendar merges reach their provider (#3546). A pulled `calendar_event` or
//! `calendar_binding` that merged (concurrent clocks) may hold a value no device pushed, so the
//! item's push is queued as a local change's is, and the push runner is told. Only an item with a
//! live binding is queued (`VaultCalendar::queue_merged_pushes`): a merge only updates a provider
//! event. A create, and a plain pulled update, are left to the device that made them, as in
//! Electron: a third device creating too would make a second provider event.

use std::sync::Arc;

use memry_core::api::calendar::VaultCalendar;
use memry_core::sync::driver::{AppliedOutcome, AppliedRecord, ApplyObserver};

const SCOPE: &str = "calendar_pulled_push";

/// Told when pushes were queued: `GoogleRunner::push_soon` in the app.
pub type PushSoon = Arc<dyn Fn() + Send + Sync>;

pub struct PulledMergePush {
    calendar: Arc<VaultCalendar>,
    push_soon: PushSoon,
}

impl PulledMergePush {
    pub fn new(calendar: Arc<VaultCalendar>, push_soon: PushSoon) -> Self {
        Self {
            calendar,
            push_soon,
        }
    }
}

impl ApplyObserver for PulledMergePush {
    fn name(&self) -> &str {
        SCOPE
    }

    fn records_applied(&self, batch: &[AppliedRecord]) {
        let merged: Vec<(String, String)> = batch
            .iter()
            .filter(|r| r.outcome == AppliedOutcome::Merged)
            .filter(|r| matches!(r.item_type.as_str(), "calendar_event" | "calendar_binding"))
            .map(|r| (r.item_type.clone(), r.item_id.clone()))
            .collect();
        if merged.is_empty() {
            return;
        }
        let count = merged.len();
        match self.calendar.queue_merged_pushes(merged) {
            Ok(0) => {}
            Ok(_) => (self.push_soon)(),
            Err(error) => tracing::warn!(
                scope = SCOPE,
                count,
                "merged calendar items were not queued for their provider: {error}"
            ),
        }
    }
}

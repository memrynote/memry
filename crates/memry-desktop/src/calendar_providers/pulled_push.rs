//! Pulled calendar changes reach their provider (#3546, #7340). A pulled merge (concurrent clocks)
//! may hold a value no device pushed, and a plain pulled update of an event may come from a device
//! that holds no account for it (iOS, an unlinked desktop, the one-way mode), so the item's push
//! is queued as a local change's is, and the push runner is told. Only an item with a live binding
//! is queued (`VaultCalendar::queue_pulled_pushes`), so the push only updates its provider event:
//! a create is left to the device that made it, as in Electron, since a third device creating too
//! would make a second provider event. Whether this device holds the binding's account is the
//! drain's call, as for a local change: another device's account waits, the one-way mode skips.
//!
//! A plain update of a `calendar_binding` queues nothing: every landed push rewrites its binding
//! (ETag, snapshot), so pushing on it would answer each device's push with another. A device
//! that pulls an update another device already pushed plans nothing once that push's binding
//! lands (`same_as_snapshot`), and one that pushes first meets a 412 that merges Google's equal
//! copy and resends the same body. Only events: a task's, reminder's or inbox snooze's provider
//! input carries the device's zone, so two devices in different zones would never agree on it
//! and would push a task's due time back and forth.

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

/// A pulled outcome that may leave the item's provider event behind.
fn pushes(record: &AppliedRecord) -> bool {
    match record.item_type.as_str() {
        "calendar_binding" => record.outcome == AppliedOutcome::Merged,
        "calendar_event" => matches!(
            record.outcome,
            AppliedOutcome::Merged | AppliedOutcome::Updated
        ),
        _ => false,
    }
}

impl ApplyObserver for PulledMergePush {
    fn name(&self) -> &str {
        SCOPE
    }

    fn records_applied(&self, batch: &[AppliedRecord]) {
        let pulled: Vec<(String, String)> = batch
            .iter()
            .filter(|r| pushes(r))
            .map(|r| (r.item_type.clone(), r.item_id.clone()))
            .collect();
        if pulled.is_empty() {
            return;
        }
        let count = pulled.len();
        match self.calendar.queue_pulled_pushes(pulled) {
            Ok(0) => {}
            Ok(_) => (self.push_soon)(),
            Err(error) => tracing::warn!(
                scope = SCOPE,
                count,
                "pulled calendar items were not queued for their provider: {error}"
            ),
        }
    }
}

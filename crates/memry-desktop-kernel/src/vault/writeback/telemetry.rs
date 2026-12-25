//! Structured telemetry for write-back failures (`note_save_failed`) and recovery
//! (`note_save_recovered`).

use std::collections::BTreeMap;
use std::sync::{Arc, PoisonError, RwLock};
use std::time::Duration;

use super::pass::{Keep, Outcome};
use crate::telemetry::Service;
use crate::telemetry::events::{Metrics, TelemetryEvent};

/// Shared slot holding the active telemetry service, updated by `VaultTier::set_telemetry`.
pub type TelemetrySlot = Arc<RwLock<Option<Arc<Service>>>>;

/// Emits `note_save_failed` (`pending_local` vs `unresolved`) and `note_save_recovered`
/// (`recovered_after_retry`) for write-back passes.
#[derive(Clone, Default)]
pub(crate) struct WriteBackTelemetry {
    slot: Option<TelemetrySlot>,
}

impl WriteBackTelemetry {
    pub(crate) fn new(slot: Option<TelemetrySlot>) -> Self {
        Self { slot }
    }

    fn service(&self) -> Option<Arc<Service>> {
        self.slot
            .as_ref()?
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    pub(crate) fn record_outcome(
        &self,
        outcome: &Outcome,
        took: Duration,
        attempts: u32,
        retry_scheduled: bool,
        was_failing: bool,
        recovered: bool,
    ) {
        let Some(service) = self.service() else {
            return;
        };
        if let Some(event) = outcome_event(
            outcome,
            took,
            attempts,
            retry_scheduled,
            was_failing,
            recovered,
        ) {
            service.track_main_event(event);
        }
    }
}

/// Logs a write-back outcome; `retrying` means the note's previous write failed too.
pub(super) fn log_outcome(scope: &str, note_id: &str, outcome: &Outcome, retrying: bool) {
    match outcome {
        Outcome::Wrote { .. } | Outcome::Unchanged => {
            tracing::debug!(scope, note_id, outcome = ?outcome);
        }
        Outcome::Kept(Keep::Forked(fork)) => {
            tracing::error!(
                scope,
                note_id,
                fork = ?fork,
                "the note's body forked, so its file was kept"
            );
        }
        Outcome::Kept(keep) => {
            tracing::info!(scope, note_id, keep = ?keep, "the file was kept");
        }
        Outcome::Failed(reason) if retrying => {
            tracing::debug!(scope, note_id, "the write-back retry failed: {reason}");
        }
        Outcome::Failed(reason) | Outcome::Broken(reason) => {
            tracing::error!(scope, note_id, "the write-back failed: {reason}");
        }
        Outcome::FrontmatterUnreadable(reason) => {
            tracing::warn!(
                scope,
                note_id,
                "the file's frontmatter does not parse, so it is kept: {reason}"
            );
        }
    }
}

fn outcome_event(
    outcome: &Outcome,
    took: Duration,
    attempts: u32,
    retry_scheduled: bool,
    was_failing: bool,
    recovered: bool,
) -> Option<TelemetryEvent> {
    if recovered && matches!(outcome, Outcome::Wrote { .. } | Outcome::Unchanged) {
        let mut event = Service::event("note_save_recovered", "notes", "writeback_recovered");
        event.object_type = Some("note".to_owned());
        event.source = Some("writeback".to_owned());
        event.result = Some("success".to_owned());
        event.dimensions = Some(BTreeMap::from([
            (
                "recovery_state".to_owned(),
                "recovered_after_retry".to_owned(),
            ),
            ("save_stage".to_owned(), "writeback".to_owned()),
        ]));
        event.metrics = Some(Metrics {
            duration_ms: Some(took.as_millis() as f64),
            retry_count: Some(f64::from(attempts.max(1))),
            ..Metrics::default()
        });
        return Some(event);
    }

    let (error_code, recovery_state) = match outcome {
        Outcome::Failed(_) if retry_scheduled && !was_failing => {
            ("WRITEBACK_WRITE_FAILED", "pending_local")
        }
        Outcome::Failed(_) if !retry_scheduled => ("WRITEBACK_WRITE_FAILED", "unresolved"),
        Outcome::Broken(_) if !was_failing => ("WRITEBACK_BROKEN", "unresolved"),
        Outcome::FrontmatterUnreadable(_) if !was_failing => {
            ("WRITEBACK_FRONTMATTER_UNREADABLE", "unresolved")
        }
        _ => return None,
    };

    let mut event = Service::event("note_save_failed", "notes", "writeback_failed");
    event.object_type = Some("note".to_owned());
    event.source = Some("writeback".to_owned());
    event.result = Some("failed".to_owned());
    event.error_code = Some(error_code.to_owned());
    event.dimensions = Some(BTreeMap::from([
        ("recovery_state".to_owned(), recovery_state.to_owned()),
        ("save_stage".to_owned(), "writeback".to_owned()),
    ]));
    event.metrics = Some(Metrics {
        duration_ms: Some(took.as_millis() as f64),
        retry_count: Some(f64::from(attempts.max(1))),
        ..Metrics::default()
    });
    Some(event)
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;
    use std::sync::Mutex;

    use tokio::sync::broadcast;

    use super::*;
    use crate::telemetry::service::{Context, Sender};
    use crate::vault::writeback::schedule::{Runner, WriteBack};

    fn test_service(dir: &tempfile::TempDir) -> Arc<Service> {
        let context = Context {
            install_id: "550e8400-e29b-41d4-a716-446655440000".into(),
            session_id: "550e8400-e29b-41d4-a716-446655440001".into(),
            app_version: "0.1.0".into(),
            build_channel: "production".into(),
            platform: "darwin".into(),
            arch: "arm64".into(),
            locale: "en".into(),
            timezone_offset_minutes: 0,
        };
        let sender = Sender::new(
            "http://127.0.0.1:1/telemetry/batch",
            crate::seams::transport::NativeTransport::loopback(),
        );
        Arc::new(Service::start(dir.path(), context, sender, true))
    }

    struct ScriptedRunner {
        outcomes: Mutex<VecDeque<Outcome>>,
    }

    impl Runner for ScriptedRunner {
        fn run(&self, _note_id: &str) -> Outcome {
            self.outcomes
                .lock()
                .unwrap()
                .pop_front()
                .unwrap_or(Outcome::Unchanged)
        }

        fn title(&self, _note_id: &str) -> Option<String> {
            Some("Note".into())
        }

        fn edited(&self, _note_id: &str) {}
    }

    #[test]
    fn writeback_emits_pending_local_then_recovered_after_retry() {
        let dir = tempfile::tempdir().expect("tmp");
        let service = test_service(&dir);
        let slot: TelemetrySlot = Arc::new(RwLock::new(Some(Arc::clone(&service))));
        let runner = ScriptedRunner {
            outcomes: Mutex::new(VecDeque::from([
                Outcome::Failed("disk full".into()),
                Outcome::Wrote {
                    hash: "abc".into(),
                    version_kept: false,
                    replaced_outside: false,
                },
            ])),
        };
        let (tx, _rx) = broadcast::channel(8);
        let wb = WriteBack::start_with_telemetry_and_retry(
            runner,
            tx,
            Duration::from_millis(5),
            Some(slot),
        )
        .expect("start");
        wb.schedule("n1");
        assert!(wb.flush(Duration::from_secs(2)));
        // Schedule a second pass to simulate recovery.
        wb.schedule("n1");
        assert!(wb.flush(Duration::from_secs(2)));
        drop(wb);

        let queued = service.queued();
        assert_eq!(queued.len(), 2, "{queued:?}");
        assert_eq!(queued[0].name, "note_save_failed");
        assert_eq!(
            queued[0].error_code.as_deref(),
            Some("WRITEBACK_WRITE_FAILED")
        );
        let fail_dims = queued[0].dimensions.as_ref().expect("fail dims");
        assert_eq!(fail_dims["save_stage"], "writeback");
        assert_eq!(fail_dims["recovery_state"], "pending_local");

        assert_eq!(queued[1].name, "note_save_recovered");
        assert_eq!(queued[1].result.as_deref(), Some("success"));
        let rec_dims = queued[1].dimensions.as_ref().expect("rec dims");
        assert_eq!(rec_dims["save_stage"], "writeback");
        assert_eq!(rec_dims["recovery_state"], "recovered_after_retry");
    }

    #[test]
    fn writeback_emits_unresolved_for_non_retryable_and_exhausted_failures() {
        let dir = tempfile::tempdir().expect("tmp");
        let service = test_service(&dir);
        let slot: TelemetrySlot = Arc::new(RwLock::new(Some(Arc::clone(&service))));
        let runner = ScriptedRunner {
            outcomes: Mutex::new(VecDeque::from([
                Outcome::FrontmatterUnreadable("bad yaml".into()),
                Outcome::Failed("busy".into()),
                Outcome::Failed("busy".into()),
                Outcome::Failed("busy".into()),
                Outcome::Failed("busy".into()),
                Outcome::Failed("busy".into()),
                Outcome::Failed("busy".into()),
                Outcome::Failed("busy".into()),
            ])),
        };
        let (tx, _rx) = broadcast::channel(16);
        let wb = WriteBack::start_with_telemetry_and_retry(
            runner,
            tx,
            Duration::from_millis(1),
            Some(slot),
        )
        .expect("start");
        wb.schedule("frontmatter-note");
        assert!(wb.flush(Duration::from_secs(2)));

        // Trigger 7 consecutive write failures for retry-note to exhaust retries.
        for _ in 0..7 {
            wb.schedule("retry-note");
            assert!(wb.flush(Duration::from_secs(2)));
        }
        drop(wb);

        let queued = service.queued();
        assert_eq!(queued.len(), 3, "{queued:?}");
        assert_eq!(queued[0].name, "note_save_failed");
        assert_eq!(
            queued[0].error_code.as_deref(),
            Some("WRITEBACK_FRONTMATTER_UNREADABLE")
        );
        assert_eq!(
            queued[0].dimensions.as_ref().expect("d")["recovery_state"],
            "unresolved"
        );

        assert_eq!(queued[1].name, "note_save_failed");
        assert_eq!(
            queued[1].dimensions.as_ref().expect("d")["recovery_state"],
            "pending_local"
        );

        assert_eq!(queued[2].name, "note_save_failed");
        assert_eq!(
            queued[2].dimensions.as_ref().expect("d")["recovery_state"],
            "unresolved"
        );
    }
}

//! A TickTick reminder the sink refuses, through `ImportRunner`: the task stays imported and the
//! lost reminder is a skip in the summary and in the run's activity log line.

use std::sync::Arc;

use memry_desktop::import::runner::{ImportRunner, RunRequest, RunTarget};
use memry_desktop::import::{ImportInput, ImportSummary, Registry};
use memry_desktop::vault::activity::{ActivityFilter, ActivityKind, ActivityLog};

use crate::import_support::{RecordingSink, Timeline};
use crate::importer_ticktick::{backup, importer, row, write};

#[tokio::test(flavor = "multi_thread")]
async fn a_failed_reminder_is_reported_skipped() {
    let dir = tempfile::tempdir().unwrap();
    let path = write(
        dir.path(),
        "TickTick.csv",
        &backup(&[row(&[
            ("Title", "Call the bank"),
            ("Due Date", "2999-01-01T00:00:00+0000"),
            ("Reminder", "PT0S"),
        ])]),
    );
    let mut registry = Registry::new();
    registry.register(Arc::new(importer())).unwrap();
    let runner = ImportRunner::new(Arc::new(registry));
    let mut sink = RecordingSink::new(Timeline::default());
    sink.fail_reminder = true;
    let log = ActivityLog::new();
    log.open(dir.path());
    let target = RunTarget {
        vault_root: dir.path().to_path_buf(),
        sink: Arc::new(sink),
        activity: Some(Arc::clone(&log)),
    };
    let request = RunRequest {
        import_id: "reminder".to_owned(),
        importer_id: "ticktick".to_owned(),
        input: ImportInput {
            source_paths: vec![path.to_string_lossy().into_owned()],
            options: None,
        },
    };

    let summary: ImportSummary = runner.run(request, target, |_| {}).await.unwrap();

    assert_eq!((summary.imported, summary.skipped), (1, 1), "{summary:?}");
    assert!(summary.failed.is_empty(), "{summary:?}");
    let reasons = serde_json::to_value(&summary.skipped_reasons).unwrap();
    assert_eq!(
        reasons,
        serde_json::json!([{ "reason": "reminder failed: reminder boom", "count": 1 }])
    );
    log.flush().unwrap();
    let reopened = ActivityLog::new();
    reopened.open(dir.path());
    let entries = reopened.list(100, ActivityFilter::All).entries;
    let line = entries
        .iter()
        .find(|e| e.kind == ActivityKind::Import)
        .unwrap();
    assert_eq!(
        line.items.as_deref(),
        Some(&["Call the bank \u{2014} reminder failed: reminder boom".to_owned()][..])
    );
}

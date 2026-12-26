//! [`after`]'s bookkeeping misses: logged with the task they belong to, never dropped.

use std::collections::HashMap;

use serde_json::json;

use super::after;
use crate::domain::task_activity;
use crate::domain::tasks::{self, NewTask, TaskDetails, TaskWrite};
use crate::storage::open_data;
use crate::storage::repositories::sync_items::{self, ApplyOutcome, InboundRecord};

const NOW: i64 = 1_760_000_000_000;
const DEVICE: &str = "device-a";

#[test]
fn an_activity_row_that_fails_after_the_write_is_answered_as_missed() {
    let dir = tempfile::tempdir().expect("the scratch directory");
    let db = open_data(&dir.path().join("data.db")).expect("open data.db");
    let missed = db
        .call_blocking(|conn| {
            let project = InboundRecord {
                item_type: "project".to_owned(),
                item_id: "pa".to_owned(),
                payload_json: json!({"name": "pa", "color": "#0ea5e9", "statuses": [],
                                     "clock": {"device-b": 1}})
                .to_string(),
                server_cursor: None,
                signer_device_id: None,
                updated_at: NOW,
                deleted_at: None,
            };
            assert_eq!(
                sync_items::apply_remote(conn, &project, NOW)?,
                ApplyOutcome::Applied
            );
            let task = NewTask {
                id: "t1",
                title: "Plan",
                project_id: "pa",
                due_date: None,
                due_time: None,
                priority: 0,
                repeat_config: None,
                tags: &[],
            };
            tasks::create_detailed(conn, &task, &TaskDetails::default(), DEVICE, NOW)?
                .acknowledge();
            conn.execute_batch(&format!(
                "CREATE TEMP TRIGGER no_activity BEFORE INSERT ON sync_items
                  WHEN NEW.item_type = '{}'
                  BEGIN SELECT RAISE(ABORT, 'activity refused'); END;",
                task_activity::ITEM_TYPE
            ))
            .expect("the trigger");
            let write = TaskWrite {
                created: vec!["t1".to_owned()],
                ..TaskWrite::default()
            };
            Ok(after(conn, &write, &HashMap::new(), DEVICE, NOW).0)
        })
        .expect("the write");

    assert_eq!(missed.len(), 1, "{missed:?}");
    assert!(
        missed[0].starts_with("created activity row of task t1: ")
            && missed[0].contains("activity refused"),
        "{}",
        missed[0]
    );
}

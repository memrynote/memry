//! The read that never writes: a flag lookup leaves even a corrupt blob in place.

use serde_json::json;

use super::failed;
use super::tests::{open, patch};

#[test]
fn a_peek_reads_a_corrupt_blob_as_defaults_and_keeps_it() {
    let (app, _dir) = open("app-settings-peek");
    app.set_group("tasks", patch(json!({ "staleInboxDays": 9 })))
        .expect("write");
    assert_eq!(
        app.peek_group("tasks").expect("peek")["staleInboxDays"],
        json!(9)
    );
    app.db
        .call_blocking(|conn| {
            conn.execute(
                "UPDATE local_settings SET value = '{not json' WHERE key = 'tasks'",
                [],
            )
            .map_err(failed)?;
            Ok(())
        })
        .expect("corrupt");

    assert_eq!(
        app.peek_group("tasks").expect("peek")["staleInboxDays"],
        json!(7)
    );
    let raw: String = app
        .db
        .read_blocking(|conn| {
            conn.query_row(
                "SELECT value FROM local_settings WHERE key = 'tasks'",
                [],
                |row| row.get(0),
            )
            .map_err(failed)
        })
        .expect("row");
    assert_eq!(raw, "{not json", "a peek never deletes");
}

//! A pulled task is in the vault's desktop search once its record applies, and out of it once
//! its tombstone does, with no reindex pass between: the projection notes every task write and
//! the search `Vault::search_reporting` returns hears it (`storage::task_writes`), as Electron's
//! search projector hears `task.upserted` and `task.deleted` from its sync apply
//! (`search-projector.ts:587-591`). The task commands are covered through the IPC in
//! `apps/desktop-tauri/src-tauri/tests/task_search.rs`.

use std::sync::Arc;

use memry_core::api::search::Search;
use memry_core::api::vault::Vault;
use memry_core::storage::repositories::sync_items::InboundRecord;
use memry_core::sync::apply::apply_inbound;

const NOW: i64 = 1_760_000_000_000;

fn record(payload: &str, at: i64, deleted_at: Option<i64>) -> InboundRecord {
    InboundRecord {
        item_type: "task".to_owned(),
        item_id: "t1".to_owned(),
        payload_json: payload.to_owned(),
        server_cursor: Some(1),
        signer_device_id: Some("device-b".to_owned()),
        updated_at: at,
        deleted_at,
    }
}

fn task_titles(search: &Arc<Search>, text: &str) -> Vec<String> {
    let found = search.search(text.to_owned(), None, 10).expect("search");
    found.tasks.into_iter().map(|task| task.title).collect()
}

#[test]
fn a_pulled_task_is_found_once_applied_and_gone_once_its_tombstone_applies() {
    let dir = tempfile::tempdir().expect("scratch");
    let vault = Vault::open("vault-1".to_owned(), dir.path().display().to_string()).expect("open");
    let (search, _) = vault.search_reporting(None).expect("index.db");
    let db = vault.db_handle();

    let pulled = record(
        r#"{"title":"Prune the apricots","projectId":"p","clock":{"device-b":1}}"#,
        NOW,
        None,
    );
    db.call_blocking(|conn| apply_inbound(conn, &pulled, NOW))
        .expect("apply");
    assert_eq!(task_titles(&search, "apricots"), ["Prune the apricots"]);

    let gone = record("{}", NOW + 1, Some(NOW + 1));
    db.call_blocking(|conn| apply_inbound(conn, &gone, NOW + 1))
        .expect("apply the tombstone");
    assert_eq!(task_titles(&search, "apricots"), Vec::<String>::new());
}

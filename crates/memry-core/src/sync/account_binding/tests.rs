use super::*;
use crate::domain::saved_filters;
use crate::storage::{open_data, test_support::temp_dir};
use crate::sync::outbox;

fn db() -> (crate::storage::test_support::TempDir, crate::storage::Db) {
    let dir = temp_dir("account-binding");
    let db = open_data(&dir.path().join("data.db")).expect("open");
    (dir, db)
}

fn item(conn: &Connection, id: &str, clock: &str) {
    conn.execute(
        "INSERT INTO sync_items (item_type, item_id, payload_state, clock, updated_at)
         VALUES ('task', ?1, 'full', ?2, 0)",
        params![id, clock],
    )
    .unwrap();
}

#[test]
fn only_the_untouched_inbox_is_automatic_even_when_queued() {
    let (_dir, db) = db();
    db.call_blocking(|conn| {
        assert!(!has_local_rows(conn)?);
        projects::ensure_inbox(conn, 1)?;
        assert!(!has_local_rows(conn)?);
        projects::seed_unclocked(conn, "me", 2)?;
        assert!(!has_local_rows(conn)?);
        let edit = projects::ProjectEdit {
            description: Some(Some("Trip ideas")),
            ..Default::default()
        };
        projects::update(conn, projects::INBOX_ID, &edit, "me", 3)?;
        assert!(has_local_rows(conn)?);
        Ok(())
    })
    .unwrap();
}

#[test]
fn a_saved_filter_counts_even_without_a_pending_push() {
    let (_dir, db) = db();
    db.call_blocking(|conn| {
        let filter = saved_filters::NewSavedFilter {
            id: None,
            name: "Trip ideas",
            config: &serde_json::json!({"filters": {}}),
            expression: None,
        };
        let written = saved_filters::create(conn, &filter, "me", 1)?;
        outbox::ack(conn, &[written.outbox_id().unwrap()])?;
        assert_eq!(outbox::depth(conn)?, 0);
        assert!(has_local_rows(conn)?);
        Ok(())
    })
    .unwrap();
}

#[test]
fn the_binding_round_trips_and_survives_a_reopen() {
    let dir = temp_dir("account-binding");
    let path = dir.path().join("data.db");
    let db = open_data(&path).unwrap();
    db.call_blocking(|conn| {
        assert_eq!(read(conn)?, None);
        write(conn, r#"{"userId":"u1","mode":"sync"}"#)
    })
    .unwrap();
    drop(db);
    let db = open_data(&path).unwrap();
    let json = db.call_blocking(|conn| read(conn)).unwrap();
    assert_eq!(json.as_deref(), Some(r#"{"userId":"u1","mode":"sync"}"#));
}

#[test]
fn only_another_devices_tick_is_foreign_history() {
    let (_dir, db) = db();
    db.call_blocking(|conn| {
        let own = vec!["me-local".to_owned(), "me-server".to_owned()];
        assert!(!has_foreign_history(conn, &own)?);
        item(conn, "a", r#"{"me-local":3,"_offline":1}"#);
        item(conn, "b", r#"{"me-server":1}"#);
        item(conn, "r", r#"{"reminder-fire":1}"#);
        assert!(
            !has_foreign_history(conn, &own)?,
            "own, offline and firing ticks"
        );
        item(conn, "c", r#"{"me-local":1,"other":2}"#);
        assert!(has_foreign_history(conn, &own)?);
        Ok(())
    })
    .unwrap();
}

#[test]
fn a_sign_out_clears_history_and_pause_and_keeps_the_outbox_and_the_server_vault() {
    let (_dir, db) = db();
    db.call_blocking(|conn| {
        conn.execute_batch(
            "INSERT INTO sync_history (id, kind, item_count, created_at) VALUES ('h1', 'push', 1, 1);
             INSERT INTO outbox (item_type, item_id, op, enqueued_at) VALUES ('task', 't', 'upsert', 1);
             INSERT INTO outbox (item_type, item_id, op, enqueued_at) VALUES ('note', 'n', 'crdt', 1);",
        )
        .unwrap();
        write_meta(conn, META_SYNC_PAUSED, "1")?;
        super::super::server_vault::bind(conn, "vault-1")?;
        write(conn, r#"{"userId":"u1","mode":"sync"}"#)?;
        clear_session_state(conn)?;
        let count = |sql: &str| conn.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!(count("SELECT COUNT(*) FROM sync_history"), 0);
        assert_eq!(count("SELECT COUNT(*) FROM outbox"), 2, "every queued row stays");
        assert_eq!(read_meta(conn, META_SYNC_PAUSED)?, None);
        assert_eq!(super::super::server_vault::bound(conn)?.as_deref(), Some("vault-1"));
        assert!(read(conn)?.is_some(), "the binding stays with the folder");
        Ok(())
    })
    .unwrap();
}

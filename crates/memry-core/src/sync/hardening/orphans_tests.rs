use serde_json::json;

use super::*;
use crate::storage::repositories::sync_items::{self, ApplyOutcome, InboundRecord};
use crate::storage::{Db, migrations};

const NOW_MS: i64 = 1_796_000_000_000;

fn legacy_links(conn: &Connection, state: Parent) -> Vec<Link> {
    let parent_row = match state {
        Parent::Absent => {
            "NOT EXISTS (SELECT 1 FROM sync_items p
                             WHERE p.item_type = ?3 AND p.item_id = parent)"
        }
        Parent::Tombstoned => {
            "EXISTS (SELECT 1 FROM sync_items p
                                WHERE p.item_type = ?3 AND p.item_id = parent
                                  AND p.deleted_at IS NOT NULL)"
        }
    };
    let specs: &[(&str, &str, &str)] = match state {
        Parent::Absent => &LINKS,
        Parent::Tombstoned => &CASCADED,
    };
    let mut out = Vec::new();
    for &(child_type, key, parent_type) in specs {
        let sql = format!(
            "SELECT item_id, parent FROM (
               SELECT item_id,
                      CASE WHEN json_valid(payload) THEN json_extract(payload, ?2) END AS parent
                 FROM sync_items
                WHERE item_type = ?1 AND deleted_at IS NULL AND payload IS NOT NULL)
              WHERE typeof(parent) = 'text' AND parent <> '' AND {parent_row}
              ORDER BY item_id"
        );
        let mut stmt = conn.prepare(&sql).unwrap();
        let rows = stmt
            .query_map(
                params![child_type, format!("$.{key}"), parent_type],
                |row| {
                    Ok(Link {
                        child_type: child_type.to_owned(),
                        child_id: row.get(0)?,
                        parent_id: row.get(1)?,
                    })
                },
            )
            .unwrap();
        for row in rows {
            out.push(row.unwrap());
        }
    }
    out
}

fn apply(
    conn: &Connection,
    item_type: &str,
    item_id: &str,
    payload: &str,
    deleted_at: Option<i64>,
) -> ApplyOutcome {
    sync_items::apply_remote_in(
        conn,
        &InboundRecord {
            item_type: item_type.to_owned(),
            item_id: item_id.to_owned(),
            payload_json: payload.to_owned(),
            server_cursor: None,
            signer_device_id: Some("peer".to_owned()),
            updated_at: NOW_MS,
            deleted_at,
        },
        NOW_MS,
    )
    .unwrap()
}

#[test]
fn links_match_legacy_across_corrupt_soft_deleted_empty_and_agent_deleted_at() {
    let db = Db::open_in_memory().unwrap();
    db.call_blocking(|conn| {
        migrations::run_data(conn)?;
        assert_eq!(
            apply(
                conn,
                "project",
                "p-live",
                &json!({"name": "Live", "clock": {"a": 1}}).to_string(),
                None,
            ),
            ApplyOutcome::Applied
        );
        assert_eq!(
            apply(
                conn,
                "project",
                "p-dead",
                &json!({"name": "Dead", "clock": {"a": 1}}).to_string(),
                Some(NOW_MS),
            ),
            ApplyOutcome::Applied
        );
        assert_eq!(
            apply(
                conn,
                "calendar_source",
                "src-dead",
                &json!({"title": "Gone", "clock": {"a": 1}}).to_string(),
                Some(NOW_MS),
            ),
            ApplyOutcome::Applied
        );
        for (id, payload, del) in [
            ("t-ok", json!({"title": "Ok", "projectId": "p-live"}), None),
            (
                "t-dead",
                json!({"title": "DeadP", "projectId": "p-dead"}),
                None,
            ),
            (
                "t-abs",
                json!({"title": "AbsP", "projectId": "p-missing"}),
                None,
            ),
            ("t-empty", json!({"title": "Empty", "projectId": ""}), None),
            ("t-null", json!({"title": "Null", "projectId": null}), None),
            (
                "t-del",
                json!({"title": "DelTask", "projectId": "p-missing"}),
                Some(NOW_MS),
            ),
        ] {
            assert_eq!(
                apply(conn, "task", id, &payload.to_string(), del),
                ApplyOutcome::Applied
            );
        }
        assert_eq!(
            apply(
                conn,
                "calendar_external_event",
                "e-dead",
                &json!({"sourceId": "src-dead", "title": "E1"}).to_string(),
                None,
            ),
            ApplyOutcome::Applied
        );
        assert_eq!(
            apply(
                conn,
                "calendar_external_event",
                "e-abs",
                &json!({"sourceId": "src-missing", "title": "E2"}).to_string(),
                None,
            ),
            ApplyOutcome::Applied
        );
        // Agent message with JSON `deletedAt`: projected `deleted_at` is non-NULL
        // while `sync_items.deleted_at` stays NULL.
        assert_eq!(
            apply(
                conn,
                "agent_message",
                "m-soft",
                &json!({
                    "conversationId": "conv-missing",
                    "role": "user",
                    "deletedAt": NOW_MS
                })
                .to_string(),
                None,
            ),
            ApplyOutcome::Applied
        );

        assert_eq!(
            links(conn, Parent::Absent)?,
            legacy_links(conn, Parent::Absent)
        );
        assert_eq!(
            links(conn, Parent::Tombstoned)?,
            legacy_links(conn, Parent::Tombstoned)
        );

        // Corrupt overwrite of previously valid rows + broken JSON + non-text parent.
        assert!(matches!(
            apply(
                conn,
                "task",
                "t-ok",
                &json!({"title": 123, "projectId": "p-missing"}).to_string(),
                None,
            ),
            ApplyOutcome::Corrupt { .. }
        ));
        assert!(matches!(
            apply(conn, "task", "t-broken", "{not-json", None),
            ApplyOutcome::Corrupt { .. }
        ));
        assert!(matches!(
            apply(
                conn,
                "task",
                "t-num",
                &json!({"title": "Num", "projectId": 42}).to_string(),
                None,
            ),
            ApplyOutcome::Corrupt { .. }
        ));
        assert!(matches!(
            apply(
                conn,
                "task",
                "t-dead",
                &json!({"title": 999, "projectId": "p-live"}).to_string(),
                None,
            ),
            ApplyOutcome::Corrupt { .. }
        ));

        assert_eq!(
            links(conn, Parent::Absent)?,
            legacy_links(conn, Parent::Absent)
        );
        assert_eq!(
            links(conn, Parent::Tombstoned)?,
            legacy_links(conn, Parent::Tombstoned)
        );
        Ok(())
    })
    .unwrap();
}

#[test]
fn orphan_distinct_parent_plans_use_covering_indexes_before_and_after_analyze() {
    let db = Db::open_in_memory().unwrap();
    db.call_blocking(|conn| {
        migrations::run_data(conn)?;
        let tx = crate::storage::nested_tx::begin(conn).unwrap();
        for i in 0..500 {
            tx.execute(
                "INSERT INTO tasks (id, title, project_id) VALUES (?1, 'T', ?2)",
                params![format!("t-{i}"), format!("p-{}", i % 10)],
            )
            .unwrap();
            tx.execute(
                "INSERT INTO calendar_external_events (id, source_id, remote_event_id, start_at)
                 VALUES (?1, ?2, ?1, '2026-01-01T00:00:00Z')",
                params![format!("e-{i}"), format!("s-{}", i % 5)],
            )
            .unwrap();
            tx.execute(
                "INSERT INTO agent_messages (id, conversation_id, role, content, status)
                 VALUES (?1, ?2, 'user', '', 'completed')",
                params![format!("m-{i}"), format!("c-{}", i % 8)],
            )
            .unwrap();
        }
        tx.commit().unwrap();

        let check = |stage: &str| {
            for (src, idx) in [
                (&LINK_SOURCES[0], "idx_tasks_live_project"),
                (&LINK_SOURCES[1], "idx_cal_ext_live_source"),
                (&LINK_SOURCES[2], "agent_messages_conversation"),
            ] {
                let live = if src.filter_projected_live {
                    "deleted_at IS NULL AND "
                } else {
                    ""
                };
                let sql = format!(
                    "EXPLAIN QUERY PLAN
                     WITH distinct_parents AS MATERIALIZED (
                       SELECT DISTINCT {col} AS parent
                         FROM {table} INDEXED BY {idx}
                        WHERE {live}{col} <> ''
                     )
                     SELECT parent FROM distinct_parents
                      WHERE NOT EXISTS (SELECT 1 FROM sync_items p
                                         WHERE p.item_type = ?1 AND p.item_id = parent)",
                    col = src.parent_col,
                    table = src.table,
                );
                let mut stmt = conn.prepare(&sql).unwrap();
                let plan: Vec<String> = stmt
                    .query_map([src.parent_type], |r| r.get(3))
                    .unwrap()
                    .collect::<Result<_, _>>()
                    .unwrap();
                assert!(
                    plan.iter().any(|s| s.contains(&format!("INDEX {idx}"))),
                    "{stage} ({}): expected INDEX {idx} in {plan:?}",
                    src.table
                );
                assert!(
                    !plan.iter().any(|s| s.contains("SCAN sync_items")),
                    "{stage} ({}): unexpected sync_items scan in {plan:?}",
                    src.table
                );
            }
        };
        check("before ANALYZE");
        conn.execute_batch("ANALYZE;").unwrap();
        check("after ANALYZE");
        Ok(())
    })
    .unwrap();
}

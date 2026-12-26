//! The inbox list command's page (`InboxItems::list`, Electron's `handleList`,
//! `apps/desktop/src/main/inbox/queries.ts:61-117`), paged in SQL since #7586, returns the rows
//! and order the whole-list read it replaced returned, and Electron's `total` and `hasMore`, for
//! every filter, sort and window the command takes, on a real vault.

use std::sync::{Arc, Mutex};

use memry_core::api::errors::StorageError;
use memry_core::api::inbox::Inbox;
use memry_core::seams::secure_store::SecureStore;
use memry_core::storage::Db;
use memry_desktop::services::inbox_items::{CaptureTextInput, InboxItems, InboxListInput};

use crate::vault_env::env;

const CAPTURES: usize = 150;
const BASE: i64 = 1_765_000_000_000;

fn failed(err: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: err.to_string(),
    }
}

/// The page the command returned before #7586: every active row (`list_active`: `created_at`
/// newest first, then `id`), filtered by type, stable-sorted on `handleList`'s column, paged.
fn whole_list_page(inbox: &Inbox, input: &InboxListInput) -> Vec<(String, Vec<String>)> {
    let mut rows = inbox.list(input.include_snoozed.unwrap_or(false)).unwrap();
    if let Some(item_type) = &input.item_type {
        rows.retain(|row| &row.item_type == item_type);
    }
    let sort_by = input.sort_by.as_deref().unwrap_or("created");
    let ascending = input.sort_order.as_deref() == Some("asc");
    rows.sort_by(|a, b| {
        let order = match sort_by {
            "modified" => a
                .modified_at_ms
                .unwrap_or(a.created_at_ms)
                .cmp(&b.modified_at_ms.unwrap_or(b.created_at_ms)),
            "title" => a.title.cmp(&b.title),
            _ => a.created_at_ms.cmp(&b.created_at_ms),
        };
        if ascending { order } else { order.reverse() }
    });
    rows.into_iter()
        .skip(input.offset.unwrap_or(0) as usize)
        .take(input.limit.unwrap_or(50) as usize)
        .map(|row| (row.id, row.tags))
        .collect()
}

/// Electron's `handleList` count (`apps/desktop/src/main/inbox/queries.ts:65-77,98-103`) with
/// this schema's tombstone filter: every matching `inbox_items` row, payload unchecked.
fn electron_total(db: &Db, input: &InboxListInput) -> u32 {
    let snooze = if input.include_snoozed.unwrap_or(false) {
        ""
    } else {
        "AND snoozed_until IS NULL"
    };
    let item_type = input.item_type.clone();
    db.read_blocking(move |conn| {
        conn.query_row(
            &format!(
                "SELECT count(*) FROM inbox_items
                  WHERE (?1 IS NULL OR type = ?1) AND filed_at IS NULL {snooze}
                    AND archived_at IS NULL AND deleted_at IS NULL"
            ),
            [&item_type],
            |row| row.get(0),
        )
        .map_err(failed)
    })
    .unwrap()
}

#[test]
fn the_sql_page_matches_the_whole_list_page_for_every_filter_sort_and_window() {
    let kept = Mutex::new(None);
    let mut e = env(|store| {
        *kept.lock().unwrap() = Some(store);
        None
    });
    let store: Arc<dyn SecureStore> = kept.into_inner().unwrap().expect("the store");
    e.open();
    let open = e.session.current().unwrap();
    let items = InboxItems::open(&open, store.clone()).unwrap();
    let inbox = open.vault.inbox(store).unwrap();

    let ids: Vec<String> = (0..CAPTURES)
        .map(|i| {
            let response = items.capture_text(CaptureTextInput {
                content: format!("Capture {i}"),
                tags: (i % 4 == 0).then(|| vec![format!("t{}", i % 3), "x".to_owned()]),
                ..CaptureTextInput::default()
            });
            response.item.expect("captured").id
        })
        .collect();
    // Ties on every sort column, captures without `created_at` or `modified_at`, every type the
    // filter takes, and snoozed, filed, archived and deleted rows.
    open.vault
        .db_handle()
        .call_blocking(|conn| {
            let tx = conn.transaction().map_err(failed)?;
            for (i, id) in ids.iter().enumerate() {
                let i = i as i64;
                let at = |every: i64, rest: i64| (i % every == rest).then_some(BASE + i);
                tx.execute(
                    "UPDATE inbox_items SET type = ?2, title = ?3, created_at = ?4,
                            modified_at = ?5, snoozed_until = ?6, filed_at = ?7,
                            archived_at = ?8, deleted_at = ?9
                      WHERE id = ?1",
                    rusqlite::params![
                        id,
                        ["note", "link", "image", "reminder"][(i % 4) as usize],
                        format!(
                            "{}{}",
                            ["b", "A", "a", "\u{e9}", "B"][(i % 5) as usize],
                            i % 4
                        ),
                        (i % 23 != 4).then_some(BASE + i / 3),
                        (i % 5 != 0).then_some(BASE + (i * 37) % 60),
                        at(7, 1).map(|at| at + 1_000_000_000),
                        at(11, 2),
                        at(13, 3),
                        at(17, 5),
                    ],
                )
                .map_err(failed)?;
            }
            tx.commit().map_err(failed)
        })
        .unwrap();
    // An active capture whose payload is not valid JSON is not in `inbox_view`, so not listed,
    // but Electron's count, which reads `inbox_items` alone, counts it (Kaan, #7587).
    let hidden = &ids[6];
    open.vault
        .db_handle()
        .call_blocking(|conn| {
            conn.execute(
                "UPDATE sync_items SET payload = '{' WHERE item_type = 'inbox' AND item_id = ?1",
                [hidden],
            )
            .map_err(failed)
        })
        .unwrap();

    // Electron's `handleList` rows for its defaults but the limit, less the capture `inbox_view`
    // does not hold, and its count, which holds it. Its `ORDER BY` has no tie-break, so the rows
    // are compared as a set.
    let mut electron: Vec<String> = open
        .vault
        .db_handle()
        .read_blocking(|conn| {
            let mut statement = conn
                .prepare(
                    "SELECT id FROM inbox_items
                      WHERE filed_at IS NULL AND snoozed_until IS NULL AND archived_at IS NULL
                        AND deleted_at IS NULL
                      ORDER BY created_at DESC",
                )
                .map_err(failed)?;
            statement
                .query_map([], |row| row.get(0))
                .map_err(failed)?
                .collect::<rusqlite::Result<_>>()
                .map_err(failed)
        })
        .unwrap();
    let electron_count = electron.len();
    electron.retain(|id| id != hidden);
    assert_eq!(
        electron.len(),
        electron_count - 1,
        "the hidden capture is active"
    );
    electron.sort();
    let first = items
        .list(InboxListInput {
            limit: Some(200),
            ..InboxListInput::default()
        })
        .unwrap();
    let mut listed: Vec<String> = first.items.into_iter().map(|item| item.id).collect();
    listed.sort();
    assert!(listed.len() > 50, "{}", listed.len());
    assert_eq!((listed, first.total as usize), (electron, electron_count));

    let db = open.vault.db_handle();
    let mut compared = 0;
    for item_type in [None, Some("note"), Some("reminder")] {
        for include_snoozed in [false, true] {
            for sort_by in ["created", "modified", "title"] {
                for sort_order in ["desc", "asc"] {
                    for (limit, offset) in [(50, 0), (50, 50), (7, 3), (200, 0), (10, 500)] {
                        let input = InboxListInput {
                            item_type: item_type.map(str::to_owned),
                            include_snoozed: Some(include_snoozed),
                            sort_by: Some(sort_by.to_owned()),
                            sort_order: Some(sort_order.to_owned()),
                            limit: Some(limit),
                            offset: Some(offset),
                        };
                        let page = items.list(input.clone()).unwrap();
                        let got: Vec<_> = page
                            .items
                            .into_iter()
                            .map(|item| (item.id, item.tags))
                            .collect();
                        assert!(got.iter().all(|(id, _)| id != hidden), "{input:?}");
                        let total = electron_total(&db, &input);
                        let has_more = input.offset.unwrap() + (got.len() as u32) < total;
                        assert_eq!(
                            (got, page.total, page.has_more),
                            (whole_list_page(&inbox, &input), total, has_more),
                            "{input:?}"
                        );
                        compared += 1;
                    }
                }
            }
        }
    }
    assert_eq!(compared, 180);
}

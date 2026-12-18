//! The notes and journal days this device opened, newest first: Quick Open's
//! list before anything is typed.
//!
//! Device-local UI state in `data.db` (migration 0020): never synced, never
//! logged, gone with the vault on sign-out. A row names an item, so it can
//! outlive it: [`list`] checks every row the way a search hit is checked and
//! skips an item deleted since it was opened. Until this device has opened
//! anything still live, [`list`] falls back to the most recently modified
//! notes, so the list is not empty on a first launch.

use rusqlite::{Connection, params};

use super::{MatchKind, SearchHit, failed, is_live, note_kind};
use crate::api::errors::StorageError;

/// How many opened items a vault keeps, newest first.
pub const OPENS_CAP: u32 = 30;

/// One listed item and when it was opened, or last modified for the
/// fallback, in epoch milliseconds: what a shell merges other lists by.
#[derive(Debug, Clone, PartialEq)]
pub struct Opened {
    /// Shaped like a hit, with a score of zero, so a shell opens it through
    /// the route it opens a hit through.
    pub hit: SearchHit,
    pub opened_at: i64,
}

/// Records that the note or journal day `id` was opened.
///
/// Reopening an item replaces its row, so it moves to the top rather than
/// appearing twice. The stamp is kept above every stored one, so two opens in
/// one millisecond still list newest first. The oldest rows past
/// [`OPENS_CAP`] are dropped. An id that is neither a live note nor a live
/// journal day, such as a day page with nothing written yet, is not recorded.
pub fn record(data: &Connection, id: &str, title: &str, now_ms: i64) -> Result<(), StorageError> {
    let item_type = if is_live(data, "journal", id)? {
        "journal"
    } else if is_live(data, "note", id)? {
        "note"
    } else {
        return Ok(());
    };
    data.execute(
        "INSERT INTO note_opens (item_type, item_id, title, opened_at)
         VALUES (?1, ?2, ?3,
                 max(?4, COALESCE((SELECT max(opened_at) + 1 FROM note_opens), ?4)))
         ON CONFLICT (item_type, item_id) DO UPDATE SET
           title = excluded.title, opened_at = excluded.opened_at",
        params![item_type, id, title, now_ms],
    )
    .map_err(failed)?;
    data.execute(
        "DELETE FROM note_opens WHERE rowid NOT IN (
           SELECT rowid FROM note_opens ORDER BY opened_at DESC, item_id LIMIT ?1)",
        params![OPENS_CAP],
    )
    .map_err(failed)?;
    Ok(())
}

/// The opened items that are still live, newest first, or the most recently
/// modified notes when there are none.
///
/// A note lists under its current title; a renamed note does not keep the
/// name it was opened under.
pub fn list(data: &Connection) -> Result<Vec<Opened>, StorageError> {
    let opened = live(
        data,
        "SELECT o.item_id, COALESCE(n.title, o.title), o.opened_at FROM note_opens o
         LEFT JOIN notes n ON n.id = o.item_id
         ORDER BY o.opened_at DESC, o.item_id LIMIT ?1",
    )?;
    if !opened.is_empty() {
        return Ok(opened);
    }
    live(
        data,
        "SELECT id, title, COALESCE(modified_at, 0) FROM notes WHERE deleted_at IS NULL
         ORDER BY modified_at DESC, id LIMIT ?1",
    )
}

/// The rows of `sql` (id, title, stamp) whose items are live.
fn live(data: &Connection, sql: &str) -> Result<Vec<Opened>, StorageError> {
    let mut statement = data.prepare(sql).map_err(failed)?;
    let rows = statement
        .query_map(params![OPENS_CAP], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
            ))
        })
        .map_err(failed)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(failed)?;
    let mut hits = Vec::new();
    for (id, title, opened_at) in rows {
        let Some(kind) = note_kind(data, &id)? else {
            continue;
        };
        hits.push(Opened {
            hit: SearchHit {
                id,
                title,
                kind,
                score: 0.0,
                snippet: Vec::new(),
                match_kind: MatchKind::Body,
                matched_name: None,
            },
            opened_at,
        });
    }
    Ok(hits)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::search::HitKind;
    use crate::storage::Db;
    use crate::storage::migrations::{DATA_MIGRATIONS, run};

    fn migrated() -> Db {
        let db = Db::open_in_memory().expect("open");
        db.call_blocking(|conn| run(conn, DATA_MIGRATIONS))
            .expect("migrate");
        db
    }

    fn note(conn: &Connection, id: &str, modified_at: i64) {
        conn.execute(
            "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at)
             VALUES ('note', ?1, '{}', 'full', 1)",
            params![id],
        )
        .expect("sync item");
        conn.execute(
            "INSERT INTO notes (id, title, modified_at) VALUES (?1, ?2, ?3)",
            params![id, format!("title {id}"), modified_at],
        )
        .expect("note");
    }

    fn ids(conn: &Connection) -> Vec<String> {
        list(conn)
            .expect("list")
            .into_iter()
            .map(|opened| opened.hit.id)
            .collect()
    }

    #[test]
    fn opened_items_list_newest_first_and_route_like_hits() {
        migrated()
            .call_blocking(|conn| {
                note(conn, "n1", 1);
                conn.execute(
                    "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at)
                     VALUES ('journal', 'j1', '{}', 'full', 1)",
                    [],
                )
                .map_err(failed)?;
                conn.execute(
                    "INSERT INTO journal_entries (id, date) VALUES ('j1', '2026-01-14')",
                    [],
                )
                .map_err(failed)?;
                record(conn, "n1", "old name", 1)?;
                record(conn, "j1", "2026-01-14", 2)?;

                let hits = list(conn)?;
                assert_eq!(hits[0].opened_at, 2);
                let hits: Vec<_> = hits.into_iter().map(|opened| opened.hit).collect();
                let kinds: Vec<_> = hits.iter().map(|hit| hit.kind.clone()).collect();
                assert_eq!(
                    kinds,
                    [
                        HitKind::Journal {
                            date: "2026-01-14".to_owned()
                        },
                        HitKind::Note {
                            emoji: None,
                            icon_color: None,
                            folder_path: None
                        },
                    ]
                );
                assert_eq!(hits[1].title, "title n1", "the current title wins");
                Ok(())
            })
            .expect("opens");
    }

    #[test]
    fn reopening_moves_an_item_to_the_top_once() {
        migrated()
            .call_blocking(|conn| {
                note(conn, "n1", 1);
                note(conn, "n2", 1);
                record(conn, "n1", "a", 5)?;
                record(conn, "n2", "b", 5)?;
                record(conn, "n1", "a", 5)?;
                assert_eq!(ids(conn), ["n1", "n2"]);
                Ok(())
            })
            .expect("opens");
    }

    #[test]
    fn only_the_newest_thirty_are_kept() {
        migrated()
            .call_blocking(|conn| {
                for index in 0..32 {
                    let id = format!("n{index:02}");
                    note(conn, &id, 0);
                    record(conn, &id, "t", index)?;
                }
                let count: i64 = conn
                    .query_row("SELECT count(*) FROM note_opens", [], |row| row.get(0))
                    .map_err(failed)?;
                assert_eq!(count, 30);
                let expected: Vec<_> = (2..32).rev().map(|index| format!("n{index:02}")).collect();
                assert_eq!(ids(conn), expected);
                Ok(())
            })
            .expect("opens");
    }

    #[test]
    fn a_deleted_item_is_skipped() {
        migrated()
            .call_blocking(|conn| {
                note(conn, "n1", 1);
                note(conn, "n2", 1);
                record(conn, "n1", "a", 1)?;
                record(conn, "n2", "b", 2)?;
                record(conn, "never-synced", "c", 3)?;
                let rows: i64 = conn
                    .query_row("SELECT count(*) FROM note_opens", [], |row| row.get(0))
                    .map_err(failed)?;
                assert_eq!(rows, 2, "an id that is not live is not recorded");
                conn.execute(
                    "UPDATE sync_items SET deleted_at = 9 WHERE item_id = 'n2'",
                    [],
                )
                .map_err(failed)?;
                assert_eq!(ids(conn), ["n1"]);
                Ok(())
            })
            .expect("opens");
    }

    #[test]
    fn with_nothing_live_opened_the_recently_modified_notes_list() {
        migrated()
            .call_blocking(|conn| {
                note(conn, "old", 1);
                note(conn, "new", 9);
                note(conn, "gone", 20);
                conn.execute(
                    "UPDATE sync_items SET deleted_at = 9 WHERE item_id = 'gone'",
                    [],
                )
                .map_err(failed)?;
                assert_eq!(ids(conn), ["new", "old"]);
                record(conn, "gone", "g", 1)?;
                assert_eq!(ids(conn), ["new", "old"], "a dead open still falls back");
                record(conn, "old", "o", 2)?;
                assert_eq!(ids(conn), ["old"]);
                Ok(())
            })
            .expect("opens");
    }

    /// 0020 adds the table to a `data.db` an older build wrote.
    #[test]
    fn an_older_data_database_gains_an_empty_opens_table() {
        let db = Db::open_in_memory().expect("open");
        db.call_blocking(|conn| {
            run(conn, &DATA_MIGRATIONS[..19])?;
            note(conn, "n1", 1);
            assert_eq!(run(conn, &DATA_MIGRATIONS[..20])?, 20);
            record(conn, "n1", "t", 1)?;
            assert_eq!(ids(conn), ["n1"]);
            Ok(())
        })
        .expect("migrate");
    }
}

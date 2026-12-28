//! Orphan repair, Electron's `repairOrphans`
//! (`apps/desktop/src/main/sync/engine/orphan-repair.ts:48-64`): a child
//! record whose parent is gone.
//!
//! Three children name a parent: a task its project (`task-handler.ts:41`),
//! an external calendar event its source
//! (`calendar-external-event-handler.ts:56`), and an agent message its
//! conversation (`agent-message-handler.ts:72-120`). Electron's tables bind
//! them (by a foreign key, or by hand for the message), so a child that lands
//! before its parent is deferred, and a child whose parent was deleted, by a
//! cascade sync never saw, is re-pulled on every manifest check for ever
//! (#837). This core stores the child as it comes, so nothing loops; what is
//! left is the outcome:
//!
//! - **A parent this device never held is fetched by id.** Once per parent
//!   per pull loop: one that the server does not serve (Electron's default
//!   `inbox` project, never a record) stays absent, and its children stay.
//! - **A task or an external event whose parent is a tombstone here is
//!   tombstoned**, and the delete pushed, which is what the cascade should
//!   have pushed. The children are fetched again first, so a move a peer
//!   pushed with the parent's delete (this core's project delete moves its
//!   tasks to the inbox) lands before the check, and a child with a local
//!   change queued is left to that change. The deleting side pushes a
//!   parent's delete only while no row of the child type is queued
//!   ([`crate::sync::outbox::claim`]), so a move in backoff is never
//!   overtaken by the delete it came with. A parent whose own delete is still
//!   queued here keeps its children: the server has not seen that delete, so a
//!   peer's new child of it is no orphan yet, and the peers' repair settles it
//!   once the delete lands.
//! - **A message of a deleted conversation is kept**: a soft-deleted
//!   conversation counts as present (`agent-message-handler.ts:104-107`), and
//!   no delete of one cascades to its messages, here or in Electron.
//!
//! **More conservative than Electron, on purpose:** Electron also takes a
//! parent the server did not return as gone (`orphan-repair.ts:96-103`). Here
//! only a tombstone is: absence carries no clock (chapter 05 §5.12.3, last
//! rule), and a parent that is only absent leaves its children in place.
//!
//! The repair runs at the end of a hardened pull run that reached the head of
//! the feed and applied something, so every delete and move pushed before it
//! has landed.

use std::collections::BTreeSet;
use std::sync::Mutex;

use rusqlite::{Connection, params};

use crate::api::errors::StorageError;
use crate::domain::notes::tombstone_local;
use crate::domain::tasks;
use crate::sync::outbox::{self, Change};
use crate::sync::pull::{PullError, PullLoop};

/// `(child type, payload key naming the parent, parent type)`.
pub const LINKS: [(&str, &str, &str); 3] = [
    ("task", "projectId", "project"),
    ("calendar_external_event", "sourceId", "calendar_source"),
    ("agent_message", "conversationId", "agent_conversation"),
];

/// The children a tombstoned parent's delete cascades to: every link but the
/// message's, whose conversation counts as present deleted.
pub const CASCADED: [(&str, &str, &str); 2] = [LINKS[0], LINKS[1]];

/// What a repair did.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct OrphanOutcome {
    /// Parents fetched by id because no row of them was held.
    pub fetched_parents: Vec<String>,
    /// Children tombstoned because their parent is.
    pub tombstoned: Vec<(String, String)>,
}

/// The parents already fetched by one pull loop, so an absent one costs one
/// request per loop, not one per run.
#[derive(Debug, Default)]
pub struct OrphanRepair {
    fetched: Mutex<BTreeSet<String>>,
}

/// One live child and the parent its payload names.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Link {
    pub child_type: String,
    pub child_id: String,
    pub parent_id: String,
}

/// Where a parent stands here.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Parent {
    Absent,
    Tombstoned,
}

impl OrphanRepair {
    pub async fn run(&self, pull: &PullLoop) -> Result<OrphanOutcome, PullError> {
        let mut outcome = OrphanOutcome::default();
        let absent: Vec<String> = {
            let found = pull.db().read(|conn| links(conn, Parent::Absent)).await?;
            let fresh: BTreeSet<String> = found
                .into_iter()
                .map(|link| link.parent_id)
                .filter(|id| !self.fetched_lock().contains(id))
                .collect();
            fresh.into_iter().collect()
        };
        if !absent.is_empty() {
            pull.fetch_ids(&absent).await?;
            self.fetched_lock().extend(absent.iter().cloned());
            outcome.fetched_parents = absent;
        }

        let orphaned = pull
            .db()
            .read(|conn| links(conn, Parent::Tombstoned))
            .await?;
        if orphaned.is_empty() {
            return Ok(outcome);
        }
        let Some(device_id) = pull.clock_device().map(str::to_owned) else {
            eprintln!(
                "memry-core: {} orphaned record(s) kept: no device id to tombstone them under",
                orphaned.len()
            );
            return Ok(outcome);
        };
        let children: Vec<String> = orphaned.iter().map(|link| link.child_id.clone()).collect();
        pull.fetch_ids(&children).await?;
        outcome.tombstoned = pull
            .db()
            .call(move |conn| tombstone_orphans(conn, &device_id, super::super::pull::now_ms()))
            .await?;
        Ok(outcome)
    }
}

impl OrphanRepair {
    fn fetched_lock(&self) -> std::sync::MutexGuard<'_, BTreeSet<String>> {
        self.fetched
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

/// Projected child-table metadata matching [`LINKS`].
struct LinkSource {
    child_type: &'static str,
    json_key: &'static str,
    parent_type: &'static str,
    table: &'static str,
    parent_col: &'static str,
    /// Covering index pinned with `INDEXED BY` so `ANALYZE` never falls back
    /// to a non-covering index that fetches every table row to check `deleted_at`.
    index_name: &'static str,
    /// `true` when the projected table's `deleted_at` matches `sync_items.deleted_at`.
    /// `agent_messages` sets `deleted_at` from JSON `deletedAt` as well, so its
    /// liveness is checked against `sync_items` when an absent parent is found.
    filter_projected_live: bool,
}

const LINK_SOURCES: [LinkSource; 3] = [
    LinkSource {
        child_type: "task",
        json_key: "projectId",
        parent_type: "project",
        table: "tasks",
        parent_col: "project_id",
        index_name: "idx_tasks_live_project",
        filter_projected_live: true,
    },
    LinkSource {
        child_type: "calendar_external_event",
        json_key: "sourceId",
        parent_type: "calendar_source",
        table: "calendar_external_events",
        parent_col: "source_id",
        index_name: "idx_cal_ext_live_source",
        filter_projected_live: true,
    },
    LinkSource {
        child_type: "agent_message",
        json_key: "conversationId",
        parent_type: "agent_conversation",
        table: "agent_messages",
        parent_col: "conversation_id",
        index_name: "agent_messages_conversation",
        filter_projected_live: false,
    },
];

/// Every live, fully stored child whose parent is in `state` here: of every
/// link when absent, of the [`CASCADED`] ones when a tombstone.
pub(crate) fn links(conn: &Connection, state: Parent) -> Result<Vec<Link>, StorageError> {
    let parent_row = match state {
        Parent::Absent => {
            "NOT EXISTS (SELECT 1 FROM sync_items p
                             WHERE p.item_type = ?1 AND p.item_id = parent)"
        }
        Parent::Tombstoned => {
            "EXISTS (SELECT 1 FROM sync_items p
                                WHERE p.item_type = ?1 AND p.item_id = parent
                                  AND p.deleted_at IS NOT NULL)"
        }
    };
    let has_corrupt: bool = conn
        .prepare_cached("SELECT EXISTS(SELECT 1 FROM sync_items WHERE corrupt_at IS NOT NULL)")
        .and_then(|mut s| s.query_row([], |row| row.get(0)))
        .map_err(failed)?;

    let sources = match state {
        Parent::Absent => &LINK_SOURCES[..],
        Parent::Tombstoned => &LINK_SOURCES[..2],
    };
    let mut found = Vec::new();
    for src in sources {
        let live_filter = if src.filter_projected_live {
            "deleted_at IS NULL AND "
        } else {
            ""
        };
        let distinct_sql = format!(
            "WITH distinct_parents AS MATERIALIZED (
               SELECT DISTINCT {col} AS parent
                 FROM {table} INDEXED BY {idx}
                WHERE {live_filter}{col} <> ''
             )
             SELECT parent FROM distinct_parents WHERE {parent_row}",
            col = src.parent_col,
            table = src.table,
            idx = src.index_name,
        );
        let bad_parents: Vec<String> = {
            let mut stmt = conn.prepare_cached(&distinct_sql).map_err(failed)?;
            let rows = stmt
                .query_map([src.parent_type], |row| row.get::<_, String>(0))
                .map_err(failed)?;
            rows.collect::<Result<Vec<_>, _>>().map_err(failed)?
        };

        let mut type_links = Vec::new();
        if !bad_parents.is_empty() {
            let bad_json =
                serde_json::to_string(&bad_parents).map_err(|err| StorageError::Failed {
                    what: err.to_string(),
                })?;
            let child_live = if src.filter_projected_live {
                "c.deleted_at IS NULL AND "
            } else {
                ""
            };
            let children_sql = format!(
                "SELECT c.id, c.{col}
                   FROM {table} c
                   JOIN sync_items s
                     ON s.item_type = ?1 AND s.item_id = c.id
                  WHERE {child_live}c.{col} IN (SELECT value FROM json_each(?2))
                    AND s.deleted_at IS NULL
                    AND s.payload IS NOT NULL
                    AND s.corrupt_at IS NULL
                  ORDER BY c.id",
                col = src.parent_col,
                table = src.table,
            );
            let mut stmt = conn.prepare_cached(&children_sql).map_err(failed)?;
            let rows = stmt
                .query_map(params![src.child_type, bad_json], |row| {
                    Ok(Link {
                        child_type: src.child_type.to_owned(),
                        child_id: row.get(0)?,
                        parent_id: row.get(1)?,
                    })
                })
                .map_err(failed)?;
            for row in rows {
                type_links.push(row.map_err(failed)?);
            }
        }

        if has_corrupt {
            // Corrupt payloads are not projected (or hold stale projections);
            // scan only `corrupt_at IS NOT NULL` rows via `sync_items_corrupt_at`.
            // `CASE`, not `AND`: SQLite does not promise to test `json_valid`
            // first, and `json_extract` of a sealed or broken payload throws.
            let corrupt_parent_row = match state {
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
            let corrupt_sql = format!(
                "SELECT item_id, parent FROM (
                   SELECT item_id,
                          CASE WHEN json_valid(payload) THEN json_extract(payload, ?2) END AS parent
                     FROM sync_items
                    WHERE corrupt_at IS NOT NULL
                      AND item_type = ?1 AND deleted_at IS NULL AND payload IS NOT NULL
                 )
                 WHERE typeof(parent) = 'text' AND parent <> '' AND {corrupt_parent_row}
                 ORDER BY item_id"
            );
            let mut stmt = conn.prepare_cached(&corrupt_sql).map_err(failed)?;
            let rows = stmt
                .query_map(
                    params![
                        src.child_type,
                        format!("$.{}", src.json_key),
                        src.parent_type
                    ],
                    |row| {
                        Ok(Link {
                            child_type: src.child_type.to_owned(),
                            child_id: row.get(0)?,
                            parent_id: row.get(1)?,
                        })
                    },
                )
                .map_err(failed)?;
            let mut added_corrupt = false;
            for row in rows {
                type_links.push(row.map_err(failed)?);
                added_corrupt = true;
            }
            if added_corrupt {
                type_links.sort_by(|a, b| a.child_id.cmp(&b.child_id));
            }
        }
        found.extend(type_links);
    }
    Ok(found)
}

/// Tombstones each live child of a tombstoned parent that has no change
/// queued and whose parent's delete is not still queued here (the claim may
/// hold it without bound), through its type's delete, so the delete is clocked past the
/// child and queued in the same transaction (`withIncrementedClock`,
/// `orphan-repair.ts:204`).
pub(crate) fn tombstone_orphans(
    conn: &Connection,
    device_id: &str,
    now_ms: i64,
) -> Result<Vec<(String, String)>, StorageError> {
    let mut tombstoned = Vec::new();
    for link in links(conn, Parent::Tombstoned)? {
        let parent_type = CASCADED
            .iter()
            .find(|(child, _, _)| *child == link.child_type)
            .map_or("", |(_, _, parent)| *parent);
        let queued: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM outbox WHERE item_type = ?1 AND item_id = ?2)
                     OR EXISTS(SELECT 1 FROM outbox
                                WHERE item_type = ?3 AND item_id = ?4 AND op = ?5)",
                params![
                    link.child_type,
                    link.child_id,
                    parent_type,
                    link.parent_id,
                    outbox::OP_DELETE
                ],
                |row| row.get(0),
            )
            .map_err(failed)?;
        if queued {
            continue;
        }
        let (child_type, id) = (link.child_type.as_str(), link.child_id.as_str());
        match child_type {
            "task" => tasks::delete(conn, id, device_id, now_ms)?.acknowledge(),
            _ => outbox::commit(conn, &Change::delete(child_type, id), now_ms, |tx| {
                tombstone_local(tx, child_type, id, device_id, now_ms)
            })?
            .acknowledge(),
        }
        eprintln!("memry-core: tombstoning a {child_type} whose parent is deleted");
        tombstoned.push((link.child_type, link.child_id));
    }
    Ok(tombstoned)
}

fn failed(error: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
    }
}

#[cfg(test)]
#[path = "orphans_tests.rs"]
mod tests;

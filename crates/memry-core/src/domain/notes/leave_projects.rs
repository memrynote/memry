//! A deleted note leaves every project (desktop's
//! `cleanupProjectLinksForDeletedNote`,
//! `packages/domain-tasks/src/commands-projects.ts:209`, spec §4 "Cleanup
//! rules"): its entries go from each project's `links`, and each project whose
//! home note it was gets `homeNoteId` cleared. Peers learn both only through
//! the project payloads, so each project written is queued for sync.

use rusqlite::{Connection, params};

use crate::api::errors::StorageError;
use crate::domain::projects;

use super::failed;

/// Runs inside the delete's transaction, before the tombstone: the links are
/// dropped only for a live markdown note ([`projects::sync_links_from_property`]
/// with no names), and the tombstone then commits together with the project
/// writes, so no peer receives a delete that leaves a dangling link or home
/// note behind.
///
/// A project this build cannot edit never blocks the delete: like each link
/// drop, its home clear is rolled back to its savepoint and logged, and the
/// other projects are still written. Desktop deletes first and cleans up after
/// (`apps/desktop/src/main/notes/domain.ts:160-166`), so it never blocks either.
pub(super) fn leave_projects(
    tx: &Connection,
    note_id: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<(), StorageError> {
    projects::sync_links_from_property(tx, note_id, &[], device_id, now_ms)?;
    let homed: Vec<String> = tx
        .prepare("SELECT id FROM projects WHERE home_note_id = ?1 AND deleted_at IS NULL")
        .and_then(|mut statement| {
            statement
                .query_map(params![note_id], |row| row.get(0))?
                .collect()
        })
        .map_err(failed)?;
    for project_id in homed {
        tx.execute_batch("SAVEPOINT note_leaves_home")
            .map_err(failed)?;
        let outcome = projects::set_home_note(tx, &project_id, None, device_id, now_ms);
        let end = match &outcome {
            Ok(_) => "RELEASE note_leaves_home",
            Err(_) => "ROLLBACK TO note_leaves_home; RELEASE note_leaves_home",
        };
        tx.execute_batch(end).map_err(failed)?;
        if let Err(error) = outcome {
            eprintln!(
                "memry-core: home note of project {project_id} not cleared on the delete of \
                 note {note_id}: {error}"
            );
        }
    }
    Ok(())
}

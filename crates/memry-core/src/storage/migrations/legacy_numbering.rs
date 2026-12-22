//! Reconciles `data.db` migration histories with the shipped desktop numbering.
//!
//! main shipped data migrations 13 `calendar_cursor_reset`, 14 `calendar_foreign_cursor_reset`,
//! 15 `saved_filter_expressions`, 16 `inbox_attachments`, 17 `search_recents`, 18
//! `note_attachment_uploads` and 19 `attachment_download_failures`. feat/tauri-v2's first ten own
//! migrations now run as 20..29. Earlier feat/tauri-v2 builds numbered them 13..22 (generation A,
//! before #4052), then 15..24 (generation B, before main's 15 and 16 were merged), then 17..26
//! (generation C, before main's 17 was merged, #4438), then 18..27 (generation D, before main's
//! 18 was merged, #5221), then 19..28 (generation E, before main's 19 was merged, #5917). Those
//! builds ran on test machines only, but their files must still open with every row, and they
//! never ran the main migrations their own numbers took.
//!
//! The counter alone cannot tell the numberings apart: a file at 20 can be any of them. The
//! schema can. A migration commits before its counter moves, so a generation whose own first
//! version is F holds `OWN_TABLES[V - F]` at V. The crash window of §A.0 adds at most the next
//! table. So at V a generation-A file (F = 13) holds `OWN_TABLES[V - 13]`, a generation-B file
//! (F = 15) holds at most `OWN_TABLES[V - 14]`, and a file of this numbering (F = 20) at most
//! `OWN_TABLES[V - 19]`. Generation A is checked first: a generation-A file also holds
//! generation B's table for its version, so the order decides. A renumbered file lands where
//! both checks read the table of a later migration, which it lacks, so a later open leaves the
//! file alone.
//!
//! Generations C, D and E own more migrations than `OWN_TABLES` lists, so their tables cannot place
//! a file past the tenth, and generation E is one step behind: old V's table belongs to new V + 1,
//! which a file at new V holds in its crash window. The main migration each one skipped can
//! (`SKIPPED`): a generation-C file at 17 or later holds `note_snapshots` and neither
//! `search_recents` nor `note_attachment_uploads`; a generation-D file at 18 or later holds
//! `note_snapshots` and `search_recents` but not `note_attachment_uploads`; a generation-E file at
//! 19 or later holds `note_snapshots`, `search_recents` and `note_attachment_uploads` but not
//! `attachment_download_failures`. Every file of this numbering past 16 holds `search_recents`,
//! past 17 `note_attachment_uploads`, past 18 `attachment_download_failures`, and generations A
//! and B are matched first. A file main took to M (18 or 19) that a generation-D or -E build then
//! opened ran that build's own migrations from M + 1 and never `note_snapshots`: past M it holds
//! main's migration M and `local_settings` without `note_snapshots`, which no other numbering
//! leaves, so it runs the main migrations after M and `note_snapshots` and moves up by
//! `OWN_FIRST - M`. Those checks hold only because no migration ever drops `search_recents`,
//! `note_attachment_uploads`, `attachment_download_failures` or `note_snapshots` without
//! creating it again in the same transaction.
//!
//! `attachment_download_failures` has a second creator: feat/tauri-v2's own `attachment_sync`
//! (36 here, old 35 in generation E) rebuilds it in Electron's shape, keyed by `owner_id`
//! (#5917). So a generation-E file past old 34 holds it too. Only a file at least that far has
//! the Electron shape, and there the counter places it: a generation-E file at V holds what
//! migration V + 1 of this numbering creates, and a file of this numbering at V does not. The
//! crash window of §A.0 is the one exception, and there V + 1 has committed, so moving the file
//! to V + 1 is right as well.
//!
//! For #7867 both numberings had shipped. iOS used 20..22 for note opens, previews, and
//! icon colors. Keep desktop's numbers and replay only the additive desktop prefix skipped
//! at the overlap. The iOS tables stay in place and the numbered tail creates them for desktop.

use std::ops::RangeInclusive;

use rusqlite::{Connection, TransactionBehavior};

use super::{DATA_MIGRATIONS, Migration, latest_version, user_version};
use crate::api::errors::StorageError;

/// feat/tauri-v2's own migrations in order, each by the table only it creates.
const OWN_TABLES: [&str; 10] = [
    "note_snapshots",
    "local_settings",
    "note_files",
    "note_positions",
    "note_file_hashes",
    "note_place_owed",
    "wiki_name_keys",
    "vault_locks",
    "note_large_files",
    "note_file_marks",
];

/// The version this numbering gives `OWN_TABLES[0]`.
const OWN_FIRST: u32 = 20;
const OVERLAP_LAST: u32 = 22;
const GENERATION_E_LAST: u32 = 48;
const TAURI_ICON_COLORS: u32 = 56;

// Explicit column lists keep this check independent of column order and additive fields.
const ADOPTED_TABLES: [(&str, &str, &[&str]); 7] = [
    (
        "note_opens",
        "item_type,item_id,title,opened_at",
        &["item_type,item_id"],
    ),
    ("note_previews", "note_id,runs", &["note_id"]),
    (
        "item_icon_colors",
        "item_type,item_id,icon_color",
        &["item_type,item_id"],
    ),
    (
        "note_snapshots",
        "id,note_id,content,title,word_count,content_hash,reason,created_at",
        &["id"],
    ),
    (
        "recovery_log",
        "quarantine_name,completed_at,rows_copied,rows_rejected,detail",
        &["quarantine_name"],
    ),
    ("local_settings", "key,value,updated_at", &["key"]),
    (
        "note_files",
        "note_id,path,file_type,mime_type,file_size,content_hash,local_only,indexed_at",
        &["note_id", "path"],
    ),
];

/// Generations C, D and E, oldest first: the main migration whose number each one gave
/// `OWN_TABLES[0]`, and the table only that migration creates. Such a file never ran that
/// migration or any later main one (see the module comment).
const SKIPPED: [(u32, &str); 3] = [
    (17, "search_recents"),
    (18, "note_attachment_uploads"),
    (19, "attachment_download_failures"),
];

/// An earlier numbering: the version it gave `OWN_TABLES[0]`, and the main migrations it never
/// ran, by version.
struct Generation {
    first: u32,
    missed: RangeInclusive<u32>,
}

/// Checked in this order (see the module comment).
const GENERATIONS: [Generation; 2] = [
    Generation {
        first: 13,
        missed: 13..=19,
    },
    Generation {
        first: 15,
        missed: 15..=19,
    },
];

impl Generation {
    fn shift(&self) -> u32 {
        OWN_FIRST - self.first
    }

    /// The table only this generation's migration `version` created.
    fn table_at(&self, version: u32) -> Option<&'static str> {
        let index = version.checked_sub(self.first)?;
        OWN_TABLES.get(usize::try_from(index).ok()?).copied()
    }
}

/// Reconciles overlapping histories before running the numbered migrations.
///
/// The missed migrations and any counter change commit in one transaction. Recheck the schema
/// and counter under the write lock so a second opener sees either the old or repaired file.
pub(super) fn renumber(conn: &mut Connection) -> Result<(), StorageError> {
    let version = user_version(conn)?;
    let needs_adoption = |version| version < latest_version(DATA_MIGRATIONS);
    if !needs_adoption(version) && move_of(conn, version)?.is_none() {
        return Ok(());
    }
    let fail = |err: rusqlite::Error| StorageError::Migration {
        version,
        what: format!("reconciling data.db at {version}: {err}"),
    };
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(fail)?;
    let version = user_version(&tx)?;
    if needs_adoption(version) {
        validate_adopted_tables(&tx, version)?;
    }
    let Some((shift, missed_versions)) = move_of(&tx, version)? else {
        return Ok(());
    };
    let target = version + shift;
    for migration in missed(&missed_versions) {
        tx.execute_batch(migration.sql)
            .map_err(|err| StorageError::Migration {
                version: migration.version,
                what: format!(
                    "reconciling data.db at {version}: {}: {err}",
                    migration.name
                ),
            })?;
    }
    if shift != 0 {
        tx.pragma_update(None, "user_version", target)
            .map_err(fail)?;
    }
    tx.commit().map_err(fail)
}

/// Compile, but do not execute, writes through the shipped columns and conflict keys.
/// The reconciliation lock covers these checks and any replay. Unlike a schema-text
/// comparison, SQLite accepts either a primary key or an equivalent unique index.
fn validate_adopted_tables(conn: &Connection, version: u32) -> Result<(), StorageError> {
    for (table, columns, keys) in ADOPTED_TABLES {
        if !has_object(conn, table)? {
            continue;
        }
        let incompatible = |detail: &str| StorageError::Migration {
            version,
            what: format!("incompatible data.db table {table}: {detail}"),
        };
        for key in keys {
            let sql = format!(
                "INSERT INTO {table} ({columns}) SELECT {columns} FROM {table} WHERE 0
                 ON CONFLICT ({key}) DO NOTHING"
            );
            conn.prepare(&sql)
                .map_err(|err| incompatible(&err.to_string()))?;
        }
        let default_error = |err: rusqlite::Error| incompatible(&err.to_string());
        let mut defaults = conn
            .prepare(
                "SELECT dflt_value FROM pragma_table_xinfo(?1)
                  WHERE hidden = 0 AND \"notnull\" != 0
                    AND instr(',' || ?2 || ',', ',' || lower(name) || ',') = 0",
            )
            .map_err(default_error)?;
        let mut rows = defaults.query([table, columns]).map_err(default_error)?;
        while let Some(row) = rows.next().map_err(default_error)? {
            let default: Option<String> = row.get(0).map_err(default_error)?;
            if default.as_deref().is_none_or(is_null_literal) {
                return Err(incompatible("an extra column requires an explicit value"));
            }
        }
    }
    Ok(())
}

/// SQLite exposes the default as text and can leave inner parentheses and comments.
/// Recognize the bare NULL token without evaluating the default or treating 'NULL' as null.
fn is_null_literal(mut sql: &str) -> bool {
    let mut found = false;
    loop {
        sql = sql.trim_ascii_start();
        if sql.is_empty() {
            return found;
        }
        if let Some(rest) = sql.strip_prefix(['(', ')']) {
            sql = rest;
        } else if let Some(rest) = sql.strip_prefix("--") {
            sql = rest.split_once('\n').map_or("", |(_, rest)| rest);
        } else if let Some(rest) = sql.strip_prefix("/*") {
            sql = rest.split_once("*/").map_or("", |(_, rest)| rest);
        } else if !found
            && sql
                .get(..4)
                .is_some_and(|token| token.eq_ignore_ascii_case("null"))
        {
            found = true;
            sql = &sql[4..];
        } else {
            return false;
        }
    }
}

/// The additive migrations one history took for the other branch's steps.
fn missed(versions: &RangeInclusive<u32>) -> impl Iterator<Item = &'static Migration> + '_ {
    DATA_MIGRATIONS
        .iter()
        .filter(|m| versions.contains(&m.version))
}

/// How far a file at `version` moves and which of main's migrations it runs on the way, when an
/// earlier numbering left it.
fn move_of(
    conn: &Connection,
    version: u32,
) -> Result<Option<(u32, RangeInclusive<u32>)>, StorageError> {
    if let Some(overlap) = skipped_ios_overlap(conn, version)? {
        return Ok(Some((0, overlap)));
    }
    if let Some(generation) = generation_of(conn, version)? {
        return Ok(Some((generation.shift(), generation.missed.clone())));
    }
    if !has_table(conn, OWN_TABLES[0])? {
        // main took the file to M, then a generation-D (M = 18) or -E (M = 19) build took M
        // for its own `note_snapshots` and ran the rest from M + 1: without `note_snapshots`
        // and main's migrations after M.
        if !has_table(conn, OWN_TABLES[1])? {
            return Ok(None);
        }
        for &(main_last, main_table) in SKIPPED[1..].iter().rev() {
            if version > main_last && ran_main(conn, version, main_table)? {
                return Ok(Some((OWN_FIRST - main_last, main_last + 1..=OWN_FIRST)));
            }
        }
        return Ok(None);
    }
    for (first, table) in SKIPPED {
        if version >= first && !ran_main(conn, version, table)? {
            return Ok(Some((OWN_FIRST - first, first..=OWN_FIRST - 1)));
        }
    }
    Ok(None)
}

/// iOS's v20–22 tables distinguish a collision from the other desktop numberings. A build
/// without this repair could have already committed later desktop steps with a missing prefix.
fn skipped_ios_overlap(
    conn: &Connection,
    version: u32,
) -> Result<Option<RangeInclusive<u32>>, StorageError> {
    if !(OWN_FIRST..=TAURI_ICON_COLORS).contains(&version)
        || !(has_table(conn, "note_opens")?
            || has_table(conn, "note_previews")?
            || (version < TAURI_ICON_COLORS && has_table(conn, "item_icon_colors")?))
    {
        return Ok(None);
    }
    let prefix = OWN_FIRST..=version.min(OVERLAP_LAST);
    for step in prefix.clone() {
        if !holds_migration(conn, step)? {
            return Ok(Some(prefix));
        }
    }
    Ok(None)
}

/// The earlier generation whose table for `version` the file holds, if any. Such a file must
/// hold every earlier table of that generation too, because each migration committed before
/// the next ran. One that lacks any did not come from an earlier build, so it is refused, not
/// renumbered.
fn generation_of(
    conn: &Connection,
    version: u32,
) -> Result<Option<&'static Generation>, StorageError> {
    for generation in &GENERATIONS {
        let Some(table) = generation.table_at(version) else {
            continue;
        };
        if !has_table(conn, table)? {
            continue;
        }
        for old in generation.first..version {
            let Some(earlier) = generation.table_at(old) else {
                continue;
            };
            if !has_table(conn, earlier)? {
                return Err(StorageError::Migration {
                    version: version + generation.shift(),
                    what: format!(
                        "data.db at {version} holds an earlier desktop numbering's tables but not \
                         {earlier} (its migration {old}), so it is not renumbered"
                    ),
                });
            }
        }
        return Ok(Some(generation));
    }
    Ok(None)
}

/// Whether a file at `version` that holds `note_snapshots` ran main's migration creating
/// `table`. An Electron-shaped `attachment_download_failures` came from `attachment_sync`, and
/// says main's ran only when the counter has caught up with the schema (see the module comment).
fn ran_main(conn: &Connection, version: u32, table: &str) -> Result<bool, StorageError> {
    if !has_table(conn, table)? {
        return Ok(false);
    }
    if table != "attachment_download_failures" || !has_column(conn, table, "owner_id")? {
        return Ok(true);
    }
    // Generation E ended at 48. Later tables may already exist from iOS, not a shift.
    Ok(version > GENERATION_E_LAST || !holds_migration(conn, version + 1)?)
}

/// Whether the file holds every table, index and trigger data migration `version` creates.
fn holds_migration(conn: &Connection, version: u32) -> Result<bool, StorageError> {
    let Some(migration) = DATA_MIGRATIONS.iter().find(|m| m.version == version) else {
        return Ok(false);
    };
    let created = created_objects(migration.sql);
    if created.is_empty() {
        return Ok(false);
    }
    for name in created {
        if !has_object(conn, name)? {
            return Ok(false);
        }
    }
    Ok(true)
}

/// The name after each `IF NOT EXISTS` of a migration's statements, comments left out.
fn created_objects(sql: &str) -> Vec<&str> {
    sql.lines()
        .map(|line| line.split("--").next().unwrap_or_default())
        .flat_map(|line| line.split("IF NOT EXISTS").skip(1))
        .filter_map(|rest| rest.split_whitespace().next())
        .map(|name| name.trim_end_matches('('))
        .collect()
}

fn has_object(conn: &Connection, name: &str) -> Result<bool, StorageError> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM sqlite_schema WHERE name = ?1 COLLATE NOCASE)",
        [name],
        |row| row.get(0),
    )
    .map_err(|err| StorageError::Failed {
        what: format!("could not read the data.db schema: {err}"),
    })
}

fn has_column(conn: &Connection, table: &str, column: &str) -> Result<bool, StorageError> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2)",
        [table, column],
        |row| row.get(0),
    )
    .map_err(|err| StorageError::Failed {
        what: format!("could not read the data.db schema: {err}"),
    })
}

fn has_table(conn: &Connection, table: &str) -> Result<bool, StorageError> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?1)",
        [table],
        |row| row.get(0),
    )
    .map_err(|err| StorageError::Failed {
        what: format!("could not read the data.db schema: {err}"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Each generation misses exactly main's migrations its numbers took, and each own table is
    /// created by one migration only, the one this numbering puts at `OWN_FIRST` + its index.
    #[test]
    fn the_own_tables_and_the_missed_migrations_match_the_list() {
        let missed: Vec<Vec<_>> = GENERATIONS
            .iter()
            .map(|g| missed(&g.missed).map(|m| (m.version, m.name)).collect())
            .collect();
        assert_eq!(
            missed,
            [
                vec![
                    (13, "calendar_cursor_reset"),
                    (14, "calendar_foreign_cursor_reset"),
                    (15, "saved_filter_expressions"),
                    (16, "inbox_attachments"),
                    (17, "search_recents"),
                    (18, "note_attachment_uploads"),
                    (19, "attachment_download_failures"),
                ],
                vec![
                    (15, "saved_filter_expressions"),
                    (16, "inbox_attachments"),
                    (17, "search_recents"),
                    (18, "note_attachment_uploads"),
                    (19, "attachment_download_failures"),
                ],
            ]
        );
        for (version, table) in SKIPPED {
            let creates = format!("CREATE TABLE IF NOT EXISTS {table} ");
            let creators: Vec<_> = DATA_MIGRATIONS
                .iter()
                .filter(|m| m.sql.contains(&creates))
                .map(|m| m.version)
                .collect();
            // `attachment_sync` rebuilds main's table in Electron's shape (`ran_main`).
            let expected = match table {
                "attachment_download_failures" => vec![version, 36],
                _ => vec![version],
            };
            assert_eq!(creators, expected, "{table}");
        }
        assert_eq!(
            created_objects(DATA_MIGRATIONS[36].sql),
            [
                "search_recent_icons",
                "recently_opened",
                "recently_opened_opened"
            ],
            "what `holds_migration` reads for 37"
        );
        for (index, table) in (0u32..).zip(OWN_TABLES) {
            let creates = format!("CREATE TABLE IF NOT EXISTS {table} ");
            let creators: Vec<_> = DATA_MIGRATIONS
                .iter()
                .filter(|m| m.sql.contains(&creates))
                .map(|m| m.version)
                .collect();
            assert_eq!(creators, [OWN_FIRST + index], "{table}");
        }
    }
}

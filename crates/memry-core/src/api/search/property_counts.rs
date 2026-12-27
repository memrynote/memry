//! Property usage counts over a folder or tag's note set ([`Search::property_counts`]).
//!
//! Kept in its own module so `folder_view.rs` stays under the file line ceiling.

use std::collections::HashSet;

use crate::api::errors::StorageError;
use crate::domain::folder_view::{self, PropertyCount};
use crate::domain::journal_ops::links::id_list;
use crate::domain::notes::failed;

use super::Search;

/// Crossover between SQL PK seeks (`note_id IN (...) GROUP BY name`) and a
/// single covering scan of `idx_np_name_note_type` filtered by a Rust `HashSet`.
const LARGE_ID_THRESHOLD: usize = 2048;

impl Search {
    /// How many of the notes `ids` hold each property, `fields` added unheld
    /// ([`folder_view::property_counts`]).
    pub fn property_counts(
        &self,
        ids: &[String],
        fields: &[(String, String)],
    ) -> Result<Vec<PropertyCount>, StorageError> {
        if ids.is_empty() {
            return Ok(folder_view::property_counts(std::iter::empty(), fields));
        }
        let mut counts: Vec<PropertyCount> = if ids.len() < LARGE_ID_THRESHOLD {
            self.property_counts_small(ids)?
        } else {
            self.property_counts_large(ids)?
        };
        if !fields.is_empty() {
            let mut present: HashSet<String> = counts.iter().map(|c| c.name.clone()).collect();
            for (name, type_name) in fields {
                if present.insert(name.clone()) {
                    counts.push(PropertyCount {
                        name: name.clone(),
                        type_name: type_name.clone(),
                        usage_count: 0,
                    });
                }
            }
        }
        counts.sort_by_key(|a| std::cmp::Reverse(a.usage_count));
        Ok(counts)
    }

    fn property_counts_small(&self, ids: &[String]) -> Result<Vec<PropertyCount>, StorageError> {
        let list = id_list(ids.iter().map(String::as_str))?;
        self.index.read_blocking(move |index| {
            let mut stmt = index
                .prepare_cached(
                    "WITH agg AS ( \
                       SELECT name, COUNT(*) AS cnt, MIN(rowid) AS first_rid \
                       FROM note_properties \
                       WHERE note_id IN (SELECT value FROM json_each(?1)) \
                       GROUP BY name \
                     ) \
                     SELECT a.name, p.type, a.cnt \
                     FROM agg a \
                     JOIN note_properties p ON p.rowid = a.first_rid \
                     ORDER BY a.first_rid",
                )
                .map_err(failed)?;
            let rows = stmt
                .query_map([&list], |row| {
                    let count: i64 = row.get(2)?;
                    Ok(PropertyCount {
                        name: row.get(0)?,
                        type_name: row.get(1)?,
                        usage_count: u32::try_from(count).unwrap_or(u32::MAX),
                    })
                })
                .map_err(failed)?;
            rows.collect::<Result<_, _>>().map_err(failed)
        })
    }

    fn property_counts_large(&self, ids: &[String]) -> Result<Vec<PropertyCount>, StorageError> {
        // `idx_np_name_note_type` orders rows by `(name, note_id)` under SQLite's
        // `BINARY` collation (identical to Rust's UTF-8 `str::cmp`), so a sorted
        // slice + linear two-pointer merge filters each property's `note_id`s
        // with zero hashing and zero per-row allocations.
        let mut wanted: Vec<&str> = ids.iter().map(String::as_str).collect();
        wanted.sort_unstable();
        wanted.dedup();
        let mut groups: Vec<(String, String, u32, i64)> = self.index.read_blocking(|index| {
            let mut stmt = index
                .prepare_cached(
                    "SELECT name, note_id, type, rowid \
                     FROM note_properties INDEXED BY idx_np_name_note_type \
                     ORDER BY name, note_id",
                )
                .map_err(failed)?;
            let mut rows = stmt.query([]).map_err(failed)?;
            let mut out: Vec<(String, String, u32, i64)> = Vec::new();
            let mut cur_name = String::new();
            let mut cur_type = String::new();
            let mut cur_count: u32 = 0;
            let mut cur_min_rid = i64::MAX;
            let mut cursor: usize = 0;
            while let Some(row) = rows.next().map_err(failed)? {
                let name = text_col(row, 0)?;
                if name != cur_name {
                    if cur_count > 0 {
                        out.push((
                            std::mem::take(&mut cur_name),
                            std::mem::take(&mut cur_type),
                            cur_count,
                            cur_min_rid,
                        ));
                    } else {
                        cur_name.clear();
                    }
                    cur_name.push_str(name);
                    cur_count = 0;
                    cur_min_rid = i64::MAX;
                    cursor = 0;
                }
                if cursor >= wanted.len() {
                    continue;
                }
                let note_id = text_col(row, 1)?;
                while cursor < wanted.len() && wanted[cursor] < note_id {
                    cursor += 1;
                }
                if cursor < wanted.len() && wanted[cursor] == note_id {
                    cursor += 1;
                    cur_count += 1;
                    let rid: i64 = row.get(3).map_err(failed)?;
                    if cur_count == 1 || rid < cur_min_rid {
                        cur_min_rid = rid;
                        let t = text_col(row, 2)?;
                        cur_type.clear();
                        cur_type.push_str(t);
                    }
                }
            }
            if cur_count > 0 {
                out.push((cur_name, cur_type, cur_count, cur_min_rid));
            }
            Ok(out)
        })?;
        groups.sort_by_key(|(_, _, _, min_rid)| *min_rid);
        Ok(groups
            .into_iter()
            .map(|(name, type_name, usage_count, _)| PropertyCount {
                name,
                type_name,
                usage_count,
            })
            .collect())
    }
}

fn text_col<'a>(row: &'a rusqlite::Row<'_>, index: usize) -> Result<&'a str, StorageError> {
    row.get_ref(index)
        .map_err(failed)?
        .as_str()
        .map_err(|error| StorageError::Failed {
            what: error.to_string(),
        })
}

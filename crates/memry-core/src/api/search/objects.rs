//! The reads behind objects, the notes a tag with fields makes into records of a kind
//! (`queries/tag-objects.ts`, `tag-schema-counts.ts`), and the object search and Linked here
//! over them ([`tag_objects`]). Not on the FFI surface: iOS keeps no
//! files.

use std::collections::{HashMap, HashSet};

use serde_json::Value;

use crate::api::errors::StorageError;
use crate::domain::journal_ops::links::{Item, id_list, live_items};
use crate::domain::link_reads;
use crate::domain::note_stats;
use crate::domain::notes::failed;
use crate::domain::property_values::indexed_value;
use crate::domain::tag_objects::linked_here::{self, Summary};
use crate::domain::tag_objects::search::{self, Candidate};
use crate::domain::tag_objects::{self, LinkedGroup, ObjectMatch, Resolved};
use crate::markdown::frontmatter::js::iso_string;
use crate::storage::tag_folds;

use super::Search;

impl Search {
    /// Every markdown note that is not a journal day, with its file's header tags in their
    /// order (Electron's `note_tags` rows with `in_header`, `objectRow`). A note's header is
    /// what makes it an object of a tag, never a body `#tag`.
    pub fn object_headers(&self) -> Result<Vec<(String, Vec<String>)>, StorageError> {
        let headers = self.index.read_blocking(note_stats::undated_header_tags)?;
        let markdown: HashSet<String> = self.data.read_blocking(|data| {
            let mut statement = data
                .prepare("SELECT note_id FROM note_files WHERE file_type = 'markdown'")
                .map_err(failed)?;
            let ids = statement
                .query_map([], |row| row.get::<_, String>(0))
                .map_err(failed)?
                .collect::<Result<HashSet<_>, _>>()
                .map_err(failed)?;
            Ok(ids)
        })?;
        Ok(headers
            .into_iter()
            .filter(|(id, tags)| !tags.is_empty() && markdown.contains(id))
            .collect())
    }

    /// The objects whose title matches `query` (`searchObjects`): those of `tag` and the tags
    /// that extend it, or of every tag with fields, at most `limit` of them.
    pub fn search_objects(
        &self,
        resolved: &Resolved,
        query: &str,
        tag: Option<&str>,
        limit: usize,
    ) -> Result<Vec<ObjectMatch>, StorageError> {
        let tags = match tag {
            Some(tag) => tag_objects::family_of(tag, resolved).unwrap_or_default(),
            None => tag_objects::field_tags(resolved),
        };
        if tags.is_empty() {
            return Ok(Vec::new());
        }
        let members = match self.indexed_object_members(&tags)? {
            Some(members) => members,
            None => search::members(self.object_headers()?, &tags),
        };
        if members.is_empty() {
            return Ok(Vec::new());
        }
        let candidate_ids = id_list(members.keys().map(String::as_str))?;
        let found: Vec<(String, String, i64)> = self.data.read_blocking(move |data| {
            // `CROSS JOIN` pins the small `json_each` candidate set as the outer
            // loop so SQLite never scans `idx_note_files_type_path` pre-ANALYZE.
            let mut stmt = data
                .prepare_cached(
                    "SELECT n.id, n.title, COALESCE(n.modified_at, n.created_at, 0) \
                     FROM json_each(?1) ids \
                     CROSS JOIN notes n ON n.id = ids.value \
                     CROSS JOIN note_files f ON f.note_id = n.id AND f.file_type = 'markdown' \
                     WHERE n.deleted_at IS NULL \
                       AND n.id NOT GLOB 'j[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' \
                       AND NOT EXISTS (SELECT 1 FROM journal_entries j WHERE j.id = n.id)",
                )
                .map_err(failed)?;
            let rows = stmt
                .query_map([&candidate_ids], |row| {
                    Ok((row.get(0)?, row.get(1)?, row.get(2)?))
                })
                .map_err(failed)?;
            rows.collect::<Result<_, _>>().map_err(failed)
        })?;
        let candidates = found
            .into_iter()
            .filter_map(|(id, title, stamp)| {
                Some(Candidate {
                    tag: members.get(&id)?.clone(),
                    id,
                    title,
                    modified: iso_string(stamp),
                })
            })
            .collect();
        let ranked = search::ranked(candidates, query, limit);
        if ranked.is_empty() {
            return Ok(Vec::new());
        }

        let ranked_ids = id_list(ranked.iter().map(|candidate| candidate.id.as_str()))?;
        let values: HashMap<String, HashMap<String, Value>> =
            self.index.read_blocking(move |index| {
                let mut stmt = index
                    .prepare_cached(
                        "SELECT note_id, name, value, type FROM note_properties \
                         WHERE note_id IN (SELECT value FROM json_each(?1)) \
                           AND value IS NOT NULL \
                         ORDER BY rowid",
                    )
                    .map_err(failed)?;
                let rows = stmt
                    .query_map([&ranked_ids], |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, String>(2)?,
                            row.get::<_, String>(3)?,
                        ))
                    })
                    .map_err(failed)?;
                let mut out: HashMap<String, HashMap<String, Value>> = HashMap::new();
                for row in rows {
                    let (note_id, name, text, type_name) = row.map_err(failed)?;
                    out.entry(note_id)
                        .or_default()
                        .insert(name, indexed_value(text, &type_name));
                }
                Ok(out)
            })?;
        let refs: Vec<&str> = values
            .values()
            .flat_map(HashMap::values)
            .flat_map(tag_objects::note_refs)
            .collect();
        let titles: HashMap<String, String> = if refs.is_empty() {
            HashMap::new()
        } else {
            let ref_ids = id_list(refs.into_iter())?;
            self.data.read_blocking(move |data| {
                let mut stmt = data
                    .prepare_cached(
                        "SELECT n.id, n.title \
                         FROM json_each(?1) ids \
                         CROSS JOIN notes n ON n.id = ids.value \
                         WHERE n.deleted_at IS NULL \
                           AND n.id NOT GLOB 'j[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' \
                           AND NOT EXISTS (SELECT 1 FROM journal_entries j WHERE j.id = n.id)",
                    )
                    .map_err(failed)?;
                let rows = stmt
                    .query_map([&ref_ids], |row| Ok((row.get(0)?, row.get(1)?)))
                    .map_err(failed)?;
                rows.collect::<Result<_, _>>().map_err(failed)
            })?
        };
        let title_of = |id: &str| titles.get(id).cloned();
        let empty = HashMap::new();
        Ok(ranked
            .into_iter()
            .map(|candidate| {
                let subtitle = search::subtitle(
                    values.get(&candidate.id).unwrap_or(&empty),
                    resolved.get(&candidate.tag),
                    title_of,
                );
                search::matched(candidate, subtitle, resolved)
            })
            .collect())
    }

    /// Indexed member lookup for [`Self::search_objects`]: for every undated note
    /// whose header carries any tag key in `tags`, returns its earliest matching
    /// tag key (`MIN(pos)`). Returns `None` when unsettled non-ASCII header folds
    /// exist so the caller falls back to [`Self::object_headers`].
    fn indexed_object_members(
        &self,
        tags: &[String],
    ) -> Result<Option<HashMap<String, String>>, StorageError> {
        let tags_json = id_list(tags.iter().map(String::as_str))?;
        self.index.read_blocking(move |index| {
            if tag_folds::has_index_header_owed(index)? {
                return Ok(None);
            }
            let mut stmt = index
                .prepare_cached(
                    "SELECT note_id, tag_folded, pos FROM note_header_tags \
                     WHERE tag_folded IN (SELECT value FROM json_each(?1)) \
                       AND undated = 1",
                )
                .map_err(failed)?;
            let mut rows = stmt.query([&tags_json]).map_err(failed)?;
            let mut best: HashMap<String, (String, i64)> = HashMap::new();
            while let Some(row) = rows.next().map_err(failed)? {
                let note_id: String = row.get(0).map_err(failed)?;
                let tag: String = row.get(1).map_err(failed)?;
                let pos: i64 = row.get(2).map_err(failed)?;
                match best.get_mut(&note_id) {
                    Some((cur_tag, cur_pos)) if pos < *cur_pos => {
                        *cur_tag = tag;
                        *cur_pos = pos;
                    }
                    Some(_) => {}
                    None => {
                        best.insert(note_id, (tag, pos));
                    }
                }
            }
            Ok(Some(
                best.into_iter().map(|(id, (tag, _))| (id, tag)).collect(),
            ))
        })
    }

    /// What points at the note `note_id` (`getLinkedHere`): the relation groups, the task field
    /// groups, then the notes and journal days whose body links it, at most `limit` items each.
    pub fn linked_here(
        &self,
        resolved: &Resolved,
        note_id: &str,
        limit: usize,
    ) -> Result<Vec<LinkedGroup>, StorageError> {
        let (refs, linking) = self.index.read_blocking(|index| {
            Ok((
                linked_here::incoming_refs(index, note_id)?,
                link_reads::linking_ids(index, note_id)?,
            ))
        })?;
        let mut all_summaries = if refs.is_empty() && linking.is_empty() {
            HashMap::new()
        } else {
            self.summaries(
                refs.iter()
                    .map(|(source, _)| source.as_str())
                    .chain(linking.iter().map(String::as_str)),
                true,
            )?
        };
        let sources: HashMap<String, Summary> = if refs.is_empty() {
            HashMap::new()
        } else {
            refs.iter()
                .filter_map(|(source, _)| {
                    let note = all_summaries.get(source)?;
                    note.date.is_none().then(|| (source.clone(), note.clone()))
                })
                .collect()
        };
        let mut groups = linked_here::relation_groups(note_id, &refs, &sources, resolved, limit);

        let tasks = self
            .data
            .read_blocking(|data| linked_here::tasks_mentioning(data, note_id))?;
        groups.extend(linked_here::task_groups(note_id, &tasks, resolved, limit));

        let mentions: Vec<Summary> = linking
            .into_iter()
            .filter(|id| id != note_id)
            .filter_map(|id| all_summaries.remove(&id))
            .collect();
        groups.extend(linked_here::mentions_group(&mentions, limit));
        Ok(groups)
    }

    /// The live notes and journal days among `ids`, a day titled by its date, with the snippet
    /// and header tags the note index measured when `measured`.
    fn summaries<'a>(
        &self,
        ids: impl Iterator<Item = &'a str>,
        measured: bool,
    ) -> Result<HashMap<String, Summary>, StorageError> {
        let ids: Vec<&str> = ids.collect();
        if ids.is_empty() {
            return Ok(HashMap::new());
        }
        let live = self
            .data
            .read_blocking(|data| live_items(data, ids.iter().copied()))?;
        if live.is_empty() {
            return Ok(HashMap::new());
        }
        let mut measured = if measured {
            self.index.read_blocking(|index| {
                tag_objects::measured(index, live.keys().map(String::as_str))
            })?
        } else {
            HashMap::new()
        };
        Ok(live
            .into_iter()
            .map(|(id, source)| {
                let (title, date, stamp) = match source.item {
                    Item::Note { title, stamp } => (title, None, stamp),
                    Item::Journal { date, stamp } => (date.clone(), Some(date), stamp),
                };
                let (snippet, header_tags) = measured
                    .remove(&id)
                    .map(|m| (m.snippet, m.header_tags))
                    .unwrap_or_default();
                let summary = Summary {
                    id: id.clone(),
                    title,
                    date,
                    modified: iso_string(stamp),
                    snippet,
                    header_tags,
                };
                (id, summary)
            })
            .collect())
    }
}

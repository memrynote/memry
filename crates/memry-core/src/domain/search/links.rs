//! One note's or journal day's outgoing wiki links, projected into
//! `note_links` (N800).
//!
//! Desktop's `extractWikiLinks` and `resolveNotesByTitles` are the reference.
//! A link is stored under its note half (`[[Note#Heading]]` is a link to
//! `Note`), and `[[#Heading]]`, a link to the note it sits in, is no edge.
//!
//! `target_id` is resolved here rather than at query time, and left `NULL`
//! when nothing carries that name or path — which is how a forward reference
//! to a note that does not exist yet survives until it is created. The target
//! is always stored, so the link is still a link in the meantime.
//!
//! On desktop an image embed is a link too, to the file's vault path
//! ([`super::embed_links`]), as Electron's scan of the file finds the `[[...]]` in it.
//!
//! `target_key` is the target's `name_key`, so [`reresolve`] can find the rows
//! a changed title, alias or path could move.
//!
//! A pass reports what it changed ([`LinkChanges`]): desktop tells the renderer once the pass
//! committed, so a links panel refetches what the pass wrote rather than what it replaced. The
//! relation values the note index writes report theirs the same way
//! ([`crate::domain::tag_objects::linked_here::relation_changes`]).

use std::collections::BTreeSet;

use rusqlite::{Connection, params};

use crate::api::errors::StorageError;
use crate::crdt::blocks::Block;
use crate::domain::journal_rules::canonical_journal_id;
use crate::domain::note_meta;
use crate::domain::notes::names::name_key;
use crate::domain::wiki_target::{self, WikiNames};

use super::failed;

/// The links one search reindex changed (`NoteLinksChangedEvent`): the notes and days whose
/// `note_links` rows changed, and every note or day that gained or lost a link to it. A note
/// whose relation values gained or lost a note is a source too, that note a target.
/// `usage` names the notes whose portal or block-link readers changed (`portals:usage-changed`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LinkChanges {
    pub sources: BTreeSet<String>,
    pub targets: BTreeSet<String>,
    pub usage: BTreeSet<String>,
}

impl LinkChanges {
    pub fn is_empty(&self) -> bool {
        self.sources.is_empty() && self.targets.is_empty() && self.usage.is_empty()
    }

    /// Joins `other`'s changes into these.
    pub fn extend(&mut self, other: LinkChanges) {
        self.sources.extend(other.sources);
        self.targets.extend(other.targets);
        self.usage.extend(other.usage);
    }

    /// `id`'s rows went from `before` to `after` ([`rows`]). A row is a spelling and the id it
    /// resolved to, so a link respelled to the same note (`[[Plan]]` to `[[plan]]`) changes the
    /// source though no target moved: its panel refetches, since its snippets did change.
    pub(super) fn note(&mut self, id: &str, before: &Rows, after: &Rows) {
        if before == after {
            return;
        }
        self.sources.insert(id.to_owned());
        let moved = before.symmetric_difference(after);
        self.targets
            .extend(moved.filter_map(|(title, target_id)| announced(title, target_id)));
    }
}

/// The note or day a row's change is announced to: its resolved target, or for a link left
/// unresolved under a date, the unwritten day by its `j<date>` id, whose backlinks list it
/// (`link_reads::incoming`).
fn announced(title: &str, target_id: &Option<String>) -> Option<String> {
    target_id
        .clone()
        .or_else(|| match note_meta::journal_date_of(title) {
            Some((date, false)) => Some(canonical_journal_id(&date)),
            _ => None,
        })
}

/// One source's links: each target title and the id it resolved to.
pub(super) type Rows = BTreeSet<(String, Option<String>)>;

pub(super) fn rows(index: &Connection, id: &str) -> Result<Rows, StorageError> {
    let mut statement = index
        .prepare_cached("SELECT target_title, target_id FROM note_links WHERE source_id = ?1")
        .map_err(failed)?;
    statement
        .query_map(params![id], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(failed)?
        .collect::<Result<_, _>>()
        .map_err(failed)
}

pub(super) fn extract_targets(blocks: &[Block], embeds: Vec<String>) -> BTreeSet<String> {
    // One row per distinct target: the primary key is (source_id,
    // target_title) and a note linking to the same place twice is still one
    // link between two notes. The mention count belongs to the reader.
    let mut seen: BTreeSet<String> = embeds.into_iter().collect();
    for block in blocks {
        let nodes = block.inline.iter().filter_map(|run| {
            let is_link = run
                .marks
                .iter()
                .any(|mark| mark == "wikiLink" || mark == "linkMention");
            run.target.clone().filter(|_| is_link)
        });
        for target in nodes.chain(super::literal_links::targets(block)) {
            let target = target.as_str();
            let (note, heading) = wiki_target::split(target);
            if note.is_empty() {
                continue;
            }
            seen.insert(
                if heading.is_some() {
                    note
                } else {
                    target.trim()
                }
                .to_owned(),
            );
        }
    }
    seen
}

pub(super) fn write_targets(
    names: &WikiNames,
    index: &Connection,
    id: &str,
    targets: &BTreeSet<String>,
) -> Result<(), StorageError> {
    let mut statement = index
        .prepare_cached(
            "INSERT INTO note_links (source_id, target_id, target_title, target_key)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(source_id, target_title) DO UPDATE SET
                 target_id = excluded.target_id,
                 target_key = excluded.target_key",
        )
        .map_err(failed)?;
    for title in targets {
        statement
            .execute(params![id, target_id(names, title), title, name_key(title)])
            .map_err(failed)?;
    }
    Ok(())
}

pub(super) fn reresolve(
    names: &WikiNames,
    index: &Connection,
    changed: &BTreeSet<String>,
    changes: &mut LinkChanges,
) -> Result<(), StorageError> {
    let rows = affected_links(names, index, changed)?;
    apply_reresolve(names, index, rows, changes)
}

/// Targeted [`reresolve`] for small incremental batches: loads only the changed
/// notes' own link keys and the candidates for the affected `note_links` titles,
/// avoiding a full-vault `WikiNames::load` (O(changed) instead of O(vault)).
pub(super) fn reresolve_targeted(
    data: &Connection,
    index: &Connection,
    changed: &BTreeSet<String>,
    changes: &mut LinkChanges,
) -> Result<(), StorageError> {
    if changed.is_empty() {
        return Ok(());
    }
    let self_names =
        WikiNames::load_for_with_ids(data, std::iter::empty(), changed.iter().map(String::as_str))?;
    let rows = affected_links(&self_names, index, changed)?;
    if rows.is_empty() {
        return Ok(());
    }
    let resolved_names =
        WikiNames::load_for(data, rows.iter().map(|(_, title, _)| title.as_str()))?;
    apply_reresolve(&resolved_names, index, rows, changes)
}

fn affected_links(
    names: &WikiNames,
    index: &Connection,
    changed: &BTreeSet<String>,
) -> Result<BTreeSet<(String, String, Option<String>)>, StorageError> {
    let mut keys = BTreeSet::new();
    let mut prefixes = BTreeSet::new();
    for id in changed {
        let (exact, starts) = names.link_keys(id);
        keys.extend(exact.iter().cloned());
        prefixes.extend(starts.iter().cloned());
    }
    let mut rows: BTreeSet<(String, String, Option<String>)> = BTreeSet::new();
    let mut collect = |sql: &str, bound: &[&dyn rusqlite::ToSql]| {
        let mut statement = index.prepare_cached(sql).map_err(failed)?;
        let found = statement
            .query_map(bound, |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .map_err(failed)?;
        for row in found {
            rows.insert(row.map_err(failed)?);
        }
        Ok::<_, StorageError>(())
    };
    const SELECT: &str = "SELECT source_id, target_title, target_id FROM note_links WHERE ";
    let json = |set: &BTreeSet<String>| {
        serde_json::to_string(set).map_err(|error| StorageError::Failed {
            what: format!("link keys will not serialise: {error}"),
        })
    };
    collect(
        &format!("{SELECT}target_id IN (SELECT value FROM json_each(?1))"),
        &[&json(changed)?],
    )?;
    if !keys.is_empty() {
        collect(
            &format!("{SELECT}target_key IN (SELECT value FROM json_each(?1))"),
            &[&json(&keys)?],
        )?;
    }
    for prefix in prefixes {
        let end = format!("{}/", &prefix[..prefix.len() - 1]);
        collect(
            &format!("{SELECT}target_key >= ?1 AND target_key < ?2"),
            &[&prefix, &end],
        )?;
    }
    Ok(rows)
}

fn apply_reresolve(
    names: &WikiNames,
    index: &Connection,
    rows: BTreeSet<(String, String, Option<String>)>,
    changes: &mut LinkChanges,
) -> Result<(), StorageError> {
    if rows.is_empty() {
        return Ok(());
    }
    let mut update = index
        .prepare_cached(
            "UPDATE note_links SET target_id = ?3 WHERE source_id = ?1 AND target_title = ?2",
        )
        .map_err(failed)?;
    for (source_id, title, stored) in rows {
        let now = target_id(names, &title);
        if now != stored {
            update
                .execute(params![source_id, title, now])
                .map_err(failed)?;
            changes
                .targets
                .extend(announced(&title, &stored).into_iter().chain(now));
            changes.sources.insert(source_id);
        }
    }
    Ok(())
}

pub(super) fn target_id(names: &WikiNames, title: &str) -> Option<String> {
    if let Some(found) = names.resolve(title) {
        return Some(found.id);
    }
    match note_meta::journal_date_of(title) {
        Some((date, true)) => names.journal_on(&date).map(str::to_owned),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rows(links: &[(&str, Option<&str>)]) -> Rows {
        links
            .iter()
            .map(|(title, id)| ((*title).to_owned(), id.map(str::to_owned)))
            .collect()
    }

    #[test]
    fn a_link_to_an_unwritten_day_names_the_day_as_a_target() {
        let mut changes = LinkChanges::default();
        let after = rows(&[("2036-05-08", None), ("Ghost", None)]);
        changes.note("n1", &Rows::new(), &after);
        assert_eq!(changes.targets, BTreeSet::from(["j2036-05-08".to_owned()]));

        let mut changes = LinkChanges::default();
        changes.note("n1", &after, &Rows::new());
        assert_eq!(changes.targets, BTreeSet::from(["j2036-05-08".to_owned()]));
    }
}

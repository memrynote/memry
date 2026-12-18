//! A pulled change to a note that has its file here (#5309): its title or folder moves the
//! file, its tags, other names and properties reach the file's frontmatter (Electron
//! `note-handler.ts` `applyUpsert`, markdown branch). The sync observer marks each pulled note in
//! `data.db` ([`PulledMark`], migration 46), so the mark outlives a quit before the pass; the
//! note's next pass takes the mark, so a local edit never moves a file or rewrites its
//! frontmatter. Every stop before the pass gave the file the pull keeps the mark.
//!
//! In the pass, under the rows' lane, after its row, hash and file checks (a missing file is
//! kept missing, an outside edit not fed yet is kept, and the mark stays for the next pass; a
//! pass that keeps the file later, for a body not pulled yet or a file changed under the write,
//! keeps the mark too, #5509):
//! - **Place** ([`Pass::place`]). The record's folder as the disk spells it, under the name its
//!   title makes ([`name_for`]) when the pull changed the title ([`PulledMark::title_before`]), else
//!   under the file's name byte for byte (Electron's `titleChanged`, `note-handler.ts:349`), numbered
//!   `<name> 1.md` on when another note or file holds it ([`free_target`]). A journal day is
//!   never placed: its path is its date's. A target that would make the note a
//!   journal day's file, a locked note, and a locked folder keep the file where it is. The move is
//!   the app's own ([`NoteFileMove`]): recorded in the core, both names told to the own-write
//!   record, the file moved without replacing anything (never a moment without it), then
//!   record, row and slot in one transaction ([`Lane::move_by_app`]; the record already holds
//!   the pulled place, so nothing is pushed), the file moved back when that fails, and a crash
//!   in between finished by the next open. [`Applied::Renamed`] follows: `Renamed` for a new
//!   name, `Moved` for a new folder alone. A move that fails keeps the file where it is: the
//!   pass still writes the frontmatter and the body there, and the move is tried again on the
//!   next pass, [`PLACE_TRIES`] passes at most ([`Pass::retry_pulled`]; Electron logs and goes
//!   on, L438-442). A mark whose moves are given up still waits for a pass that writes its
//!   frontmatter; that pass parks it ([`PARKED`]) until the next pull of the note, which still
//!   knows the title the file carries.
//! - **Frontmatter** ([`patch`], inside `file_for`). `tags` when the set differs
//!   (case-insensitive), `aliases` when they differ, and each property value the record holds
//!   that the file does not. A file key goes only when the record lacks it and the property
//!   read takes it ([`text_values`]): a key the read does not take, a reserved key, `writing`
//!   and the cover keys stay as the file holds them. A journal day's file takes the same, as
//!   Electron's pull writes a day's record into its file (`journal-handler.ts` `applyUpsert`,
//!   `buildJournalEntryWrite`; #5509 reverses #3530's "tags are never written"), with its own
//!   keys (`date`, `id`, `created`, `modified`, `emoji`) left to the file, and its `aliases`
//!   only when the record holds a list: a stored `[]` removes the file's, no list leaves them
//!   (Electron `remoteAliases`: an array, `[]` included, is the list; absent keeps).

use std::collections::{HashMap, HashSet};
use std::fmt::Display;

use memry_core::api::errors::StorageError;
use memry_core::domain::note_files::{NoteFile, Unfiled};
use memry_core::domain::note_pulled_marks::{self, PulledMark};
use memry_core::domain::note_stats::header_tags;
use memry_core::domain::note_status::file_debt;
use memry_core::domain::notes::app_move::AppMoved;
use memry_core::domain::notes::names::normalize_aliases;
use memry_core::domain::properties::RESERVED_DAY_KEYS;
use memry_core::markdown::frontmatter::{YamlMap, YamlValue, json_to_yaml, parse_markdown_note};
use memry_core::storage::nested_tx;
use memry_core::sync::attachments::store::upload_queue;

use super::Pass;
use crate::locks::Locks;
use crate::notes::aliases::with_aliases;
use crate::notes::error::NotesError;
use crate::notes::frontmatter::{aliases, is_reserved_key};
use crate::notes::moves::{free_target, name_for, plain_folder};
use crate::notes::properties::{definition_types, text_values};
use crate::vault::app_move::NoteFileMove;
use crate::vault::config::read_vault_config_strict;
use crate::vault::consumer::rows::Lane;
use crate::vault::consumer::{Applied, MoveKind};
use crate::vault::device::Device;
use crate::vault::file_types::FileType;
use crate::vault::journal_format::JournalDays;

const SCOPE: &str = "vault_writeback";

/// The passes a failed move of a pulled place is tried in, the first included.
pub(super) const PLACE_TRIES: u32 = 3;

/// The failed tries of a mark whose moves were given up and whose frontmatter a pass wrote:
/// kept for its `title_before`, read by no pass until the next pull resets the tries.
pub(super) const PARKED: u32 = PLACE_TRIES + 1;

/// Whether a pass still tries the mark's move.
pub(super) fn moves(mark: &PulledMark) -> bool {
    mark.failed < PLACE_TRIES
}

impl Pass {
    /// The note's pulled mark as a pass finds it ([`PulledMark`]), parked or not: read before the
    /// pass reads anything else, so a pull that lands while it runs is told apart.
    pub(super) fn held_mark(&self, note_id: &str) -> Result<Option<PulledMark>, String> {
        let mark = self.vault.note_files().pulled_mark(note_id);
        mark.map_err(|error| format!("the pulled mark: {error}"))
    }

    /// The pass gave the file the pull `mark` was read at: the mark goes, unless a later pull
    /// came in while the pass ran. A mark whose moves were given up is parked instead
    /// ([`PARKED`]): its failed tries go one past the limit.
    pub(super) fn settle_pulled(&self, note_id: &str, mark: &PulledMark, protected_status: bool) {
        let settled = self.vault.db_handle().call_blocking(|conn| {
            let settle = |db: &rusqlite::Connection| match moves(mark) {
                true => note_pulled_marks::settle_pulled(db, note_id, mark.pulls),
                false => note_pulled_marks::fail_pulled(db, note_id, mark.pulls).map(drop),
            };
            if !protected_status {
                return settle(conn);
            }
            // A definition edit does not advance the note's pull count. If the task
            // can no longer project the skipped key, leave it for a fresh pulled patch.
            let failed = |error: rusqlite::Error| StorageError::Failed {
                what: format!("settling the pulled header: {error}"),
            };
            let tx = nested_tx::begin(conn).map_err(failed)?;
            if file_debt::read(&tx, note_id)?.is_some_and(|owed| owed.value.is_none()) {
                return Ok(());
            }
            settle(&tx)?;
            tx.commit().map_err(failed)
        });
        if let Err(error) = settled {
            tracing::warn!(
                scope = SCOPE,
                note_id,
                "the pulled mark stays for the next pass: {error}"
            );
        }
    }

    /// The note has no file to place, or its first file took the record's place: the mark the
    /// pass found (`held`) goes, parked or not, and a pull that came in since keeps its own.
    pub(super) fn forget_pulled(&self, note_id: &str, held: Option<&PulledMark>) {
        let Some(held) = held else {
            return;
        };
        if let Err(error) = self.vault.note_files().settle_pulled(note_id, held.pulls) {
            tracing::warn!(
                scope = SCOPE,
                note_id,
                "the pulled mark stays for the next pass: {error}"
            );
        }
    }

    /// A move that failed: the next pass tries it again, until [`PLACE_TRIES`] passes failed;
    /// then the file stays where it is until the next pull of the note. The mark itself still
    /// waits for a pass that writes the pulled frontmatter. `mark` takes the counted tries;
    /// whether a pass still tries the move.
    pub(super) fn retry_pulled(&self, note_id: &str, mark: &mut PulledMark, why: &str) -> bool {
        match self.vault.note_files().fail_pulled(note_id, mark.pulls) {
            Ok(Some(tries)) => mark.failed = tries,
            // A later pull reset the mark: its pass tries afresh.
            Ok(None) => return true,
            Err(error) => {
                mark.failed += 1;
                tracing::warn!(
                    scope = SCOPE,
                    note_id,
                    "a failed pulled place was not counted: {error}"
                );
            }
        }
        if moves(mark) {
            tracing::warn!(
                scope = SCOPE,
                note_id,
                tries = mark.failed,
                "a pulled place waits for the next pass; the file stays where it is: {why}"
            );
        } else {
            tracing::error!(
                scope = SCOPE,
                note_id,
                tries = mark.failed,
                "a pulled place is given up; the file stays where it is: {why}"
            );
        }
        moves(mark)
    }
}

/// A pulled record's frontmatter, for `file_for`: the record, and the property definitions'
/// types the file's values are read with.
pub(crate) struct Patch<'a> {
    pub(super) record: &'a Unfiled,
    pub(super) types: HashMap<String, String>,
    pub(super) preserve_property: Option<&'a str>,
}

/// The file `output` with its `aliases` key set to the record's list, as the in-app alias edit
/// writes it ([`with_aliases`]): every other key, comment and the body as `output` has them. A
/// record with no list, or a frontmatter that is not a map, leaves `output` as it is. The
/// pass gives it a file that owes its record's aliases
/// ([`memry_core::domain::owed_file_aliases`]).
pub(super) fn owed_aliases(output: String, record: &Unfiled) -> Result<String, String> {
    let Some(held) = &record.aliases else {
        return Ok(output);
    };
    let name = record.date.as_deref().unwrap_or(&record.title);
    match with_aliases(&output, name, |_| normalize_aliases(name, held)) {
        Ok((_, Some(written))) => Ok(written),
        Ok((_, None)) | Err(NotesError::FrontmatterNotAMap) => Ok(output),
        Err(error) => Err(format!("the aliases could not be written: {error}")),
    }
}

/// The header tags of the file `text`, case folded; `None` when its frontmatter does not read.
pub(super) fn header_tags_of(text: &str) -> Option<HashSet<String>> {
    match parse_markdown_note(text).ok()?.frontmatter {
        YamlValue::Map(map) => Some(folded(&header_tags(&map))),
        _ => Some(HashSet::new()),
    }
}

fn folded(tags: &[String]) -> HashSet<String> {
    tags.iter().map(|tag| tag.to_lowercase()).collect()
}

impl Pass {
    /// Moves the note's file to the place its record names; the new path, `None` when the file
    /// stays. `Err` with why when the move failed: the file and its row are where they were.
    pub(super) fn place(
        &self,
        lane: &mut Lane<'_>,
        row: &NoteFile,
        folder: &str,
        rename: Option<&str>,
    ) -> Result<Option<String>, String> {
        let root = self.root.as_path();
        let note_id = row.note_id.as_str();
        let old = row.path.as_str();
        let (old_folder, name) = old.rsplit_once('/').unwrap_or(("", old));
        let new_name = rename.map_or_else(|| name.to_owned(), |title| name_for(name, title));
        let target = plain_folder(folder)
            .and_then(|folder| free_target(lane, root, note_id, old, &folder, &new_name));
        let new = match target {
            Ok(new) if new == old => return Ok(None),
            Ok(new) => new,
            Err(error) => return Ok(kept_in_place(note_id, error)),
        };
        let Ok(config) = read_vault_config_strict(root) else {
            return Ok(kept_in_place(
                note_id,
                "the vault's settings cannot be read",
            ));
        };
        let days = JournalDays::new(&config.journal_folder, &config.journal_date_format);
        if days.day_of(&new).is_some() {
            return Ok(kept_in_place(note_id, "the new path names a journal day"));
        }
        let locks = Locks::new(root, &self.vault);
        if let Err(error) = locks
            .refuse_note(note_id, old)
            .and_then(|()| locks.refuse_folder(folder_of(&new)))
        {
            return Ok(kept_in_place(note_id, error));
        }
        let binary = row.file_type != FileType::Markdown.as_str();
        if binary {
            let pending = self
                .vault
                .db_handle()
                .call_blocking(|conn| {
                    Ok(upload_queue::has_pending(conn, note_id, &new)?
                        || upload_queue::has_pending(
                            conn,
                            note_id,
                            &root.join(&new).to_string_lossy(),
                        )?)
                })
                .map_err(|error| format!("file note target: {error}"))?;
            if pending {
                return Err("the target of the file note move has a pending upload".to_owned());
            }
        }
        let writer = self
            .vault
            .notes_writer(self.store.clone())
            .map_err(|error| format!("the note's move: {error}"))?;
        let moved = AppMoved {
            old_path: old,
            new_path: &new,
            title: None,
            keeps_kind: true,
        };
        let file = NoteFileMove {
            echo: &self.echo,
            root,
            old,
            new: &new,
            hash: row.file_hash.as_deref().filter(|_| !binary),
        };
        file.forward(lane, &writer, note_id, moved)
            .map_err(|error| format!("the note's file did not move: {error}"))?;
        if let Err(error) = lane.move_by_app(&writer, note_id, moved) {
            file.back(lane, &writer, note_id);
            return Err(format!("the note's row did not follow its file: {error}"));
        }
        let renamed = new_name != name;
        tracing::info!(
            scope = SCOPE,
            note_id,
            renamed,
            moved = folder_of(&new) != old_folder,
            "a pulled place moved the note's file"
        );
        lane.publish(Applied::Renamed {
            note_id: note_id.to_owned(),
            old_path: old.to_owned(),
            new_path: new.clone(),
            kind: if renamed {
                MoveKind::Renamed
            } else {
                MoveKind::Moved
            },
        });
        Ok(Some(new))
    }

    /// The file holds the record's property values now: a later outside edit is measured
    /// against them, so it does not take an older value back into the record.
    pub(super) fn wrote_pulled(
        &self,
        note_id: &str,
        record: &Unfiled,
        preserved: Option<(&str, Option<serde_json::Value>)>,
    ) {
        let mut values = record.properties.clone();
        values.retain(|name, value| !is_reserved_key(name, value));
        if let Some((name, value)) = preserved {
            values.retain(|key, _| !key.eq_ignore_ascii_case(name));
            if let Some(value) = value {
                values.insert(name.to_owned(), value);
            }
        }
        if let Err(error) = self
            .vault
            .note_files()
            .file_properties_written(note_id, values)
        {
            tracing::warn!(
                scope = SCOPE,
                note_id,
                "the file's property baseline did not move: {error}"
            );
        }
    }

    /// Each defined property's type, for the read [`patch`] measures the file with.
    pub(super) fn property_types(&self) -> HashMap<String, String> {
        definition_types(&self.root, &self.vault, &Device::Store(self.store.clone()))
    }
}

fn folder_of(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(folder, _)| folder)
}

/// A place the file is not moved to: the note keeps its file where it is, and the pass goes on
/// to its frontmatter and body.
fn kept_in_place(note_id: &str, why: impl Display) -> Option<String> {
    tracing::warn!(
        scope = SCOPE,
        note_id,
        "a pulled place was not given to the note's file: {why}"
    );
    None
}

/// Gives `map`, the frontmatter of the file `raw`, what `record` holds that it does not;
/// whether it changed. `types` are the property definitions' types.
pub(super) fn patch(
    map: &mut YamlMap,
    record: &Unfiled,
    raw: &str,
    types: &HashMap<String, String>,
    preserve_property: Option<&str>,
) -> bool {
    let mut changed = false;
    if folded(&header_tags(map)) != folded(&record.tags) {
        set_list(map, "tags", &record.tags);
        changed = true;
    }
    // A day with no stored list leaves the file's; `[]` is a list and clears them.
    let wanted = match (&record.date, &record.aliases) {
        (_, None) => None,
        (Some(date), Some(held)) => Some(normalize_aliases(date, held))
            .filter(|held| normalize_aliases(date, &aliases(map)) != *held),
        (None, Some(held)) => Some(held.clone()).filter(|held| aliases(map) != *held),
    };
    if let Some(wanted) = wanted {
        set_list(map, "aliases", &wanted);
        changed = true;
    }
    let Some(held) = text_values(raw, types) else {
        return changed;
    };
    let reserved = |name: &str, value: &serde_json::Value| {
        is_reserved_key(name, value) || (record.date.is_some() && RESERVED_DAY_KEYS.contains(&name))
    };
    for (name, value) in &record.properties {
        if !preserve_property.is_some_and(|key| key.eq_ignore_ascii_case(name))
            && !reserved(name, value)
            && held.get(name) != Some(value)
        {
            map.insert(name.clone(), json_to_yaml(value));
            changed = true;
        }
    }
    for (name, _) in held.iter().filter(|(name, value)| {
        !preserve_property.is_some_and(|key| key.eq_ignore_ascii_case(name))
            && !record.properties.contains_key(*name)
            && !reserved(name, value)
    }) {
        map.remove(name);
        if let Some(YamlValue::Map(nested)) = map.get("properties") {
            let mut nested = (**nested).clone();
            nested.remove(name);
            if nested.is_empty() {
                map.remove("properties");
            } else {
                map.insert("properties".to_owned(), YamlValue::map(nested));
            }
        }
        changed = true;
    }
    changed
}

fn set_list(map: &mut YamlMap, key: &str, items: &[String]) {
    if items.is_empty() {
        map.remove(key);
    } else {
        let items = items.iter().cloned().map(YamlValue::String).collect();
        map.insert(key.to_owned(), YamlValue::seq(items));
    }
}

//! The synced options' writes and the full-read flag they raise (`writeReadwiseOptions` and
//! `flagCategoriesSwitchedOn` in `settings.ts`).
//!
//! A category or the Reader switch that goes from off to on makes the next run read the whole
//! export ([`ReadwiseOptions::switched_on_since`]). Electron checks at the two places the
//! `readwise` row changes: its own write and the merge of a pulled group. Here the pulled side
//! is found by comparing the stored options with the ones this vault's runs last looked at
//! ([`SeenOptions`]): when the runs are built, on every tick, before every run and around a
//! write. A switch pulled within a tick of a quit is lost, and the 24-hour full read covers it.

use std::sync::{Mutex, MutexGuard};

use memry_core::api::errors::StorageError;
use memry_core::api::readwise::ReadwiseStore;
use memry_core::api::settings::Settings;
use memry_core::api::vault::Vault;
use serde::Serialize;
use serde_json::Value;

use super::connection::{OptionsError, ReadwiseOptionsInput};
use super::options::ReadwiseOptions;
use super::run_state::RunState;
use super::scheduler::ReadwiseRuns;

/// The stored options the runs last looked at; `None` until the first read succeeds.
#[derive(Default)]
pub(super) struct SeenOptions(Mutex<Option<ReadwiseOptions>>);

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

impl SeenOptions {
    /// Flags a full read when the stored options switched something on since the last look,
    /// then remembers them. The first look only remembers.
    pub(super) fn check(&self, store: ReadwiseStore) -> Result<(), StorageError> {
        let mut seen = lock(&self.0);
        let now = ReadwiseOptions::from_group(&store.settings_group()?);
        if seen
            .as_ref()
            .is_some_and(|before| now.switched_on_since(before))
        {
            RunState::new(store).set_full_pass_pending(true)?;
        }
        *seen = Some(now);
        Ok(())
    }
}

/// `ReadwiseRootFolderSchema`: trimmed, outer slashes dropped, no empty, `.` or `..` segment.
pub fn root_folder(raw: &str) -> Result<String, OptionsError> {
    let root = raw.trim().trim_matches('/');
    let valid = !root.is_empty() && root.split('/').all(|part| !matches!(part, "" | "." | ".."));
    valid
        .then(|| root.to_owned())
        .ok_or(OptionsError::InvalidRoot)
}

fn kebab<T: Serialize>(value: T) -> Value {
    serde_json::to_value(value).unwrap_or(Value::Null)
}

fn failed(error: impl std::fmt::Display) -> OptionsError {
    OptionsError::Failed(error.to_string())
}

/// `writeReadwiseOptions`' writes: one synced leaf per given option, so another device's change
/// to a different option merges (§13.4).
pub struct OptionLeaves(Vec<(String, Value)>);

impl OptionLeaves {
    /// The leaves of `input`, the root folder checked.
    pub fn of(input: &ReadwiseOptionsInput) -> Result<Self, OptionsError> {
        let mut leaves: Vec<(String, Value)> = Vec::new();
        if let Some(root) = &input.root_folder {
            leaves.push(("rootFolder".into(), Value::String(root_folder(root)?)));
        }
        if let Some(layout) = input.folder_layout {
            leaves.push(("folderLayout".into(), kebab(layout)));
        }
        if let Some(cadence) = input.cadence {
            leaves.push(("cadence".into(), kebab(cadence)));
        }
        let flags = [
            ("readerDocuments", input.reader_documents),
            ("readerFullText", input.reader_full_text),
            ("journalHighlights", input.journal_highlights),
        ];
        for (name, value) in flags {
            if let Some(value) = value {
                leaves.push((name.into(), Value::Bool(value)));
            }
        }
        if let Some(c) = input.categories {
            let categories = [
                ("books", c.books),
                ("articles", c.articles),
                ("tweets", c.tweets),
                ("podcasts", c.podcasts),
                ("supplementals", c.supplementals),
            ];
            for (name, value) in categories {
                if let Some(value) = value {
                    leaves.push((format!("categories.{name}"), Value::Bool(value)));
                }
            }
        }
        Ok(Self(leaves))
    }

    /// `group` as the store holds it once these leaves are written.
    fn applied(&self, group: &Value) -> Value {
        let mut next = group.clone();
        let Value::Object(root) = &mut next else {
            return next;
        };
        for (leaf, value) in &self.0 {
            match leaf.split_once('.') {
                None => {
                    root.insert(leaf.clone(), value.clone());
                }
                Some((parent, name)) => {
                    let parent = root.entry(parent).or_insert(Value::Null);
                    if !parent.is_object() {
                        *parent = Value::Object(serde_json::Map::new());
                    }
                    if let Some(parent) = parent.as_object_mut() {
                        parent.insert(name.to_owned(), value.clone());
                    }
                }
            }
        }
        next
    }

    fn write(&self, settings: &Settings) -> Result<(), StorageError> {
        for (leaf, value) in &self.0 {
            settings.set(format!("readwise.{leaf}"), value.to_string())?;
        }
        Ok(())
    }

    /// The write of a process that runs no scheduler (the command line). The full read is
    /// flagged before the leaves are written when they would switch something on, so a write cut
    /// short never leaves a switch on with no full read owed; a flag with no write costs one
    /// full read. An app open on the vault flags the same at its next tick
    /// ([`SeenOptions::check`]); the flag is one boolean, so both is one read.
    pub fn write_flagging(&self, vault: &Vault, settings: &Settings) -> Result<(), StorageError> {
        let group = vault.readwise().settings_group()?;
        let next = self.applied(&group);
        let before = ReadwiseOptions::from_group(&group);
        if ReadwiseOptions::from_group(&next).switched_on_since(&before) {
            RunState::new(vault.readwise()).set_full_pass_pending(true)?;
        }
        self.write(settings)
    }
}

impl ReadwiseRuns {
    /// `writeReadwiseOptions` ([`OptionLeaves`]). A switch it turns on flags a full read.
    pub fn set_options(&self, input: &ReadwiseOptionsInput) -> Result<(), OptionsError> {
        let leaves = OptionLeaves::of(input)?;
        let library = self.library();
        let settings = (library.open.vault)
            .settings(library.notes.store.clone())
            .map_err(failed)?;
        // Before and after the write, so this write is judged against the stored options.
        self.flag_switched_on().map_err(failed)?;
        leaves.write(&settings).map_err(failed)?;
        self.flag_switched_on().map_err(failed)
    }
}

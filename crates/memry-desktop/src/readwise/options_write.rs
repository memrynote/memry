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
fn root_folder(raw: &str) -> Result<String, OptionsError> {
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

impl ReadwiseRuns {
    /// `writeReadwiseOptions`: one synced leaf per given option, so another device's change
    /// to a different option merges (§13.4). A switch it turns on flags a full read.
    pub fn set_options(&self, input: &ReadwiseOptionsInput) -> Result<(), OptionsError> {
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
        let library = self.library();
        let settings = (library.open.vault)
            .settings(library.notes.store.clone())
            .map_err(failed)?;
        // Before and after the write, so this write is judged against the stored options.
        self.flag_switched_on().map_err(failed)?;
        for (leaf, value) in leaves {
            settings
                .set(format!("readwise.{leaf}"), value.to_string())
                .map_err(failed)?;
        }
        self.flag_switched_on().map_err(failed)
    }
}

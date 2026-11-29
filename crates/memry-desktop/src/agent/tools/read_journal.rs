//! The journal read tools: `journal.getByDate` and `journal.listInRange` of Electron's
//! `tools/journal-handles.ts`, over the journal the `journal:*` commands read.
//!
//! Precondition: both tools open the journal with the device signing key (`Journal::over`), so
//! on a device with no key they answer INTERNAL, as the `journal_*` commands do.

use std::sync::Arc;

use memry_core::api::journal::Journal;
use memry_core::domain::journal_ops::reads::DayHeld;
use memry_core::seams::secure_store::SecureStore;
use serde_json::{Value, json};

use super::{arg, internal};
use crate::agent::mcp::ToolError;
use crate::journal;
use crate::session::OpenVault;

pub const TOOLS: [&str; 2] = ["vault_get_journal_entry", "vault_list_journal_entries"];

/// The reply items; `vault_get_journal_entry` answers its one entry, none for a day with no file.
pub fn call(
    tool: &str,
    args: &Value,
    open: &OpenVault,
    identity: Arc<dyn SecureStore>,
) -> Result<Vec<Value>, ToolError> {
    let journal = open.vault.journal(identity).map_err(internal)?;
    match tool {
        "vault_get_journal_entry" => entry(args, open, &journal),
        "vault_list_journal_entries" => list(args, &journal),
        _ => unreachable!("{tool} is not a journal read tool"),
    }
}

fn entry(args: &Value, open: &OpenVault, journal: &Journal) -> Result<Vec<Value>, ToolError> {
    let date = arg(args, "date").unwrap_or_default();
    let entry = journal::entry(open, journal, date).map_err(internal)?;
    Ok(entry
        .map(|entry| json!({ "id": entry.id, "date": entry.date, "content_markdown": entry.content }))
        .into_iter()
        .collect())
}

/// Newest first, as Electron orders its index rows by date. Only a day with a file lists, as
/// Electron's index lists only day files and `getByDate` reads that file: a day synced without a
/// file yet is not listed, because `vault_get_journal_entry` would answer `null` for it. A day's
/// title is its file's name, as Electron's index titles a day file.
fn list(args: &Value, journal: &Journal) -> Result<Vec<Value>, ToolError> {
    let (from, to) = (
        arg(args, "from").unwrap_or_default(),
        arg(args, "to").unwrap_or_default(),
    );
    let days = journal.calendar_days(from, to).map_err(internal)?;
    Ok(days
        .into_iter()
        .rev()
        .filter_map(|day| {
            let DayHeld::File(path) = &day.held else {
                return None;
            };
            let name = path.rsplit('/').next().unwrap_or(path);
            let title = name.strip_suffix(".md").unwrap_or(name);
            Some(json!({ "id": day.id, "date": day.date, "title": title }))
        })
        .collect())
}

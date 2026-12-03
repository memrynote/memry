//! The bulk edits of `ipc/inbox-batch-handlers.ts` (`inbox/batch.ts`): snooze, archive and tag.
//! Each item is written on its own, as desktop's loop does: a refused item is reported by id
//! and the others stay written, each with its own outbox row from its own write. The shell sends
//! every written item's event after its commit and asks for one push.
//!
//! `BULK_FILE` and `FILE_ALL_STALE` file through `fileToFolder` (`filing.rs`).

use memry_core::api::errors::StorageError;
use serde::{Deserialize, Serialize};

use super::InboxItems;
use super::crud::{Wrote, message};

/// `BulkResponse`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BulkResponse {
    pub success: bool,
    pub processed_count: u32,
    pub errors: Vec<BulkItemError>,
}

/// One refused item of a bulk edit; `itemId` is `""` for a refused request.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BulkItemError {
    pub item_id: String,
    pub error: String,
}

/// `handleBulkSnooze`'s input. Desktop checks it by hand, not with a schema, and answers a
/// missing field with `success: false`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BulkSnoozeInput {
    #[serde(default)]
    #[specta(optional)]
    pub item_ids: Option<Vec<String>>,
    #[serde(default)]
    #[specta(optional)]
    pub snooze_until: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub reason: Option<String>,
}

/// `BulkArchiveSchema`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BulkArchiveInput {
    pub item_ids: Vec<String>,
}

/// `BulkTagSchema`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BulkTagInput {
    pub item_ids: Vec<String>,
    pub tags: Vec<String>,
}

/// A bulk edit's answer and what each written item needs announced.
#[derive(Debug, Clone, PartialEq)]
pub struct BulkWritten {
    pub response: BulkResponse,
    pub wrote: Vec<Wrote>,
}

fn invalid(what: &str) -> StorageError {
    StorageError::Invalid {
        what: what.to_owned(),
    }
}

/// `z.array(z.string()).min(1).max(100)`.
fn check_ids(ids: &[String]) -> Result<(), StorageError> {
    if (1..=100).contains(&ids.len()) {
        Ok(())
    } else {
        Err(invalid("itemIds must hold 1 to 100 ids"))
    }
}

/// The bulk archive request desktop's schema accepts; anything else rejects the call.
pub fn check_bulk_archive(input: &BulkArchiveInput) -> Result<(), StorageError> {
    check_ids(&input.item_ids)
}

/// The bulk tag request desktop's schema accepts: 1 to 20 tags of at most 50 characters.
pub fn check_bulk_tag(input: &BulkTagInput) -> Result<(), StorageError> {
    check_ids(&input.item_ids)?;
    if !(1..=20).contains(&input.tags.len()) {
        return Err(invalid("tags must hold 1 to 20 tags"));
    }
    if input.tags.iter().any(|tag| super::units(tag) > 50) {
        return Err(invalid("a tag must be at most 50 characters"));
    }
    Ok(())
}

pub(super) fn refused(error: &str) -> BulkWritten {
    BulkWritten {
        response: BulkResponse {
            success: false,
            processed_count: 0,
            errors: vec![BulkItemError {
                item_id: String::new(),
                error: error.to_owned(),
            }],
        },
        wrote: Vec::new(),
    }
}

/// Desktop's loop: one write per id, counted or reported in order.
pub(super) fn each(
    ids: Vec<String>,
    mut write: impl FnMut(String) -> Result<Option<Wrote>, String>,
) -> BulkWritten {
    let mut response = BulkResponse {
        success: true,
        processed_count: 0,
        errors: Vec::new(),
    };
    let mut wrote = Vec::new();
    for id in ids {
        match write(id.clone()) {
            Ok(written) => {
                response.processed_count += 1;
                wrote.extend(written);
            }
            Err(error) => response.errors.push(BulkItemError { item_id: id, error }),
        }
    }
    response.success = response.errors.is_empty();
    BulkWritten { response, wrote }
}

/// `handleBulkSnooze`'s checks of its input, before any item is read: the ids and the instant.
fn snooze_request(
    input: Option<BulkSnoozeInput>,
) -> Result<(Vec<String>, String, Option<String>), BulkWritten> {
    let Some(input) = input else {
        return Err(refused("Invalid input"));
    };
    let ids = match input.item_ids {
        Some(ids) if !ids.is_empty() => ids,
        _ => return Err(refused("itemIds array is required")),
    };
    match input.snooze_until {
        Some(until) if !until.is_empty() => Ok((ids, until, input.reason)),
        _ => Err(refused("snoozeUntil is required")),
    }
}

/// `handleBulkSnooze` with no vault open: past the input checks, desktop's `snoozeItem` catches
/// `requireDatabase`'s throw, so each id is refused with `no_vault`.
pub fn bulk_snooze_without_vault(input: Option<BulkSnoozeInput>, no_vault: &str) -> BulkWritten {
    match snooze_request(input) {
        Ok((ids, _, _)) => each(ids, |_| Err(no_vault.to_owned())),
        Err(refused) => refused,
    }
}

/// `handleBulkArchive` with no vault open, after [`check_bulk_archive`]: desktop's
/// `handleArchive` catches `requireDatabase`'s throw, so each id is refused with `no_vault`.
pub fn bulk_archive_without_vault(input: BulkArchiveInput, no_vault: &str) -> BulkWritten {
    each(input.item_ids, |_| Err(no_vault.to_owned()))
}

impl InboxItems {
    /// `handleBulkSnooze` / `bulkSnoozeItems`.
    pub fn bulk_snooze(&self, input: Option<BulkSnoozeInput>) -> BulkWritten {
        let (ids, until, reason) = match snooze_request(input) {
            Ok(request) => request,
            Err(refused) => return refused,
        };
        each(ids, |id| {
            let written = self.snooze(id, &until, reason.clone());
            match written.response.error {
                None => Ok(written.wrote),
                Some(error) => Err(error),
            }
        })
    }

    /// `handleBulkArchive` after [`check_bulk_archive`]: `handleArchive` per id.
    pub fn bulk_archive(&self, input: BulkArchiveInput) -> BulkWritten {
        each(input.item_ids, |id| {
            let written = self.archive(id);
            match written.response.error {
                None => Ok(written.wrote),
                Some(error) => Err(error),
            }
        })
    }

    /// `handleBulkTag` after [`check_bulk_tag`]: device-local tags, trimmed, a blank one
    /// skipped and one already on the capture (in any case) kept once. Desktop announces
    /// `inbox:updated` with the requested tags for every id, refused ones too.
    pub fn bulk_tag(&self, input: BulkTagInput) -> BulkWritten {
        let BulkTagInput { item_ids, tags } = input;
        let mut written = each(item_ids.clone(), |id| {
            match self.inbox.get(id.clone()) {
                Ok(Some(_)) => {}
                Ok(None) => return Err("Item not found".to_owned()),
                Err(error) => return Err(message(&error)),
            }
            for tag in &tags {
                self.inbox
                    .add_tag(id.clone(), tag.clone())
                    .map_err(|error| message(&error))?;
            }
            Ok(None)
        });
        written.wrote = item_ids
            .into_iter()
            .map(|id| Wrote::Tagged {
                id,
                tags: tags.clone(),
            })
            .collect();
        written
    }
}

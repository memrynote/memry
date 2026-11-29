//! The edits of `ipc/inbox-crud-handlers.ts` (`inbox/crud.ts`): update, archive, unarchive,
//! tags, viewed, permanent delete and the two undos. Each answers as desktop does, with
//! `success: false` and its message on a refused write, and says what it wrote, so the shell
//! sends the event and asks for a push after the commit, as `syncInboxUpdate` does. A write that
//! desktop projects (`inbox.upserted` / `inbox.deleted`) refreshes the capture's `fts_inbox` row.

use std::path::{Component, Path};

use memry_core::api::errors::StorageError;
use memry_core::api::inbox_records::InboxItemRecord;
use serde::{Deserialize, Serialize};

use super::{CaptureResponse, InboxItems, iso, units};
use crate::services::inbox_jobs::ItemChanges;

/// `InboxUpdateSchema`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct InboxUpdateInput {
    pub id: String,
    #[serde(default)]
    #[specta(optional)]
    pub title: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub content: Option<String>,
}

/// `{ success, error? }`, the answer of every edit but `inbox:update`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct InboxActionResponse {
    pub success: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub error: Option<String>,
}

impl InboxActionResponse {
    fn ok() -> Self {
        Self {
            success: true,
            error: None,
        }
    }

    fn refused(error: String) -> Self {
        Self {
            success: false,
            error: Some(error),
        }
    }
}

/// What a committed edit changed, for the shell's event and push.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Wrote {
    /// `inbox:updated` with these fields of capture `id`.
    Updated {
        id: String,
        changes: Box<ItemChanges>,
    },
    /// `inbox:archived`.
    Archived { id: String },
    /// A tombstone: a push and no event (`syncInboxDelete`).
    Deleted,
}

/// An edit's answer and what it wrote: `None` when nothing was written.
#[derive(Debug, Clone, PartialEq)]
pub struct Written<T> {
    pub response: T,
    pub wrote: Option<Wrote>,
}

/// The message desktop answers: its own `Item not found`, the rule's text, else the error.
fn message(error: &StorageError) -> String {
    match error {
        StorageError::NotFound { .. } => "Item not found".to_owned(),
        StorageError::Invalid { what } => what.clone(),
        other => other.to_string(),
    }
}

fn update_refusal(input: &InboxUpdateInput) -> Option<&'static str> {
    if let Some(title) = &input.title
        && !(1..=200).contains(&units(title))
    {
        return Some("title must be 1 to 200 characters");
    }
    if let Some(content) = &input.content
        && units(content) > 50_000
    {
        return Some("content must be at most 50000 characters");
    }
    None
}

impl InboxItems {
    /// `upsertInboxItem` / `deleteFtsInboxItem`: the capture's search row follows the write. A
    /// failed index write is logged; the edit landed and the next reindex pass catches up.
    fn reindex(&self, id: &str) {
        if let Err(error) = self.search.refresh_inbox_item(id) {
            tracing::warn!(scope = "Inbox", %error, "an edit landed but search still has the old capture");
        }
    }

    /// One state edit answered as `{ success, error? }`, its changes from the written row.
    fn edit(
        &self,
        what: &'static str,
        id: &str,
        write: impl FnOnce() -> Result<InboxItemRecord, StorageError>,
        wrote: impl FnOnce(InboxItemRecord) -> Wrote,
    ) -> Written<InboxActionResponse> {
        match write() {
            Ok(record) => {
                self.reindex(id);
                Written {
                    response: InboxActionResponse::ok(),
                    wrote: Some(wrote(record)),
                }
            }
            Err(error) => {
                tracing::warn!(scope = "Inbox", %error, what, "inbox edit refused");
                Written {
                    response: InboxActionResponse::refused(message(&error)),
                    wrote: None,
                }
            }
        }
    }

    /// `handleUpdate`: a schema refusal or a missing capture answers `success: false`, as
    /// desktop's catch does; the item comes back shaped as `toInboxItem`.
    pub fn update(&self, input: InboxUpdateInput) -> Written<CaptureResponse> {
        let refused = |error: String| Written {
            response: CaptureResponse {
                success: false,
                item: None,
                error: Some(error),
                duplicate: None,
                existing_item: None,
            },
            wrote: None,
        };
        if let Some(error) = update_refusal(&input) {
            return refused(error.to_owned());
        }
        let InboxUpdateInput { id, title, content } = input;
        let changes = ItemChanges {
            title: title.clone(),
            content: content.clone(),
            ..ItemChanges::default()
        };
        match self.inbox.update(id.clone(), title, content) {
            Ok(record) => {
                self.reindex(&id);
                let changes = ItemChanges {
                    modified_at: record.modified_at_ms.map(iso),
                    ..changes
                };
                Written {
                    response: CaptureResponse {
                        success: true,
                        item: Some(self.shape().item(record)),
                        error: None,
                        duplicate: None,
                        existing_item: None,
                    },
                    wrote: Some(Wrote::Updated {
                        id,
                        changes: Box::new(changes),
                    }),
                }
            }
            Err(error) => {
                tracing::warn!(scope = "Inbox", %error, "inbox update refused");
                refused(message(&error))
            }
        }
    }

    /// `handleArchive`.
    pub fn archive(&self, id: String) -> Written<InboxActionResponse> {
        self.edit(
            "archive",
            &id,
            || self.inbox.archive(id.clone()),
            |record| Wrote::Archived { id: record.id },
        )
    }

    /// `handleUnarchive` and `handleUndoArchive`: `Item is not archived` unless it is.
    pub fn unarchive(&self, id: String) -> Written<InboxActionResponse> {
        self.edit(
            "unarchive",
            &id,
            || self.inbox.unarchive(id.clone()),
            |record| Wrote::Updated {
                id: record.id,
                changes: Box::new(ItemChanges {
                    archived_at: Some(None),
                    ..ItemChanges::default()
                }),
            },
        )
    }

    /// `handleUndoFile`: `Item is not filed` unless it is.
    pub fn undo_file(&self, id: String) -> Written<InboxActionResponse> {
        self.edit(
            "undo file",
            &id,
            || self.inbox.undo_file(id.clone()),
            |record| Wrote::Updated {
                id: record.id,
                changes: Box::new(ItemChanges {
                    filed_at: Some(None),
                    filed_to: Some(None),
                    filed_action: Some(None),
                    ..ItemChanges::default()
                }),
            },
        )
    }

    /// `handleMarkViewed`. Desktop's `UPDATE` of an id with no row changes nothing and answers
    /// `success: true`; so does this, without an event or a push.
    pub fn mark_viewed(&self, id: String) -> Written<InboxActionResponse> {
        if id.is_empty() {
            return Written {
                response: InboxActionResponse::refused("itemId is required".to_owned()),
                wrote: None,
            };
        }
        let written = self.edit(
            "mark viewed",
            &id,
            || self.inbox.mark_viewed(id.clone()),
            |record| Wrote::Updated {
                changes: Box::new(ItemChanges {
                    viewed_at: record.viewed_at_ms.map(iso),
                    ..ItemChanges::default()
                }),
                id: record.id,
            },
        );
        if written.response.error.as_deref() == Some("Item not found") {
            return Written {
                response: InboxActionResponse::ok(),
                wrote: None,
            };
        }
        written
    }

    /// `handleAddTag`: device-local (tags never sync), no event, no push. A tag already on the
    /// capture, in any case, answers `success: true`.
    pub fn add_tag(&self, id: String, tag: String) -> InboxActionResponse {
        match self.inbox.add_tag(id, tag) {
            Ok(()) => InboxActionResponse::ok(),
            Err(error) => {
                tracing::warn!(scope = "Inbox", %error, "inbox tag refused");
                InboxActionResponse::refused(message(&error))
            }
        }
    }

    /// `handleRemoveTag`: no existence check, as desktop's `DELETE`.
    pub fn remove_tag(&self, id: String, tag: String) -> InboxActionResponse {
        match self.inbox.remove_tag(id, tag) {
            Ok(()) => InboxActionResponse::ok(),
            Err(error) => {
                tracing::warn!(scope = "Inbox", %error, "inbox tag removal refused");
                InboxActionResponse::refused(message(&error))
            }
        }
    }

    /// `handleDeletePermanent`: the tombstone, tags and upload bookkeeping commit first, then
    /// `deleteInboxAttachments` removes `attachments/inbox/{id}/`. Desktop removed the files
    /// before the row; after the commit, a failed removal leaves files behind, never a live
    /// capture without its files.
    pub fn delete_permanent(&self, id: String) -> Written<InboxActionResponse> {
        match self.inbox.delete_permanently(id.clone()) {
            Ok(()) => {
                self.reindex(&id);
                remove_files(&self.vault, &id);
                Written {
                    response: InboxActionResponse::ok(),
                    wrote: Some(Wrote::Deleted),
                }
            }
            Err(error) => {
                tracing::warn!(scope = "Inbox", %error, "inbox delete refused");
                Written {
                    response: InboxActionResponse::refused(message(&error)),
                    wrote: None,
                }
            }
        }
    }
}

/// `deleteInboxAttachments`. The id comes from a synced row, so one that is not a single plain
/// path component names no folder of this vault.
fn remove_files(vault: &Path, id: &str) {
    let mut parts = Path::new(id).components();
    if !matches!(
        (parts.next(), parts.next()),
        (Some(Component::Normal(_)), None)
    ) {
        tracing::warn!(
            scope = "Inbox",
            "a deleted capture's id names no attachment folder"
        );
        return;
    }
    let dir = vault.join("attachments").join("inbox").join(id);
    match std::fs::remove_dir_all(&dir) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => {
            tracing::warn!(scope = "Inbox", %error, "a deleted capture's files stay on disk");
        }
    }
}

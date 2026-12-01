//! The edits of `ipc/inbox-crud-handlers.ts` (`inbox/crud.ts`): update, archive, unarchive,
//! tags, viewed, permanent delete and the two undos. Each answers as desktop does, with
//! `success: false` and its message on a refused write, and says what it wrote, so the shell
//! sends the event and asks for a push after the commit, as `syncInboxUpdate` does. A write that
//! desktop projects (`inbox.upserted` / `inbox.deleted`) refreshes the capture's `fts_inbox` row.

use std::ffi::OsStr;
use std::path::Path;

use memry_core::api::errors::StorageError;
use memry_core::api::inbox_records::InboxItemRecord;
use serde::{Deserialize, Serialize};

use super::filing::one_filing;
use super::journal::drop_journal;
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
    pub(super) fn ok() -> Self {
        Self {
            success: true,
            error: None,
        }
    }

    pub(super) fn refused(error: String) -> Self {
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
    Deleted { id: String },
    /// `inbox:snoozed` with the instant as the caller sent it.
    Snoozed { id: String, snooze_until: String },
    /// A cleared snooze: a push and no event, as `unsnoozeItem` sends none.
    Unsnoozed { id: String },
    /// `inbox:updated` with `changes: { tags }`: device-local, so no push.
    Tagged { id: String, tags: Vec<String> },
    /// `inbox:filed`: the capture is filed into a new note, whose `inbox` header tag also
    /// changes the tag lists.
    Filed {
        id: String,
        filed_to: String,
        filed_action: String,
    },
}

impl Wrote {
    /// The capture whose write queued an outbox row the shell should push now
    /// (`syncInboxUpdate` / `syncInboxDelete`); `None` for a device-local write.
    pub fn synced(&self) -> Option<&str> {
        match self {
            Self::Tagged { .. } => None,
            Self::Updated { id, .. }
            | Self::Archived { id }
            | Self::Deleted { id }
            | Self::Snoozed { id, .. }
            | Self::Unsnoozed { id }
            | Self::Filed { id, .. } => Some(id),
        }
    }
}

/// An edit's answer and what it wrote: `None` when nothing was written.
#[derive(Debug, Clone, PartialEq)]
pub struct Written<T> {
    pub response: T,
    pub wrote: Option<Wrote>,
}

/// The message desktop answers: its own `Item not found`, the rule's text, else the error.
pub(super) fn message(error: &StorageError) -> String {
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
    pub(super) fn reindex(&self, id: &str) {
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

    /// `handleArchive`; an archived capture drops the filing journal a crash left behind. It
    /// waits for a filing in progress, which would otherwise write its journal after the drop.
    pub fn archive(&self, id: String) -> Written<InboxActionResponse> {
        let _filing = one_filing();
        let written = self.edit(
            "archive",
            &id,
            || self.inbox.archive(id.clone()),
            |record| Wrote::Archived { id: record.id },
        );
        if written.response.success {
            drop_journal(&self.vault, &id);
        }
        written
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
    /// capture without its files. It waits for a filing in progress, as [`Self::archive`].
    pub fn delete_permanent(&self, id: String) -> Written<InboxActionResponse> {
        let _filing = one_filing();
        match self.inbox.delete_permanently(id.clone()) {
            Ok(()) => {
                self.reindex(&id);
                remove_files(&self.vault, &id);
                drop_journal(&self.vault, &id);
                Written {
                    response: InboxActionResponse::ok(),
                    wrote: Some(Wrote::Deleted { id }),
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

/// `deleteInboxAttachments`. The id comes from a synced row, so only an id in the minted
/// alphabet removes a folder: nanoid's `[A-Za-z0-9_-]` (desktop's `generateId`, the core's
/// `mint_id`), which also covers a UUID. Desktop's `path.join` folds `foo/`, `foo/.` and, on
/// Windows, `foo.` and `foo ` into `foo`, another capture's folder; such an id is skipped here
/// and the row delete stands.
pub(super) fn remove_files(vault: &Path, id: &str) {
    let inbox = vault.join("attachments").join("inbox");
    let dir = inbox.join(id);
    if !is_minted(id)
        || dir.parent() != Some(inbox.as_path())
        || dir.file_name() != Some(OsStr::new(id))
    {
        tracing::warn!(
            scope = "Inbox",
            "a deleted capture's id names no attachment folder"
        );
        return;
    }
    match std::fs::remove_dir_all(&dir) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => {
            tracing::warn!(scope = "Inbox", %error, "a deleted capture's files stay on disk");
        }
    }
}

/// Whether `id` is in the minted alphabet, so it names one plain path segment.
pub(super) fn is_minted(id: &str) -> bool {
    !id.is_empty()
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A synced id that `path.join` would fold onto capture `foo` leaves `foo`'s files alone.
    #[test]
    fn an_id_outside_the_minted_alphabet_removes_no_folder() {
        let vault = tempfile::tempdir().unwrap();
        let inbox = vault.path().join("attachments/inbox");
        std::fs::create_dir_all(inbox.join("foo")).unwrap();
        std::fs::write(inbox.join("foo/x.png"), b"png").unwrap();
        let outside = vault.path().join("outside");
        std::fs::create_dir_all(&outside).unwrap();
        let absolute = outside.to_string_lossy().into_owned();

        for id in [
            "", ".", "..", "foo/", "foo/.", "foo//", "foo.", "foo ", "foo\\", "a/../foo", &absolute,
        ] {
            remove_files(vault.path(), id);
            assert!(inbox.join("foo/x.png").exists(), "id {id:?} removed foo");
            assert!(
                outside.exists(),
                "id {id:?} removed a folder outside the inbox"
            );
            assert!(vault.path().join("attachments").exists(), "id {id:?}");
        }

        std::fs::create_dir_all(inbox.join("V1StGXR8_Z5jdHi6B-myT")).unwrap();
        remove_files(vault.path(), "V1StGXR8_Z5jdHi6B-myT");
        assert!(!inbox.join("V1StGXR8_Z5jdHi6B-myT").exists());
        remove_files(vault.path(), "foo");
        assert!(!inbox.join("foo").exists());
    }
}

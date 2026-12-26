//! The snooze edits of `ipc/inbox-handlers.ts` (`inbox/snooze.ts`): `snoozeItem`,
//! `unsnoozeItem` and `getSnoozedItems`. Each edit answers `{ success, item?, error? }` as desktop
//! does and says what it wrote; its outbox row asks for a push once committed (#7126,
//! `syncInboxUpdate`).
//! The resurface pass that brings a due snooze back is `shell::inbox_review`.

use memry_core::api::errors::StorageError;
use serde::{Deserialize, Serialize};

use super::crud::{Written, Wrote, message};
use super::{CaptureResponse, InboxItems, iso};

/// `SnoozeInput`. Desktop checks it by hand, not with `SnoozeSchema`: a missing or empty
/// `itemId` or `snoozeUntil` answers `success: false`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SnoozeInput {
    #[serde(default)]
    #[specta(optional)]
    pub item_id: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub snooze_until: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub reason: Option<String>,
}

/// `SnoozedItem`: a row of `getSnoozedItems`. Dates are ISO 8601 in UTC.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SnoozedItemView {
    pub id: String,
    #[serde(rename = "type")]
    pub item_type: String,
    pub title: String,
    pub content: Option<String>,
    pub created_at: String,
    pub snoozed_until: String,
    pub snooze_reason: Option<String>,
    pub thumbnail_url: Option<String>,
    pub source_url: Option<String>,
    pub tags: Vec<String>,
}

fn answer(item: Option<super::InboxItemView>, error: Option<String>) -> CaptureResponse {
    CaptureResponse {
        success: error.is_none(),
        item,
        error,
        duplicate: None,
        existing_item: None,
    }
}

fn refused(error: String) -> Written<CaptureResponse> {
    Written {
        response: answer(None, Some(error)),
        wrote: None,
    }
}

impl InboxItems {
    /// `inbox:snooze`: desktop's `commands.snooze` checks, then [`Self::snooze`].
    pub fn snooze_item(&self, input: SnoozeInput) -> Written<CaptureResponse> {
        match (input.item_id, input.snooze_until) {
            (Some(id), Some(until)) if !id.is_empty() && !until.is_empty() => {
                self.snooze(id, &until, input.reason)
            }
            _ => refused("itemId and snoozeUntil are required".to_owned()),
        }
    }

    /// `snoozeItem`: until a future instant, refused for a filed capture. Desktop's `new Date`
    /// reads more forms than ISO-8601 with a zone; the renderer sends `toISOString()`.
    pub fn snooze(
        &self,
        id: String,
        snooze_until: &str,
        reason: Option<String>,
    ) -> Written<CaptureResponse> {
        let Ok(until) = chrono::DateTime::parse_from_rfc3339(snooze_until) else {
            return refused("Invalid snooze date format".to_owned());
        };
        match self
            .inbox
            .snooze(id.clone(), until.timestamp_millis(), reason)
        {
            Ok(record) => {
                self.reindex(&id);
                Written {
                    response: answer(Some(self.shape().item(record)), None),
                    wrote: Some(Wrote::Snoozed {
                        id,
                        snooze_until: snooze_until.to_owned(),
                    }),
                }
            }
            Err(error) => {
                tracing::warn!(scope = "Inbox", %error, "inbox snooze refused");
                refused(message(&error))
            }
        }
    }

    /// `inbox:unsnooze` (`commands.unsnooze` then `unsnoozeItem`): `Item is not snoozed` unless
    /// it is. Desktop sends no event for it, only the push.
    pub fn unsnooze(&self, id: String) -> Written<CaptureResponse> {
        if id.is_empty() {
            return refused("itemId is required".to_owned());
        }
        match self.inbox.unsnooze(id.clone()) {
            Ok(record) => {
                self.reindex(&id);
                Written {
                    response: answer(Some(self.shape().item(record)), None),
                    wrote: Some(Wrote::Unsnoozed { id }),
                }
            }
            Err(error) => {
                tracing::warn!(scope = "Inbox", %error, "inbox unsnooze refused");
                refused(message(&error))
            }
        }
    }

    /// `getSnoozedItems`: every snoozed, unfiled capture, soonest first, past-due ones included
    /// until the resurface pass clears them.
    pub fn snoozed(&self) -> Result<Vec<SnoozedItemView>, StorageError> {
        let shape = self.shape();
        Ok(self
            .inbox
            .snoozed()?
            .into_iter()
            .filter_map(|record| {
                Some(SnoozedItemView {
                    snoozed_until: iso(record.snoozed_until_ms?),
                    thumbnail_url: shape.url(record.thumbnail_path.as_deref()),
                    created_at: iso(record.created_at_ms),
                    id: record.id,
                    item_type: record.item_type,
                    title: record.title,
                    content: record.content,
                    snooze_reason: record.snooze_reason,
                    source_url: record.source_url,
                    tags: record.tags,
                })
            })
            .collect())
    }
}

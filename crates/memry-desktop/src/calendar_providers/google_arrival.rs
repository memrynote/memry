//! A Google account that reaches the open vault after its open hook ran (#7378). The account is
//! this device's once both halves are here: its synced `calendar_source` rows and its refresh
//! token (`hasAnyGoogleCalendarLocalAuth`, `oauth.ts:528-535`). On a linked device both come
//! after the open: the token with the link (`finalize_link`), the rows with the first pulls once
//! sync attaches. The open hook found neither, so its task ended, and nothing started the runner
//! again until a restart.
//!
//! Each arrival starts the runner on the open vault (`activateSyncAfterSignIn` starts it after a
//! link, `device-registration.ts:253,272`). A start is a no-op while a task polls that vault, and
//! with either half still missing its task ends at once, as at open.
//!
//! A Memry session that arrives after the open (#7393) is the third arrival: a task polling
//! signed out registers no push channel, and only its next pass, up to a tick later, would.

use memry_core::domain::calendar_items::SOURCE_TYPE;

use super::google_sync::{GoogleRunner, Triggered};
use super::provider_auth::{self, ImportReport};
use crate::sync::events::{ItemOperation, SyncEvent};

impl GoogleRunner {
    /// The new device's import of the approver's tokens ([`provider_auth::import`]), then a start
    /// on the open vault when one was stored.
    pub async fn import_linked(&self, plaintext: &[u8]) -> ImportReport {
        let report = provider_auth::import(&self.sync().accounts().auth(), plaintext).await;
        if report.imported > 0 {
            self.start_on_open();
        }
        report
    }

    /// A committed sync page: one that wrote a calendar source may have brought an account's rows.
    pub fn sync_applied(&self, event: &SyncEvent) {
        if let SyncEvent::Pulled(items) = event
            && items.iter().any(|item| {
                item.item_type == SOURCE_TYPE && item.operation != ItemOperation::Delete
            })
        {
            self.start_on_open();
        }
    }

    /// A sign-in with the master key here (`activateSyncAfterSignIn`, `device-registration.ts:272`;
    /// the phrase's confirm, `auth-oauth-handlers.ts:295`): a polling task runs a whole pass now,
    /// whose channel check registers with the new session (`armPushIfSignedIn`); with none
    /// polling the runner starts on the open vault.
    pub fn signed_in(&self) {
        if self.pull_soon() == Triggered::NotPolling {
            self.start_on_open();
        }
    }

    fn start_on_open(&self) {
        if let Some(open) = self.session.current() {
            self.start(&open);
        }
    }
}

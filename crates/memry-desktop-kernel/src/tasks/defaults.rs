//! The task infrastructure every vault opens with: Electron's `ensureDefaultTaskProject`
//! (`apps/desktop/src/main/database/defaults.ts:12`), called on every open by `openVault`
//! (`apps/desktop/src/main/vault/index.ts:672`), the open of a vault it just created included.
//!
//! The seed itself is the core's [`memry_core::api::tasks::Tasks::ensure_inbox`], which iOS
//! runs too: Electron's id `inbox`, name, colour, icon and three statuses, written only when the
//! vault holds no Inbox record (a synced or tombstoned one included). Like Electron's, it has no
//! clock and is not queued: a pulled Inbox replaces it outright, and the sync pass after a pull
//! that reached the feed head clocks and queues one no pull replaced
//! (`memry_core::domain::projects::seed_unclocked`).

use std::sync::Arc;

use memry_core::api::auth::ensure_device_identity;
use memry_core::seams::secure_store::SecureStore;

use crate::session::{OpenStage, Session};

/// Seeds the Inbox at every open, before sync starts (as Electron seeds before its sync), and
/// merges the tag definitions that are one tag, as Electron's `convergeTagIdentity` does at every
/// open (chapter 13 §13.7.7). A failure (no device identity, a locked keychain) is logged by the
/// session and leaves the vault open; the next open tries again.
pub fn register(session: &Session, store: Arc<dyn SecureStore>) {
    let tags_store = store.clone();
    session.on_open(
        "tag-identity",
        OpenStage::Defaults,
        Arc::new(move |view| {
            let not_merged =
                |error: &dyn std::fmt::Display| format!("tag definitions were not merged: {error}");
            ensure_device_identity(tags_store.clone()).map_err(|error| not_merged(&error))?;
            let merged = view
                .vault
                .tasks(tags_store.clone())
                .map_err(|error| not_merged(&error))?
                .merge_duplicate_tag_definitions()
                .map_err(|error| not_merged(&error))?;
            if merged.deleted > 0 {
                tracing::info!(
                    scope = "TagIdentity",
                    "merged {} tag definitions that are one tag",
                    merged.deleted
                );
            }
            for (survivor, error) in merged.failed {
                tracing::warn!(
                    scope = "TagIdentity",
                    "could not merge the definitions of tag `{survivor}`: {error}"
                );
            }
            Ok(())
        }),
    );
    session.on_open(
        "default-task-project",
        OpenStage::Defaults,
        Arc::new(move |view| {
            let not_seeded =
                |error: &dyn std::fmt::Display| format!("the Inbox was not seeded: {error}");
            ensure_device_identity(store.clone()).map_err(|error| not_seeded(&error))?;
            let tasks = view
                .vault
                .tasks(store.clone())
                .map_err(|error| not_seeded(&error))?;
            tasks
                .ensure_inbox()
                .map(drop)
                .map_err(|error| not_seeded(&error))
        }),
    );
}

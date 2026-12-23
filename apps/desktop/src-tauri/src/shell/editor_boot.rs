//! The editor host of each open vault (`commands::editor`), registered at vault boot.

use std::sync::Arc;

use memry_desktop::editor::{EditorHost, HostEvent};
use memry_desktop::seams::secure_store::DeviceIdentityStore;
use memry_desktop::session::Session;
use memry_desktop::vault::consumer::VaultTier;
use tauri::{AppHandle, Manager, Wry};

use crate::events::{CrdtProviderReadyEvent, CrdtProviderResetEvent, broadcast};

/// Serves each open vault's documents to the editor windows (`commands::editor`), tells the
/// windows when a vault's editor goes and when the next one serves, has the vault tier write
/// the file of each note a window edited, has it ask the windows for their typing before an
/// outside edit of their note applies, has sync flush each edit, and asks sync for a pass when
/// a note opens waiting for its server body.
pub(super) fn register_editor_host(app: &AppHandle<Wry>, session: &Session) {
    // Managed by the `Handlers` stage, which runs before this one.
    let Some(store) = app.try_state::<Arc<DeviceIdentityStore>>() else {
        tracing::error!(
            scope = "editor",
            "no device identity store: vaults open without their editor"
        );
        return;
    };
    let notifier = app.clone();
    // Managed by `register_vault_watcher`, which runs before this one.
    let tier = app
        .try_state::<Arc<VaultTier>>()
        .map(|tier| tier.inner().clone());
    let synced = session.clone();
    let host = EditorHost::new(store.inner().clone(), move |event| match event {
        HostEvent::Reset => broadcast(&notifier, CrdtProviderResetEvent),
        HostEvent::Ready { vault_path } => {
            broadcast(&notifier, CrdtProviderReadyEvent { vault_path });
        }
        HostEvent::Edited { note_id } => {
            // The edit's outbox row flushes at once, or when the note's flush interval ends.
            if let Some(supervisor) = synced.sync_supervisor() {
                supervisor.body_edited(&note_id);
            }
            match &tier {
                Some(tier) => tier.schedule_edit(&note_id),
                None => tracing::error!(
                    scope = "editor",
                    note_id,
                    "no vault tier: the edit reaches the file on the next open"
                ),
            }
        }
        // A pass's body step pulls the owed bodies. The push request starts one at once, or
        // after its debounce, and waits out a failure's backoff.
        HostEvent::BodyOwed { note_id } => match synced.sync_supervisor() {
            Some(supervisor) => supervisor.request_push(),
            None => tracing::info!(
                scope = "editor",
                note_id,
                "a note waits for its server body until sync runs"
            ),
        },
    });
    host.register(session);
    if let Some(tier) = app.try_state::<Arc<VaultTier>>() {
        tier.set_editor_host(&host);
    }
    app.manage(host);
}

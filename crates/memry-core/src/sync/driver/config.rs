//! [`DriverConfig`]: how a driver syncs.

use std::path::PathBuf;
use std::sync::Arc;

use crate::protocol::types::Declaration;
use crate::sync::delete_keep::OwnWrites;
use crate::sync::first_sync::FirstSyncLimits;
use crate::sync::push::{CrdtFlushPacing, PrePushHook};

/// How a driver syncs.
#[derive(Debug, Clone)]
pub struct DriverConfig {
    /// `X-Memry-Sync-Types` (chapter 13 §13.1).
    pub declaration: Declaration,
    /// The first sync's bodies window and cap.
    pub first_sync: FirstSyncLimits,
    /// Pages one pass walks before it yields the gate.
    pub max_pages_per_pass: u32,
    /// The vault folder a delete reads a note's file in when its body log
    /// does not replay ([`crate::sync::pull::PullLoop::with_vault_root`]).
    pub vault_root: Option<PathBuf>,
    /// The bytes this device writes to that folder's files itself
    /// ([`crate::sync::pull::PullLoop::with_vault_files`]).
    pub own_writes: Option<Arc<dyn OwnWrites>>,
    /// Paces each document's body flush, which then merges its rows
    /// ([`crate::sync::push::PushCoordinator::with_crdt_flush`]). `None` pushes each row alone.
    pub crdt_flush: Option<Arc<dyn CrdtFlushPacing>>,
    /// Work an item type needs done before it pushes, registered on the driver's push
    /// coordinator ([`crate::sync::push::PushCoordinator::with_pre_push_hook`]).
    pub pre_push_hooks: PrePushHooks,
}

/// `(item type, hook)` pairs; a later pair for a type replaces the earlier one.
#[derive(Clone, Default)]
pub struct PrePushHooks(pub Vec<(String, Arc<dyn PrePushHook>)>);

impl std::fmt::Debug for PrePushHooks {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_list()
            .entries(self.0.iter().map(|(item_type, _)| item_type))
            .finish()
    }
}

impl DriverConfig {
    /// Desktop: its declaration and every body (Electron's first sync).
    #[cfg(feature = "markdown")]
    pub fn desktop() -> Self {
        Self {
            declaration: Declaration::desktop(),
            first_sync: FirstSyncLimits::ALL,
            max_pages_per_pass: crate::sync::engine::MAX_PAGES_PER_PASS,
            vault_root: None,
            own_writes: None,
            crdt_flush: None,
            pre_push_hooks: PrePushHooks::default(),
        }
    }
}

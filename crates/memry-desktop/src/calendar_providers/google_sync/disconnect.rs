use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError, Weak};

use tokio::sync::{Mutex as AsyncMutex, OwnedMutexGuard};

use super::{GoogleAccountError, GoogleSync, OpenVault};

/// A sign-out can still be deleting tokens when the next vault starts polling.
#[derive(Default)]
pub(super) struct Disconnects(Mutex<HashMap<String, Weak<AsyncMutex<()>>>>);

impl Disconnects {
    async fn enter(&self, open: &OpenVault) -> OwnedMutexGuard<()> {
        let gate = {
            let mut gates = self.0.lock().unwrap_or_else(PoisonError::into_inner);
            gates.retain(|_, gate| gate.strong_count() > 0);
            if let Some(gate) = gates.get(&open.vault_id).and_then(Weak::upgrade) {
                gate
            } else {
                let gate = Arc::new(AsyncMutex::new(()));
                gates.insert(open.vault_id.clone(), Arc::downgrade(&gate));
                gate
            }
        };
        gate.lock_owned().await
    }
}

impl GoogleSync {
    pub(super) async fn pass_epoch(&self, open: &OpenVault) -> Option<u64> {
        let _idle = self.disconnecting.enter(open).await;
        self.push_epoch()
    }

    pub(super) async fn disconnect_accounts(
        &self,
        open: &OpenVault,
        account_id: Option<&str>,
    ) -> Result<usize, GoogleAccountError> {
        let _disconnect = self.disconnecting.enter(open).await;
        self.stop_push(account_id).await;
        self.accounts.disconnect(open, account_id).await
    }
}

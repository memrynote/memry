use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, PoisonError, Weak};

use tokio::sync::{Mutex as AsyncMutex, OwnedMutexGuard};

use super::{GoogleAccountError, GoogleSync, OpenVault};

#[derive(Default)]
pub(super) struct Disconnects(Mutex<HashMap<String, Weak<AsyncMutex<()>>>>);

impl Disconnects {
    fn active(&self) -> HashSet<String> {
        let mut gates = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        gates.retain(|_, gate| gate.strong_count() > 0);
        gates.keys().cloned().collect()
    }

    async fn enter(&self, ids: &[String]) -> Vec<OwnedMutexGuard<()>> {
        // Overlapping disconnects must finish stopping a watch before either deletes
        // its tokens. Acquire the distinct account ids in the same order in every vault.
        let mut ordered: Vec<_> = ids.iter().collect();
        ordered.sort_unstable();
        ordered.dedup();
        let mut held = Vec::new();
        for id in ordered {
            let gate = {
                let mut gates = self.0.lock().unwrap_or_else(PoisonError::into_inner);
                if let Some(gate) = gates.get(id).and_then(Weak::upgrade) {
                    gate
                } else {
                    let gate = Arc::new(AsyncMutex::new(()));
                    gates.insert(id.clone(), Arc::downgrade(&gate));
                    gate
                }
            };
            held.push(gate.lock_owned().await);
        }
        held
    }
}

impl GoogleSync {
    // Snapshot after the channel epoch but before reading tokens. A later stop
    // invalidates that epoch; an earlier stop may still be deleting these tokens.
    pub(super) async fn pass_accounts(
        &self,
        open: &OpenVault,
    ) -> Result<HashSet<String>, GoogleAccountError> {
        let excluded = self.disconnecting.active();
        self.accounts.local_accounts_except(open, &excluded).await
    }

    pub(super) async fn disconnect_accounts(
        self: &Arc<Self>,
        open: &OpenVault,
        account_id: Option<&str>,
    ) -> Result<usize, GoogleAccountError> {
        let ids = match self.accounts.disconnect_ids(open, account_id).await {
            Ok(ids) => ids,
            Err(error) => {
                self.stop_push(account_id).await;
                return Err(error);
            }
        };
        let held = self.disconnecting.enter(&ids).await;
        let sync = self.clone();
        let account = account_id.map(str::to_owned);
        // A blocking keychain delete outlives its caller. Keep the guards with the
        // stop and delete operation even if the caller drops its future.
        tokio::spawn(async move {
            let _held = held;
            sync.stop_push(account.as_deref()).await;
            sync.accounts.forget_accounts(&ids).await
        })
        .await
        .map_err(|error| GoogleAccountError::Task(error.to_string()))
    }
}

use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use tokio::sync::watch;

use crate::api::errors::SecureStoreError;
use crate::seams::secure_store::{PrivateSessionStore, SecureStore, SecureStoreKey};

use super::private_connection::ConnectionError;
use super::server_identity::{IdentityChange, ServerIdentity, uuid_v4};

const SELECTION: &str = "private-sync.selection";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Pin {
    pub identity: ServerIdentity,
    pub slot: String,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state")]
pub(super) enum Selection {
    Disconnected,
    Pinned { pin: Pin },
    Held { pin: Pin, change: IdentityChange },
}

#[derive(Serialize, Deserialize)]
struct StoredSelection {
    version: u32,
    selection: Selection,
}

impl Selection {
    pub(super) fn read(store: &dyn PrivateSessionStore) -> Result<Option<Self>, ConnectionError> {
        let Some(bytes) = store.read(SELECTION.into())? else {
            return Ok(None);
        };
        let record: StoredSelection =
            serde_json::from_slice(&bytes).map_err(|_| ConnectionError::UnknownSelection)?;
        let valid = match &record.selection {
            Self::Disconnected => true,
            Self::Pinned { pin } | Self::Held { pin, .. } => {
                pin.identity.validate() && uuid_v4(&pin.slot)
            }
        };
        if record.version != 1 || !valid {
            return Err(ConnectionError::UnknownSelection);
        }
        Ok(Some(record.selection))
    }

    pub(super) fn selected(store: &dyn PrivateSessionStore) -> Result<Pin, ConnectionError> {
        match Self::read(store)? {
            Some(Self::Pinned { pin }) => Ok(pin),
            Some(Self::Held { change, .. }) => Err(change.into()),
            Some(Self::Disconnected) => Err(ConnectionError::Disconnected),
            None => Err(ConnectionError::MissingSelection),
        }
    }

    pub(super) fn write(self, store: &dyn PrivateSessionStore) -> Result<(), ConnectionError> {
        let record = StoredSelection {
            version: 1,
            selection: self,
        };
        store.write(
            SELECTION.into(),
            serde_json::to_vec(&record).expect("selection serializes"),
        )?;
        Ok(())
    }
}

const GRANTS: [SecureStoreKey; 3] = [
    SecureStoreKey::AccessToken,
    SecureStoreKey::RefreshToken,
    SecureStoreKey::SetupToken,
];

impl Pin {
    fn entry(&self, key: SecureStoreKey) -> String {
        let ServerIdentity {
            origin,
            instance_id,
            generation,
        } = &self.identity;
        let scope = format!("private-sync.v1/{origin}/{instance_id}");
        match key {
            SecureStoreKey::MasterKey => format!("{scope}/master-key"),
            SecureStoreKey::DeviceSigningKey => format!("{scope}/device-signing-key"),
            key => {
                let entry = match key {
                    SecureStoreKey::AccessToken => "access-token",
                    SecureStoreKey::RefreshToken => "refresh-token",
                    SecureStoreKey::SetupToken => "setup-token",
                    _ => unreachable!(),
                };
                format!("{scope}/{generation}/{}/{entry}", self.slot)
            }
        }
    }

    pub(super) fn read_access(
        &self,
        store: &dyn PrivateSessionStore,
    ) -> Result<Option<Vec<u8>>, ConnectionError> {
        Ok(store.read(self.entry(SecureStoreKey::AccessToken))?)
    }

    pub(super) fn clear_grants(
        &self,
        store: &dyn PrivateSessionStore,
    ) -> Result<(), SecureStoreError> {
        let mut result = Ok(());
        for key in GRANTS {
            result = store.remove(self.entry(key)).and(result);
        }
        result
    }
}

/// One revocable capability per activation. It never points to another pin.
/// The write gate orders retirement with local credential effects, not network waits.
pub(super) struct PrivateScope {
    pub pin: Pin,
    store: Arc<dyn PrivateSessionStore>,
    writes: Mutex<()>,
    pub enrollment: tokio::sync::Mutex<()>,
    pub verified: Mutex<Option<String>>,
    stopped: watch::Sender<bool>,
}

impl PrivateScope {
    pub(super) fn new(pin: Pin, store: Arc<dyn PrivateSessionStore>) -> Self {
        Self {
            pin,
            store,
            writes: Mutex::new(()),
            enrollment: tokio::sync::Mutex::new(()),
            verified: Mutex::new(None),
            stopped: watch::channel(false).0,
        }
    }

    pub(super) fn stopped(&self) -> bool {
        *self.stopped.borrow()
    }

    pub(super) async fn cancelled(&self) {
        let _ = self.stopped.subscribe().wait_for(|stopped| *stopped).await;
    }

    pub(super) fn stop(&self) {
        let _guard = self.writes.lock().unwrap_or_else(|e| e.into_inner());
        self.stopped.send_replace(true);
    }

    pub(super) fn check_current(&self) -> Result<(), ConnectionError> {
        if self.stopped() || Selection::selected(self.store.as_ref())? != self.pin {
            return Err(ConnectionError::Cancelled);
        }
        Ok(())
    }

    pub(super) fn hold(&self, change: IdentityChange) -> Result<(), ConnectionError> {
        let _guard = self.writes.lock().unwrap_or_else(|e| e.into_inner());
        self.check_current()?;
        self.stopped.send_replace(true);
        Selection::Held {
            pin: self.pin.clone(),
            change,
        }
        .write(self.store.as_ref())
    }

    // The verified folder scope is a local ownership check, never a grant. Replacing the
    // selection invalidates it even on a return to the same server and device.
    fn local_entry(&self, device: &str, vault: &str) -> String {
        let server = &self.pin.identity;
        format!(
            "private-sync.v1/{}/{}/local/{device}/{vault}",
            server.origin, server.instance_id
        )
    }

    pub(super) fn local_scope(
        &self,
        device: &str,
        vault: &str,
    ) -> Result<Option<String>, SecureStoreError> {
        let entry = self.local_entry(device, vault);
        let proof = self.with_store(|store| store.read(entry))?;
        Ok(proof.and_then(|bytes| {
            let (slot, scope) = std::str::from_utf8(&bytes).ok()?.split_once(':')?;
            (slot == self.pin.slot).then(|| scope.to_owned())
        }))
    }

    pub(super) fn remember_scope(
        &self,
        device: &str,
        vault: &str,
        scope: &str,
    ) -> Result<(), SecureStoreError> {
        let entry = self.local_entry(device, vault);
        let proof = format!("{}:{scope}", self.pin.slot).into_bytes();
        self.with_store(|store| {
            if store.read(entry.clone())?.as_ref() != Some(&proof) {
                store.write(entry, proof)?;
            }
            Ok(())
        })
    }

    fn with_store<T>(
        &self,
        op: impl FnOnce(&dyn PrivateSessionStore) -> Result<T, SecureStoreError>,
    ) -> Result<T, SecureStoreError> {
        let _guard = self.writes.lock().unwrap_or_else(|e| e.into_inner());
        self.check_current().map_err(|error| match error {
            ConnectionError::Locked => SecureStoreError::Locked,
            _ => SecureStoreError::Failed {
                what: error.to_string(),
            },
        })?;
        op(self.store.as_ref()).map_err(|error| match error {
            SecureStoreError::Locked => SecureStoreError::Locked,
            _ => SecureStoreError::Failed {
                what: "private protected storage unavailable".into(),
            },
        })
    }
}

impl SecureStore for PrivateScope {
    fn get(&self, key: SecureStoreKey) -> Result<Option<Vec<u8>>, SecureStoreError> {
        self.with_store(|store| store.read(self.pin.entry(key)))
    }

    fn set(&self, key: SecureStoreKey, value: Vec<u8>) -> Result<(), SecureStoreError> {
        self.with_store(|store| store.write(self.pin.entry(key), value))
    }

    fn delete(&self, key: SecureStoreKey) -> Result<(), SecureStoreError> {
        self.with_store(|store| store.remove(self.pin.entry(key)))
    }

    fn clear(&self) -> Result<(), SecureStoreError> {
        self.with_store(|store| self.pin.clear_grants(store))
    }
}

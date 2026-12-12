//! The device a vault tier's local writes tick their clocks under (#3552).
//!
//! The app holds the device key in its secure store ([`Device::Store`]). The command line holds
//! only its public half, read from the app's `device-id.pub` ([`Device::Public`]): every writer
//! it reaches is built through this, so its clocks tick under the same device entry as the
//! app's. Its store is [`PublicKeyOnly`], which answers every read with an error, so a path
//! not built through this fails before it writes, and no document editor can be built (the
//! editor takes its identity from the store).

use std::sync::Arc;

use memry_core::api::auth::LocalDevice;
use memry_core::api::calendar::VaultCalendar;
use memry_core::api::errors::{AuthError, SecureStoreError};
use memry_core::api::external_feed::ExternalFeed;
use memry_core::api::journal::Journal;
use memry_core::api::notes_write::NotesWriter;
use memry_core::api::settings::Settings;
use memry_core::api::tag_hub::TagHub;
use memry_core::api::tag_schemas::TagSchemas;
use memry_core::api::tasks::Tasks;
use memry_core::api::vault::Vault;
use memry_core::domain::app_settings::AppSettings;
use memry_core::domain::property_admin::records::DefinitionRecords;
use memry_core::domain::template_store::TemplateStore;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};

#[derive(Clone)]
pub enum Device {
    /// The app: the store holds the device key.
    Store(Arc<dyn SecureStore>),
    /// A process beside the app that holds only the key's public half.
    Public(LocalDevice),
}

impl Device {
    pub fn notes_writer(&self, vault: &Vault) -> Result<Arc<NotesWriter>, AuthError> {
        match self {
            Self::Store(store) => vault.notes_writer(store.clone()),
            Self::Public(device) => Ok(vault.notes_writer_for(device)),
        }
    }

    pub fn calendar(&self, vault: &Vault) -> Result<Arc<VaultCalendar>, AuthError> {
        match self {
            Self::Store(store) => vault.calendar(store.clone()),
            Self::Public(device) => Ok(vault.calendar_for(device)),
        }
    }

    pub fn external_feed(&self, vault: &Vault) -> Result<ExternalFeed, AuthError> {
        match self {
            Self::Store(store) => vault.external_feed(store.clone()),
            Self::Public(device) => Ok(vault.external_feed_for(device)),
        }
    }

    pub fn journal(&self, vault: &Vault) -> Result<Arc<Journal>, AuthError> {
        match self {
            Self::Store(store) => vault.journal(store.clone()),
            Self::Public(device) => Ok(vault.journal_for(device)),
        }
    }

    pub fn app_settings(&self, vault: &Vault) -> Result<AppSettings, AuthError> {
        match self {
            Self::Store(store) => vault.app_settings(store.clone()),
            Self::Public(device) => Ok(vault.app_settings_for(device)),
        }
    }

    pub fn settings(&self, vault: &Vault) -> Result<Arc<Settings>, AuthError> {
        match self {
            Self::Store(store) => vault.settings(store.clone()),
            Self::Public(device) => Ok(vault.settings_for(device)),
        }
    }

    pub fn templates(&self, vault: &Vault) -> Result<TemplateStore, AuthError> {
        match self {
            Self::Store(store) => vault.templates(store.clone()),
            Self::Public(device) => Ok(vault.templates_for(device)),
        }
    }

    pub fn tag_hub(&self, vault: &Vault) -> Result<TagHub, AuthError> {
        match self {
            Self::Store(store) => vault.tag_hub(store.clone()),
            Self::Public(device) => Ok(vault.tag_hub_for(device)),
        }
    }

    pub fn tag_schemas(&self, vault: &Vault) -> Result<TagSchemas, AuthError> {
        match self {
            Self::Store(store) => vault.tag_schemas(store.clone()),
            Self::Public(device) => Ok(vault.tag_schemas_for(device)),
        }
    }

    pub fn tasks(&self, vault: &Vault) -> Result<Arc<Tasks>, AuthError> {
        match self {
            Self::Store(store) => vault.tasks(store.clone()),
            Self::Public(device) => Ok(vault.tasks_for(device)),
        }
    }

    pub fn property_definition_records(
        &self,
        vault: &Vault,
    ) -> Result<DefinitionRecords, AuthError> {
        match self {
            Self::Store(store) => vault.property_definition_records(store.clone()),
            Self::Public(device) => Ok(vault.property_definition_records_for(device)),
        }
    }
}

/// The store of a [`Device::Public`] process: it holds no key and refuses every operation.
pub(crate) struct PublicKeyOnly;

impl PublicKeyOnly {
    fn refused() -> SecureStoreError {
        SecureStoreError::Denied {
            what: "this process holds only the public half of the device key; do this from the \
                   MemryNote app"
                .to_owned(),
        }
    }
}

impl SecureStore for PublicKeyOnly {
    fn get(&self, _key: SecureStoreKey) -> Result<Option<Vec<u8>>, SecureStoreError> {
        Err(Self::refused())
    }

    fn set(&self, _key: SecureStoreKey, _value: Vec<u8>) -> Result<(), SecureStoreError> {
        Err(Self::refused())
    }

    fn delete(&self, _key: SecureStoreKey) -> Result<(), SecureStoreError> {
        Err(Self::refused())
    }

    fn clear(&self) -> Result<(), SecureStoreError> {
        Err(Self::refused())
    }
}

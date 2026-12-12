//! The local writers on [`Vault`] for a process that holds only the public half of the device key
//! (desktop's command line, #3552). Each writes exactly what its store-taking accessor does, under
//! the device the [`LocalDevice`] names; [`Vault::settings_reader`] needs no device at all. None is
//! part of the FFI surface.

use std::sync::Arc;

use crate::api::auth::LocalDevice;
use crate::api::calendar::VaultCalendar;
use crate::api::canvas::Canvases;
use crate::api::home_pages::HomePages;
use crate::api::inbox::Inbox;
use crate::api::journal::Journal;
use crate::api::notes_write::NotesWriter;
use crate::api::settings::Settings;
use crate::api::tag_hub::TagHub;
use crate::api::tag_schemas::TagSchemas;
use crate::api::task_store::TaskStore;
use crate::api::tasks::Tasks;
use crate::api::vault::Vault;
use crate::domain::app_settings::{AppSettings, SettingsReader};
use crate::domain::custom_icons::CustomIconStore;
use crate::domain::property_admin::records::DefinitionRecords;
use crate::domain::template_store::TemplateStore;

impl Vault {
    /// [`Vault::notes_writer`] under `device`.
    pub fn notes_writer_for(&self, device: &LocalDevice) -> Arc<NotesWriter> {
        Arc::new(NotesWriter::for_device(self.db.clone(), device))
    }

    /// [`Vault::tasks`] under `device`.
    pub fn tasks_for(&self, device: &LocalDevice) -> Arc<Tasks> {
        Arc::new(Tasks::for_device(self.db.clone(), device))
    }

    /// [`Vault::task_store`] under `device`. Its writes reach the vault's
    /// [`Vault::follow_task_status`] follower as the store-taking one's do, when this process
    /// installed one: the command line's task writes install one that collects the notes, then
    /// write each note's file after the write (`memrynote-cli`'s `tasks`).
    #[doc(hidden)]
    pub fn task_store_for(&self, device: &LocalDevice) -> TaskStore {
        TaskStore::for_device(self.db.clone(), device, self.task_status.clone())
    }

    /// [`Vault::custom_icons`] under `device`.
    #[doc(hidden)]
    pub fn custom_icons_for(&self, device: &LocalDevice) -> CustomIconStore {
        CustomIconStore::for_device(self.db.clone(), device)
    }

    /// [`Vault::journal`] under `device`.
    pub fn journal_for(&self, device: &LocalDevice) -> Arc<Journal> {
        Arc::new(Journal::for_device(self.db.clone(), device))
    }

    /// [`Vault::calendar`] under `device`.
    pub fn calendar_for(&self, device: &LocalDevice) -> Arc<VaultCalendar> {
        Arc::new(VaultCalendar::for_device(self.db.clone(), device))
    }

    /// [`Vault::canvases`] under `device`.
    pub fn canvases_for(&self, device: &LocalDevice) -> Arc<Canvases> {
        Arc::new(Canvases::for_device(
            self.db.clone(),
            self.id.clone(),
            device,
        ))
    }

    /// [`Vault::inbox`] under `device`.
    pub fn inbox_for(&self, device: &LocalDevice) -> Arc<Inbox> {
        Arc::new(Inbox::for_device(self.db.clone(), device))
    }

    /// [`Vault::home_pages`] under `device`.
    pub fn home_pages_for(&self, device: &LocalDevice) -> HomePages {
        HomePages::for_device(self.db.clone(), device)
    }

    /// [`Vault::app_settings`] under `device`.
    #[doc(hidden)]
    pub fn app_settings_for(&self, device: &LocalDevice) -> AppSettings {
        AppSettings::for_device(self.db.clone(), device)
    }

    /// This vault's settings for reading only: needs no device identity and never writes
    /// (#3552).
    #[doc(hidden)]
    pub fn settings_reader(&self) -> SettingsReader {
        SettingsReader::over(self.db.clone())
    }

    /// [`Vault::settings`] under `device`.
    #[doc(hidden)]
    pub fn settings_for(&self, device: &LocalDevice) -> Arc<Settings> {
        Arc::new(Settings::for_device(self.db.clone(), device))
    }

    /// [`Vault::templates`] under `device`.
    #[doc(hidden)]
    pub fn templates_for(&self, device: &LocalDevice) -> TemplateStore {
        TemplateStore::for_device(self.db.clone(), device)
    }

    /// [`Vault::tag_hub`] under `device`.
    #[doc(hidden)]
    pub fn tag_hub_for(&self, device: &LocalDevice) -> TagHub {
        TagHub::for_device(self.db.clone(), device)
    }

    /// [`Vault::tag_schemas`] under `device`.
    #[doc(hidden)]
    pub fn tag_schemas_for(&self, device: &LocalDevice) -> TagSchemas {
        TagSchemas::for_device(self.db.clone(), device)
    }

    /// [`Vault::property_definition_records`] under `device`.
    #[doc(hidden)]
    pub fn property_definition_records_for(&self, device: &LocalDevice) -> DefinitionRecords {
        DefinitionRecords::for_device(self.db.clone(), device)
    }

    /// Whether [`Vault::editor`] built this vault's editor; the command line's writer never does
    /// (#3552). Not part of the FFI surface.
    #[cfg(feature = "markdown")]
    #[doc(hidden)]
    pub fn has_editor(&self) -> bool {
        self.editor.get().is_some()
    }

    /// [`Vault::external_feed`] under `device`.
    #[cfg(feature = "markdown")]
    #[doc(hidden)]
    pub fn external_feed_for(
        &self,
        device: &LocalDevice,
    ) -> crate::api::external_feed::ExternalFeed {
        crate::api::external_feed::ExternalFeed::for_device(
            self.db.clone(),
            device,
            self.task_status.clone(),
        )
    }

    /// The live agent conversations without their sealed titles, or only `id`
    /// ([`crate::domain::agent_conversation::summaries`]); a read that needs no key.
    #[doc(hidden)]
    pub fn agent_conversation_summaries(
        &self,
        id: Option<&str>,
    ) -> Result<Vec<crate::domain::agent_conversation::Summary>, crate::api::errors::StorageError>
    {
        let id = id.map(str::to_owned);
        self.db.read_blocking(move |conn| {
            crate::domain::agent_conversation::summaries(conn, id.as_deref())
        })
    }
}

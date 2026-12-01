//! The local writers on [`Vault`] for a process that holds only the public half of the device key
//! (desktop's command line, #3552). Each writes exactly what its store-taking accessor does, under
//! the device the [`LocalDevice`] names. None is part of the FFI surface.

use std::sync::Arc;

use crate::api::auth::LocalDevice;
use crate::api::calendar::VaultCalendar;
use crate::api::canvas::Canvases;
use crate::api::home_pages::HomePages;
use crate::api::inbox::Inbox;
use crate::api::journal::Journal;
use crate::api::notes_write::NotesWriter;
use crate::api::tasks::Tasks;
use crate::api::vault::Vault;

impl Vault {
    /// [`Vault::notes_writer`] under `device`.
    pub fn notes_writer_for(&self, device: &LocalDevice) -> Arc<NotesWriter> {
        Arc::new(NotesWriter::for_device(self.db.clone(), device))
    }

    /// [`Vault::tasks`] under `device`.
    pub fn tasks_for(&self, device: &LocalDevice) -> Arc<Tasks> {
        Arc::new(Tasks::for_device(self.db.clone(), device))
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

    /// [`Vault::external_feed`] under `device`.
    #[cfg(feature = "markdown")]
    #[doc(hidden)]
    pub fn external_feed_for(
        &self,
        device: &LocalDevice,
    ) -> crate::api::external_feed::ExternalFeed {
        crate::api::external_feed::ExternalFeed::for_device(self.db.clone(), device)
    }
}

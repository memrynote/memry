//! The desktop tag hub's accessors on [`Vault`] (desktop Step 13j). None is part of the FFI
//! surface: the Rust desktop shell is their only caller.

use std::sync::Arc;

use crate::api::errors::{AuthError, StorageError};
use crate::api::vault::Vault;
use crate::domain::tag_schema::rename::{self, FieldRenameJob};
use crate::seams::secure_store::SecureStore;

impl Vault {
    /// The desktop tag hub's edits, written under this device's identity (desktop Step 13j).
    /// Not part of the FFI surface: the Rust desktop shell is its only caller.
    #[doc(hidden)]
    pub fn tag_hub(
        &self,
        store: Arc<dyn SecureStore>,
    ) -> Result<crate::api::tag_hub::TagHub, AuthError> {
        crate::api::tag_hub::TagHub::over(self.db.clone(), &store)
    }

    /// The desktop's tag schema edits, written under this device's identity (desktop Step 13j).
    /// Not part of the FFI surface: the Rust desktop shell is its only caller.
    #[doc(hidden)]
    pub fn tag_schemas(
        &self,
        store: Arc<dyn SecureStore>,
    ) -> Result<crate::api::tag_schemas::TagSchemas, AuthError> {
        crate::api::tag_schemas::TagSchemas::over(self.db.clone(), &store)
    }

    /// Every live tag definition with its stored schema ([`crate::domain::tag_schema::definitions`],
    /// desktop Step 13j); a read, so no identity. Not part of the FFI surface.
    #[doc(hidden)]
    pub fn tag_schema_definitions(
        &self,
    ) -> Result<
        std::collections::BTreeMap<String, crate::domain::tag_schema::DefinitionInput>,
        StorageError,
    > {
        self.db
            .read_blocking(crate::domain::tag_schema::definitions)
    }

    /// Whether this device dismissed the tag hub's ready-made tags
    /// ([`crate::domain::tag_schema::preset_offer_dismissed`]); a read. Not part of the FFI surface.
    #[doc(hidden)]
    pub fn tag_preset_offer_dismissed(&self) -> Result<bool, StorageError> {
        self.db
            .read_blocking(crate::domain::tag_schema::preset_offer_dismissed)
    }

    /// The field rename in progress ([`crate::domain::tag_schema::rename::recorded`], desktop
    /// Step 13j); a read, so no identity. Not part of the FFI surface.
    #[doc(hidden)]
    pub fn field_rename_recorded(
        &self,
    ) -> Result<Option<crate::domain::tag_schema::rename::RecordedRename>, StorageError> {
        self.db
            .read_blocking(crate::domain::tag_schema::rename::recorded)
    }

    #[doc(hidden)]
    pub fn set_aside_field_rename(&self, job: &FieldRenameJob) -> Result<(), StorageError> {
        self.db.call_blocking(|conn| rename::set_aside(conn, job))
    }

    #[doc(hidden)]
    pub fn field_rename_recovery(&self) -> Result<Option<FieldRenameJob>, StorageError> {
        self.db.read_blocking(rename::recovery)
    }

    /// The tag rename in progress ([`crate::domain::tag_rename::read`], desktop Step 13j); a
    /// read, so no identity. Not part of the FFI surface: the Rust desktop shell is its only
    /// caller.
    #[doc(hidden)]
    pub fn tag_rename_recorded(
        &self,
    ) -> Result<Option<crate::domain::tag_rename::Recorded>, StorageError> {
        self.db.read_blocking(crate::domain::tag_rename::read)
    }

    /// [`crate::domain::tag_admin::definition_deleted`] (desktop Step 14, S14-1); a read, so no
    /// identity. Not part of the FFI surface.
    #[doc(hidden)]
    pub fn tag_definition_deleted(&self, tag: &str) -> Result<bool, StorageError> {
        let tag = tag.to_owned();
        self.db
            .read_blocking(move |conn| crate::domain::tag_admin::definition_deleted(conn, &tag))
    }

    /// The tag hub's categories with their tag counts (desktop Step 13j); a read, so no
    /// identity. Not part of the FFI surface: the Rust desktop shell is its only caller.
    #[doc(hidden)]
    pub fn tag_categories(
        &self,
    ) -> Result<Vec<crate::domain::tag_categories::TagCategory>, StorageError> {
        self.db.read_blocking(crate::domain::tag_categories::list)
    }

    /// [`crate::domain::tag_fields::with_fields`], for desktop's header tag edit (Step 13f). Not
    /// part of the FFI surface.
    #[doc(hidden)]
    pub fn tags_with_fields(&self) -> Result<std::collections::HashSet<String>, StorageError> {
        self.db
            .read_blocking(crate::domain::tag_fields::with_fields)
    }

    /// The live tasks' tags with their counts ([`crate::domain::tasks::list::tag_counts`]), for
    /// the command line's `tags list` (#3552); a read, so no identity. Not part of the FFI
    /// surface.
    #[doc(hidden)]
    pub fn task_tag_counts(
        &self,
    ) -> Result<Vec<crate::domain::tasks::list::TagCount>, StorageError> {
        self.db
            .read_blocking(crate::domain::tasks::list::tag_counts)
    }

    /// The live captures' tags with how many captures carry each
    /// ([`crate::domain::inbox::all_tags`]), for the command line's `tags list` (#3552); a read,
    /// so no identity. Not part of the FFI surface.
    #[doc(hidden)]
    pub fn inbox_tag_counts(&self) -> Result<Vec<(String, i64)>, StorageError> {
        self.db.read_blocking(crate::domain::inbox::all_tags)
    }

    /// Live filed notes and journal days in `modified_at DESC, id` order with fresh
    /// `note_stats.header_tags` attached read-only from `index.db` when present and current, for
    /// the command line's `tags list` and `tags notes`. Not part of the FFI surface.
    #[cfg(feature = "markdown")]
    #[doc(hidden)]
    pub fn filed_note_tags(
        &self,
    ) -> Result<Vec<crate::domain::note_stats::FiledNoteTagRow>, StorageError> {
        let mut rows = self
            .db
            .read_blocking(crate::domain::note_stats::filed_tags::read_data_rows)?;
        crate::domain::note_stats::filed_tags::attach_index_headers(
            &self.directory().join("index.db"),
            &mut rows,
        );
        Ok(rows)
    }

    /// Live filed journal days in `modified_at DESC, id` order with fresh
    /// `note_stats.header_tags` attached read-only from `index.db`, for `journal tags`.
    /// Not part of the FFI surface.
    #[cfg(feature = "markdown")]
    #[doc(hidden)]
    pub fn filed_journal_tags(
        &self,
        limit: i64,
    ) -> Result<Vec<crate::domain::note_stats::FiledNoteTagRow>, StorageError> {
        let mut rows = self.db.read_blocking(move |conn| {
            crate::domain::note_stats::cli_reads::read_journal_tag_rows(conn, limit)
        })?;
        crate::domain::note_stats::filed_tags::attach_index_headers(
            &self.directory().join("index.db"),
            &mut rows,
        );
        Ok(rows)
    }

    /// Live filed notes under `folder` in `modified_at DESC, id` order with fresh
    /// `note_properties` and `typed_with` attached read-only from `index.db`, for
    /// `folder-view properties`. Not part of the FFI surface.
    #[cfg(feature = "markdown")]
    #[doc(hidden)]
    pub fn folder_note_properties(
        &self,
        folder: Option<&str>,
        limit: i64,
    ) -> Result<crate::domain::note_stats::FolderNoteProperties, StorageError> {
        let folder = folder.map(str::to_owned);
        let mut rows = self.db.read_blocking(move |conn| {
            crate::domain::note_stats::cli_reads::read_folder_property_rows(
                conn,
                folder.as_deref(),
                limit,
            )
        })?;
        let typed_with = crate::domain::note_stats::cli_reads::attach_index_properties(
            &self.directory().join("index.db"),
            &mut rows,
        );
        Ok(crate::domain::note_stats::FolderNoteProperties { rows, typed_with })
    }

    /// Live filed journal days in `modified_at DESC, id` order with fresh `note_properties`
    /// and `typed_with` attached read-only from `index.db`, for `journal properties`.
    /// Not part of the FFI surface.
    #[cfg(feature = "markdown")]
    #[doc(hidden)]
    pub fn journal_note_properties(
        &self,
        limit: i64,
    ) -> Result<crate::domain::note_stats::JournalNoteProperties, StorageError> {
        let mut rows = self.db.read_blocking(move |conn| {
            crate::domain::note_stats::cli_reads::read_journal_property_rows(conn, limit)
        })?;
        let typed_with = crate::domain::note_stats::cli_reads::attach_journal_index_properties(
            &self.directory().join("index.db"),
            &mut rows,
        );
        Ok(crate::domain::note_stats::JournalNoteProperties { rows, typed_with })
    }
}

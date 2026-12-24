//! Tags with fields (`ipc/tag-schema-handlers.ts`, `tags/schema/*`, `tags/presets.ts`): the
//! snapshot the renderer draws every tag's fields, objects and ready-made tags from, and the
//! schema commands.
//!
//! The rules live in the core: how a schema resolves and how an edit changes it
//! ([`memry_core::domain::tag_schema`]). A field carries no type, so the snapshot types each one
//! by the vault's property definitions ([`PropertyDefinitions`], `properties.md` and the
//! records). A schema edit writes the `tag_definition` record only, never a note file; a new
//! field's definition and a preset's template are written through their own owners first.
//! What a change would reach is [`impact`]'s. `rename-field`, the one command that writes note
//! files and tasks, is [`rename`]'s. The object search and Linked here read the same resolved
//! tags ([`objects`]).

mod catalog;
mod edit;
pub mod impact;
pub mod objects;
mod presets;
pub mod rename;
pub mod view;

use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;
#[cfg(feature = "test-hooks")]
use std::sync::Mutex;

use memry_core::api::auth::ensure_device_identity;
use memry_core::api::errors::{AuthError, StorageError};
use memry_core::api::tag_hub::TagHub;
use memry_core::api::tag_schemas::TagSchemas;
use memry_core::api::tasks::Tasks;
use memry_core::domain::tag_schema::{self, PropertyInfo, ResolvedTag};
use memry_core::domain::template_store::TemplateWriteError;

use crate::error::{CoreError, FailureKind};
use crate::i18n::{self, Args};
#[cfg(feature = "test-hooks")]
use crate::notes::error::NotesError;
use crate::notes::property_definitions::{
    DefinitionType, DefinitionsError, PropertyDefinitionView, PropertyDefinitions,
};
use crate::notes::service::NotesService;
use crate::session::OpenVault;
use crate::templates::Templates;
use crate::vault::device::Device;
pub use edit::{Effects, Ran};
use view::{ResolvedTagView, TagSchemaSnapshotView};

#[derive(Debug, thiserror::Error)]
pub enum SchemaError {
    /// A refused edit, in the UI language (`errors:tagFields.*`).
    #[error("{message}")]
    Refused { code: &'static str, message: String },
    #[error(transparent)]
    Definitions(#[from] DefinitionsError),
    #[error(transparent)]
    Storage(#[from] StorageError),
    #[error(transparent)]
    Template(#[from] TemplateWriteError),
    #[error(transparent)]
    Auth(#[from] AuthError),
    /// A field rename ended between two notes, as a quit ends it; its job stays recorded.
    #[error("the field rename stopped; the next open finishes it")]
    Stopped,
}

impl CoreError for SchemaError {
    fn kind_and_code(&self) -> (FailureKind, &'static str) {
        match self {
            Self::Refused { code, .. } => (FailureKind::Invalid, code),
            Self::Definitions(error) => error.kind_and_code(),
            Self::Storage(error) => error.kind_and_code(),
            Self::Template(error) => error.kind_and_code(),
            Self::Auth(error) => error.kind_and_code(),
            Self::Stopped => (FailureKind::Invalid, "no_vault_open"),
        }
    }
}

/// The schemas of one open vault, written under this device's identity.
pub struct Schemas {
    open: OpenVault,
    schemas: TagSchemas,
    hub: TagHub,
    tasks: Arc<Tasks>,
    definitions: PropertyDefinitions,
    templates: Templates,
    /// The note writer a field rename goes through, which holds its lock.
    notes: Arc<NotesService>,
    locale: String,
    /// The note a field rename run by these schemas fails on, on every try, and the failure.
    #[cfg(feature = "test-hooks")]
    field_rename_fails: Mutex<Option<FailingNote>>,
}

/// A note's id and the failure its writes answer.
#[cfg(feature = "test-hooks")]
type FailingNote = (String, fn() -> NotesError);

impl Schemas {
    /// Written under the device `notes` writes under: the app's identity (minted on a
    /// profile's first synced write), or the public half of it the command line read from
    /// `device-id.pub` ([`Device::Public`]).
    pub fn open(
        open: &OpenVault,
        notes: &Arc<NotesService>,
        locale: &str,
    ) -> Result<Self, SchemaError> {
        let device = notes.tier.device();
        if let Device::Store(store) = device {
            ensure_device_identity(store.clone())?;
        }
        let records = device.property_definition_records(&open.vault)?;
        Ok(Self {
            schemas: device.tag_schemas(&open.vault)?,
            hub: device.tag_hub(&open.vault)?,
            tasks: device.tasks(&open.vault)?,
            definitions: PropertyDefinitions::new(
                open.path.clone(),
                records,
                Some(open.search.clone()),
            ),
            templates: Templates::new(open.path.clone(), device.templates(&open.vault)?),
            open: open.clone(),
            notes: notes.clone(),
            locale: locale.to_owned(),
            #[cfg(feature = "test-hooks")]
            field_rename_fails: Mutex::default(),
        })
    }

    fn t(&self, key: &str) -> String {
        i18n::t(&self.locale, key, &Args::new())
    }

    /// Each of `definitions`' type, options and calendar flag, by name.
    fn types(&self, definitions: Vec<PropertyDefinitionView>) -> HashMap<String, PropertyInfo> {
        let calendar = self.definitions.calendar_names();
        definitions
            .into_iter()
            .map(|definition| {
                let type_name = definition.type_name;
                let options = match type_name {
                    DefinitionType::Select | DefinitionType::Multiselect => definition
                        .options
                        .as_deref()
                        .and_then(|text| serde_json::from_str(text).ok()),
                    _ => None,
                };
                let info = PropertyInfo {
                    type_name: type_label(type_name).to_owned(),
                    options,
                    show_on_calendar: (type_name == DefinitionType::Date)
                        .then(|| calendar.contains(&definition.name)),
                };
                (definition.name, info)
            })
            .collect()
    }

    /// The resolved tags, typed by the vault's property definitions (`loadResolvedTags`), a
    /// pulled definition settled into the file first.
    fn resolved(&self) -> Result<BTreeMap<String, ResolvedTag>, SchemaError> {
        self.resolved_by(self.definitions.list()?)
    }

    /// [`Self::resolved`] typed by `definitions`.
    fn resolved_by(
        &self,
        definitions: Vec<PropertyDefinitionView>,
    ) -> Result<BTreeMap<String, ResolvedTag>, SchemaError> {
        let types = self.types(definitions);
        let definitions = self.open.vault.tag_schema_definitions()?;
        Ok(tag_schema::resolve(&definitions, &|name| {
            types.get(name).cloned()
        }))
    }

    /// Each property definition's type, options and calendar flag by name, as the resolved tags
    /// are typed, a pulled definition settled into the file first. The command line types its
    /// tags from it (#3552).
    pub fn property_types(&self) -> Result<HashMap<String, PropertyInfo>, SchemaError> {
        Ok(self.types(self.definitions.list()?))
    }

    /// Whether `id` names a built-in or a live template of the vault.
    pub fn has_template(&self, id: &str) -> Result<bool, SchemaError> {
        Ok(self.templates.get(id)?.is_some())
    }

    /// `tags:get-schema-snapshot`.
    pub fn snapshot(&self) -> Result<TagSchemaSnapshotView, SchemaError> {
        let resolved = self.resolved()?;
        let headers = self.open.search.object_headers()?;
        let objects = headers
            .iter()
            .filter_map(|(id, tags)| {
                Some((id.clone(), tag_schema::primary_object_tag(tags, &resolved)?))
            })
            .collect();
        Ok(TagSchemaSnapshotView {
            presets: self.offers(&resolved, &headers)?,
            tags: resolved
                .iter()
                .map(|(key, tag)| (key.clone(), ResolvedTagView::from(tag)))
                .collect(),
            objects,
            preset_strip_dismissed: self.open.vault.tag_preset_offer_dismissed()?,
        })
    }
}

fn type_label(type_name: DefinitionType) -> &'static str {
    match type_name {
        DefinitionType::Text => "text",
        DefinitionType::Number => "number",
        DefinitionType::Checkbox => "checkbox",
        DefinitionType::Date => "date",
        DefinitionType::Url => "url",
        DefinitionType::Status => "status",
        DefinitionType::Select => "select",
        DefinitionType::Multiselect => "multiselect",
        DefinitionType::Project => "project",
    }
}

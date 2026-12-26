//! Inputs for [`super::update`], split out for the module line ceiling.

use memry_core::domain::header_tags::{EditSource, HeaderTagEdit, HeaderTagRename};
use serde::Deserialize;
use serde_json::{Map, Value};

use super::error::NotesError;

/// `HeaderTagEditSchema`: at most 50 names per list, each 1 to 50 UTF-16 units once trimmed.
const MAX_EDIT_TAGS: usize = 50;
const MAX_TAG_UNITS: usize = 50;

/// `NoteUpdateSchema`, the fields this step writes.
#[derive(Debug, Clone, Default, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct NoteUpdateInput {
    pub id: String,
    #[serde(default)]
    #[specta(optional)]
    pub content: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub header_tags: Option<HeaderTagEditInput>,
    /// Absent leaves the icon; `null` clears it.
    #[serde(default, deserialize_with = "crate::templates::present")]
    #[specta(optional, type = Option<String>)]
    pub emoji: Option<Option<String>>,
    /// Absent leaves the icon color; `null` resets it to default.
    #[serde(default, deserialize_with = "crate::templates::present")]
    #[specta(optional, type = Option<String>)]
    pub icon_color: Option<Option<String>>,
    /// Frontmatter keys to set, a `null` one removed; the rest keep their lines.
    #[serde(default)]
    #[specta(optional)]
    pub frontmatter: Option<Map<String, Value>>,
    /// The editor's typing held off an outside edit it never showed: the file the save replaces
    /// is kept as a version, the run's own and under ten words too (#4088).
    #[serde(default)]
    #[specta(optional)]
    pub keep_replaced: bool,
    /// The editor that saves, an id it keeps while it lives: a file another editor saved is
    /// not this one's own, so a save over it keeps it as a version (#4137). Absent: a save for
    /// no editor.
    #[serde(default)]
    #[specta(optional)]
    pub editor: Option<String>,
}

/// `HeaderTagEditSchema`.
#[derive(Debug, Clone, Default, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct HeaderTagEditInput {
    #[serde(default)]
    #[specta(optional)]
    pub add: Option<Vec<String>>,
    #[serde(default)]
    #[specta(optional)]
    pub remove: Option<Vec<String>>,
    #[serde(default)]
    #[specta(optional)]
    pub rename: Option<Vec<HeaderTagRenameInput>>,
    #[serde(default)]
    #[specta(optional)]
    pub source: Option<HeaderTagSource>,
}

#[derive(Debug, Clone, Deserialize, specta::Type)]
pub struct HeaderTagRenameInput {
    pub from: String,
    pub to: String,
}

#[derive(Debug, Clone, Copy, Deserialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum HeaderTagSource {
    Inline,
}

impl HeaderTagEditInput {
    pub(super) fn checked(self) -> Result<HeaderTagEdit, NotesError> {
        let name = |tag: &String| {
            let units = tag.trim().encode_utf16().count();
            (1..=MAX_TAG_UNITS).contains(&units)
        };
        let (add, remove, rename) = (
            self.add.unwrap_or_default(),
            self.remove.unwrap_or_default(),
            self.rename.unwrap_or_default(),
        );
        let fits = add.len() <= MAX_EDIT_TAGS
            && remove.len() <= MAX_EDIT_TAGS
            && rename.len() <= MAX_EDIT_TAGS
            && add.iter().chain(&remove).all(name)
            && rename.iter().all(|r| name(&r.from) && name(&r.to));
        if !fits {
            return Err(NotesError::InvalidTags);
        }
        Ok(HeaderTagEdit {
            add,
            remove,
            rename: rename
                .into_iter()
                .map(|r| HeaderTagRename {
                    from: r.from,
                    to: r.to,
                })
                .collect(),
            source: self
                .source
                .map(|HeaderTagSource::Inline| EditSource::Inline),
        })
    }
}

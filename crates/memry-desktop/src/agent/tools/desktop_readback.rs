//! `desktopWriteReadback` (`tools/desktop-api-readback.ts:94-174`): the read a desktop write
//! whose reply carries no record gets once it lands, so the agent sees what was stored. Writes
//! that already return their record, deletes, reorders and bulk calls have none.

use memry_core::domain::tags::fold;
use serde_json::{Value, json};

/// The read after a write, and the part of its answer the reply's `stored` holds.
#[derive(Debug, Clone, PartialEq)]
pub(super) struct Readback {
    pub operation: &'static str,
    pub args: Vec<Value>,
    select: Select,
}

#[derive(Debug, Clone, PartialEq)]
enum Select {
    /// The whole answer (`read`).
    Whole,
    /// The first entry of a list whose `key` matches (`findIn`); `list` names the answer's field
    /// holding the list, `None` when the answer is the list.
    Find {
        list: Option<&'static str>,
        key: &'static str,
        matches: Match,
    },
    /// The note `id` in the tag's pinned or unpinned list (`tagNote`).
    TagNote(Value),
    /// The note's `id` and `tags` (`tags.removeTagFromNote`).
    NoteTags,
}

#[derive(Debug, Clone, PartialEq)]
enum Match {
    Equals(Value),
    /// A tag name trimmed and folded, as the tag writers match it.
    Tag(Value),
    /// A vault-relative folder path, its leading and trailing slashes dropped.
    Folder(Value),
}

impl Match {
    fn accepts(&self, entry: &Value) -> bool {
        match self {
            Self::Equals(value) => entry == value,
            Self::Tag(name) => tag_name(entry) == tag_name(name),
            Self::Folder(path) => folder_path(entry) == folder_path(path),
        }
    }
}

fn tag_name(value: &Value) -> Value {
    value
        .as_str()
        .map_or_else(|| value.clone(), |name| json!(fold(name.trim())))
}

fn folder_path(value: &Value) -> Value {
    value
        .as_str()
        .map_or_else(|| value.clone(), |path| json!(path.trim_matches('/')))
}

impl Readback {
    /// The part of the read's answer `stored` holds.
    pub fn select(&self, data: &Value) -> Value {
        match &self.select {
            Select::Whole => data.clone(),
            Select::Find { list, key, matches } => {
                let list = list.map_or(data, |list| &data[list]);
                list.as_array()
                    .and_then(|entries| entries.iter().find(|entry| matches.accepts(&entry[*key])))
                    .cloned()
                    .unwrap_or(Value::Null)
            }
            Select::TagNote(id) => ["pinnedNotes", "unpinnedNotes"]
                .iter()
                .filter_map(|list| data[*list].as_array())
                .flatten()
                .find(|note| &note["id"] == id)
                .cloned()
                .unwrap_or(Value::Null),
            Select::NoteTags => match data {
                Value::Null | Value::Bool(false) => Value::Null,
                note => {
                    let mut picked = serde_json::Map::new();
                    for key in ["id", "tags"] {
                        if let Some(value) = note.get(key) {
                            picked.insert(key.to_owned(), value.clone());
                        }
                    }
                    Value::Object(picked)
                }
            },
        }
    }
}

fn read(operation: &'static str, args: Vec<Value>) -> Readback {
    Readback {
        operation,
        args,
        select: Select::Whole,
    }
}

fn find(
    operation: &'static str,
    args: Vec<Value>,
    list: Option<&'static str>,
    key: &'static str,
    matches: Match,
) -> Readback {
    Readback {
        operation,
        args,
        select: Select::Find { list, key, matches },
    }
}

/// `field`: a missing key reads `null`, as `undefined` crosses to the window.
fn field(value: &Value, key: &str) -> Value {
    value.get(key).cloned().unwrap_or(Value::Null)
}

/// `desktopWriteReadback`: the read after `operation`, `None` for a write whose reply already
/// holds its record. `reply` is the write's answer; only a status update reads it.
pub(super) fn desktop_write_readback(
    operation: &str,
    args: &[Value],
    reply: &Value,
) -> Option<Readback> {
    let arg = |index: usize| args.get(index).cloned().unwrap_or(Value::Null);
    let first = |key: &str| field(&arg(0), key);
    let property_definition = || {
        find(
            "notes.getPropertyDefinitions",
            vec![],
            None,
            "name",
            Match::Equals(arg(0)),
        )
    };
    let tag = |name: Value| {
        find(
            "tags.getAllWithCounts",
            vec![],
            Some("tags"),
            "name",
            Match::Tag(name),
        )
    };
    let folder = |path: Value| {
        find(
            "notes.getFolders",
            vec![],
            None,
            "path",
            Match::Folder(path),
        )
    };
    let inbox_item = |id: Value| read("inbox.get", vec![id]);
    let project_links = || read("tasks.listProjectLinks", vec![first("projectId")]);
    let tag_note = || Readback {
        operation: "tags.getNotesByTag",
        args: vec![match arg(0).get("tag") {
            Some(tag) => json!({ "tag": tag }),
            None => json!({}),
        }],
        select: Select::TagNote(first("noteId")),
    };
    Some(match operation {
        "notes.ensurePropertyDefinition"
        | "notes.addPropertyOption"
        | "notes.addStatusOption"
        | "notes.removePropertyOption"
        | "notes.renamePropertyOption"
        | "notes.updateOptionColor" => property_definition(),
        "notes.setFolderConfig" => read("notes.getFolderConfig", vec![arg(0)]),
        "notes.setCalendarPropertyVisibility" => read("notes.getCalendarPropertyNames", vec![]),
        "tasks.archive" | "tasks.unarchive" => read("tasks.get", vec![arg(0)]),
        "tasks.archiveProject" => read("tasks.getProject", vec![arg(0)]),
        "tasks.updateStatus" => {
            let project = reply["status"]["projectId"].as_str()?;
            find(
                "tasks.listStatuses",
                vec![json!(project)],
                None,
                "id",
                Match::Equals(arg(0)),
            )
        }
        "tasks.linkProjectItem" | "tasks.unlinkProjectItem" | "tasks.setProjectLinkPinned" => {
            project_links()
        }
        "inbox.archive"
        | "inbox.unarchive"
        | "inbox.addTag"
        | "inbox.removeTag"
        | "inbox.unsnooze"
        | "inbox.markViewed"
        | "inbox.linkToNote"
        | "inbox.retryTranscription"
        | "inbox.retryMetadata"
        | "inbox.undoFile"
        | "inbox.undoArchive" => inbox_item(arg(0)),
        "inbox.snooze" | "inbox.file" => inbox_item(first("itemId")),
        "inbox.setStaleThreshold" => read("inbox.getStaleThreshold", vec![]),
        "tags.updateTagColor" | "tags.updateTagIcon" => tag(first("tag")),
        "tags.renameTag" => tag(first("newName")),
        "tags.mergeTag" => tag(first("target")),
        "tags.renameCategory" => find(
            "tags.listCategories",
            vec![],
            Some("categories"),
            "id",
            Match::Equals(first("id")),
        ),
        "tags.pinNoteToTag" | "tags.unpinNoteFromTag" => tag_note(),
        "tags.removeTagFromNote" => Readback {
            operation: "notes.get",
            args: vec![first("noteId")],
            select: Select::NoteTags,
        },
        "folderView.setConfig" => read("folderView.getConfig", vec![arg(0)]),
        "folderView.setView" => find(
            "folderView.getViews",
            vec![arg(0)],
            Some("views"),
            "name",
            Match::Equals(field(&arg(1), "name")),
        ),
        "notes.createFolder" => folder(arg(0)),
        "notes.renameFolder" => folder(arg(1)),
        "properties.rename" => read("properties.get", vec![arg(0)]),
        "settings.set" => read("settings.get", vec![arg(0)]),
        "settings.resetKeyboardSettings" => read("settings.getKeyboardSettings", vec![]),
        _ => read(settings_read(operation)?, vec![]),
    })
}

/// `settings(...)`: the group read each `settings.set<Group>` reads back.
fn settings_read(operation: &str) -> Option<&'static str> {
    Some(match operation {
        "settings.setJournalSettings" => "settings.getJournalSettings",
        "settings.setAISettings" => "settings.getAISettings",
        "settings.setVoiceTranscriptionSettings" => "settings.getVoiceTranscriptionSettings",
        "settings.setTabSettings" => "settings.getTabSettings",
        "settings.setNoteEditorSettings" => "settings.getNoteEditorSettings",
        "settings.setGeneralSettings" => "settings.getGeneralSettings",
        "settings.setEditorSettings" => "settings.getEditorSettings",
        "settings.setTaskSettings" => "settings.getTaskSettings",
        "settings.setKeyboardSettings" => "settings.getKeyboardSettings",
        "settings.setSyncSettings" => "settings.getSyncSettings",
        "settings.setBackupSettings" => "settings.getBackupSettings",
        "settings.setGraphSettings" => "settings.getGraphSettings",
        "settings.setCalendarSettings" => "settings.getCalendarSettings",
        "settings.setFeaturesSettings" => "settings.getFeaturesSettings",
        "settings.setInboxSettings" => "settings.getInboxSettings",
        _ => return None,
    })
}

#[cfg(test)]
#[path = "desktop_readback_tests.rs"]
mod tests;

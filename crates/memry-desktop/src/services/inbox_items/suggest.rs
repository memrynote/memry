//! `inbox:get-suggestions` and `inbox:track-suggestion` (`ipc/inbox-handlers.ts:144-147`,
//! `inbox/suggestions.ts:699-873`). The core ranks (`Inbox::suggestions`) and stores the
//! feedback; this module reads what Electron reads from the index for it: the capture's
//! nearest notes by the text model, the folders that hold notes and the notes carrying one of
//! the capture's tags.
//!
//! Electron answers every failure with what it could read (an empty part, or no suggestions at
//! all) after logging it, and a feedback write that failed with `{ success: true }`, as its
//! `trackSuggestionFeedback` swallows its own error; these do the same.

use std::collections::HashSet;

use memry_core::api::errors::StorageError;
use memry_core::api::inbox_suggest::{
    InboxSuggestHit, InboxSuggestIndex, InboxSuggestion, InboxTaggedNote,
};
use memry_core::api::note_files::NoteFiles;
use memry_core::api::search::Search;
use memry_core::domain::embedding_input::{EmbeddingTask, build_embedding_input};
use memry_core::domain::inbox::note_folders::NoteFolderSignals;
use memry_core::domain::inbox::suggest::{MIN_CONTENT_LENGTH, SIMILAR_NOTE_LIMIT, folder_of};
use memry_core::domain::note_list::NoteSort;
use serde::{Deserialize, Serialize};

use super::{InboxItems, InboxSuccess};

/// `FilingSuggestion.destination`: a folder carries `path`, a note `noteId` and `noteTitle`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SuggestionDestination {
    /// `folder`, `note`, or the action a filing-history pattern recorded.
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub note_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub note_title: Option<String>,
}

/// `SuggestedNote`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SuggestedNoteView {
    pub id: String,
    pub title: String,
    pub snippet: String,
    pub emoji: Option<String>,
    pub icon_color: Option<String>,
}

/// `FilingSuggestion`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FilingSuggestionView {
    pub destination: SuggestionDestination,
    pub confidence: f64,
    pub reason: String,
    pub suggested_tags: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub suggested_note: Option<SuggestedNoteView>,
}

impl From<InboxSuggestion> for FilingSuggestionView {
    fn from(s: InboxSuggestion) -> Self {
        Self {
            destination: SuggestionDestination {
                kind: s.destination_type,
                path: s.path,
                note_id: s.note_id,
                note_title: s.note_title,
            },
            confidence: s.confidence,
            reason: s.reason,
            suggested_tags: s.suggested_tags,
            suggested_note: s.suggested_note.map(|n| SuggestedNoteView {
                id: n.id,
                title: n.title,
                snippet: n.snippet,
                emoji: n.emoji,
                icon_color: None,
            }),
        }
    }
}

/// `SuggestionsResponse`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, specta::Type)]
pub struct InboxSuggestionsResponse {
    pub suggestions: Vec<FilingSuggestionView>,
}

/// `FolderSuggestion` of `folder-view:get-folder-suggestions`.
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
pub struct FolderSuggestionView {
    /// Folder path, `""` for the vault root.
    pub path: String,
    pub confidence: f64,
    pub reason: String,
}

/// `GetFolderSuggestionsResponse`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, specta::Type)]
pub struct FolderSuggestionsResponse {
    pub suggestions: Vec<FolderSuggestionView>,
}

/// The note a Move to folder suggestion is for, as `getNoteById` reads it.
pub struct NoteToMove<'a> {
    /// Vault-relative path of the note's file.
    pub path: &'a str,
    pub title: &'a str,
    pub content: &'a str,
    pub tags: &'a [String],
}

/// `inbox:track-suggestion`'s input, the renderer's object the preload spreads into Electron's
/// positional arguments; the tag lists default to empty there too.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TrackSuggestionInput {
    pub item_id: String,
    pub item_type: String,
    pub suggested_to: String,
    pub actual_to: String,
    pub confidence: f64,
    #[serde(default)]
    #[specta(optional)]
    pub suggested_tags: Option<Vec<String>>,
    #[serde(default)]
    #[specta(optional)]
    pub actual_tags: Option<Vec<String>>,
}

/// Logs a failed read of one signal and answers it empty, as Electron's readers do.
fn or_empty<T: Default>(what: &str, read: Result<T, StorageError>) -> T {
    read.unwrap_or_else(|error| {
        tracing::error!(scope = "Inbox", %error, "filing suggestions: {what} failed");
        T::default()
    })
}

/// `findSimilarNotes`: the [`SIMILAR_NOTE_LIMIT`] notes nearest `vector`, closest first, each
/// resolved to its note (a neighbour with none is dropped).
fn neighbours(search: &Search, vector: &[f32]) -> Result<Vec<InboxSuggestHit>, StorageError> {
    let nearest = search.similarity_nearest(vector, SIMILAR_NOTE_LIMIT)?;
    let ids: Vec<String> = nearest.iter().map(|(id, _)| id.clone()).collect();
    let mut notes = search.similarity_notes(&ids)?;
    Ok(nearest
        .into_iter()
        .filter_map(|(note_id, distance)| {
            let info = notes.remove(&note_id)?;
            Some(InboxSuggestHit {
                note_id,
                path: info.path,
                title: info.title,
                emoji: info.emoji,
                snippet: info.snippet,
                distance,
            })
        })
        .collect())
}

/// `getDistinctFolders`: the folder of each live note's file.
fn folders(search: &Search, notes: &NoteFiles) -> Result<Vec<String>, StorageError> {
    let ids: Vec<String> = notes.list_paths()?.into_iter().map(|(id, _)| id).collect();
    let mut seen = HashSet::new();
    Ok(search
        .similarity_notes(&ids)?
        .into_values()
        .map(|info| folder_of(&info.path).to_owned())
        .filter(|folder| seen.insert(folder.clone()))
        .collect())
}

/// `computeTagMatches`' read: the notes carrying each of `tags`.
fn tagged(search: &Search, tags: &[String]) -> Result<Vec<InboxTaggedNote>, StorageError> {
    let mut out = Vec::new();
    for tag in tags.iter().filter(|tag| !tag.is_empty()) {
        let found = search.tagged_notes(tag, false, NoteSort::default(), false)?;
        out.extend(found.notes.into_iter().map(|note| InboxTaggedNote {
            path: note.path,
            tag: tag.clone(),
        }));
    }
    Ok(out)
}

impl InboxItems {
    /// `getSuggestions` with local AI on: what the index holds for the capture `item_id`, ranked
    /// by the core. `embed` is the text model; with no vector the neighbours are none, as
    /// Electron's when its model answers nothing.
    pub fn suggestions(
        &self,
        notes: &NoteFiles,
        item_id: &str,
        embed: impl FnOnce(&str) -> Option<Vec<f32>>,
    ) -> InboxSuggestionsResponse {
        let answer = self.inbox.get(item_id.to_owned()).and_then(|item| {
            let Some(item) = item else {
                return Ok(Vec::new());
            };
            let index = self.index_for(
                notes,
                &item.title,
                item.content.as_deref(),
                &item.tags,
                embed,
            );
            self.inbox.suggestions(item_id.to_owned(), index)
        });
        let mut suggestions: Vec<FilingSuggestionView> = or_empty("the ranking", answer)
            .into_iter()
            .map(FilingSuggestionView::from)
            .collect();
        let note_ids: Vec<String> = suggestions
            .iter()
            .filter_map(|s| s.suggested_note.as_ref().map(|n| n.id.clone()))
            .collect();
        if !note_ids.is_empty()
            && let Ok(notes_map) = self.search.similarity_notes(&note_ids)
        {
            for suggestion in &mut suggestions {
                if let Some(note) = &mut suggestion.suggested_note
                    && let Some(info) = notes_map.get(&note.id)
                {
                    note.icon_color = info.icon_color.clone();
                }
            }
        }
        InboxSuggestionsResponse { suggestions }
    }

    /// `getNoteFolderSuggestions` with local AI on: the folders to move `note` to, ranked by the
    /// core over the same index signals as a capture's, its own folder left out.
    pub fn note_folder_suggestions(
        &self,
        notes: &NoteFiles,
        note: NoteToMove<'_>,
        embed: impl FnOnce(&str) -> Option<Vec<f32>>,
    ) -> FolderSuggestionsResponse {
        let index = self.index_for(notes, note.title, Some(note.content), note.tags, embed);
        let signals = NoteFolderSignals {
            path: note.path.to_owned(),
            content: build_embedding_input(
                Some(note.title),
                Some(note.content),
                EmbeddingTask::Similarity,
            ),
            tags: note.tags.to_vec(),
            index: index.into(),
        };
        let ranked = self.inbox.note_folder_suggestions(signals);
        FolderSuggestionsResponse {
            suggestions: or_empty("the folder ranking", ranked)
                .into_iter()
                .map(|s| FolderSuggestionView {
                    path: s.path,
                    confidence: s.confidence,
                    reason: s.reason,
                })
                .collect(),
        }
    }

    /// The index signals, read only for a capture long enough to compare, as Electron reads
    /// them inside its `MIN_CONTENT_LENGTH` branch.
    fn index_for(
        &self,
        notes: &NoteFiles,
        title: &str,
        content: Option<&str>,
        tags: &[String],
        embed: impl FnOnce(&str) -> Option<Vec<f32>>,
    ) -> InboxSuggestIndex {
        let text = build_embedding_input(Some(title), content, EmbeddingTask::Similarity);
        if text.encode_utf16().count() < MIN_CONTENT_LENGTH {
            return InboxSuggestIndex::default();
        }
        let hits = embed(&text).map_or_else(Vec::new, |vector| {
            or_empty("the similar notes", neighbours(&self.search, &vector))
        });
        InboxSuggestIndex {
            hits,
            folders: or_empty("the folders", folders(&self.search, notes)),
            tagged_notes: or_empty("the tagged notes", tagged(&self.search, tags)),
        }
    }

    /// `trackSuggestionFeedback`, kept on this device only (data migration 0043, never synced).
    /// It feeds the stats alone: the ranking reads filed captures, not this feedback.
    pub fn track_suggestion(&self, input: TrackSuggestionInput) -> InboxSuccess {
        let written = self.inbox.track_suggestion(
            input.item_id,
            input.item_type,
            input.suggested_to,
            input.actual_to,
            input.confidence,
            input.suggested_tags.unwrap_or_default(),
            input.actual_tags.unwrap_or_default(),
        );
        if let Err(error) = written {
            tracing::error!(scope = "Inbox", %error, "failed to track suggestion feedback");
        }
        InboxSuccess { success: true }
    }
}

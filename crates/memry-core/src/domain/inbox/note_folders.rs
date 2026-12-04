//! Folder suggestions for moving a note: a port of Electron's
//! `getNoteFolderSuggestions` (`apps/desktop/src/main/inbox/suggestions.ts:944-1018`), which the
//! Move to folder dialog and the inbox's filing of a note ask for.
//!
//! It reuses the capture ranking of [`super::suggest`]: the note's text neighbours, folder names
//! and member tags scored by [`score_folders`], then the filing-history and recent-destination
//! fallbacks. Unlike a capture's, the note's own folder is never suggested, the fallbacks give
//! their own reasons, and no note to link is added. As there, the caller reads the index and
//! this function the rest.

use std::collections::HashSet;

use crate::domain::similarity::calibrate_similarity;

use super::suggest::{
    FOLDER_MIN_CONFIDENCE, FilingHistory, FolderHit, FolderSignals, MAX_DISTANCE,
    MAX_FOLDER_SUGGESTIONS, MIN_CONTENT_LENGTH, SIMILAR_NOTE_LIMIT, SuggestIndex,
    filing_history_confidence, folder_of, folder_reason, name_matches,
    recent_destination_confidence, score_folders, tag_matches, tokenize,
};

/// The note a suggestion is for, with what the index holds for it.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct NoteFolderSignals {
    /// The note's vault-relative path.
    pub path: String,
    /// The note's similarity input (`buildEmbeddingInput(..., 'similarity')`).
    pub content: String,
    /// The note's tags, as the index holds them.
    pub tags: Vec<String>,
    /// The content's neighbours, the folders holding notes and the notes carrying one of `tags`.
    pub index: SuggestIndex,
}

/// `FolderSuggestion`.
#[derive(Debug, Clone, PartialEq)]
pub struct NoteFolderSuggestion {
    /// Folder path, `""` for the vault root.
    pub path: String,
    pub confidence: f64,
    pub reason: String,
}

/// `getNoteFolderSuggestions` after its reads: at most [`MAX_FOLDER_SUGGESTIONS`] folders,
/// highest confidence first, the note's own folder never among them.
pub fn note_folder_suggestions(
    note: &NoteFolderSignals,
    history: &FilingHistory,
) -> Vec<NoteFolderSuggestion> {
    let mut seen: HashSet<String> = HashSet::from([folder_of(&note.path).to_owned()]);
    let mut suggestions: Vec<NoteFolderSuggestion> = Vec::new();

    if note.content.encode_utf16().count() >= MIN_CONTENT_LENGTH {
        let hits = note
            .index
            .hits
            .iter()
            .take(SIMILAR_NOTE_LIMIT)
            .filter(|hit| hit.distance <= MAX_DISTANCE)
            .map(|hit| FolderHit {
                folder: folder_of(&hit.path).to_owned(),
                similarity: calibrate_similarity(1.0 - hit.distance),
                note_title: Some(hit.title.clone()),
            })
            .collect();
        let scores = score_folders(&FolderSignals {
            hits,
            name_matches: name_matches(&note.index.folders, &tokenize(&note.content)),
            tag_matches: tag_matches(&note.tags, &note.index.tagged_notes),
            exclude: seen.iter().cloned().collect(),
            min_confidence: FOLDER_MIN_CONFIDENCE,
            limit: Some(MAX_FOLDER_SUGGESTIONS),
        });
        for score in &scores {
            seen.insert(score.path.clone());
            suggestions.push(NoteFolderSuggestion {
                path: score.path.clone(),
                confidence: score.confidence,
                reason: folder_reason(score),
            });
        }
    }

    // `collectFolderFallbacks('note', ...)`: history patterns, then recent destinations.
    let room = MAX_FOLDER_SUGGESTIONS.saturating_sub(suggestions.len());
    let patterns = history.patterns.iter().map(|p| {
        (
            &p.destination,
            filing_history_confidence(p.count),
            format!("You've moved {} notes here before", p.count),
        )
    });
    let recent = history.recent.iter().map(|(path, count)| {
        (
            path,
            recent_destination_confidence(*count),
            format!("Recently used ({count} items)"),
        )
    });
    let mut added = 0;
    for (path, confidence, reason) in patterns.chain(recent) {
        if added >= room {
            break;
        }
        if !seen.insert(path.clone()) {
            continue;
        }
        suggestions.push(NoteFolderSuggestion {
            path: path.clone(),
            confidence,
            reason,
        });
        added += 1;
    }

    suggestions.sort_by(|a, b| b.confidence.total_cmp(&a.confidence));
    suggestions.truncate(MAX_FOLDER_SUGGESTIONS);
    suggestions
}

#[cfg(test)]
#[path = "note_folders_tests.rs"]
mod tests;

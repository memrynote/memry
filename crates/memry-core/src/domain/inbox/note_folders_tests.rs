//! `getNoteFolderSuggestions`' rules (`suggestions.ts:944-1018`), each answer worked through
//! Electron's code by hand.

use super::*;
use crate::domain::inbox::suggest::{FilingPattern, SuggestHit};

fn hit(path: &str, distance: f64) -> SuggestHit {
    SuggestHit {
        note_id: path.to_owned(),
        path: path.to_owned(),
        title: format!("Title of {path}"),
        emoji: None,
        snippet: None,
        distance,
    }
}

fn pattern(destination: &str, count: i64) -> FilingPattern {
    FilingPattern {
        destination: destination.to_owned(),
        action: "folder".to_owned(),
        count,
        tags: Vec::new(),
    }
}

fn suggestion(path: &str, confidence: f64, reason: &str) -> NoteFolderSuggestion {
    NoteFolderSuggestion {
        path: path.to_owned(),
        confidence,
        reason: reason.to_owned(),
    }
}

/// `projects` holds the closest neighbour but is the note's own folder; `work` has a lone hit
/// (0.7 after the lone-hit penalty), `garden` its name in the text (1.0), and the far note is
/// past `MAX_DISTANCE_THRESHOLD`. One place is left for the history pattern; the recent
/// destination never gets in.
#[test]
fn index_folders_rank_first_without_the_notes_own_folder_and_history_fills_the_rest() {
    let note = NoteFolderSignals {
        path: "projects/plan.md".to_owned(),
        content: "Quarterly planning for the garden project".to_owned(),
        tags: Vec::new(),
        index: SuggestIndex {
            hits: vec![
                hit("projects/roadmap.md", 0.0),
                hit("work/q3.md", 0.0),
                hit("far/away.md", 0.5),
            ],
            folders: ["projects", "garden", "work", "far"]
                .map(str::to_owned)
                .to_vec(),
            tagged_notes: Vec::new(),
        },
    };
    let history = FilingHistory {
        patterns: vec![pattern("archive", 2)],
        recent: vec![("old".to_owned(), 3)],
    };

    assert_eq!(
        note_folder_suggestions(&note, &history),
        [
            suggestion("garden", 1.0, "Folder name matches \"garden\""),
            suggestion(
                "work",
                (0.7 * 0.6) / 0.6,
                "Similar to \"Title of work/q3.md\" in work"
            ),
            suggestion("archive", 0.5, "You've moved 2 notes here before"),
        ]
    );
}

/// Text under `MIN_CONTENT_LENGTH` reads no index signal: the history patterns and then the
/// recent destinations fill the list, each folder once and never the note's own, sorted by
/// confidence. The vault root is the folder `""`.
#[test]
fn short_text_falls_back_to_history_then_recents_skipping_the_notes_folder() {
    let note = NoteFolderSignals {
        path: "inbox/x.md".to_owned(),
        content: "short".to_owned(),
        tags: Vec::new(),
        index: SuggestIndex {
            hits: vec![hit("work/q3.md", 0.0)],
            folders: vec!["short".to_owned()],
            tagged_notes: Vec::new(),
        },
    };
    let history = FilingHistory {
        patterns: vec![pattern("inbox", 5), pattern("ideas", 1)],
        recent: vec![
            ("ideas".to_owned(), 4),
            (String::new(), 2),
            ("later".to_owned(), 9),
            ("never".to_owned(), 9),
        ],
    };

    assert_eq!(
        note_folder_suggestions(&note, &history),
        [
            suggestion("later", 0.5, "Recently used (9 items)"),
            suggestion("ideas", 0.3 + 0.1, "You've moved 1 notes here before"),
            suggestion("", 0.2 + 2.0 * 0.05, "Recently used (2 items)"),
        ]
    );
}

/// Three index folders leave no room: the history is not read into the answer.
#[test]
fn three_index_folders_leave_no_room_for_history() {
    let note = NoteFolderSignals {
        path: "plan.md".to_owned(),
        content: "alpha beta gamma notes".to_owned(),
        tags: Vec::new(),
        index: SuggestIndex {
            hits: Vec::new(),
            folders: ["alpha", "beta", "gamma"].map(str::to_owned).to_vec(),
            tagged_notes: Vec::new(),
        },
    };
    let history = FilingHistory {
        patterns: vec![pattern("archive", 9)],
        recent: Vec::new(),
    };

    let paths: Vec<String> = note_folder_suggestions(&note, &history)
        .into_iter()
        .map(|s| s.path)
        .collect();
    assert_eq!(paths, ["alpha", "beta", "gamma"]);
}

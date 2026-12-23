//! `inbox_get_suggestions` and `inbox_track_suggestion` through the IPC a renderer calls, over a
//! real vault, its stored `vec_note_similar` rows and a fake text model (Electron's
//! `inbox:get-suggestions` and `inbox:track-suggestion`, `ipc/inbox-handlers.ts:144-147`,
//! `inbox/suggestions.ts:699-873`).

use std::sync::Arc;

use memry_core::storage::vec::EMBEDDING_DIMENSION;
use memry_desktop::ai::features::{self, AiSettingsPatch};
use memry_desktop::embedding::service::{EmbeddingService, Timing};
use memry_desktop::settings::SettingsService;
use memry_tauri::ml_worker::model_progress;
use serde_json::{Value, json};
use tauri::Manager;

use crate::inbox::{Fixture, opened_with, wait_until};
use crate::search_support::{Model, unit};

const ROADMAP: &str = "# Roadmap\n\nThe quarterly roadmap lives here.\n";
const TOMATOES: &str = "---\ntags: [garden]\n---\n# Tomatoes\n\nTomatoes and basil.\n";

fn note_id(f: &Fixture, word: &str) -> String {
    let response = f.ok("search_query", json!({ "input": { "text": word } }));
    let ids: Vec<String> = response["groups"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|group| group["type"] == "note")
        .flat_map(|group| group["results"].as_array().unwrap().iter())
        .map(|item| item["id"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(ids.len(), 1, "{word} names one note");
    ids[0].clone()
}

fn store_vector(f: &Fixture, id: &str, vector: Vec<f32>) {
    let search = f.mocked.session().current().unwrap().search;
    let note = search.embeddable_note(id).unwrap().unwrap();
    search
        .store_note_embeddings(&note, Some("hash"), vec![vector.clone()], vector)
        .unwrap();
}

/// `projects/roadmap.md` at distance 0 from every text the fake model embeds, and
/// `garden/tomatoes.md` (tagged `garden`) orthogonal to it.
fn vault() -> (Fixture, String) {
    let f = opened_with(&[
        ("projects/roadmap.md", ROADMAP),
        ("garden/tomatoes.md", TOMATOES),
    ]);
    wait_until("both notes reached the search index", || {
        ["quarterly", "basil"].iter().all(|word| {
            f.ok("search_query", json!({ "input": { "text": word } }))["totalCount"] == 1
        })
    });
    let roadmap = note_id(&f, "quarterly");
    store_vector(&f, &roadmap, unit());
    let mut orthogonal = vec![0.0; EMBEDDING_DIMENSION];
    orthogonal[1] = 1.0;
    store_vector(&f, &note_id(&f, "basil"), orthogonal);
    let app = f.mocked.webview.app_handle();
    app.manage(EmbeddingService::new(
        Arc::new(Model::default()),
        model_progress(app),
        Timing::default(),
    ));
    (f, roadmap)
}

fn capture(f: &Fixture) -> String {
    capture_text(
        f,
        json!({
            "title": "Projects review",
            "content": "Planning next year from the quarterly roadmap",
            "tags": ["garden"],
        }),
    )
}

fn capture_text(f: &Fixture, input: Value) -> String {
    let answer = f.capture(input);
    f.heard();
    answer["item"]["id"]
        .as_str()
        .unwrap_or_else(|| panic!("{answer}"))
        .to_owned()
}

fn suggestions(f: &Fixture, item_id: &str) -> Value {
    f.ok("inbox_get_suggestions", json!({ "itemId": item_id }))
}

fn set_ai(f: &Fixture, enabled: bool) {
    let settings = f.mocked.webview.state::<SettingsService>();
    let vault = f.mocked.session().current();
    let patch = AiSettingsPatch {
        enabled: Some(enabled),
        ..AiSettingsPatch::default()
    };
    features::write(&settings, vault.as_ref(), &patch).unwrap();
}

/// Electron's answer for this vault, worked through `getSuggestions`: `garden` from the shared
/// tag alone (1.0); `projects` from the roadmap hit (calibrated 1.0, a lone hit's 0.7 after the
/// 0.3 penalty) and its name in the capture, (0.7 * 0.6 + 1.0 * 0.25) / 0.85; the tomatoes note
/// is past `MAX_DISTANCE_THRESHOLD`. Then the roadmap note to link, `% match` rounded. A note's
/// title is its file name, as in Electron's `note_cache`.
fn expected(roadmap: &str, snippet: &Value) -> Value {
    json!({ "suggestions": [
        {
            "destination": { "type": "folder", "path": "garden" },
            "confidence": 1.0,
            "reason": "Shared tags with notes in garden",
            "suggestedTags": [],
        },
        {
            "destination": { "type": "folder", "path": "projects" },
            "confidence": (0.7 * 0.6 + 0.25) / 0.85,
            "reason": "Similar to \"roadmap\" in projects",
            "suggestedTags": [],
        },
        {
            "destination": { "type": "note", "noteId": roadmap, "noteTitle": "roadmap" },
            "confidence": 1.0,
            "reason": "Similar content (100% match)",
            "suggestedTags": [],
            "suggestedNote": { "id": roadmap, "title": "roadmap", "snippet": snippet, "emoji": null, "iconColor": null },
        },
    ] })
}

#[test]
fn suggestions_rank_the_index_neighbours_folder_names_and_tags_as_electron() {
    let (f, roadmap) = vault();
    let item = capture(&f);

    let answer = suggestions(&f, &item);
    let snippet = &answer["suggestions"][2]["suggestedNote"]["snippet"];
    assert!(
        snippet.as_str().unwrap().contains("quarterly roadmap"),
        "{answer}"
    );
    assert_eq!(answer, expected(&roadmap, snippet));
}

#[test]
fn tracking_a_choice_stores_it_and_leaves_the_ranking_while_a_filing_moves_it() {
    let (f, roadmap) = vault();
    let item = capture(&f);
    let before = suggestions(&f, &item);

    let tracked = f.ok(
        "inbox_track_suggestion",
        json!({ "input": {
            "itemId": item, "itemType": "note", "suggestedTo": "garden",
            "actualTo": "archive", "confidence": 1.0,
            "suggestedTags": [], "actualTags": ["garden"],
        } }),
    );
    assert_eq!(tracked, json!({ "success": true }));
    let stats = {
        let open = f.mocked.session().current().unwrap();
        let store = f
            .mocked
            .webview
            .state::<Arc<memry_desktop::seams::secure_store::DeviceIdentityStore>>()
            .inner()
            .clone();
        open.vault.inbox(store).unwrap().suggestion_stats().unwrap()
    };
    assert_eq!((stats.total_suggestions, stats.rejected_count), (1, 1));
    // Electron reads `suggestion_feedback` only for its stats: the next answer is the same.
    assert_eq!(suggestions(&f, &item), before);

    // A filed capture is the history the next answer reads (`filing_history`).
    let filed = capture_text(&f, json!({ "content": "Receipts from the hardware store" }));
    let response = f.ok(
        "inbox_file",
        json!({ "input": {
            "itemId": filed, "destination": { "type": "folder", "path": "archive" }, "tags": [],
        } }),
    );
    assert_eq!(response["success"], true, "{response}");
    let snippet = &before["suggestions"][2]["suggestedNote"]["snippet"];
    let mut after = expected(&roadmap, snippet);
    after["suggestions"].as_array_mut().unwrap().insert(
        2,
        json!({
            "destination": { "type": "folder", "path": "archive" },
            "confidence": 0.4,
            "reason": "You've filed 1 similar notes here",
            // `filing_history.tags`: the capture's `mergedTags`, its tags then `inbox`.
            "suggestedTags": ["inbox"],
        }),
    );
    assert_eq!(suggestions(&f, &item), after);
}

#[test]
fn no_suggestions_with_ai_off_an_unknown_capture_or_no_vault() {
    let (f, _) = vault();
    let item = capture(&f);
    let empty = json!({ "suggestions": [] });

    assert_eq!(suggestions(&f, "missing"), empty);
    set_ai(&f, false);
    assert_eq!(suggestions(&f, &item), empty);
    set_ai(&f, true);
    assert_ne!(suggestions(&f, &item), empty);

    f.mocked.session().close();
    assert_eq!(suggestions(&f, &item), empty);
    assert_eq!(
        f.ok(
            "inbox_track_suggestion",
            json!({ "input": {
                "itemId": item, "itemType": "note", "suggestedTo": "", "actualTo": "x",
                "confidence": 0,
            } }),
        ),
        json!({ "success": true })
    );
}

fn folder_suggestions(f: &Fixture, note_id: &str) -> Value {
    f.ok(
        "folder_view_get_folder_suggestions",
        json!({ "noteId": note_id }),
    )
}

/// Electron's `getNoteFolderSuggestions` for the tomatoes note: its own `garden` (tag match 1.0)
/// is never offered; `projects` from the lone roadmap hit, 0.7 after the lone-hit penalty. A note
/// capture filed to `archive` is then a history pattern, with the note wording.
#[test]
fn folder_suggestions_rank_a_notes_neighbours_without_its_own_folder_then_history() {
    let (f, _) = vault();
    let tomatoes = note_id(&f, "basil");
    let projects = json!({
        "path": "projects",
        "confidence": (0.7 * 0.6) / 0.6,
        "reason": "Similar to \"roadmap\" in projects",
    });

    assert_eq!(
        folder_suggestions(&f, &tomatoes),
        json!({ "suggestions": [projects] })
    );

    let filed = capture_text(&f, json!({ "content": "Receipts from the hardware store" }));
    let response = f.ok(
        "inbox_file",
        json!({ "input": {
            "itemId": filed, "destination": { "type": "folder", "path": "archive" }, "tags": [],
        } }),
    );
    assert_eq!(response["success"], true, "{response}");
    assert_eq!(
        folder_suggestions(&f, &tomatoes),
        json!({ "suggestions": [
            projects,
            { "path": "archive", "confidence": 0.4, "reason": "You've moved 1 notes here before" },
        ] })
    );
}

#[test]
fn no_folder_suggestions_with_ai_off_an_unknown_note_or_no_vault() {
    let (f, roadmap) = vault();
    let tomatoes = note_id(&f, "basil");
    let empty = json!({ "suggestions": [] });

    // The roadmap's only neighbour within reach is itself, in its own folder.
    assert_eq!(folder_suggestions(&f, &roadmap), empty);
    assert_eq!(folder_suggestions(&f, "missing"), empty);
    set_ai(&f, false);
    assert_eq!(folder_suggestions(&f, &tomatoes), empty);
    set_ai(&f, true);
    assert_ne!(folder_suggestions(&f, &tomatoes), empty);

    f.mocked.session().close();
    assert_eq!(folder_suggestions(&f, &tomatoes), empty);
}

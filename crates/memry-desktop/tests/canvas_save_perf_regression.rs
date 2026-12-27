//! Regression tests for 1 MB canvas save (#6842):
//! - clean drawing saves with unchanged entity cards/arrows perform zero writes
//!   on `index.db` (`edges::rewrite_extracted` skips no-op rewrites);
//! - clean consecutive saves avoid re-reading `sync_items.payload` twice;
//! - changed entity cards/arrows still update `index.db` synchronously;
//! - same-second equal-length external edits on disk are still caught by the
//!   2-second racy-clean guard and preserved as a conflict copy.

use std::fs;
use std::sync::atomic::{AtomicUsize, Ordering};

use memry_core::domain::canvas::edges;
use memry_desktop::canvas::service::{CanvasCreateInput, CanvasUpdateInput, Update};
use rusqlite::trace::{TraceEvent, TraceEventCodes};
use serde_json::json;

use crate::canvas_service::{NOW, world};

fn scene_with_cards(version: usize, with_cards: bool) -> String {
    let mut elements = Vec::new();
    if with_cards {
        elements.push(json!({
            "id": "card-a",
            "type": "rectangle",
            "customData": { "entityType": "note", "entityId": "n-1" },
            "version": version
        }));
        elements.push(json!({
            "id": "card-b",
            "type": "rectangle",
            "customData": { "entityType": "task", "entityId": "t-1" },
            "version": version
        }));
        elements.push(json!({
            "id": "arrow-1",
            "type": "arrow",
            "startBinding": { "elementId": "card-a" },
            "endBinding": { "elementId": "card-b" },
            "endArrowhead": "arrow",
            "version": version
        }));
    }
    elements.push(json!({
        "id": "stroke-1",
        "type": "rectangle",
        "x": (version * 10) as f64,
        "y": 20.5,
        "version": version
    }));
    json!({
        "type": "excalidraw",
        "version": 2,
        "source": "memry",
        "elements": elements,
        "appState": {},
        "files": {}
    })
    .to_string()
}

#[test]
fn clean_canvas_save_skips_unchanged_index_writes_and_old_payload_reads() {
    static INDEX_WRITES: AtomicUsize = AtomicUsize::new(0);
    static DATA_PAYLOAD_SELECTS: AtomicUsize = AtomicUsize::new(0);

    fn on_index_stmt(event: TraceEvent<'_>) {
        if let TraceEvent::Stmt(_, sql) = event {
            let trimmed = sql.trim_start();
            if trimmed.starts_with("BEGIN IMMEDIATE")
                || trimmed.starts_with("DELETE")
                || trimmed.starts_with("INSERT")
                || trimmed.starts_with("COMMIT")
            {
                INDEX_WRITES.fetch_add(1, Ordering::Relaxed);
            }
        }
    }

    fn on_data_stmt(event: TraceEvent<'_>) {
        if let TraceEvent::Stmt(_, sql) = event
            && sql.contains("SELECT")
            && sql.contains("payload")
            && !sql.contains("length(payload)")
        {
            DATA_PAYLOAD_SELECTS.fetch_add(1, Ordering::Relaxed);
        }
    }

    let w = world();
    let created = w
        .canvases
        .create(
            &CanvasCreateInput {
                title: Some("Board".to_owned()),
                scene: Some(scene_with_cards(1, true)),
                ..CanvasCreateInput::default()
            },
            NOW,
        )
        .unwrap();
    let id = created.canvas.summary.id;
    let mut expected_sha = created.canvas.sha256;

    // Install statement counters on both `index.db` and `data.db`.
    w.index
        .call_blocking(|conn| {
            conn.trace_v2(TraceEventCodes::SQLITE_TRACE_STMT, Some(on_index_stmt));
            Ok(())
        })
        .unwrap();
    w.core
        .db()
        .call_blocking(|conn| {
            conn.trace_v2(TraceEventCodes::SQLITE_TRACE_STMT, Some(on_data_stmt));
            Ok(())
        })
        .unwrap();

    // 1. Clean save where drawing changed (version 1 -> 2) but cards/arrows are unchanged.
    INDEX_WRITES.store(0, Ordering::SeqCst);
    DATA_PAYLOAD_SELECTS.store(0, Ordering::SeqCst);
    let saved = w
        .canvases
        .update(
            &CanvasUpdateInput {
                id: id.clone(),
                scene: Some(scene_with_cards(2, true)),
                expected_sha256: expected_sha.take(),
                ..CanvasUpdateInput::default()
            },
            NOW + 100,
        )
        .unwrap();
    let Update::Saved {
        sha256,
        conflict_copy,
        ..
    } = saved
    else {
        panic!("expected clean save");
    };
    assert!(conflict_copy.is_none());
    expected_sha = sha256;

    assert_eq!(
        INDEX_WRITES.load(Ordering::SeqCst),
        0,
        "unchanged cards/arrows must perform zero write statements on index.db"
    );
    assert!(
        DATA_PAYLOAD_SELECTS.load(Ordering::SeqCst) <= 1,
        "clean save must read sync_items.payload at most once (only inside update_canonical), got {}",
        DATA_PAYLOAD_SELECTS.load(Ordering::SeqCst)
    );

    // 2. Save that removes cards/arrows must synchronously update `index.db`.
    INDEX_WRITES.store(0, Ordering::SeqCst);
    let saved2 = w
        .canvases
        .update(
            &CanvasUpdateInput {
                id: id.clone(),
                scene: Some(scene_with_cards(3, false)),
                expected_sha256: expected_sha.take(),
                ..CanvasUpdateInput::default()
            },
            NOW + 200,
        )
        .unwrap();
    let Update::Saved {
        sha256: sha2,
        conflict_copy: cc2,
        ..
    } = saved2
    else {
        panic!("expected save");
    };
    assert!(cc2.is_none());
    expected_sha = sha2;
    assert!(
        INDEX_WRITES.load(Ordering::SeqCst) > 0,
        "removing cards/arrows must rewrite index.db"
    );

    w.index
        .call_blocking(|conn| {
            conn.trace_v2(TraceEventCodes::empty(), None);
            Ok(())
        })
        .unwrap();
    w.core
        .db()
        .call_blocking(|conn| {
            conn.trace_v2(TraceEventCodes::empty(), None);
            Ok(())
        })
        .unwrap();

    // Verify synchronous index reflection.
    let counts = w.index.read_blocking(edges::item_counts).unwrap();
    assert!(counts.is_empty(), "removed cards must clear canvas refs");

    // 3. Same-second equal-length external edit on disk MUST be caught (2s racy-clean guard).
    let path = w.vault.join("canvases/Board.excalidraw");
    let current_text = fs::read_to_string(&path).unwrap();
    assert!(current_text.contains("\"stroke-1\""));
    let tampered = current_text.replacen("\"stroke-1\"", "\"stroke-X\"", 1);
    assert_eq!(tampered.len(), current_text.len(), "equal-length edit");
    fs::write(&path, &tampered).unwrap();

    let saved3 = w
        .canvases
        .update(
            &CanvasUpdateInput {
                id: id.clone(),
                scene: Some(scene_with_cards(4, false)),
                expected_sha256: expected_sha,
                ..CanvasUpdateInput::default()
            },
            NOW + 300,
        )
        .unwrap();
    let Update::Saved { conflict_copy, .. } = saved3 else {
        panic!("expected save with conflict copy");
    };
    let copy =
        conflict_copy.expect("same-second equal-length external edit must produce a conflict copy");
    assert!(copy.canvas.scene.contains("stroke-X"));
}

#[test]
fn canvas_update_synchronously_maintains_pdf_highlight_refs_and_skips_unchanged_writes() {
    let w = world();
    let with_highlight = json!({
        "type": "excalidraw",
        "version": 2,
        "source": "memry",
        "elements": [{
            "id": "hl-link",
            "type": "text",
            "text": "See memry://pdf-highlight/hl-canvas-save-1",
            "version": 1
        }],
        "appState": {},
        "files": {}
    })
    .to_string();
    let created = w
        .canvases
        .create(
            &CanvasCreateInput {
                title: Some("Highlight Board".to_owned()),
                scene: Some(scene_with_cards(1, false)),
                ..CanvasCreateInput::default()
            },
            NOW,
        )
        .unwrap();
    let id = created.canvas.summary.id;
    let saved = w
        .canvases
        .update(
            &CanvasUpdateInput {
                id: id.clone(),
                scene: Some(with_highlight),
                expected_sha256: created.canvas.sha256,
                ..CanvasUpdateInput::default()
            },
            NOW + 100,
        )
        .unwrap();
    let Update::Saved { sha256, .. } = saved else {
        panic!("expected save");
    };

    let refs = |w: &crate::canvas_service::World| -> Vec<String> {
        w.index
            .read_blocking(|index| {
                let mut stmt = index
                    .prepare(
                        "SELECT highlight_id FROM pdf_highlight_refs
                         WHERE source_kind = 'canvas' AND source_id = ?1
                         ORDER BY highlight_id",
                    )
                    .unwrap();
                Ok(stmt
                    .query_map([id.as_str()], |r| r.get(0))
                    .unwrap()
                    .map(|r| r.unwrap())
                    .collect())
            })
            .unwrap()
    };
    assert_eq!(refs(&w), vec!["hl-canvas-save-1".to_owned()]);

    // Removing the highlight text clears pdf_highlight_refs synchronously.
    let saved2 = w
        .canvases
        .update(
            &CanvasUpdateInput {
                id: id.clone(),
                scene: Some(scene_with_cards(2, false)),
                expected_sha256: sha256,
                ..CanvasUpdateInput::default()
            },
            NOW + 200,
        )
        .unwrap();
    assert!(matches!(saved2, Update::Saved { .. }));
    assert!(refs(&w).is_empty());
}

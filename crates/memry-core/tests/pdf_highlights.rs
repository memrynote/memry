//! End-to-end tests for canonical `pdf_highlight` CRUD, immutability,
//! field-clock merge, vault sidecar restore, privacy boundaries, search, and
//! `used_in` backlinks (#1726, #8040).

#[allow(unused_imports)]
use crate::http_fakes;

use std::fs;
use std::sync::Arc;

use http_fakes::FakeSecureStore;
use memry_core::api::pdf_highlights::{
    CreatePdfHighlightInput, PdfHighlightReference, RelocatePdfHighlightInput,
};
use memry_core::api::vault::Vault;
use memry_core::crypto::sodium;
use memry_core::domain::canvas::{self, NewCanvas};
use memry_core::domain::notes::{self, NewNote};
use memry_core::domain::pdf_highlights::{
    self, AnchorState, HighlightColor, HighlightKind, ITEM_TYPE, NormalizedRect, PdfSourcePrivacy,
    SourceKind, highlight_uri,
};
use memry_core::domain::search;
use memry_core::seams::secure_store::{SecureStore as _, SecureStoreKey};
use memry_core::storage::repositories::sync_items::{self, InboundRecord};
use memry_core::storage::{open_data, open_index};
use memry_core::sync::apply::apply_inbound_on;
use serde_json::json;

const NOW: i64 = 1_776_297_600_000;

fn seeded_store() -> Arc<FakeSecureStore> {
    let (_pub, secret) = sodium::sign_seed_keypair(&[42u8; 32]).expect("keypair");
    let store = FakeSecureStore::new();
    store
        .set(SecureStoreKey::DeviceSigningKey, secret.to_vec())
        .expect("signing key");
    store
}

fn sample_rect() -> NormalizedRect {
    NormalizedRect {
        x: 0.12,
        y: 0.34,
        width: 0.55,
        height: 0.04,
    }
}

#[test]
fn crud_recolor_comment_undo_relocate_and_pdf_immutability_for_both_source_kinds() {
    let dir = tempfile::Builder::new()
        .prefix("memry-pdf-hl-crud-")
        .tempdir()
        .expect("tempdir");
    let pdf_path = dir.path().join("paper.pdf");
    let original_pdf_bytes = b"%PDF-1.4\n% immutable pdf bytes\n%%EOF\n".to_vec();
    fs::write(&pdf_path, &original_pdf_bytes).expect("write pdf");

    let store = seeded_store();
    let vault = Vault::open("vault-1".into(), dir.path().display().to_string()).expect("open");
    let highlights = vault.pdf_highlights(store).expect("pdf_highlights");

    // 1. Vault PDF file-note highlight
    let created = highlights
        .create(CreatePdfHighlightInput {
            id: Some("hl-file-1".into()),
            kind: HighlightKind::Text,
            color: HighlightColor::Yellow,
            source_kind: SourceKind::FileNote,
            source_id: "note-pdf-1".into(),
            owner_note_id: None,
            source_hash: Some("sha256:v1".into()),
            source_filename: "paper.pdf".into(),
            page: 8,
            quote: Some("Survival peaked at the gap edge.".into()),
            prefix: Some("dry season. ".into()),
            suffix: Some(" The strongest".into()),
            rects: vec![sample_rect()],
            anchor_state: AnchorState::Anchored,
            comment: Some("Check July moisture".into()),
        })
        .expect("create file_note highlight");
    assert_eq!(created.color, HighlightColor::Yellow);
    assert_eq!(created.comment.as_deref(), Some("Check July moisture"));

    // Recolor updates the single canonical record without changing quote or comment (Paper H2).
    let recolored = highlights
        .recolor("hl-file-1".into(), HighlightColor::Green)
        .expect("recolor");
    assert_eq!(recolored.color, HighlightColor::Green);
    assert_eq!(recolored.quote, created.quote);
    assert_eq!(recolored.comment, created.comment);

    // Deleting comment leaves quote, anchor, and highlight intact (Paper H3).
    let no_comment = highlights
        .set_comment("hl-file-1".into(), None)
        .expect("delete comment");
    assert_eq!(no_comment.comment, None);
    assert_eq!(no_comment.comment_updated_at, None);
    assert_eq!(no_comment.quote, created.quote);

    // Soft-delete then single-step undo restores highlight intact (Paper E2/E3).
    let deleted = highlights
        .soft_delete("hl-file-1".into())
        .expect("soft_delete");
    assert!(deleted.deleted_at.is_some());
    assert!(highlights.get("hl-file-1".into()).expect("get").is_none());
    assert_eq!(
        highlights
            .resolve_reference("hl-file-1".into())
            .expect("resolve"),
        PdfHighlightReference::Deleted { page: 8 }
    );
    let restored = highlights
        .undo_delete("hl-file-1".into())
        .expect("undo_delete");
    assert_eq!(restored.deleted_at, None);
    assert!(highlights.get("hl-file-1".into()).expect("get").is_some());

    // Relocate to moved/updated PDF page 9 (Paper E5).
    let relocated = highlights
        .relocate(
            "hl-file-1".into(),
            RelocatePdfHighlightInput {
                source_kind: None,
                source_id: None,
                owner_note_id: None,
                clear_owner_note_id: false,
                source_hash: Some("sha256:v2".into()),
                clear_source_hash: false,
                source_filename: Some("paper-v2.pdf".into()),
                page: 9,
                rects: vec![NormalizedRect {
                    x: 0.14,
                    y: 0.40,
                    width: 0.55,
                    height: 0.04,
                }],
                anchor_state: AnchorState::Anchored,
            },
        )
        .expect("relocate");
    assert_eq!(relocated.page, 9);
    assert_eq!(relocated.source_hash.as_deref(), Some("sha256:v2"));
    assert_eq!(relocated.source_filename, "paper-v2.pdf");

    // 2. Managed /pdf attachment area highlight (null quote never fabricated).
    let area = highlights
        .create(CreatePdfHighlightInput {
            id: Some("hl-att-1".into()),
            kind: HighlightKind::Area,
            color: HighlightColor::Blue,
            source_kind: SourceKind::Attachment,
            source_id: "att-pdf-2".into(),
            owner_note_id: Some("note-owner-1".into()),
            source_hash: Some("sha256:scan".into()),
            source_filename: "scan.pdf".into(),
            page: 2,
            quote: Some("must be stripped for area".into()),
            prefix: None,
            suffix: None,
            rects: vec![sample_rect()],
            anchor_state: AnchorState::Anchored,
            comment: None,
        })
        .expect("create area highlight");
    assert_eq!(area.quote, None);
    assert_eq!(area.owner_note_id.as_deref(), Some("note-owner-1"));

    // PDF bytes on disk are untouched.
    assert_eq!(fs::read(&pdf_path).expect("read pdf"), original_pdf_bytes);
}

#[test]
fn sidecar_writes_atomically_and_restores_on_copied_vault_without_sqlite_db() {
    let src_dir = tempfile::Builder::new()
        .prefix("memry-pdf-sidecar-src-")
        .tempdir()
        .expect("src tempdir");
    let store = seeded_store();
    let vault =
        Vault::open("vault-src".into(), src_dir.path().display().to_string()).expect("open");
    let highlights = vault.pdf_highlights(store.clone()).expect("highlights");

    highlights
        .create(CreatePdfHighlightInput {
            id: Some("hl-portable-1".into()),
            kind: HighlightKind::Text,
            color: HighlightColor::Lavender,
            source_kind: SourceKind::FileNote,
            source_id: "note-pdf-portable".into(),
            owner_note_id: None,
            source_hash: Some("sha256:portable".into()),
            source_filename: "portable.pdf".into(),
            page: 4,
            quote: Some("Copper meadow near the river.".into()),
            prefix: None,
            suffix: None,
            rects: vec![sample_rect()],
            anchor_state: AnchorState::Anchored,
            comment: Some("Survives offline vault copy".into()),
        })
        .expect("create");

    let sidecar_dir = src_dir.path().join(".memry").join("pdf-annotations");
    assert!(sidecar_dir.is_dir(), "sidecar dir should be created");

    // Copy ONLY `.memry/pdf-annotations/` to a brand-new vault directory with NO SQLite DB.
    let dst_dir = tempfile::Builder::new()
        .prefix("memry-pdf-sidecar-dst-")
        .tempdir()
        .expect("dst tempdir");
    let dst_sidecar_dir = dst_dir.path().join(".memry").join("pdf-annotations");
    fs::create_dir_all(&dst_sidecar_dir).expect("mkdir");
    for entry in fs::read_dir(&sidecar_dir).expect("read_dir") {
        let entry = entry.expect("entry");
        fs::copy(entry.path(), dst_sidecar_dir.join(entry.file_name())).expect("copy");
    }

    let restored_vault =
        Vault::open("vault-dst".into(), dst_dir.path().display().to_string()).expect("open copy");
    let restored_api = restored_vault.pdf_highlights(store).expect("api");
    let list = restored_api
        .list_for_source(SourceKind::FileNote, "note-pdf-portable".into())
        .expect("list");
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].id, "hl-portable-1");
    assert_eq!(list[0].color, HighlightColor::Lavender);
    assert_eq!(
        list[0].comment.as_deref(),
        Some("Survives offline vault copy")
    );
}

#[test]
fn privacy_boundaries_cancel_pending_outbox_and_redact_excluded_sources() {
    let dir = tempfile::Builder::new()
        .prefix("memry-pdf-privacy-")
        .tempdir()
        .expect("tempdir");
    let store = seeded_store();
    let vault = Vault::open("vault-priv".into(), dir.path().display().to_string()).expect("open");

    // Seed a vault PDF file-note and a markdown note owning an inline /pdf attachment.
    vault
        .db_handle()
        .call_blocking(|conn| {
            notes::create(
                conn,
                &NewNote {
                    id: "pdf-note-1",
                    title: "Secret Study",
                    folder_path: Some("Private"),
                    content: "",
                    tags: &[],
                    properties: None,
                    emoji: None,
                },
                "dev-a",
                NOW,
            )?;
            notes::create(
                conn,
                &NewNote {
                    id: "owner-note-1",
                    title: "Field Notes",
                    folder_path: Some("Research"),
                    content: "body",
                    tags: &[],
                    properties: None,
                    emoji: None,
                },
                "dev-a",
                NOW,
            )?;
            conn.execute(
                "INSERT INTO note_files (note_id, path, file_type, file_size, local_only, indexed_at)
                 VALUES (?1, ?2, 'pdf', 3200000, 0, ?3)",
                rusqlite::params!["pdf-note-1", "Private/Secret Study.pdf", NOW],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO note_files (note_id, path, file_type, file_size, local_only, indexed_at)
                 VALUES (?1, ?2, 'markdown', 1024, 0, ?3)",
                rusqlite::params!["owner-note-1", "Research/Field Notes.md", NOW],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO attachment_files (note_id, path, attachment_id, recorded_at)
                 VALUES (?1, ?2, ?3, ?4)",
                rusqlite::params![
                    "owner-note-1",
                    "attachments/owner-note-1/embed.pdf",
                    "att-embed-1",
                    NOW
                ],
            )
            .unwrap();
            Ok(())
        })
        .expect("seed");

    let api = vault.pdf_highlights(store).expect("api");
    api.create(CreatePdfHighlightInput {
        id: Some("hl-sync-1".into()),
        kind: HighlightKind::Text,
        color: HighlightColor::Yellow,
        source_kind: SourceKind::FileNote,
        source_id: "pdf-note-1".into(),
        owner_note_id: None,
        source_hash: None,
        source_filename: "Secret Study.pdf".into(),
        page: 1,
        quote: Some("Confidential transect measurement".into()),
        prefix: None,
        suffix: None,
        rects: vec![sample_rect()],
        anchor_state: AnchorState::Anchored,
        comment: Some("Do not sync when local".into()),
    })
    .expect("create file_note hl");

    api.create(CreatePdfHighlightInput {
        id: Some("hl-att-sync-1".into()),
        kind: HighlightKind::Text,
        color: HighlightColor::Rose,
        source_kind: SourceKind::Attachment,
        source_id: "att-embed-1".into(),
        owner_note_id: Some("owner-note-1".into()),
        source_hash: None,
        source_filename: "embed.pdf".into(),
        page: 3,
        quote: Some("Embedded PDF quote".into()),
        prefix: None,
        suffix: None,
        rects: vec![sample_rect()],
        anchor_state: AnchorState::Anchored,
        comment: None,
    })
    .expect("create attachment hl");

    // Scope summary reports PDF size, highlight count, and comment count (Paper H6 State 3).
    let scope = api
        .sync_enable_scope_summary(SourceKind::FileNote, "pdf-note-1".into(), None)
        .expect("scope");
    assert_eq!(scope.pdf_size_bytes, 3_200_000);
    assert_eq!(scope.highlight_count, 1);
    assert_eq!(scope.comment_count, 1);

    // Transitioning file-note to local_only atomically cancels pending pdf_highlight outbox items.
    let res = api
        .set_source_local_only(SourceKind::FileNote, "pdf-note-1".into(), None, true)
        .expect("set local_only");
    assert!(res.changed);
    assert_eq!(res.cancelled_highlight_count, 1);

    // New writes while local_only must never enqueue to outbox.
    api.recolor("hl-sync-1".into(), HighlightColor::Blue)
        .expect("recolor local");
    let pending_file_hl: i64 = vault
        .db_handle()
        .read_blocking(|conn| {
            conn.query_row(
                "SELECT COUNT(*) FROM outbox WHERE item_type = ?1 AND item_id = ?2",
                rusqlite::params![ITEM_TYPE, "hl-sync-1"],
                |r| r.get(0),
            )
            .map_err(|e| memry_core::api::errors::StorageError::Failed {
                what: e.to_string(),
            })
        })
        .expect("count");
    assert_eq!(pending_file_hl, 0);

    // Transitioning attachment's owner note to local_only atomically cancels attachment highlight outbox items.
    let att_res = api
        .set_source_local_only(
            SourceKind::Attachment,
            "att-embed-1".into(),
            Some("owner-note-1".into()),
            true,
        )
        .expect("set attachment owner local_only");
    assert!(att_res.changed);
    assert_eq!(att_res.cancelled_highlight_count, 1);
    assert_eq!(
        api.source_privacy(
            SourceKind::Attachment,
            "att-embed-1".into(),
            Some("owner-note-1".into())
        )
        .expect("privacy"),
        PdfSourcePrivacy::LocalOnly
    );

    // Re-enabling sync queues the highlight again.
    let reenabled = api
        .set_source_local_only(SourceKind::FileNote, "pdf-note-1".into(), None, false)
        .expect("re-enable sync");
    assert!(reenabled.changed);
    assert_eq!(reenabled.queued_highlight_count, 1);

    // Excluding `Private/` redacts reference lookups, search, and used_in with zero leaks.
    vault.excluded().set(|path| path.starts_with("Private/"));
    assert_eq!(
        api.resolve_reference("hl-sync-1".into()).expect("resolve"),
        PdfHighlightReference::Excluded
    );
    assert!(
        api.search("Confidential".into(), 10)
            .expect("search")
            .is_empty()
    );
    let usage = api.used_in("hl-sync-1".into()).expect("used_in");
    assert!(usage.redacted);
    assert_eq!(usage.total_count, 0);
}

#[test]
fn search_and_used_in_track_notes_and_canvases_and_field_clocks_merge_concurrent_edits() {
    let dir = tempfile::Builder::new()
        .prefix("memry-pdf-search-usedin-")
        .tempdir()
        .expect("tempdir");
    let store = seeded_store();
    let vault = Vault::open("vault-s".into(), dir.path().display().to_string()).expect("open");
    let api = vault.pdf_highlights(store).expect("api");

    let hl = api
        .create(CreatePdfHighlightInput {
            id: Some("hl-ref-1".into()),
            kind: HighlightKind::Text,
            color: HighlightColor::Yellow,
            source_kind: SourceKind::FileNote,
            source_id: "pdf-source-1".into(),
            owner_note_id: None,
            source_hash: None,
            source_filename: "Forest Ecology.pdf".into(),
            page: 8,
            quote: Some("Survival peaked at the gap edge.".into()),
            prefix: None,
            suffix: None,
            rects: vec![sample_rect()],
            anchor_state: AnchorState::Anchored,
            comment: Some("Mycelium moisture hypothesis".into()),
        })
        .expect("create");

    // Seed a note referencing `memry://pdf-highlight/hl-ref-1` and a canvas holding a highlight card.
    let uri = highlight_uri(&hl.id);
    vault
        .db_handle()
        .call_blocking(|conn| {
            notes::create(
                conn,
                &NewNote {
                    id: "citing-note-1",
                    title: "Planting Protocol",
                    folder_path: None,
                    content: &format!("See evidence: {uri}"),
                    tags: &[],
                    properties: None,
                    emoji: None,
                },
                "dev-a",
                NOW,
            )?;
            let scene = json!({
                "type": "excalidraw",
                "version": 2,
                "elements": [
                    {
                        "id": "card-1",
                        "type": "rectangle",
                        "isDeleted": false,
                        "customData": { "entityType": "pdf_highlight", "entityId": hl.id }
                    }
                ]
            })
            .to_string();
            canvas::create(
                conn,
                &NewCanvas {
                    id: Some("canvas-1"),
                    title: Some("Regeneration Map"),
                    scene: Some(&scene),
                    ..NewCanvas::default()
                },
                "vault-s",
                "dev-a",
                NOW,
            )?;
            Ok(())
        })
        .expect("seed note and canvas");

    // Run core reindex so both FTS and note/canvas highlight refs populate.
    let index_db = open_index(&dir.path().join("index.db")).expect("open index");
    vault
        .db_handle()
        .call_blocking(|data| {
            index_db
                .db
                .call_blocking(|index| search::reindex(data, index, NOW).map(drop))
        })
        .expect("reindex");

    // Search finds by quote and by comment.
    let by_quote = api.search("Survival".into(), 10).expect("search quote");
    assert_eq!(by_quote.len(), 1);
    assert_eq!(by_quote[0].id, "hl-ref-1");

    let by_comment = api.search("Mycelium".into(), 10).expect("search comment");
    assert_eq!(by_comment.len(), 1);
    assert_eq!(by_comment[0].id, "hl-ref-1");

    // used_in returns both the citing note and the canvas.
    let usage = api.used_in("hl-ref-1".into()).expect("used_in");
    assert!(!usage.redacted);
    assert_eq!(usage.notes.len(), 1);
    assert_eq!(usage.notes[0].note_id, "citing-note-1");
    assert_eq!(usage.notes[0].title, "Planting Protocol");
    assert_eq!(usage.canvases.len(), 1);
    assert_eq!(usage.canvases[0].canvas_id, "canvas-1");
    assert_eq!(usage.canvases[0].title.as_deref(), Some("Regeneration Map"));
    assert_eq!(usage.total_count, 2);

    // Concurrent field-clock merge: device-a recolored to Green while device-b edited comment.
    let merge_dir = tempfile::Builder::new()
        .prefix("memry-pdf-merge-")
        .tempdir()
        .expect("tempdir");
    let db = open_data(&merge_dir.path().join("data.db")).expect("open data");
    db.call_blocking(|conn| {
        let base = json!({
            "kind": "text", "color": "yellow", "sourceKind": "file_note",
            "sourceId": "pdf-1", "ownerNoteId": null, "sourceHash": null,
            "sourceFilename": "a.pdf", "page": 1, "quote": "hello",
            "prefix": null, "suffix": null, "rects": [], "anchorState": "anchored",
            "comment": null, "commentUpdatedAt": null, "deletedAt": null,
            "clock": {"a": 1},
            "fieldClocks": {
                "color": {"a": 1}, "comment": {"a": 1}, "commentUpdatedAt": {"a": 1}
            },
            "createdAt": "2026-04-16T00:00:00.000Z",
            "modifiedAt": "2026-04-16T00:00:00.000Z"
        });
        apply_inbound_on(
            conn,
            &InboundRecord {
                item_type: ITEM_TYPE.into(),
                item_id: "hl-merge-1".into(),
                payload_json: base.to_string(),
                server_cursor: Some(1),
                signer_device_id: Some("a".into()),
                updated_at: NOW,
                deleted_at: None,
            },
            NOW,
            Some("a"),
        )?;
        // Device A recolors locally.
        pdf_highlights::recolor(
            conn,
            &Default::default(),
            None,
            "hl-merge-1",
            HighlightColor::Green,
            "a",
            NOW + 10,
        )?;
        // Concurrent update from Device B sets comment + carries unknown future key.
        let remote = json!({
            "kind": "text", "color": "yellow", "sourceKind": "file_note",
            "sourceId": "pdf-1", "ownerNoteId": null, "sourceHash": null,
            "sourceFilename": "a.pdf", "page": 1, "quote": "hello",
            "prefix": null, "suffix": null, "rects": [], "anchorState": "anchored",
            "comment": "Peer comment from iPad",
            "commentUpdatedAt": "2026-04-16T00:01:00.000Z",
            "deletedAt": null,
            "futureField": "keep-me",
            "clock": {"a": 1, "b": 1},
            "fieldClocks": {
                "color": {"a": 1},
                "comment": {"a": 1, "b": 1},
                "commentUpdatedAt": {"a": 1, "b": 1}
            },
            "createdAt": "2026-04-16T00:00:00.000Z",
            "modifiedAt": "2026-04-16T00:01:00.000Z"
        });
        apply_inbound_on(
            conn,
            &InboundRecord {
                item_type: ITEM_TYPE.into(),
                item_id: "hl-merge-1".into(),
                payload_json: remote.to_string(),
                server_cursor: Some(2),
                signer_device_id: Some("b".into()),
                updated_at: NOW + 20,
                deleted_at: None,
            },
            NOW + 20,
            Some("a"),
        )?;
        let merged = pdf_highlights::get(conn, "hl-merge-1")?.expect("merged");
        assert_eq!(merged.color, HighlightColor::Green, "local recolor kept");
        assert_eq!(
            merged.comment.as_deref(),
            Some("Peer comment from iPad"),
            "remote comment merged"
        );
        let raw_payload = sync_items::load(conn, ITEM_TYPE, "hl-merge-1")?
            .and_then(|r| r.payload)
            .expect("payload");
        assert!(
            raw_payload.contains("futureField"),
            "unknown field preserved: {raw_payload}"
        );
        Ok(())
    })
    .expect("merge");
}

#[test]
fn incremental_search_reindex_tracks_new_highlights_and_canvas_refs_after_synced_anchor() {
    let dir = tempfile::tempdir().expect("tempdir");
    let vault = Vault::open("v1".into(), dir.path().to_string_lossy().into_owned()).expect("open");
    let store = seeded_store();
    let search_handle = vault.search(None).expect("search");
    let highlights = vault.pdf_highlights(store.clone()).expect("pdf_highlights");

    // Seed an initial note and run two reindexes so Search caches a SyncedAnchor.
    vault
        .db_handle()
        .call_blocking(|conn| {
            notes::create(
                conn,
                &NewNote {
                    id: "pdf-inc-1",
                    title: "Spec PDF",
                    folder_path: None,
                    content: "",
                    tags: &[],
                    properties: None,
                    emoji: None,
                },
                "dev-1",
                NOW,
            )
            .map(drop)
        })
        .expect("create note");
    search_handle.reindex().expect("initial reindex");
    search_handle.reindex().expect("warm anchor reindex");

    // Create a highlight after SyncedAnchor is warm -> incremental reindex must index it.
    let created = highlights
        .create(CreatePdfHighlightInput {
            id: None,
            kind: HighlightKind::Text,
            color: HighlightColor::Yellow,
            source_kind: SourceKind::FileNote,
            source_id: "pdf-inc-1".into(),
            owner_note_id: None,
            source_hash: None,
            source_filename: "spec.pdf".into(),
            page: 2,
            quote: Some("zesty incremental anchor quote".into()),
            prefix: None,
            suffix: None,
            rects: vec![sample_rect()],
            anchor_state: AnchorState::Anchored,
            comment: Some("findable after anchor".into()),
        })
        .expect("create highlight");

    search_handle
        .reindex()
        .expect("incremental highlight reindex");
    let hits = vault
        .db_handle()
        .read_blocking(|data| {
            search_handle.index_handle().read_blocking(|index| {
                search::pdf_highlights::search(data, index, &Default::default(), "zesty", 10)
            })
        })
        .expect("search");
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].id, created.id);

    // Create a canvas referencing the highlight after SyncedAnchor is warm -> incremental reindex
    // must populate pdf_highlight_refs for used_in.
    let scene = json!({
        "type": "excalidraw",
        "elements": [{
            "id": "card-1",
            "type": "rectangle",
            "customData": { "entityType": "pdf_highlight", "entityId": created.id }
        }]
    })
    .to_string();
    vault
        .db_handle()
        .call_blocking(|conn| {
            canvas::create(
                conn,
                &NewCanvas {
                    id: Some("canvas-inc-1"),
                    title: Some("Incremental Board"),
                    scene: Some(&scene),
                    ..Default::default()
                },
                "v1",
                "dev-1",
                NOW + 100,
            )
            .map(drop)
        })
        .expect("create canvas");

    search_handle.reindex().expect("incremental canvas reindex");
    let usage = highlights.used_in(created.id.clone()).expect("used_in");
    assert_eq!(usage.canvases.len(), 1);
    assert_eq!(usage.canvases[0].canvas_id, "canvas-inc-1");
}

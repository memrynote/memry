//! A deleted voice memo's vectors go with it (RCA-VOICEMEMO item 3, #3544), over a real vault
//! and index with the voice lane registered as `ml_worker` registers it. A permanent delete
//! through `inbox_delete_permanent` and a pulled delete reaching the shell's sync events each
//! publish `InboxDeleted`, as `syncInboxDelete` (`inbox/runtime-effects.ts:28`) and the inbox
//! apply (`inbox-handler.ts:153`) do. An archive keeps the vectors: Electron's archive is an
//! `inbox.upserted`, and an archived memo is still embedded.

use std::sync::Arc;
use std::time::{Duration, Instant};

use memry_core::domain::voice_embeddings::VoiceSource;
use memry_desktop::embedding::download::Abort;
use memry_desktop::embedding::service::{
    EMBEDDING_DIMENSION, EmbeddingService, Engine, ModelLoader, ModelProgress, Timing,
};
use memry_desktop::embedding::voice_projector::VoiceEmbeddingProjector;
use memry_desktop::session::OpenSource;
use memry_desktop::sync::events::{ItemOperation, PulledItem, SyncEvent};
use memry_tauri::events::broadcast_sync_event;
use serde_json::json;
use tauri::Manager;

use crate::inbox::Fixture;
use crate::inbox_capture_voice::{WAV, capture, with_jobs};
use crate::support::WAIT;

/// No model: an embed stores nothing, so only a delete moves a memo's vectors.
struct Offline;

impl ModelLoader for Offline {
    fn load(
        &self,
        _: &Abort,
        _: &(dyn Fn(ModelProgress) + Sync),
    ) -> Result<Box<dyn Engine>, String> {
        Err("offline".to_owned())
    }
}

/// The fixture with the voice lane on (AI and audio search on), its open reconcile done.
fn lane() -> Fixture {
    let f = with_jobs();
    let session = f.mocked.session();
    let service = EmbeddingService::new(Arc::new(Offline), Arc::new(|_| {}), Timing::default());
    session.register_projector(VoiceEmbeddingProjector::new(
        &session,
        service,
        Arc::new(|_| true),
        Arc::new(|_| true),
    ));
    session.close();
    session.open(&f.mocked.vault, OpenSource::Select).unwrap();
    // The reconcile prunes vectors of memos it did not list, so a memo seeded while it runs
    // could lose its vectors to it.
    let runtime = session.projections().expect("open");
    until("the open's reconcile pass", || runtime.live_threads() <= 1);
    f
}

/// A voice memo with one stored vector.
fn memo(f: &Fixture) -> String {
    let answer = capture(f, WAV, json!({ "duration": 1, "format": "wav" })).unwrap();
    f.heard();
    let id = answer["item"]["id"].as_str().unwrap().to_owned();
    let search = f.mocked.session().current().unwrap().search;
    search
        .store_voice_embeddings(
            id.clone(),
            VoiceSource::Audio,
            vec![vec![0.5; EMBEDDING_DIMENSION]],
        )
        .unwrap();
    assert!(embedded(f, &id));
    id
}

fn embedded(f: &Fixture, id: &str) -> bool {
    let search = f.mocked.session().current().unwrap().search;
    search
        .voice_embedding_state()
        .unwrap()
        .iter()
        .any(|row| row.item_id == id)
}

fn until(what: &str, done: impl Fn() -> bool) {
    let deadline = Instant::now() + WAIT;
    while !done() {
        assert!(Instant::now() < deadline, "still waiting for {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn a_permanent_delete_drops_the_memos_vectors_and_an_archive_keeps_them() {
    let f = lane();
    let (deleted, archived) = (memo(&f), memo(&f));

    assert_eq!(
        f.ok("inbox_archive", json!({ "id": archived }))["success"],
        true
    );
    assert_eq!(
        f.ok("inbox_delete_permanent", json!({ "id": deleted })),
        json!({ "success": true })
    );
    until("the deleted memo's vectors gone", || {
        !embedded(&f, &deleted)
    });
    assert!(
        embedded(&f, &archived),
        "the archived memo lost its vectors"
    );
}

#[test]
fn a_pulled_delete_drops_the_memos_vectors() {
    let f = lane();
    let (deleted, updated) = (memo(&f), memo(&f));

    let pulled = |id: &str, operation| PulledItem {
        item_type: "inbox".into(),
        item_id: id.to_owned(),
        operation,
    };
    broadcast_sync_event(
        f.mocked.webview.app_handle(),
        &SyncEvent::Pulled(vec![
            pulled(&deleted, ItemOperation::Delete),
            pulled(&updated, ItemOperation::Update),
        ]),
    );
    until("the deleted memo's vectors gone", || {
        !embedded(&f, &deleted)
    });
    assert!(embedded(&f, &updated), "the updated memo lost its vectors");
}

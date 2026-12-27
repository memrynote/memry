//! The note embedding lane (Step 23 lane 9, #3540), after Electron's `embedding-projector.ts`,
//! on a real vault under the running tier, the shipped projection feed and a fake model
//! ([`crate::embedding_lane`]). What a close or an upgrade leaves owed: `embedding_owed.rs`.
//!
//! | Test                                                  | Rule                                     |
//! | ----------------------------------------------------- | ---------------------------------------- |
//! | a written note is embedded; an edit replaces it        | `updateEmbedding`                        |
//! | a removed note loses its vectors                       | `note.deleted` arm                       |
//! | with AI off a note is only owed; AI on embeds it       | `isAIEnabled`, `reconcileProjections`    |
//! | AI turned off mid-pass stops the pass                  | `canContinue`                            |
//! | while indexing a note is only owed; the drain embeds   | `drainDeferredEmbeddings`                |
//! | a reindex's end drains the notes it deferred           | `drainDeferredEmbeddings`                |
//! | an edit landing mid-embed stops the stale store        | `revisions`, bumped at publish           |
//! | an edit queued at close is owed and embedded on reopen | the stored content hash, REVIEW-4548     |
//! | a reconcile while indexing keeps every vector          | prune after the walk                     |
//! | a rebuild while indexing loads nothing, clears nothing | prune after the walk                     |
//! | a rebuild asked mid-backfill cuts it, answers counts   | `runRebuild`'s `markDirty`, LIVE-23      |
//! | a reconcile drops the vectors of a note gone           | `reconcile`'s prune                      |
//! | a reopen with unchanged files embeds nothing           | `reconcile` owes nothing                 |
//! | a republished note with unchanged text embeds nothing  | `keepIfCurrent`                          |

use std::fs;
use std::sync::Arc;
use std::sync::atomic::Ordering;

use memry_desktop::ai::model;
use memry_desktop::embedding::PROJECTORS;
use memry_desktop::embedding::projector::{EmbeddingProgress, Pass, drain_deferred};
use memry_desktop::session::projection::{CancelToken, ProjectionEvent, Projector, Rebuilt, feed};
use memry_desktop::vault::consumer::Applied;

use crate::embedding_lane::{ALPHA, BETA, GAMMA, lane};
use crate::vault_env::{WAIT, indexed};

#[test]
fn a_written_note_is_embedded_and_an_edit_replaces_its_vector() {
    let mut l = lane();
    let id = l.write("a.md", ALPHA);
    l.embedded(&id);
    let first = l.head_text(&id).expect("a head vector of the model's");
    assert!(first.contains("first body"), "{first}");

    l.write("a.md", "Alpha now holds an edited body instead.\n");
    l.until("the edit's vector", |l| {
        l.head_text(&id)
            .is_some_and(|text| text.contains("edited body"))
    });
    assert_eq!(l.state(&id).map(|(v, _)| v), Some(6));
}

#[test]
fn a_removed_note_loses_its_vectors() {
    let mut l = lane();
    let id = l.write("a.md", ALPHA);
    l.embedded(&id);

    fs::remove_file(l.e.vault.join("a.md")).unwrap();
    l.e.facts_until(|f| matches!(f, Applied::Removed { path, .. } if path == "a.md"));
    l.until("no vectors", |l| {
        l.state(&id).is_none() && l.head(&id).is_none()
    });
}

#[test]
fn with_ai_off_a_note_is_only_owed_until_ai_turns_on() {
    let mut l = lane();
    l.ai.store(false, Ordering::SeqCst);
    let id = l.write("a.md", ALPHA);
    l.owes(&id);
    l.settled();
    assert_eq!(l.embeds(), 0);

    l.ai.store(true, Ordering::SeqCst);
    let runtime = l.e.session.projections().unwrap();
    runtime.reconcile_named(&PROJECTORS).unwrap();
    l.embedded(&id);
}

#[test]
fn ai_turned_off_mid_pass_stops_embedding() {
    let mut l = lane();
    l.indexing.store(true, Ordering::SeqCst);
    let ids: Vec<String> = [("a.md", ALPHA), ("b.md", BETA), ("c.md", GAMMA)]
        .into_iter()
        .map(|(rel, text)| l.write(rel, text))
        .collect();
    for id in &ids {
        l.owes(id);
    }
    l.settled();
    let (gate, reached) = l.hold_next();
    l.indexing.store(false, Ordering::SeqCst);
    drain_deferred(&l.e.session, &l.index);
    reached
        .recv_timeout(WAIT)
        .expect("the pass reached the model");

    l.ai.store(false, Ordering::SeqCst);
    gate.release();
    l.settled();
    assert_eq!(l.embeds(), 1, "the pass stopped after the held inference");
    let owed = l.owed();
    for id in &ids {
        assert!(owed.contains(id), "{id} stays owed");
        assert!(l.head(id).is_none());
    }
}

#[test]
fn while_indexing_a_note_is_only_owed_and_the_drain_embeds_it() {
    let mut l = lane();
    l.indexing.store(true, Ordering::SeqCst);
    let id = l.write("a.md", ALPHA);
    l.owes(&id);
    l.settled();
    assert_eq!(l.embeds(), 0);

    l.indexing.store(false, Ordering::SeqCst);
    drain_deferred(&l.e.session, &l.index);
    l.embedded(&id);
}

const EDITED: &str = "Alpha now holds an edited body instead.\n";

#[test]
fn a_reindex_end_drains_the_notes_it_deferred() {
    let mut l = lane();
    l.ai.store(false, Ordering::SeqCst);
    let id = l.write("a.md", ALPHA);
    l.owes(&id);
    l.settled();
    l.ai.store(true, Ordering::SeqCst);

    l.index.reindex(|_| {}).unwrap();
    l.embedded(&id);
}

#[test]
fn an_edit_landing_mid_embed_stops_the_stale_store() {
    let mut l = lane();
    let (first, reached) = l.hold_next();
    let id = l.write("a.md", ALPHA);
    reached
        .recv_timeout(WAIT)
        .expect("the lane reached the model");

    l.write("a.md", EDITED);
    l.publish(&id);
    let (second, reached) = l.hold_next();
    first.release();
    reached
        .recv_timeout(WAIT)
        .expect("the next inference reached the model");
    let next = l.model.embedded.lock().unwrap().last().cloned().unwrap();
    assert!(
        next.contains("edited body"),
        "the stale embed went on: {next}"
    );
    assert!(l.head(&id).is_none(), "the stale body was stored");

    second.release();
    l.until("the edit's vector", |l| {
        l.head_text(&id)
            .is_some_and(|text| text.contains("edited body"))
    });
    l.settled();
    assert!(l.head_text(&id).unwrap().contains("edited body"));
}

#[test]
fn an_edit_queued_at_close_is_owed_and_embedded_after_reopen() {
    let mut l = lane();
    let edited = l.write("b.md", BETA);
    l.embedded(&edited);
    l.all_embedded();
    let (gate, reached) = l.hold_next();
    let held = l.write("a.md", ALPHA);
    reached
        .recv_timeout(WAIT)
        .expect("the lane reached the model");
    let (embeds, loads) = (l.embeds(), l.model.loads.load(Ordering::SeqCst));

    l.write("b.md", "Beta now holds an edited body instead.\n");
    l.owes(&edited);
    // The held embed resumes inside the close, after the token is set and while the lanes
    // drain, so the drained edit reaches `project` too.
    let release = gate.clone();
    l.e.session
        .on_close("release-held-embed", Arc::new(move |_| release.release()));
    l.e.close();
    assert_eq!(l.embeds(), embeds, "embedded during the close");
    assert_eq!(l.model.loads.load(Ordering::SeqCst), loads);

    l.e.open();
    l.e.facts_until(indexed);
    l.until("the edit's vector", |l| {
        l.head_text(&edited)
            .is_some_and(|text| text.contains("edited body"))
    });
    l.embedded(&held);
}

#[test]
fn a_reconcile_while_indexing_keeps_every_vector() {
    let mut l = lane();
    let ids: Vec<String> = [("a.md", ALPHA), ("b.md", BETA)]
        .into_iter()
        .map(|(rel, text)| l.write(rel, text))
        .collect();
    for id in &ids {
        l.embedded(id);
    }
    l.all_embedded();

    l.indexing.store(true, Ordering::SeqCst);
    l.forget_note_files();
    l.reconcile();
    for id in &ids {
        assert_eq!(l.state(id).map(|(v, _)| v), Some(6), "{id} lost its state");
        assert!(l.head(id).is_some(), "{id} lost its vector");
    }
}

#[test]
fn a_rebuild_counts_what_it_embedded_and_a_stopped_one_fails() {
    let mut l = lane();
    l.write("a.md", ALPHA);
    l.all_embedded();

    let open = l.e.session.current().expect("open");
    let notes = open.search.embeddable_notes().unwrap().len();
    assert!(notes >= 1);
    assert_eq!(
        l.projector.rebuild(&CancelToken::default()),
        Ok(Rebuilt {
            computed: u32::try_from(notes).unwrap(),
            skipped: 0
        })
    );

    // A close between the reindex's runtime read and the rebuild (Electron's
    // `bindDatabase` refusal): nothing was embedded, so it is no success.
    let cancel = CancelToken::default();
    cancel.cancel();
    assert_eq!(
        l.projector.rebuild(&cancel),
        Err("Projector database is no longer current".to_owned())
    );
}

#[test]
fn a_rebuild_while_indexing_loads_no_model_and_clears_nothing() {
    let mut l = lane();
    let id = l.write("a.md", ALPHA);
    l.embedded(&id);
    l.all_embedded();
    l.service.stop();
    l.until("the model unloaded", |l| !l.service.status().loaded);
    let loads = l.model.loads.load(Ordering::SeqCst);
    l.indexing.store(true, Ordering::SeqCst);

    assert!(l.projector.rebuild(&CancelToken::default()).is_err());
    assert_eq!(
        l.model.loads.load(Ordering::SeqCst),
        loads,
        "a model loaded"
    );
    assert_eq!(l.state(&id).map(|(v, _)| v), Some(6));

    l.forget_note_files();
    assert!(l.projector.rebuild(&CancelToken::default()).is_err());
    assert_eq!(
        l.state(&id).map(|(v, _)| v),
        Some(6),
        "the vectors were cleared"
    );
    assert!(l.head(&id).is_some());
}

#[test]
fn a_reconcile_drops_the_vectors_of_a_note_gone() {
    let mut l = lane();
    let id = l.write("a.md", ALPHA);
    l.embedded(&id);
    l.all_embedded();

    l.forget_note_files();
    l.reconcile();
    assert_eq!(l.state(&id), None);
    assert!(l.head(&id).is_none());
}

#[test]
fn a_reopen_with_unchanged_files_embeds_nothing() {
    let mut l = lane();
    let ids: Vec<String> = [("a.md", ALPHA), ("b.md", BETA)]
        .into_iter()
        .map(|(rel, text)| l.write(rel, text))
        .collect();
    for id in &ids {
        l.embedded(id);
    }
    l.all_embedded();
    let (embeds, loads) = (l.embeds(), l.model.loads.load(Ordering::SeqCst));

    l.e.close();
    l.e.open();
    l.e.facts_until(indexed);
    l.all_embedded();
    assert_eq!(l.embeds(), embeds, "the reopen embedded again");
    assert_eq!(l.model.loads.load(Ordering::SeqCst), loads);
    for id in &ids {
        assert_eq!(l.state(id).map(|(v, _)| v), Some(6));
    }
}

#[test]
fn a_republished_note_with_unchanged_text_runs_no_inference() {
    let mut l = lane();
    let id = l.write("a.md", ALPHA);
    l.embedded(&id);
    l.all_embedded();
    let (embeds, state, head) = (l.embeds(), l.state(&id), l.head(&id));

    l.publish(&id);
    feed::publish(
        &l.e.session,
        ProjectionEvent::NoteTextExtracted {
            note_id: id.clone(),
        },
    );
    l.indexing.store(true, Ordering::SeqCst);
    l.publish(&id);
    l.indexing.store(false, Ordering::SeqCst);
    l.reconcile();
    // The lane runs its events in order: once the later note's vectors are stored, the
    // republished note's events have run.
    let marker = l.write("b.md", BETA);
    l.embedded(&marker);
    l.settled();

    let after: Vec<String> = l.model.embedded.lock().unwrap()[embeds..].to_vec();
    assert!(
        after.iter().all(|text| !text.contains("Alpha")),
        "the unchanged note was embedded again: {after:?}"
    );
    assert!(after.iter().any(|text| text.contains("Beta")), "{after:?}");
    assert_eq!(l.state(&id), state);
    assert_eq!(l.head(&id), head);
}

/// Settings > AI "Rebuild Index" clicked while the open's backfill embeds (#3540 LIVE-23): the
/// backfill stops at its held inference instead of embedding every note first, reports no
/// `complete` (the renderer ends its pass on one), and the reindex answers with its own counts.
#[test]
fn a_rebuild_asked_mid_backfill_cuts_it_and_answers_with_its_counts() {
    let mut l = lane();
    let marker = l.write("marker.md", "Marker holds the lane's place in the feed.\n");
    l.embedded(&marker);
    l.indexing.store(true, Ordering::SeqCst);
    let ids: Vec<String> = [("a.md", ALPHA), ("b.md", BETA), ("c.md", GAMMA)]
        .into_iter()
        .map(|(rel, text)| l.write(rel, text))
        .collect();
    for id in &ids {
        l.owes(id);
    }
    l.settled();
    // The feed publishes facts on its own thread and `settled` skips the embedding lane, so a
    // note's event could still run after indexing stops and embed it as an edit, outside the
    // backfill. The lane runs events in order, and a deletion runs while indexing: once the
    // marker's vectors are gone, every write's event has run and embedded nothing.
    fs::remove_file(l.e.vault.join("marker.md")).unwrap();
    l.e.facts_until(|f| matches!(f, Applied::Removed { path, .. } if path == "marker.md"));
    l.until("the marker's deletion ran", |l| l.head(&marker).is_none());
    // The open's passes may already have reported: on a slow runner its reconcile embeds the
    // `vault_env` probe note, with its own `complete`, before the probe's event does.
    let before = l.progress.lock().unwrap().len();
    let (gate, reached) = l.hold_next();
    l.indexing.store(false, Ordering::SeqCst);
    drain_deferred(&l.e.session, &l.index);
    reached
        .recv_timeout(WAIT)
        .expect("the backfill reached the model");
    let backfill_embeds = l.embeds();

    // `rebuild_named` runs this hook before it waits for the turn the backfill holds
    // (`projection_a_rebuild_tells_its_projector_before_waiting_for_the_turn`); called here
    // first, the release cannot overtake it.
    l.projector.rebuild_asked();
    gate.release();
    let answer = model::reindex(&l.e.session, Some(&l.service));

    let notes =
        l.e.session
            .current()
            .expect("open")
            .search
            .embeddable_notes()
            .unwrap()
            .len();
    assert!(answer.success, "{:?}", answer.error);
    assert_eq!(
        (answer.computed, answer.skipped),
        (u32::try_from(notes).unwrap(), 0)
    );
    let done = |step: &EmbeddingProgress| step.phase == Pass::Complete;
    let progress = l.progress.lock().unwrap()[before..].to_vec();
    assert_eq!(
        progress.iter().filter(|step| done(step)).count(),
        1,
        "only the rebuild completes: {progress:?}"
    );
    assert_eq!(progress.last().map(done), Some(true));
    // Each note is one window plus its similarity input: two inferences.
    assert_eq!(
        l.embeds(),
        backfill_embeds + 2 * ids.len(),
        "the backfill stopped after its held inference"
    );
    l.settled();
    assert!(l.owed().is_empty());
}

#[test]
fn debounced_burst_and_chunk_cache_coalesce_inferences_and_match_rebuild() {
    use std::sync::atomic::AtomicUsize;
    use std::time::Duration;

    use memry_desktop::embedding::download::Abort;
    use memry_desktop::embedding::projector::NoteEmbeddingProjector;
    use memry_desktop::embedding::service::{
        EmbedError, EmbeddingService, Engine, ModelLoader, ModelProgress, Timing,
    };

    struct BatchCountingEngine {
        single_calls: Arc<AtomicUsize>,
        batch_calls: Arc<AtomicUsize>,
        inferences: Arc<AtomicUsize>,
    }

    impl Engine for BatchCountingEngine {
        fn embed_text(&mut self, text: &str) -> Result<Vec<f32>, EmbedError> {
            self.single_calls.fetch_add(1, Ordering::SeqCst);
            self.inferences.fetch_add(1, Ordering::SeqCst);
            Ok(crate::embedding_lane::vector(text))
        }

        fn embed_texts(
            &mut self,
            texts: &[String],
            should_continue: &(dyn Fn() -> bool + Sync),
        ) -> Result<Vec<Vec<f32>>, EmbedError> {
            if !should_continue() {
                return Ok(Vec::new());
            }
            self.batch_calls.fetch_add(1, Ordering::SeqCst);
            self.inferences.fetch_add(texts.len(), Ordering::SeqCst);
            Ok(texts
                .iter()
                .map(|t| crate::embedding_lane::vector(t))
                .collect())
        }
    }

    struct Loader {
        single_calls: Arc<AtomicUsize>,
        batch_calls: Arc<AtomicUsize>,
        inferences: Arc<AtomicUsize>,
    }

    impl ModelLoader for Loader {
        fn load(
            &self,
            _: &Abort,
            _: &(dyn Fn(ModelProgress) + Sync),
        ) -> Result<Box<dyn Engine>, String> {
            Ok(Box::new(BatchCountingEngine {
                single_calls: self.single_calls.clone(),
                batch_calls: self.batch_calls.clone(),
                inferences: self.inferences.clone(),
            }))
        }
        fn downloaded(&self) -> bool {
            true
        }
    }

    assert_eq!(Timing::default().idle_unload, Duration::from_secs(300));

    let dir = tempfile::tempdir().unwrap();
    let vault_dir = dir.path().join("vault");
    fs::create_dir_all(vault_dir.join("notes")).unwrap();
    fs::create_dir_all(dir.path().join("app")).unwrap();
    let cfg = Arc::new(memry_desktop::registry::AppConfig::load(
        dir.path().join("app/memry-config.json"),
    ));
    let session =
        memry_desktop::session::Session::new(memry_desktop::registry::VaultRegistry::new(cfg));
    let open = session
        .open(&vault_dir, memry_desktop::session::OpenSource::Select)
        .unwrap()
        .vault;

    let single_calls = Arc::new(AtomicUsize::new(0));
    let batch_calls = Arc::new(AtomicUsize::new(0));
    let inferences = Arc::new(AtomicUsize::new(0));
    let service = EmbeddingService::new(
        Arc::new(Loader {
            single_calls: single_calls.clone(),
            batch_calls: batch_calls.clone(),
            inferences: inferences.clone(),
        }),
        Arc::new(|_| {}),
        Timing::default(),
    );
    let projector = NoteEmbeddingProjector::new_with_debounce(
        &session,
        service.clone(),
        Arc::new(|_| true),
        Arc::new(|| false),
        Arc::new(|_| {}),
        Duration::from_secs(60),
    );
    let cancel = CancelToken::default();

    // 1) Multi-chunk note: 5 rapid edits coalesce into 1 debounced pass + reuse unchanged chunks.
    let note_id = "burst_long".to_owned();
    let rel = "notes/burst_long.md";
    let mut body = String::from("---\nid: burst_long\ntitle: Burst Long\n---\n# Burst Long\n\n");
    for p in 0..100 {
        body.push_str(&format!(
            "Paragraph {p}: Local-first encrypted notes synchronize CRDT documents across devices while keeping full-text and semantic vector indices up to date without leaking plaintext to servers.\n\n"
        ));
    }
    let npath = open.path.join(rel);
    fs::write(&npath, &body).unwrap();
    open.vault
        .db_handle()
        .call_blocking({
            let id = note_id.clone();
            move |conn| {
                conn.execute(
                    "INSERT OR REPLACE INTO note_files (note_id, path, file_type, file_size, content_hash, indexed_at)
                     VALUES (?1, 'notes/burst_long.md', 'markdown', 20000, 'h0', 1700000000000)",
                    [id],
                )
                .unwrap();
                Ok::<_, memry_core::api::errors::StorageError>(())
            }
        })
        .unwrap();

    projector.reconcile(&cancel).unwrap();
    let init_infs = inferences.swap(0, Ordering::SeqCst);
    assert!(init_infs >= 6, "20 KB note has >=5 chunks + similarity");
    batch_calls.store(0, Ordering::SeqCst);

    for k in 0..5 {
        body.push_str(&format!(" edit{k}"));
        fs::write(&npath, &body).unwrap();
        let evt = ProjectionEvent::NoteFileChanged {
            note_id: note_id.clone(),
        };
        projector.published(&evt);
        projector.project(&evt, &cancel).unwrap();
    }
    assert_eq!(
        inferences.load(Ordering::SeqCst),
        0,
        "edits inside debounce window do not run inference yet"
    );
    projector.flush_pending(&cancel);
    let burst_infs = inferences.swap(0, Ordering::SeqCst);
    assert!(
        burst_infs <= 2,
        "expected <=2 inferences (changed chunk + optional similarity), got {burst_infs}"
    );
    assert_eq!(batch_calls.load(Ordering::SeqCst), 1);

    // Vectors stored via chunk cache must be bit-identical to a fresh cold rebuild.
    let read_head = |id: &str| -> Vec<u8> {
        let id = id.to_owned();
        open.search
            .index_handle()
            .read_blocking(move |conn| {
                conn.query_row(
                    "SELECT embedding FROM vec_notes WHERE note_id = ?1",
                    [id],
                    |row| row.get(0),
                )
                .map_err(|e| memry_core::api::errors::StorageError::Failed {
                    what: e.to_string(),
                })
            })
            .unwrap()
    };
    let head_before = read_head(&note_id);
    projector.rebuild(&cancel).unwrap();
    let head_after = read_head(&note_id);
    assert_eq!(head_before, head_after, "cached vectors must match rebuild");

    // 2) Batched backfill: 64 distinct notes (128 texts) execute in <= 5 batch IPC calls.
    open.vault
        .db_handle()
        .call_blocking(|conn| {
            conn.execute("DELETE FROM note_files", []).unwrap();
            Ok::<_, memry_core::api::errors::StorageError>(())
        })
        .unwrap();
    let mut rows = Vec::new();
    for i in 0..64 {
        let id = format!("batch_note_{i:03}");
        let path = format!("notes/{id}.md");
        let text = format!(
            "---\nid: {id}\ntitle: Batch Note {i}\n---\nUnique body content for batch note number {i} with enough words.\n"
        );
        fs::write(open.path.join(&path), &text).unwrap();
        rows.push((id, path));
    }
    open.vault
        .db_handle()
        .call_blocking(move |conn| {
            let tx = conn.unchecked_transaction().unwrap();
            for (id, path) in rows {
                tx.execute(
                    "INSERT INTO note_files (note_id, path, file_type, file_size, content_hash, indexed_at)
                     VALUES (?1, ?2, 'markdown', 120, 'hb', 1700000000000)",
                    [id, path],
                )
                .unwrap();
            }
            tx.commit().unwrap();
            Ok::<_, memry_core::api::errors::StorageError>(())
        })
        .unwrap();

    batch_calls.store(0, Ordering::SeqCst);
    single_calls.store(0, Ordering::SeqCst);
    inferences.store(0, Ordering::SeqCst);
    projector.reconcile(&cancel).unwrap();
    assert_eq!(open.search.note_embedding_count().unwrap(), 64);
    assert_eq!(single_calls.load(Ordering::SeqCst), 0);
    assert!(
        batch_calls.load(Ordering::SeqCst) <= 9,
        "64 notes (128 texts) should batch into <=9 calls at batch size 16, got {}",
        batch_calls.load(Ordering::SeqCst)
    );
    service.stop();
    session.close();
}

/// Regression: an in-flight `flush_debounced` yields promptly when `rebuild` starts, and `rebuild`
/// clears the chunk cache only AFTER acquiring `embed_turn` so it never reuses vectors written by
/// the yielding flush.
#[test]
fn rebuild_yields_in_flight_debounced_flush_and_clears_cache_under_lock() {
    use memry_desktop::embedding::download::Abort;
    use memry_desktop::embedding::projector::NoteEmbeddingProjector;
    use memry_desktop::embedding::service::{
        EMBEDDING_DIMENSION, EmbedError, EmbeddingService, Engine, ModelLoader, ModelProgress,
        Timing,
    };
    use std::sync::Barrier;
    use std::sync::atomic::{AtomicBool, AtomicUsize};
    use std::time::Duration;

    struct GatedEngine {
        first_hit: Arc<AtomicBool>,
        entered: Arc<Barrier>,
        release: Arc<Barrier>,
        calls: Arc<AtomicUsize>,
    }
    impl Engine for GatedEngine {
        fn embed_text(&mut self, text: &str) -> Result<Vec<f32>, EmbedError> {
            let n = self.calls.fetch_add(1, Ordering::SeqCst);
            if !self.first_hit.swap(true, Ordering::SeqCst) {
                self.entered.wait();
                self.release.wait();
            }
            let tag = (n + 1) as f32 + (text.len() % 7) as f32;
            Ok(vec![tag; EMBEDDING_DIMENSION])
        }
    }
    struct GatedLoader {
        first_hit: Arc<AtomicBool>,
        entered: Arc<Barrier>,
        release: Arc<Barrier>,
        calls: Arc<AtomicUsize>,
    }
    impl ModelLoader for GatedLoader {
        fn load(
            &self,
            _: &Abort,
            _: &(dyn Fn(ModelProgress) + Sync),
        ) -> Result<Box<dyn Engine>, String> {
            Ok(Box::new(GatedEngine {
                first_hit: self.first_hit.clone(),
                entered: self.entered.clone(),
                release: self.release.clone(),
                calls: self.calls.clone(),
            }))
        }
        fn downloaded(&self) -> bool {
            true
        }
    }

    let dir = tempfile::tempdir().unwrap();
    let vault_dir = dir.path().join("vault");
    fs::create_dir_all(vault_dir.join("notes")).unwrap();
    fs::create_dir_all(dir.path().join("app")).unwrap();
    let cfg = Arc::new(memry_desktop::registry::AppConfig::load(
        dir.path().join("app/memry-config.json"),
    ));
    let session =
        memry_desktop::session::Session::new(memry_desktop::registry::VaultRegistry::new(cfg));
    let open = session
        .open(&vault_dir, memry_desktop::session::OpenSource::Select)
        .unwrap()
        .vault;

    let note_id = "rebuild_race_note".to_owned();
    let rel = format!("notes/{note_id}.md");
    fs::write(
        open.path.join(&rel),
        format!("---\nid: {note_id}\ntitle: Race\n---\nBody text for rebuild race test.\n"),
    )
    .unwrap();
    open.vault
        .db_handle()
        .call_blocking({
            let id = note_id.clone();
            let rel = rel.clone();
            move |conn| {
                conn.execute(
                    "INSERT INTO note_files (note_id, path, file_type, file_size, content_hash, indexed_at)
                     VALUES (?1, ?2, 'markdown', 80, 'hrace', 1700000000000)",
                    [id, rel],
                )
                .unwrap();
                Ok::<_, memry_core::api::errors::StorageError>(())
            }
        })
        .unwrap();

    let entered = Arc::new(Barrier::new(2));
    let release = Arc::new(Barrier::new(2));
    let calls = Arc::new(AtomicUsize::new(0));
    let service = EmbeddingService::new(
        Arc::new(GatedLoader {
            first_hit: Arc::new(AtomicBool::new(false)),
            entered: entered.clone(),
            release: release.clone(),
            calls: calls.clone(),
        }),
        Arc::new(|_| {}),
        Timing::default(),
    );
    let projector = NoteEmbeddingProjector::new_with_debounce(
        &session,
        service.clone(),
        Arc::new(|_| true),
        Arc::new(|| false),
        Arc::new(|_| {}),
        Duration::from_millis(20),
    );
    let cancel = CancelToken::default();

    let evt = ProjectionEvent::NoteFileChanged {
        note_id: note_id.clone(),
    };
    projector.published(&evt);
    projector.project(&evt, &cancel).unwrap();

    // Wait until the debounced flush enters its first inference (holding `embed_turn`).
    entered.wait();
    let rebuild_proj = projector.clone();
    let rebuild_cancel = cancel.clone();
    let rebuild_thread = std::thread::spawn(move || rebuild_proj.rebuild(&rebuild_cancel));
    // Give `rebuild` a moment to set `rebuild_waiting` and block on `embed_turn`, then release.
    std::thread::sleep(Duration::from_millis(20));
    release.wait();

    let rebuilt = rebuild_thread
        .join()
        .unwrap()
        .expect("rebuild must succeed");
    assert_eq!(rebuilt.computed, 1);
    // Flush ran 1 inference before yielding; rebuild cleared the cache AFTER taking `embed_turn`,
    // so rebuild had to run fresh inferences for both chunk + similarity (>= 3 total calls).
    assert!(
        calls.load(Ordering::SeqCst) >= 3,
        "rebuild reused cached vector from yielding debounced flush (total calls={})",
        calls.load(Ordering::SeqCst)
    );

    service.stop();
    session.close();
}

/// Regression: `Session::close` joins the tracked debounce thread before recording held vault
/// refs, so an immediate reopen of the same vault never fails with `SessionError::Held`.
#[test]
fn closing_session_joins_debounce_thread_so_reopen_never_holds_vault() {
    use memry_desktop::embedding::download::Abort;
    use memry_desktop::embedding::projector::NoteEmbeddingProjector;
    use memry_desktop::embedding::service::{
        EMBEDDING_DIMENSION, EmbedError, EmbeddingService, Engine, ModelLoader, ModelProgress,
        Timing,
    };
    use std::sync::Barrier;
    use std::time::Duration;

    struct SlowEngine {
        entered: Arc<Barrier>,
        release: Arc<Barrier>,
    }
    impl Engine for SlowEngine {
        fn embed_text(&mut self, _: &str) -> Result<Vec<f32>, EmbedError> {
            self.entered.wait();
            self.release.wait();
            Ok(vec![0.25; EMBEDDING_DIMENSION])
        }
    }
    struct SlowLoader {
        entered: Arc<Barrier>,
        release: Arc<Barrier>,
    }
    impl ModelLoader for SlowLoader {
        fn load(
            &self,
            _: &Abort,
            _: &(dyn Fn(ModelProgress) + Sync),
        ) -> Result<Box<dyn Engine>, String> {
            Ok(Box::new(SlowEngine {
                entered: self.entered.clone(),
                release: self.release.clone(),
            }))
        }
        fn downloaded(&self) -> bool {
            true
        }
    }

    let dir = tempfile::tempdir().unwrap();
    let vault_dir = dir.path().join("vault");
    fs::create_dir_all(vault_dir.join("notes")).unwrap();
    fs::create_dir_all(dir.path().join("app")).unwrap();
    let cfg = Arc::new(memry_desktop::registry::AppConfig::load(
        dir.path().join("app/memry-config.json"),
    ));
    let session =
        memry_desktop::session::Session::new(memry_desktop::registry::VaultRegistry::new(cfg));
    let open = session
        .open(&vault_dir, memry_desktop::session::OpenSource::Select)
        .unwrap()
        .vault;

    let note_id = "close_join_note".to_owned();
    let rel = format!("notes/{note_id}.md");
    fs::write(
        open.path.join(&rel),
        format!("---\nid: {note_id}\ntitle: Close Join\n---\nBody text for close join test.\n"),
    )
    .unwrap();
    open.vault
        .db_handle()
        .call_blocking({
            let id = note_id.clone();
            let rel = rel.clone();
            move |conn| {
                conn.execute(
                    "INSERT INTO note_files (note_id, path, file_type, file_size, content_hash, indexed_at)
                     VALUES (?1, ?2, 'markdown', 80, 'hclose', 1700000000000)",
                    [id, rel],
                )
                .unwrap();
                Ok::<_, memry_core::api::errors::StorageError>(())
            }
        })
        .unwrap();

    let entered = Arc::new(Barrier::new(2));
    let release = Arc::new(Barrier::new(2));
    let service = EmbeddingService::new(
        Arc::new(SlowLoader {
            entered: entered.clone(),
            release: release.clone(),
        }),
        Arc::new(|_| {}),
        Timing::default(),
    );
    let projector = NoteEmbeddingProjector::new_with_debounce(
        &session,
        service.clone(),
        Arc::new(|_| true),
        Arc::new(|| false),
        Arc::new(|_| {}),
        Duration::from_millis(20),
    );
    let cancel = session.projections().unwrap().cancel_token();
    drop(open);

    let evt = ProjectionEvent::NoteFileChanged { note_id };
    projector.published(&evt);
    projector.project(&evt, &cancel).unwrap();

    // Debounce thread is now actively holding a cloned `OpenVault` inside `flush_debounced`.
    entered.wait();
    let release_after_close = std::thread::spawn({
        let release = release.clone();
        move || {
            std::thread::sleep(Duration::from_millis(30));
            release.wait();
        }
    });
    session.close();
    release_after_close.join().unwrap();

    // Immediate reopen must succeed (no `SessionError::Held` from a lingering debounce thread).
    let reopened = session.open(&vault_dir, memry_desktop::session::OpenSource::Select);
    assert!(
        reopened.is_ok(),
        "reopen failed after close (debounce thread held OpenVault): {:?}",
        reopened.err()
    );
    service.stop();
    session.close();
}

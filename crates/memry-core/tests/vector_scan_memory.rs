//! Streaming `VectorStore::scan_each` + `semantic::nearest_in` keeps peak Rust
//! heap bounded by `NEIGHBOURS` (30) regardless of vault size, instead of
//! materializing every vector row (~99 MiB at 15,000 notes / 45,000 windows).
//!
//! Own test binary because it installs a global allocator.

use std::alloc::{GlobalAlloc, Layout, System};
use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};

use memry_core::domain::search::semantic::{NEIGHBOURS, QUERY_FLOOR, SemanticHit, nearest_in};
use memry_core::semantic::{DIMENSION, Vector, truncate_renormalize};
use memry_core::storage::vector_db::{self, NoteState, VectorBytes, VectorStore};

struct Counting;

static LIVE: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);

fn grew(by: usize) {
    let live = LIVE.fetch_add(by, Ordering::Relaxed) + by;
    PEAK.fetch_max(live, Ordering::Relaxed);
}

// SAFETY: every call goes to the system allocator unchanged; this only counts sizes.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        // SAFETY: caller's contract for `alloc`, passed on.
        let ptr = unsafe { System.alloc(layout) };
        if !ptr.is_null() {
            grew(layout.size());
        }
        ptr
    }

    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        // SAFETY: caller's contract for `alloc_zeroed`, passed on.
        let ptr = unsafe { System.alloc_zeroed(layout) };
        if !ptr.is_null() {
            grew(layout.size());
        }
        ptr
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        // SAFETY: caller's contract for `dealloc`, passed on.
        unsafe { System.dealloc(ptr, layout) };
        LIVE.fetch_sub(layout.size(), Ordering::Relaxed);
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        // SAFETY: caller's contract for `realloc`, passed on.
        let moved = unsafe { System.realloc(ptr, layout, new_size) };
        if !moved.is_null() {
            grew(new_size);
            LIVE.fetch_sub(layout.size(), Ordering::Relaxed);
        }
        moved
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

fn query_vec() -> Vector {
    let mut vals = [0.0f32; DIMENSION];
    vals[0] = 1.0;
    truncate_renormalize(&vals).unwrap()
}

fn vec_at(cosine: f32, seed: usize) -> VectorBytes {
    let mut vals = [0.0f32; DIMENSION];
    vals[0] = cosine;
    let rem = (1.0 - cosine * cosine).max(0.0).sqrt();
    vals[1 + (seed % (DIMENSION - 1))] = rem;
    truncate_renormalize(&vals).unwrap().to_le_bytes()
}

/// Reference full-scan oracle with deterministic tie-breaking, used to prove
/// streaming `nearest_in` returns identical top-K hits and scores.
fn oracle_nearest(query: &Vector, rows: &[(String, u32, VectorBytes)]) -> Vec<SemanticHit> {
    let (mut heads, mut chunks) = (Vec::new(), Vec::new());
    for (note_id, window, bytes) in rows {
        let cosine = query.dot(&Vector::from_le_bytes(bytes).unwrap());
        let hit = SemanticHit {
            note_id: note_id.clone(),
            cosine,
        };
        if *window == 0 {
            heads.push(hit);
        } else {
            chunks.push(hit);
        }
    }
    let mut best: HashMap<String, f32> = HashMap::new();
    for class in [&mut heads, &mut chunks] {
        class.sort_by(|a, b| {
            b.cosine
                .total_cmp(&a.cosine)
                .then_with(|| a.note_id.cmp(&b.note_id))
        });
        for hit in class.drain(..).take(NEIGHBOURS) {
            let entry = best.entry(hit.note_id).or_insert(hit.cosine);
            *entry = entry.max(hit.cosine);
        }
    }
    let mut hits: Vec<SemanticHit> = best
        .into_iter()
        .filter(|(_, cosine)| *cosine >= QUERY_FLOOR)
        .map(|(note_id, cosine)| SemanticHit { note_id, cosine })
        .collect();
    hits.sort_by(|a, b| {
        b.cosine
            .total_cmp(&a.cosine)
            .then_with(|| a.note_id.cmp(&b.note_id))
    });
    hits.truncate(NEIGHBOURS);
    hits
}

#[test]
fn scanning_many_vectors_keeps_heap_bounded_and_matches_full_scan() {
    let dir = tempfile::tempdir().unwrap();
    let db = vector_db::open(&dir.path().join("vectors.db"), true)
        .unwrap()
        .unwrap();

    // 4,000 notes x 3 windows = 12,000 vectors (~12.3 MiB raw, ~24+ MiB if
    // collected into Vec). All scores >= QUERY_FLOOR so the heap is exercised
    // on every row (adversarial worst case), including deliberate ties.
    let notes = 4_000usize;
    let mut oracle_rows = Vec::with_capacity(notes * 3);
    db.call_blocking(|conn| {
        let tx = conn.unchecked_transaction().unwrap();
        let store = VectorStore::new(&tx);
        for i in 0..notes {
            let note_id = format!("note-{i:05}");
            let mut vecs = [[0u8; 1024]; 3];
            for (w, slot) in vecs.iter_mut().enumerate() {
                let idx = i * 3 + w;
                let cosine = if idx % 97 == 0 {
                    // Exact tie cluster near the top.
                    0.95
                } else {
                    QUERY_FLOOR + 0.001 + ((idx.wrapping_mul(2654435761) % 2000) as f32) * 0.0001
                };
                *slot = vec_at(cosine, idx);
                oracle_rows.push((note_id.clone(), w as u32, *slot));
            }
            let state = NoteState {
                note_id,
                vector_key: "v1".into(),
                input_version: 1,
                source_key: [1u8; 32],
                window_count: 3,
            };
            store.replace_note(&state, &vecs, 0)?;
        }
        tx.commit().unwrap();
        Ok(())
    })
    .unwrap();

    let query = query_vec();
    let expected = oracle_nearest(&query, &oracle_rows);
    drop(oracle_rows);

    let before = LIVE.load(Ordering::Relaxed);
    PEAK.store(before, Ordering::Relaxed);
    let hits = db
        .read_blocking(|conn| nearest_in(&VectorStore::new(conn), "v1", &query))
        .unwrap();
    let peak = PEAK.load(Ordering::Relaxed).saturating_sub(before);

    assert_eq!(hits.len(), NEIGHBOURS);
    assert_eq!(hits, expected, "streaming nearest_in diverged from oracle");
    // Unbounded Vec collection of 12,000 vectors peaks >16 MiB; streaming
    // top-30 stays well under 256 KiB.
    assert!(
        peak < 256 * 1024,
        "streaming vector scan peaked at {peak} bytes (limit 256 KiB)"
    );
}

//! #3553 Embeddings: a 1000 note vault Electron embedded answers semantic search on the
//! installed core with the notes Electron's own vectors rank first, and the core's embedding
//! reconcile owes nothing for a note Electron left unchanged.

use memry_core::api::vault::Vault as CoreVault;
use memry_core::domain::note_embeddings::{candidates, owed, with_file_text};
use memry_core::storage::import::{DATA_FILE, INDEX_FILE};
use memry_desktop::electron_import::ProfileLock;
use rusqlite::Connection;

use memry_desktop::electron_import::vault_db::{VaultImportInput, stage_vault_import};

use super::docs::folded;
use super::{ELECTRON_DEVICE, Vault, electron_db, electron_profile, staged};

const NOTES: usize = 1000;
const QUERIES: [u64; 3] = [11, 22, 33];
const TOP: usize = 5;

/// A unit vector from a fixed linear congruential sequence.
fn unit(seed: u64) -> Vec<f32> {
    let mut state = seed;
    let raw: Vec<f32> = (0..electron_db::VECTOR_WIDTH)
        .map(|_| {
            state = state
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            (state >> 40) as f32 / (1u64 << 24) as f32 * 2.0 - 1.0
        })
        .collect();
    let norm = raw.iter().map(|v| v * v).sum::<f32>().sqrt();
    raw.into_iter().map(|v| v / norm).collect()
}

/// Note `n` lies near query `n % 3`, further out the larger `n`: the nearest notes of each
/// query sit well above the search's similarity floor.
fn note_vector(n: usize) -> Vec<f32> {
    let query = unit(QUERIES[n % QUERIES.len()]);
    let noise = unit(1_000 + n as u64);
    let spread = 0.1 + (n / QUERIES.len()) as f32 * 0.01;
    let raw: Vec<f32> = query
        .iter()
        .zip(&noise)
        .map(|(q, e)| q + spread * e)
        .collect();
    let norm = raw.iter().map(|v| v * v).sum::<f32>().sqrt();
    raw.into_iter().map(|v| v / norm).collect()
}

fn embedded_vault() -> Vault {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    let pair =
        electron_db::create_scaled_pair_with_vectors(&root.join(".memry"), NOTES, note_vector);
    let profile = electron_profile(dir.path());
    let lock = ProfileLock::probe(&profile).unwrap();
    Vault {
        _dir: dir,
        root,
        pair,
        profile,
        lock,
        device_id: Some(ELECTRON_DEVICE),
    }
}

/// The `TOP` nearest `(note_id, cosine)` by sqlite-vec's KNN over Electron's own `vec_notes`.
fn electron_nearest(index: &Connection, query: &[f32]) -> Vec<(String, f64)> {
    let blob: Vec<u8> = query.iter().flat_map(|v| v.to_le_bytes()).collect();
    index
        .prepare(
            "SELECT note_id, distance FROM vec_notes
             WHERE embedding MATCH ?1 AND k = ?2 ORDER BY distance",
        )
        .unwrap()
        .query_map(rusqlite::params![blob, TOP as i64], |row| {
            Ok((row.get(0)?, 1.0 - row.get::<_, f64>(1)?))
        })
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

/// Stages and installs `vault` with the Yjs document of every note, as the orchestrator folds
/// them out of Electron's store, each body the markdown its file holds.
fn import(vault: &Vault) -> memry_desktop::electron_import::vault_db::VaultStageReport {
    let docs = (0..NOTES)
        .map(|n| {
            let id = format!("scale{n:07}");
            folded(&id, &electron_db::scaled_note_body(n), None)
        })
        .collect();
    let staged = staged(
        stage_vault_import(VaultImportInput {
            docs,
            ..vault.input()
        })
        .unwrap(),
    );
    let report = staged.report().clone();
    staged.install().unwrap();
    report
}

/// One import of the 1000 note vault answers both halves: semantic search ranks as Electron's
/// vectors do, and the embedding reconcile owes nothing.
#[test]
fn an_imported_vault_searches_as_electron_did_and_owes_no_vector() {
    let vault = embedded_vault();
    let report = import(&vault);
    let vectors = &report.tables["index.db/vec_notes"];
    assert_eq!(
        (vectors.source_count, vectors.target_count, vectors.dropped),
        (NOTES as u64, NOTES as u64, 0)
    );

    let source = Connection::open(&vault.pair.index).unwrap();
    let core = CoreVault::open("vault-1".into(), vault.core().display().to_string()).unwrap();
    let search = core.search(None).unwrap();
    for seed in QUERIES {
        let query = unit(seed);
        let expected = electron_nearest(&source, &query);
        assert_eq!(expected.len(), TOP);
        let found: Vec<(String, f64)> = search
            .semantic_note_hits(&query, false)
            .unwrap()
            .into_iter()
            .take(TOP)
            .map(|hit| (hit.id, hit.cosine))
            .collect();
        assert_eq!(
            found.iter().map(|(id, _)| id).collect::<Vec<_>>(),
            expected.iter().map(|(id, _)| id).collect::<Vec<_>>(),
            "query {seed}"
        );
        for ((id, cosine), (_, electron)) in found.iter().zip(&expected) {
            assert!(
                (cosine - electron).abs() < 1e-6,
                "{id}: {cosine} {electron}"
            );
        }
    }

    let core_index = Connection::open(vault.core().join(INDEX_FILE)).unwrap();
    let core_data = Connection::open(vault.core().join(DATA_FILE)).unwrap();
    let notes = with_file_text(&core_index, candidates(&core_data).unwrap()).unwrap();
    assert_eq!(notes.len(), NOTES);
    let owed = owed(&core_index, notes).unwrap();
    assert!(
        owed.is_empty(),
        "{} owed, first {:?}",
        owed.len(),
        owed.first().map(|note| &note.note_id)
    );
}

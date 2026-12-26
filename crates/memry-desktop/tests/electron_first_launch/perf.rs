//! The first-launch perf report (#3554, Performance): the whole run over the fixture profile
//! with its vault grown to 1000 and to 10 000 notes, a Yjs document for half of them, and the
//! embedding model's files in the profile. Prints the time and the process's peak RSS. The
//! budget (1000 notes under 15 s, 10 000 notes under 180 s, peak RSS under 1 GB) is read off the
//! output, not asserted: run
//! `cargo test -p memry-desktop --release --test electron_first_launch perf -- --ignored --nocapture`.

use std::fs;
use std::sync::Arc;
use std::time::Instant;

use memry_core::crdt::DocumentRegistry;
use memry_core::markdown::convert::NoEmbeds;
use memry_core::markdown::convert::api::Converter;
use memry_core::markdown::schema::callout_types::CalloutTypes;
use memry_desktop::electron_import::orchestrator::FirstLaunch;
use memry_desktop::electron_import::report::VaultStatus;

use super::Launch;
use crate::electron_db::{self, ElectronPair};
use crate::electron_profile::ElectronProfileFixture;
use crate::peak_rss::peak_rss_mib;

/// `model_q4.onnx` and its ~174 MB external data file, as transformers.js caches the embedding
/// model (`embeddings-constants.ts` `embeddingModelWeightsPath`).
const MODEL_DIR: &str = "models/transformers/onnx-community/embeddinggemma-2-ONNX/onnx";
const MODEL_FILES: [(&str, usize); 2] = [
    ("model_q4.onnx", 512 << 10),
    ("model_q4.onnx_data", 174 << 20),
];

/// The notes-only fixture with `notes` scaled notes added, `notes / 2` of them with a document
/// in the vault's store, and the model files in the profile.
fn scaled_launch(notes: usize) -> Launch {
    let launch = Launch::notes_only();
    let fixture = &launch.fixture;
    electron_db::add_scaled_notes(
        &ElectronPair {
            data: fixture.data_db(),
            index: fixture.index_db(),
        },
        notes,
    );
    store_documents(fixture, notes / 2);
    let model = fixture.profile.join(MODEL_DIR);
    fs::create_dir_all(&model).unwrap();
    for (name, len) in MODEL_FILES {
        let bytes: Vec<u8> = (0..len).map(|i| (i * 31 % 251) as u8).collect();
        fs::write(model.join(name), bytes).unwrap();
    }
    launch
}

/// Writes the body of scaled notes `0..docs`, seeded from the markdown under each note's
/// frontmatter as Electron's `seedFromMarkdown` does, as one update each into the fixture's
/// per-vault store.
fn store_documents(fixture: &ElectronProfileFixture, docs: usize) {
    let store = fixture
        .profile
        .join("crdt-stores")
        .join(&fixture.expected.vault_uuid);
    let converter = Converter::new(CalloutTypes::new([]));
    let registry = DocumentRegistry::new("electron-perf", Arc::new(|_: &str, _: &[u8]| {}));
    let mut db = rusty_leveldb::DB::open(&store, rusty_leveldb::Options::default()).unwrap();
    for n in 0..docs {
        let id = format!("scale{n:07}");
        let document = registry.get_or_open(&id).unwrap();
        let path = format!("notes/Note {n}.md");
        assert!(converter.seed_body(
            &document,
            &electron_db::scaled_note_body(n),
            Some(&path),
            None,
            &NoEmbeds
        ));
        db.put(&update_key(&id), &document.encode_state().unwrap())
            .unwrap();
        registry.release(&id);
    }
    db.flush().unwrap();
    db.close().unwrap();
    drop(db);
    // Process state a closed classic-level store does not leave behind either.
    for name in ["LOCK", "LOG", "LOG.old"] {
        let path = store.join(name);
        if path.exists() {
            fs::remove_file(path).unwrap();
        }
    }
}

/// y-leveldb's key of a document's first update: `["v1", doc, "update", 0]`, a string as 0x00, a
/// varuint length and UTF-8, a number as 0x01 and a big-endian u32.
fn update_key(doc: &str) -> Vec<u8> {
    let mut key = Vec::new();
    for part in ["v1", doc, "update"] {
        key.push(0);
        key.push(u8::try_from(part.len()).unwrap());
        key.extend_from_slice(part.as_bytes());
    }
    key.push(1);
    key.extend_from_slice(&0_u32.to_be_bytes());
    key
}

#[test]
#[ignore = "a measurement; see the module doc"]
fn electron_first_launch_perf_report() {
    for notes in [1_000, 10_000] {
        let launch = scaled_launch(notes);
        let fixture_notes = launch.fixture.expected.notes.len();
        let start = Instant::now();
        let outcome = launch.run();
        let elapsed = start.elapsed();
        let report = match outcome {
            Ok(FirstLaunch::Migrated(report)) => report,
            other => panic!("not migrated: {other:?}"),
        };
        let vault = &report.vaults[0];
        assert_eq!(vault.status, VaultStatus::Imported);
        assert_eq!(vault.checks_passed, [1, 2, 3, 4, 5, 6, 7, 8]);
        assert_eq!(
            vault.prep.as_ref().unwrap()["fold"]["docs"],
            notes / 2 + fixture_notes,
            "documents folded"
        );
        let rows = &vault.stage.as_ref().unwrap()["tables"]["data.db/note_metadata"];
        assert_eq!(rows["targetCount"], notes + fixture_notes, "notes staged");
        for (name, len) in MODEL_FILES {
            let copied = launch.data().join(MODEL_DIR).join(name);
            assert_eq!(fs::metadata(copied).unwrap().len(), len as u64, "{name}");
        }
        println!(
            "electron first launch perf: {notes} notes, {} documents in {:.2} s, peak RSS {}",
            notes / 2,
            elapsed.as_secs_f64(),
            peak_rss_mib()
        );
    }
}

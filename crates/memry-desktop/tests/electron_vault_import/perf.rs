//! The import perf report (#3553, Performance): stages and installs a generated 1000 and
//! 10 000 note Electron pair and prints the time and the process's peak RSS. The budget
//! (under 120 s and 1 GB for 10 000 notes) is read off the output, not asserted: run
//! `cargo test -p memry-desktop --release --test electron_vault_import perf -- --ignored --nocapture`.

use std::time::Instant;

use super::{Vault, electron_db, electron_profile, import, peak_rss::peak_rss_mib};
use memry_desktop::electron_import::ProfileLock;

fn scaled_vault(notes: usize) -> Vault {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    let pair = electron_db::create_scaled_pair(&root.join(".memry"), notes);
    let profile = electron_profile(dir.path());
    let lock = ProfileLock::probe(&profile).unwrap();
    Vault {
        _dir: dir,
        root,
        pair,
        profile,
        lock,
        device_id: Some(super::ELECTRON_DEVICE),
    }
}

#[test]
#[ignore = "a measurement; see the module doc"]
fn electron_import_perf_report() {
    for notes in [1_000, 10_000] {
        let vault = scaled_vault(notes);
        let start = Instant::now();
        let report = import(&vault);
        let elapsed = start.elapsed();
        let rows = &report.tables["data.db/note_metadata"];
        assert_eq!(
            (rows.source_count, rows.target_count, rows.dropped),
            (notes as u64, notes as u64, 0)
        );
        println!(
            "electron import perf: {notes} notes in {:.2} s, peak RSS {}",
            elapsed.as_secs_f64(),
            peak_rss_mib()
        );
    }
}

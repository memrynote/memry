//! The recovery-phrase restore budget (#3536 Acceptance, box B102). Ignored by default because
//! the number means something in a release build only:
//!
//! `cargo test -p memry-core --release --test argon_perf -- --ignored --nocapture`
//!
//! Budget, release build on an Apple M1: a phrase to its master key (the BIP-39 seed, then
//! Argon2id at 64 MiB and three passes, what `link_via_recovery` runs on `spawn_blocking`) in
//! under 2 s, median of 5. The test prints the median and the slowest run and only reports a
//! miss; `MEMRY_PERF_ENFORCE=1` turns a miss into a failure, and `MEMRY_PERF_FACTOR` scales the
//! budget for slower runners. The renderer's frame gap during the same derivation is measured by
//! `apps/desktop-tauri/e2e/specs/sync/recovery-frame-gap.e2e.ts`.

use std::time::{Duration, Instant};

use memry_core::crypto::{keys, recovery};

const BUDGET_MS: f64 = 2000.0;
const RUNS: usize = 5;

#[test]
#[ignore = "timing: run in a release build, see the module docs"]
fn argon_restore_budget() {
    let phrase = recovery::generate_phrase();
    let salt = keys::generate_kdf_salt();
    let mut times: Vec<Duration> = (0..RUNS)
        .map(|_| {
            let started = Instant::now();
            let seed = recovery::phrase_to_seed(&phrase).expect("a generated phrase is valid");
            let master = keys::derive_master_key(seed.as_slice(), &salt).expect("derived");
            let elapsed = started.elapsed();
            assert_eq!(master.len(), 32);
            elapsed
        })
        .collect();
    times.sort();
    let median = times[RUNS / 2];
    let slowest = times[RUNS - 1];
    println!("phrase to master key: median {median:?}, slowest {slowest:?} ({RUNS} runs)");

    let factor: f64 = std::env::var("MEMRY_PERF_FACTOR")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(1.0);
    let miss = (median.as_secs_f64() * 1000.0 > BUDGET_MS * factor)
        .then(|| format!("median {median:?} over {BUDGET_MS} ms x {factor}"));
    if std::env::var("MEMRY_PERF_ENFORCE").is_ok_and(|v| v == "1") {
        assert!(miss.is_none(), "{}", miss.unwrap_or_default());
    } else if let Some(miss) = miss {
        println!("over budget (not enforced): {miss}");
    }
}

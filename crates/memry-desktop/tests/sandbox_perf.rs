//! Sandbox generation time (#3549, "Performance": sandbox generation completes in under 5 s).
//! A measurement, not a test: it prints and asserts no time.
//!
//! ```text
//! cargo test -p memry-desktop --release --test sandbox_perf -- --ignored --nocapture
//! ```
//!
//! Each sample is `SandboxGenerator::ensure` into a new, empty user-data folder, the app's first
//! generation (`vault_prepare_sandbox`): the template load, the replay of every manifest row
//! with dates rebased to today, the asset copy and the marker write. The first sample warms the
//! page cache and is left out.

#[path = "device_key/mod.rs"]
mod device_key;

use std::path::PathBuf;
use std::time::{Duration, Instant};

use memry_desktop::sandbox::{SandboxGenerator, marker};

const SAMPLES: usize = 30;
/// The issue's budget, printed next to the numbers and never enforced.
const BUDGET: Duration = Duration::from_secs(5);

fn generate_once() -> Duration {
    let crate_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let user_data = tempfile::tempdir().unwrap();
    let generator = SandboxGenerator::new(
        user_data.path().to_owned(),
        "1.0.0".to_owned(),
        crate_dir.join("resources/sandbox"),
        crate_dir.join("../../apps/cli/src/sandbox/assets"),
        device_key::with_device_key(),
    );
    let started = Instant::now();
    generator.ensure(false).unwrap();
    let elapsed = started.elapsed();
    assert_eq!(
        marker::generated_version(user_data.path()).as_deref(),
        Some("1.0.0")
    );
    elapsed
}

/// The `quantile`th percentile, nearest rank.
fn percentile(sorted: &[Duration], quantile: usize) -> Duration {
    sorted[(sorted.len() * quantile).div_ceil(100).max(1) - 1]
}

#[test]
#[ignore = "a measurement of sandbox generation; see the module doc"]
fn sandbox_generate_perf_report() {
    let warm_up = generate_once();
    let mut samples: Vec<Duration> = (0..SAMPLES).map(|_| generate_once()).collect();
    samples.sort();
    eprintln!(
        "sandbox_perf: {SAMPLES} generations (warm-up {warm_up:?} excluded, budget {BUDGET:?}); \
         min {:?}, p50 {:?}, p95 {:?}, max {:?}",
        samples[0],
        percentile(&samples, 50),
        percentile(&samples, 95),
        percentile(&samples, 100),
    );
}

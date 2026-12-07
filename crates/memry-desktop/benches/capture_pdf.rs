//! `/capture` with a 16 MiB PDF (Step 27, #3544: "returns in under 500 ms on an M1"), sent by a
//! paired extension over a real loopback socket to the capture server in a session with a temp
//! vault open. Each call is timed from the first request byte to the whole 200 answer: the body's
//! read and parse, the PDF's decode and write under `attachments/inbox/<id>/`, and the inbox row.
//! Then `Search::refresh_inbox_item`, the `fts_inbox` write an inbox edit makes, is timed for the
//! new capture. The server answers before that write: an extension capture reaches `fts_inbox` at
//! the next index pass. No folder is asked for, as the app's capture server has no filer yet.
//!
//! `cargo bench -p memry-desktop --bench capture_pdf`.

#[path = "../tests/device_key/mod.rs"]
mod device_key;
// The bench drives the server through the socket tests' own harness and uses part of it.
#[allow(dead_code)]
#[path = "../tests/capture_support/mod.rs"]
mod capture_support;

use std::time::{Duration, Instant};

use base64::Engine;
use capture_support::{CHROME, article, env, req, runtime};
use memry_core::api::errors::StorageError;
use serde_json::json;

const PDF_BYTES: usize = 16 * 1024 * 1024;
const CAPTURES: usize = 10;

/// A PDF header and deterministic filler, so every run sends the same bytes.
fn pdf() -> Vec<u8> {
    let mut bytes = b"%PDF-1.7\n".to_vec();
    let mut state: u32 = 0x9e37_79b9;
    while bytes.len() < PDF_BYTES {
        state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        bytes.push((state >> 24) as u8);
    }
    bytes
}

/// The p50 and p95 of `samples`, nearest rank.
fn percentiles(mut samples: Vec<Duration>) -> (Duration, Duration) {
    samples.sort_unstable();
    let at = |pct: usize| samples[(samples.len() * pct).div_ceil(100).max(1) - 1];
    (at(50), at(95))
}

fn ms(duration: Duration) -> f64 {
    duration.as_secs_f64() * 1000.0
}

fn main() {
    let e = env();
    let data_url = format!(
        "data:application/pdf;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(pdf())
    );
    let open = e.session.current().expect("the open vault");
    let (mut answered, mut indexed) = (Vec::new(), Vec::new());
    let mut body_bytes = 0;
    runtime().block_on(async {
        let server = e.start().await;
        let token = e.paired(CHROME);
        for i in 0..CAPTURES {
            let mut capture = article(&format!("https://example.com/paper-{i}.pdf"));
            capture["mode"] = json!("pdf");
            capture["pdfDataUrl"] = json!(data_url);
            capture["pdfFilename"] = json!(format!("Paper {i}.pdf"));
            let body = capture.to_string();
            body_bytes = body.len();
            let request = req("POST", "/capture").authed(CHROME, &token).body(body);

            let started = Instant::now();
            let resp = request.send(server.port()).await;
            answered.push(started.elapsed());
            assert_eq!(resp.status, 200, "{:?}", resp.body);
            let id = resp.body["itemId"].as_str().expect("itemId").to_owned();

            let search = open.search.clone();
            let refreshed = id.clone();
            let started = Instant::now();
            tokio::task::spawn_blocking(move || search.refresh_inbox_item(&refreshed))
                .await
                .expect("the index task")
                .expect("index the capture");
            indexed.push(started.elapsed());

            let item = open
                .vault
                .inbox(e.store.clone())
                .expect("inbox")
                .get(id.clone())
                .expect("read the capture")
                .expect("the captured item");
            let path = item.attachment_path.expect("the stored pdf");
            let stored = std::fs::metadata(e.vault.join(&path)).expect("the pdf file");
            assert_eq!(stored.len(), PDF_BYTES as u64, "{path}");
            let rows: i64 = open
                .search
                .index_handle()
                .read_blocking(|conn| {
                    conn.query_row(
                        "SELECT count(*) FROM fts_inbox WHERE id = ?1",
                        [&id],
                        |row| row.get(0),
                    )
                    .map_err(|err| StorageError::Failed {
                        what: err.to_string(),
                    })
                })
                .expect("read fts_inbox");
            assert_eq!(rows, 1, "the capture is in fts_inbox");
        }
    });

    println!(
        "\ncapture_pdf: {CAPTURES} captures of a {PDF_BYTES}-byte PDF ({body_bytes}-byte request body), p50 and p95 over every call, the first included"
    );
    println!(
        "{:<24} {:>8} {:>10} {:>10} {:>10}",
        "step", "calls", "p50 ms", "p95 ms", "max ms"
    );
    for (name, samples) in [
        ("capture: request to 200", answered),
        ("capture: fts_inbox write", indexed),
    ] {
        let calls = samples.len();
        let max = samples.iter().copied().max().unwrap_or_default();
        let (p50, p95) = percentiles(samples);
        println!(
            "{name:<24} {calls:>8} {:>10.3} {:>10.3} {:>10.3}",
            ms(p50),
            ms(p95),
            ms(max)
        );
    }
}

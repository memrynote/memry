//! #3558 memry-file-streaming: native scheme service through the last byte, not webview
//! dispatch or media loopback. MB = 1,000,000 bytes; MiB = 1,048,576 bytes.
//! Repeated requests use the same files and range with a warm OS cache, no cache flush.

use std::time::Instant;

use super::*;

struct Probe {
    url: String,
    range: Option<String>,
    content_range: Option<String>,
    expected: Vec<u8>,
}

impl Probe {
    fn new(fx: &Fixture, name: &str, size: usize, start: usize, len: usize) -> Self {
        let path = fx.vault.join("attachments/n1").join(name);
        // Distinct words across the file so a wrong seek or repeated block is visible.
        let mut bytes = vec![0; size];
        for (i, chunk) in bytes.chunks_mut(8).enumerate() {
            let word = (i as u64).wrapping_mul(0x9e37_79b9_7f4a_7c15).to_le_bytes();
            chunk.copy_from_slice(&word[..chunk.len()]);
        }
        fs::write(&path, &bytes).unwrap();
        let end = start + len - 1;
        Self {
            url: Fixture::url(&path),
            range: (start != 0).then(|| format!("bytes={start}-{end}")),
            content_range: (start != 0).then(|| format!("bytes {start}-{end}/{size}")),
            expected: bytes[start..=end].to_vec(),
        }
    }

    fn serve(&self, roots: &Roots) -> Settled {
        let caps = Caps {
            range_chunk: 16 * 1024 * 1024,
            whole_file: 128 * 1024 * 1024,
        };
        serve_file(&self.url, &req(self.range.as_deref()), roots, WINDOWS, caps).settle()
    }

    fn check(&self, response: Settled) {
        let header = |key| {
            response
                .headers
                .iter()
                .find(|(name, _)| *name == key)
                .map(|(_, value)| value.as_str())
        };
        assert_eq!(response.failure, None);
        assert_eq!(
            response.status,
            if self.range.is_some() { 206 } else { 200 }
        );
        assert_eq!(header("Accept-Ranges"), Some("bytes"));
        assert_eq!(header("Content-Range"), self.content_range.as_deref());
        assert_eq!(
            header("Content-Length"),
            Some(self.expected.len().to_string().as_str())
        );
        assert_eq!(response.bytes.len(), self.expected.len());
        assert!(response.bytes == self.expected, "wrong response bytes");
    }
}

#[test]
fn settles_the_full_image_and_an_interior_video_range() {
    let fx = fixture();
    let roots = fx.roots();
    for probe in [
        Probe::new(&fx, "image.png", 4097, 0, 4097),
        Probe::new(&fx, "video.mp4", 8192, 2039, 4096),
    ] {
        probe.check(probe.serve(&roots));
    }
}

#[test]
#[ignore = "report only: run in release with --ignored --nocapture"]
fn memry_file_streaming() {
    let fx = fixture();
    let roots = fx.roots();
    for (metric, probe) in [
        (
            "5 MB image",
            Probe::new(&fx, "image.png", 5_000_000, 0, 5_000_000),
        ),
        (
            "1 MiB range read of a 200 MB video",
            Probe::new(&fx, "video.mp4", 200_000_000, 100_000_003, 1 << 20),
        ),
    ] {
        for _ in 0..5 {
            probe.check(probe.serve(&roots));
        }
        let mut samples = Vec::with_capacity(51);
        for _ in 0..51 {
            let start = Instant::now();
            let response = probe.serve(&roots);
            samples.push(start.elapsed());
            probe.check(response);
        }
        samples.sort_unstable();
        let p50_ms = samples[samples.len() / 2].as_secs_f64() * 1000.0;
        println!(
            "memry-file-streaming: {metric}: p50 {p50_ms:.6} ms, n {}",
            samples.len()
        );
    }
}

//! HTML export streams rendered markup and 48 KiB base64 image chunks directly
//! to a sibling temp file, keeping peak Rust heap bounded regardless of total
//! embedded image size, producing byte-identical HTML, and leaving no partial
//! file behind if a write fails mid-stream.
//!
//! Own test binary because it installs a global allocator.

#[path = "support/peak_memory.rs"]
mod peak_memory;

use std::fs;
use std::io::{self, BufWriter, Write};
use std::path::Path;
use std::sync::atomic::Ordering;

use memry_desktop::export::{ImageSource, inline_export_images, inline_export_images_to_writer};
use memry_desktop::vault::fs_atomic::atomic_write_streamed;
use peak_memory::{LIVE, PEAK};
use sha2::{Digest, Sha256};

fn write_patterned_png(path: &Path, size: usize, seed: u8) {
    let mut f = BufWriter::new(fs::File::create(path).unwrap());
    let mut buf = vec![0u8; 64 * 1024];
    let mut written = 0usize;
    let mut block = 0u32;
    while written < size {
        let take = (size - written).min(buf.len());
        for (i, b) in buf[..take].iter_mut().enumerate() {
            *b = seed
                .wrapping_add((block & 0xff) as u8)
                .wrapping_add(((i * 29) >> 3) as u8);
        }
        f.write_all(&buf[..take]).unwrap();
        written += take;
        block = block.wrapping_add(1);
    }
    f.flush().unwrap();
}

fn sha256_file(path: &Path) -> String {
    let mut f = fs::File::open(path).unwrap();
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let n = io::Read::read(&mut f, &mut buf).unwrap();
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    hex::encode(hasher.finalize())
}

#[test]
fn streaming_html_export_stays_bounded_and_matches_in_memory_output() {
    let vault = tempfile::tempdir().unwrap();
    let out_dir = tempfile::tempdir().unwrap();
    let att_dir = vault.path().join("attachments/note-1");
    fs::create_dir_all(&att_dir).unwrap();

    // 4 x 4 MiB = 16 MiB raw images (~21.3 MiB base64). The old non-streaming
    // inliner peaked at ~6x input (~96 MiB) across by_file, inlined, and String.
    let img_size = 4 * 1024 * 1024;
    let mut html = String::from("<!DOCTYPE html><html><body>");
    for i in 0..4u8 {
        let name = format!("img{i}.png");
        write_patterned_png(&att_dir.join(&name), img_size, i.wrapping_mul(37));
        html.push_str(&format!(
            "<p><img src=\"attachments/note-1/{name}\" alt=\"p{i}\"></p>"
        ));
    }
    // Include a small image named two ways, a repeated large image in single
    // quotes, and a missing image to verify full parity on all branches.
    fs::write(att_dir.join("tiny.png"), [0x89, b'P', b'N', b'G']).unwrap();
    html.push_str(
        "<img src=\"attachments/note-1/tiny.png\">\
         <img src=\"attachments/note-1/./tiny.png\">\
         <img src='attachments/note-1/img0.png'>\
         <img src=\"attachments/note-1/missing.png\"></body></html>",
    );

    let source = ImageSource {
        note_path: Some("Note.md"),
        note_id: Some("note-1"),
        vault_path: Some(vault.path()),
        app_data: None,
    };

    let target = out_dir.path().join("export.html");
    let before = LIVE.load(Ordering::Relaxed);
    PEAK.store(before, Ordering::Relaxed);
    atomic_write_streamed(&target, |writer| {
        inline_export_images_to_writer(&html, source, writer)
    })
    .unwrap();
    let peak = PEAK.load(Ordering::Relaxed).saturating_sub(before);

    // 5 x 4 MiB inlined (img0 twice + img1..3) -> >26 MiB HTML on disk,
    // streamed with <2 MiB peak Rust heap.
    let written_len = fs::metadata(&target).unwrap().len();
    assert!(written_len > 26 * 1024 * 1024, "written_len={written_len}");
    assert!(
        peak < 2 * 1024 * 1024,
        "streaming HTML export peaked at {peak} bytes (limit 2 MiB)"
    );

    // Byte-for-byte parity with the in-memory API.
    let expected = inline_export_images(&html, source);
    let expected_sha = hex::encode(Sha256::digest(expected.as_bytes()));
    assert_eq!(written_len, expected.len() as u64);
    assert_eq!(sha256_file(&target), expected_sha);
}

#[test]
fn mid_write_export_error_leaves_no_partial_or_temp_file() {
    let dir = tempfile::tempdir().unwrap();
    let fresh_target = dir.path().join("fresh.html");
    let existing_target = dir.path().join("existing.html");
    fs::write(&existing_target, b"original-content").unwrap();

    // Case 1: failure writing a brand-new target leaves neither target nor .tmp.
    let err = atomic_write_streamed(&fresh_target, |writer| {
        writer.write_all(b"<html>partial")?;
        writer.flush()?;
        Err(io::Error::new(io::ErrorKind::StorageFull, "disk full"))
    })
    .unwrap_err();
    assert_eq!(err.source.kind(), io::ErrorKind::StorageFull);
    assert!(
        !fresh_target.exists(),
        "partial export file was left behind"
    );

    // Case 2: failure overwriting an existing target preserves original bytes.
    let err = atomic_write_streamed(&existing_target, |writer| {
        writer.write_all(b"<html>corrupted")?;
        writer.flush()?;
        Err(io::Error::new(
            io::ErrorKind::BrokenPipe,
            "write interrupted",
        ))
    })
    .unwrap_err();
    assert_eq!(err.source.kind(), io::ErrorKind::BrokenPipe);
    assert_eq!(fs::read(&existing_target).unwrap(), b"original-content");

    // Case 3: panic mid-write still removes the sibling `.tmp` file.
    let panic_target = dir.path().join("panicked.html");
    let panicked = std::panic::catch_unwind(|| {
        let _ = atomic_write_streamed(&panic_target, |writer| {
            writer.write_all(b"<html>before-panic")?;
            writer.flush()?;
            panic!("simulated mid-write panic");
        });
    });
    assert!(panicked.is_err());
    assert!(!panic_target.exists());

    // No `.tmp` files remain in the output directory.
    let leftovers: Vec<_> = fs::read_dir(dir.path())
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|name| name.ends_with(".tmp"))
        .collect();
    assert!(leftovers.is_empty(), "temp files leaked: {leftovers:?}");
}

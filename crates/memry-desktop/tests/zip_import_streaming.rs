//! The allocator counts the whole process, so this test runs in its own binary.

mod import_support;
#[path = "support/peak_memory.rs"]
mod peak_memory;

use std::fs::File;
use std::io::{self, Read, Write};
use std::sync::atomic::Ordering;

use memry_desktop::import::google_keep::GoogleKeepImporter;
use memry_desktop::import::{ImportContext, ImportInput, Importer};
use tokio_util::sync::CancellationToken;
use zip::write::SimpleFileOptions;

use import_support::{RecordingSink, Timeline, record_progress};
use peak_memory::{LIVE, PEAK};

#[test]
fn keep_imports_a_note_without_buffering_the_archive() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("takeout.zip");
    let mut zip = zip::ZipWriter::new(File::create(&path).unwrap());
    let stored = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    for name in ["Takeout/Keep/a.jpg", "Takeout/Keep/b.jpg"] {
        zip.start_file(name, stored).unwrap();
        io::copy(&mut io::repeat(0).take(16 * 1024 * 1024), &mut zip).unwrap();
    }
    zip.start_file("Takeout/Keep/note.json", stored).unwrap();
    zip.write_all(
        br#"{"title":"Packing","textContent":"Bring a coat",
             "createdTimestampUsec":1609459200000000,"userEditedTimestampUsec":1609459200000000}"#,
    )
    .unwrap();
    let file = zip.finish().unwrap();
    assert!(file.metadata().unwrap().len() >= 32 * 1024 * 1024);
    drop(file);

    let input = ImportInput {
        source_paths: vec![path.to_string_lossy().into_owned()],
        options: None,
    };
    let timeline = Timeline::default();
    let sink = RecordingSink::new(timeline.clone());
    let mut ctx = ImportContext::new(
        "keep",
        CancellationToken::new(),
        Box::new(move |snapshot| record_progress(&timeline, &snapshot)),
    );

    let before = LIVE.load(Ordering::Relaxed);
    PEAK.store(before, Ordering::Relaxed);
    GoogleKeepImporter.run(&input, &mut ctx, &sink).unwrap();
    let peak = PEAK.load(Ordering::Relaxed) - before;

    assert_eq!(ctx.summary().imported, 1);
    let events = sink.timeline.lock().unwrap();
    assert!(events.iter().any(|event| {
        event["op"] == "createNote"
            && event["title"] == "Packing"
            && event["content"] == "Bring a coat"
    }));
    // Room for the directory and note, but less than even one unreferenced asset.
    assert!(peak < 8 * 1024 * 1024, "Keep import peaked at {peak} bytes");
}

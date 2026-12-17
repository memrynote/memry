//! `notes_export_html` after its save dialog (#3551, Design "Performance": under 150 ms for a
//! 5000-word note with 3 images), report only. Each of [`ITERATIONS`] exports is the command's
//! work once the user picked the file (`apps/desktop-tauri/src-tauri/src/commands/export.rs`
//! `export_html`; Electron's `notes-handlers.ts:985-1067`): the note read, rendered by
//! `render_note_as_html`, its images inlined by the image inliner (`NotesService::note_html`)
//! and the file written. It prints p50 and p95 and asserts no time. The PDF row stays with
//! stage D.
//!
//! ```text
//! cargo test -p memry-desktop --release --test editor_perf export_html_perf_report -- --ignored --nocapture
//! ```

use std::fs;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use memry_core::seams::secure_store::SecureStore;
use memry_desktop::notes::export::{ExportWrite, HtmlExport};
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::read;
use memry_desktop::notes::service::NotesService;

use super::vault_env::env;
use super::{print_report, timed};

const ITERATIONS: usize = 200;
const WORDS: usize = 5000;
const IMAGES: usize = 3;
/// Each image's size: a typical pasted screenshot.
const IMAGE_BYTES: usize = 256 * 1024;
const NOTE: &str = "Report.md";
/// Watchdog on the identity reading the note, not a budget.
const READ_WAIT: Duration = Duration::from_secs(60);

/// A note of [`WORDS`] words in paragraphs of 100, with [`IMAGES`] images spread through it.
fn note_markdown() -> String {
    const VOCABULARY: [&str; 10] = [
        "the", "review", "measured", "surface", "default", "layout", "change", "notes", "kept",
        "result",
    ];
    let paragraphs = WORDS / 100;
    let mut text = String::from("# Quarterly report\n\n");
    for p in 0..paragraphs {
        let words: Vec<_> = (0..100).map(|w| VOCABULARY[(p * 100 + w) % 10]).collect();
        text.push_str(&words.join(" "));
        text.push_str(".\n\n");
        if p % (paragraphs / IMAGES) == paragraphs / IMAGES / 2 {
            let k = p / (paragraphs / IMAGES);
            text.push_str(&format!("![Figure {k}](images/figure-{k}.png)\n\n"));
        }
    }
    text
}

#[test]
#[ignore = "timing: run in a release build, see the module docs"]
fn export_html_perf_report() {
    let store: Mutex<Option<Arc<dyn SecureStore>>> = Mutex::new(None);
    let mut e = env(|s| {
        *store.lock().unwrap() = Some(s.clone());
        Some(NotesIdentity::new(s))
    });
    let markdown = note_markdown();
    assert_eq!(markdown.matches("![Figure").count(), IMAGES);
    e.write(NOTE, &markdown);
    fs::create_dir_all(e.vault.join("images")).unwrap();
    for k in 0..IMAGES {
        let mut png = vec![0x89, b'P', b'N', b'G', b'\r', b'\n', 0x1a, b'\n'];
        png.resize(IMAGE_BYTES, u8::try_from(k).unwrap());
        fs::write(e.vault.join(format!("images/figure-{k}.png")), png).unwrap();
    }
    e.open();
    let listed = || e.rows().into_iter().find(|(_, path)| path == NOTE);
    let deadline = Instant::now() + READ_WAIT;
    while listed().is_none() {
        assert!(Instant::now() < deadline, "the note was never read");
        std::thread::sleep(Duration::from_millis(20));
    }
    let (id, _) = listed().expect("the note");
    let store = store.into_inner().unwrap().expect("the store");
    let notes = NotesService::new(e.tier.clone(), store);
    let open = e.session.current().expect("open");
    let app_data = e._dir.path().join("app");
    let target = e._dir.path().join("Report.html");
    let export = HtmlExport {
        include_metadata: true,
        include_properties: false,
        include_comments: false,
        include_task_markers: false,
    };

    let samples = (0..ITERATIONS)
        .map(|_| {
            timed(|| {
                let note = read::get(&open, &id, None)
                    .expect("read")
                    .expect("the note");
                notes
                    .export_html(
                        &open,
                        &note,
                        export,
                        &app_data,
                        &target,
                        ExportWrite::Replace,
                    )
                    .expect("write");
            })
        })
        .collect();
    let html = fs::read_to_string(&target).unwrap();
    assert_eq!(
        html.matches("data:image/png;base64,").count(),
        IMAGES,
        "every image inlined"
    );
    println!("export of {} bytes", html.len());
    print_report("notes_export_html, 5000 words and 3 images", samples, 150.0);
}

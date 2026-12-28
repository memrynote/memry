//! The Markdown importer's throughput row (#3549, "Performance": the 1000-note bench folder
//! imports in under 20 s on an M1). A measurement, not a test: it prints and asserts no time.
//!
//! ```text
//! cargo test -p memry-desktop --release --test watch_perf import_md_perf_report \
//!   -- --ignored --nocapture
//! ```
//!
//! The folder is written into a temp dir: 1000 notes, each with YAML frontmatter (title, tags,
//! a date and a number), two wiki links to its neighbours and one co-located PNG under
//! `images/`. `MarkdownImporter::run` imports it into the recording sink the importer tests
//! share, so the row covers the scan, the frontmatter parse, the asset resolution and each
//! attachment's read, and leaves out the vault write of the production sink. The elapsed time
//! is the whole `run`. A note's time is the gap between two `completed` progress snapshots,
//! which the importer sends after each note it imports (the first gap starts at the snapshot
//! that announces the total).
//!
//! `import_md_core_perf_report` is the same folder through the app's sink (`import_start`'s
//! `CoreSink`) into a vault opened as the app opens it, with the vault tier and its watcher:
//! each note is created in the core and written to its file, each image saved beside it. It
//! times the whole `run` and the sink's `finish` (the last batch of file syncs, as the runner
//! calls it) over 30 new vaults, after one warm-up run that is left out.
//!
//! ```text
//! cargo test -p memry-desktop --release --test watch_perf import_md_core_perf_report \
//!   -- --ignored --nocapture
//! ```

mod tasks;

#[allow(dead_code)] // The shared sink carries every importer's seams; this row uses two.
#[path = "../import_support.rs"]
mod import_support;

use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use memry_desktop::import::core_sink::{CoreSink, ImportInbox};
use memry_desktop::import::markdown::MarkdownImporter;
use memry_desktop::import::task_writes::ImportTaskWrites;
use memry_desktop::import::{ImportContext, ImportInput, ImportSink as _, Importer};
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::service::NotesService;
use memry_desktop::tasks::reminder_service::ReminderService;
use memry_desktop::tasks::service::TasksService;
use tokio_util::sync::CancellationToken;

use crate::vault_env::{env, indexed};
use import_support::{RecordingSink, Timeline};

const NOTES: usize = 1000;
const SAMPLES: usize = 30;
/// The issue's budget, printed next to the number and never enforced.
const BUDGET: Duration = Duration::from_secs(20);
/// A 1x1 PNG.
const PNG: &[u8] = &[
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0xf8, 0xcf, 0xc0, 0xf0,
    0x1f, 0x00, 0x05, 0x00, 0x01, 0xff, 0x89, 0x99, 0x3d, 0x1d, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45,
    0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
];

fn write_folder(root: &Path) {
    std::fs::create_dir_all(root.join("images")).unwrap();
    for n in 0..NOTES {
        let (prev, next) = ((n + NOTES - 1) % NOTES, (n + 1) % NOTES);
        std::fs::write(root.join(format!("images/image-{n:04}.png")), PNG).unwrap();
        std::fs::write(
            root.join(format!("note-{n:04}.md")),
            format!(
                "---\ntitle: Note {n}\ntags: [bench, group-{}]\ncreated: 2026-01-14\n\
                 priority: {}\n---\n\n# Note {n}\n\nSee [[Note {prev}]] and [[Note {next}]].\n\n\
                 ![figure](images/image-{n:04}.png)\n\nA paragraph of body text for note {n}, \
                 long enough to look like a real note's first lines.\n",
                n % 10,
                n % 5
            ),
        )
        .unwrap();
    }
}

/// The `quantile`th percentile, nearest rank.
pub(super) fn percentile(samples: &mut [Duration], quantile: usize) -> Duration {
    samples.sort();
    let rank = (samples.len() * quantile).div_ceil(100).max(1);
    samples[rank - 1]
}

#[test]
#[ignore = "a measurement of the markdown importer; see the module doc"]
fn import_md_perf_report() {
    let dir = tempfile::tempdir().unwrap();
    write_folder(dir.path());
    let input = ImportInput {
        source_paths: vec![dir.path().to_string_lossy().into_owned()],
        options: None,
    };
    let timeline = Timeline::default();
    let sink = RecordingSink::new(Arc::clone(&timeline));
    // When each `completed` count was first reported.
    let marks: Arc<Mutex<Vec<(usize, Instant)>>> = Arc::default();
    let mut ctx = ImportContext::new(
        "import-md-perf",
        CancellationToken::new(),
        Box::new({
            let marks = Arc::clone(&marks);
            move |snapshot| {
                let mut marks = marks.lock().unwrap();
                let last = marks.last().map(|(completed, _)| *completed);
                if snapshot.total > 0 && last != Some(snapshot.completed) {
                    marks.push((snapshot.completed, Instant::now()));
                }
            }
        }),
    );

    let started = Instant::now();
    MarkdownImporter.run(&input, &mut ctx, &sink).unwrap();
    let elapsed = started.elapsed();

    let summary = ctx.summary();
    assert_eq!(summary.imported, NOTES, "{:?}", summary.failed);
    assert_eq!(summary.attachments, NOTES, "every note's image is saved");
    assert!(summary.failed.is_empty(), "{:?}", summary.failed);
    let created = timeline
        .lock()
        .unwrap()
        .iter()
        .filter(|call| call["op"] == "createNote")
        .count();
    assert_eq!(created, NOTES);
    let marks = marks.lock().unwrap();
    assert_eq!(
        marks
            .iter()
            .map(|(completed, _)| *completed)
            .collect::<Vec<_>>(),
        (0..=NOTES).collect::<Vec<_>>(),
        "a snapshot for the total, then one per imported note"
    );
    let mut per_note: Vec<Duration> = marks.windows(2).map(|w| w[1].1 - w[0].1).collect();
    let p50 = percentile(&mut per_note, 50);
    let p95 = percentile(&mut per_note, 95);
    let max = percentile(&mut per_note, 100);
    eprintln!(
        "import_md_perf: {NOTES} notes, {} attachments in {elapsed:?} (budget {BUDGET:?}); \
         per note p50 {p50:?}, p95 {p95:?}, max {max:?}",
        summary.attachments
    );
}

/// The `.md` files under `dir`, outside dot folders.
fn markdown_files(dir: &Path) -> usize {
    std::fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .map(|path| {
            let hidden = path.file_name().unwrap().to_string_lossy().starts_with('.');
            if path.is_dir() && !hidden {
                markdown_files(&path)
            } else {
                usize::from(path.extension().is_some_and(|x| x == "md"))
            }
        })
        .sum()
}

/// One import of `source` into a new vault through `CoreSink`; the vault's setup is not timed.
fn core_import_once(source: &Path) -> Duration {
    let mut store = None;
    let mut e = env(|kept| {
        store = Some(kept.clone());
        Some(NotesIdentity::new(kept))
    });
    e.open();
    e.facts_until(indexed);
    let store = store.unwrap();
    let open = e.session.current().unwrap();
    let writes = ImportTaskWrites::new(
        TasksService::open(&open, store.clone()).unwrap(),
        ReminderService::open(&open, store.clone()),
        |_| {},
    );
    let inbox = ImportInbox {
        inbox: open.vault.inbox(store.clone()).unwrap(),
        jobs: None,
    };
    let sink = CoreSink::new(
        NotesService::new(e.tier.clone(), store),
        open,
        writes,
        inbox,
    );
    let input = ImportInput {
        source_paths: vec![source.to_string_lossy().into_owned()],
        options: None,
    };
    let mut ctx = ImportContext::new(
        "import-md-core-perf",
        CancellationToken::new(),
        Box::new(|_| {}),
    );

    let started = Instant::now();
    MarkdownImporter.run(&input, &mut ctx, &sink).unwrap();
    sink.finish();
    let elapsed = started.elapsed();

    let summary = ctx.summary();
    assert_eq!(summary.imported, NOTES, "{:?}", summary.failed);
    assert_eq!(summary.attachments, NOTES, "every note's image is saved");
    assert_eq!(
        markdown_files(&e.vault),
        NOTES,
        "every note has its file in the vault"
    );
    e.close();
    elapsed
}

#[test]
#[ignore = "a measurement of the markdown import's vault writes; see the module doc"]
fn import_md_core_perf_report() {
    let dir = tempfile::tempdir().unwrap();
    write_folder(dir.path());
    let warm_up = core_import_once(dir.path());
    let mut samples: Vec<Duration> = (0..SAMPLES).map(|_| core_import_once(dir.path())).collect();
    eprintln!(
        "import_md_core_perf: {NOTES} notes, {NOTES} attachments, {SAMPLES} imports \
         (warm-up {warm_up:?} excluded, budget {BUDGET:?}); min {:?}, p50 {:?}, p95 {:?}, max {:?}",
        percentile(&mut samples, 1),
        percentile(&mut samples, 50),
        percentile(&mut samples, 95),
        percentile(&mut samples, 100),
    );
}

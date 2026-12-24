//! The four rows of #3547's "Performance" box that had no measurement, report only: the graph
//! data of the 1000-note bench vault (budget 150 ms; Electron's `getGraphData`,
//! `apps/desktop/src/main/database/queries/graph.ts`), a folder view page of a folder of 5000
//! notes with properties (60 ms; `folder-view-handlers.ts`), the sidebar's canvas list of 2000
//! canvases (20 ms; `listCanvases`, `apps/desktop/src/main/canvas/store.ts`) and a canvas save of
//! a 1 MB scene (40 ms). Each test builds a temp vault the session opens, through the notes
//! identity and the note index or through `CanvasService`, then times the call its command
//! makes. They print p50 and p95 and assert no time; run them one at a time:
//!
//! ```text
//! cargo test -p memry-desktop --release --test editor_perf nav_perf -- --ignored --nocapture --test-threads=1
//! ```

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use memry_core::seams::secure_store::SecureStore;
use memry_desktop::canvas::service::{CanvasCreateInput, CanvasService, CanvasUpdateInput, Update};
use memry_desktop::folder_view::{
    self,
    view::{ListInput, ViewScope},
};
use memry_desktop::graph;
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::index::NoteIndex;
use memry_desktop::session::OpenVault;

use super::index_support::{self, path_of, written_note_text};
use super::vault_env::{Env, env};
use super::{print_report, timed};

const SAMPLES: usize = 200;
/// Watchdog on reading and indexing a generated vault, not a budget.
const INDEXING: Duration = Duration::from_secs(900);
const NOW: i64 = 1_760_000_000_000;

/// A vault whose files the notes identity read and the note index indexed.
struct Indexed {
    e: Env,
    _index: Arc<NoteIndex>,
}

impl Indexed {
    /// `count` files, `file(i)` giving each one's path and text.
    fn new(count: usize, file: impl Fn(usize) -> (String, String)) -> Self {
        let mut e = env(|store| Some(NotesIdentity::new(store)));
        for i in 0..count {
            let (path, text) = file(i);
            e.write(&path, &text);
        }
        let index = NoteIndex::new(e.tier.clone(), |_| {}, |_| {}, |_| {});
        index.register(&e.session);
        e.open();
        let deadline = Instant::now() + INDEXING;
        while e.rows().len() < count || !index_support::all_indexed(&e) {
            let listed = e.rows().len();
            assert!(
                Instant::now() < deadline,
                "{listed} of {count} notes listed"
            );
            std::thread::sleep(Duration::from_millis(100));
        }
        // The task's links and search pass may still be owed once every note is indexed: a
        // reindex returns after a pass that wrote them.
        index.reindex(|_| {}).expect("reindex");
        Self { e, _index: index }
    }

    fn open(&self) -> OpenVault {
        self.e.session.current().expect("open")
    }
}

/// An opened vault with no identity, and its device store, for the canvas rows.
fn canvases() -> (Env, CanvasService) {
    let store: Mutex<Option<Arc<dyn SecureStore>>> = Mutex::new(None);
    let mut e = env(|s| {
        *store.lock().unwrap() = Some(s);
        None
    });
    e.open();
    let store = store.into_inner().unwrap().expect("the store");
    let open = e.session.current().expect("open");
    let canvases = CanvasService::open(&open, store).expect("the canvases");
    (e, canvases)
}

/// An Excalidraw scene of at least `bytes` bytes of rectangles, `version` making it differ.
fn scene_of(bytes: usize, version: usize) -> String {
    let mut elements = Vec::new();
    let mut len = 0;
    while len < bytes {
        let n = elements.len();
        let element = format!(
            r##"{{"id":"el-{n}","type":"rectangle","x":{x},"y":{y},"width":120,"height":80,"angle":0,"strokeColor":"#1e1e1e","backgroundColor":"transparent","fillStyle":"solid","strokeWidth":2,"roughness":1,"opacity":100,"seed":{n},"version":{version},"isDeleted":false}}"##,
            x = (n % 50) * 140,
            y = (n / 50) * 100,
        );
        len += element.len() + 1;
        elements.push(element);
    }
    format!(
        r#"{{"type":"excalidraw","version":2,"source":"memry","elements":[{}],"appState":{{}},"files":{{}}}}"#,
        elements.join(",")
    )
}

#[test]
#[ignore = "timing: run in a release build, see the module docs"]
fn nav_perf_graph_report() {
    const NOTES: usize = 1000;
    let vault = Indexed::new(NOTES, |i| (path_of(i), written_note_text(i)));
    let open = vault.open();
    let graph: serde_json::Value =
        serde_json::from_slice(&graph::graph_json(&open).expect("graph")).unwrap();
    let nodes = graph["nodes"].as_array().map_or(0, Vec::len);
    let edges = graph["edges"].as_array().map_or(0, Vec::len);
    assert!(nodes >= NOTES, "{nodes} nodes");
    // Two wiki links a note (`written_note_text`).
    assert!(edges >= 2 * NOTES, "{edges} edges");
    println!("graph of {nodes} nodes and {edges} edges");
    let samples = (0..SAMPLES)
        .map(|_| {
            timed(|| {
                std::hint::black_box(graph::graph_json(&open).expect("graph"));
            })
        })
        .collect();
    print_report("graph data, 1000-note bench vault", samples, 150.0);
}

#[test]
#[ignore = "timing: run in a release build, see the module docs"]
fn nav_perf_folder_view_report() {
    const NOTES: usize = 5000;
    let vault = Indexed::new(NOTES, |i| {
        (format!("Bench/Note {i}.md"), written_note_text(i))
    });
    let open = vault.open();
    let page = |n: usize| ListInput {
        scope: ViewScope::Folder {
            path: "Bench".to_owned(),
        },
        properties: Some(
            ["status", "priority", "owner", "rating"]
                .map(str::to_owned)
                .to_vec(),
        ),
        limit: None,
        offset: Some(u32::try_from(n * 500 % NOTES).unwrap()),
        rows: None,
    };
    let first = folder_view::list(&open, &page(0), None).expect("page");
    assert!(first.total as usize >= NOTES, "{} rows", first.total);
    let samples = (0..SAMPLES)
        .map(|n| {
            let input = page(n);
            timed(|| {
                std::hint::black_box(folder_view::list(&open, &input, None).expect("page"));
            })
        })
        .collect();
    print_report("folder view page, 5000 notes", samples, 60.0);
}

#[test]
#[ignore = "timing: run in a release build, see the module docs"]
fn nav_perf_canvas_list_report() {
    const CANVASES: usize = 2000;
    let (_e, canvases) = canvases();
    for i in 0..CANVASES {
        let input = CanvasCreateInput {
            title: Some(format!("Canvas {i}")),
            scene: Some(scene_of(0, 1)),
            ..CanvasCreateInput::default()
        };
        canvases.create(&input, NOW + i as i64).expect("create");
    }
    assert_eq!(canvases.list().expect("list").len(), CANVASES);
    let samples = (0..SAMPLES)
        .map(|_| {
            timed(|| {
                std::hint::black_box(canvases.list().expect("list"));
            })
        })
        .collect();
    print_report("sidebar canvas list, 2000 canvases", samples, 20.0);
}

#[test]
#[ignore = "timing: run in a release build, see the module docs"]
fn nav_perf_canvas_save_report() {
    const SCENE: usize = 1024 * 1024;
    let (_e, canvases) = canvases();
    let input = CanvasCreateInput {
        title: Some("Big".to_owned()),
        scene: Some(scene_of(SCENE, 1)),
        ..CanvasCreateInput::default()
    };
    let created = canvases.create(&input, NOW).expect("create").canvas;
    let (id, mut read) = (created.summary.id, created.sha256);
    let mut samples = Vec::with_capacity(SAMPLES);
    for n in 0..SAMPLES {
        let input = CanvasUpdateInput {
            id: id.clone(),
            scene: Some(scene_of(SCENE, n + 2)),
            expected_sha256: read.take(),
            ..CanvasUpdateInput::default()
        };
        let mut saved = None;
        samples.push(timed(|| {
            saved = Some(canvases.update(&input, NOW + 1 + n as i64).expect("save"));
        }));
        match saved {
            Some(Update::Saved {
                sha256,
                conflict_copy: None,
                ..
            }) => read = sha256,
            other => panic!("save {n}: {other:?}"),
        }
    }
    print_report("canvas save, 1 MB scene", samples, 40.0);
}

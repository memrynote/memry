//! Query latency over a large vault, replacing `apps/desktop/scripts/sqlite-memory-benchmark.ts`
//! (Step 40, #3557): 15,000 notes (1,500 of them journal days), 5,000 tasks and 5,000 inbox items
//! written through a session wired as the app wires it (vault tier, notes identity, note index),
//! then the grouped full-text search, the Tasks page's `all` view, the inbox list, the inbox
//! search and Electron's two 100-row queries, each with its p50 and p95.
//!
//! The inbox holds 5,000 items, the size of #3544's "inbox search over 5000 items under 30 ms"
//! budget. Electron's benchmark seeded 2,000 (`apps/docs/src/architecture/local-storage.md:722`),
//! so the rows compared with its p50 read a larger inbox than Electron's did.
//!
//! The two search rows run Electron's `searchAll` workload
//! (`apps/desktop/scripts/sqlite-memory-benchmark.ts:206-276,412-443`), which `perf/budgets.json`
//! compares them with: limit 20, no filter, no semantic leg, and a query whose words sit side by
//! side in one row in five of each type and in no other row. That is 3,000 `fts_notes` matches
//! (1,500 notes and every journal day, which are every tenth row there), 1,000 tasks and 1,000
//! inbox items. The notes here are about 1 KB of markdown each, against Electron's 120-character
//! rows.
//!
//! `tasks: list 100` and `inbox: list 100` are the queries Electron's benchmark times
//! (`apps/desktop/scripts/sqlite-memory-benchmark.ts:445-453`) over the same corpus
//! (`apps/docs/src/architecture/local-storage.md:759-769`), so `perf/budgets.json` compares their
//! p50 with Electron's. `tasks: all view` and `inbox: list` load every record and have no Electron
//! counterpart.
//!
//! `inbox: search` is the search's inbox group alone (`fts_inbox`, limit 20, the one-word query
//! with 1,000 matches), timed against #3544's 30 ms budget.
//!
//! `vector: k=30` is the nearest-neighbour read of the semantic search leg (`storage::vec::nearest`
//! over `vec_notes`, `NEIGHBOURS` = 30) over 10,000 seeded vectors, with a fixed query vector: no
//! text model is loaded. The vectors are `EMBEDDING_DIMENSION` (256) wide, the only width vec0
//! stores. Its budget in `perf/budgets.json` is #3540's "k = 30 vector search under 10 ms", not
//! Electron's `vectorKnn` p50: that read k = 5 over 250 vectors
//! (`apps/desktop/scripts/sqlite-memory-benchmark.ts:270-276,455-462`), a different workload.
//!
//! `graph: data` is the whole-vault graph read of the graph view (`Search::graph_data`, Step 30,
//! #3547): every note and journal day, tag, task, project and wiki link of the corpus. Its budget
//! in `perf/budgets.json` is Electron's `getGraphData` p50
//! (`apps/desktop/scripts/sqlite-memory-benchmark.ts:444`,
//! `apps/docs/src/architecture/local-storage.md:732`) times 1.25. Like Electron's row it times the
//! query and not the JSON the `graph_data` command sends.
//!
//! `cargo bench -p memry-desktop --bench vault_queries` (root: `pnpm bench:queries`).

#[path = "../tests/device_key/mod.rs"]
mod device_key;

use std::hint::black_box;
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use criterion::Criterion;
use memry_core::api::errors::StorageError;
use memry_core::api::projects::ProjectDraft;
use memry_core::api::task_store::TaskStore;
use memry_core::api::tasks::TaskViewQuery;
use memry_core::api::tasks_write::NewTaskInput;
use memry_core::domain::graph::NodeKind;
use memry_core::domain::search::grouped::GroupedQuery;
use memry_core::domain::search::semantic::NEIGHBOURS;
use memry_core::domain::search::{SearchFilter, SearchType};
use memry_core::domain::tasks::list::ListQuery;
use memry_core::storage::vec::{self, EMBEDDING_DIMENSION, VecTable};
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::index::NoteIndex;
use memry_desktop::registry::{AppConfig, VaultRegistry};
use memry_desktop::session::{OpenSource, OpenVault, Session};
use memry_desktop::vault::consumer::{Applied, VaultTier};
use tokio::sync::broadcast::error::TryRecvError;

type Query<'a> = Box<dyn Fn() + 'a>;

const NOTES: usize = 15_000;
/// Every tenth note is a journal day, as Electron's benchmark dates every tenth row.
const JOURNAL_EVERY: usize = 10;
const TASKS: usize = 5_000;
const INBOX: usize = 5_000;
const VECTORS: usize = 10_000;
// The `vector: k=30` row and its budget name the semantic leg's k.
const _: () = assert!(NEIGHBOURS == 30);
const BUILD_DEADLINE: Duration = Duration::from_secs(30 * 60);

/// Each row's topic, and the word that follows it, which no other text holds. The first topic
/// holds the journal days.
const TOPICS: [(&str, &str); 5] = [
    ("engineering", "platform"),
    ("design", "system"),
    ("research", "synthesis"),
    ("ops", "runbook"),
    ("writing", "workshop"),
];

/// Electron's `listInbox` select (`apps/desktop/scripts/sqlite-memory-benchmark.ts:446-453`),
/// plus `deleted_at IS NULL`: this schema keeps a deleted capture's row as a tombstone, Electron
/// deletes the row (`apps/desktop/src/main/inbox/crud.ts:259`). Prepared on every call, as
/// better-sqlite3's `prepare` there.
const INBOX_PAGE: &str = "SELECT id, title FROM inbox_items
     WHERE filed_at IS NULL AND archived_at IS NULL AND deleted_at IS NULL
     ORDER BY created_at DESC LIMIT 100";

/// About 1 KB of markdown with tags, properties, headings, a list and a wiki link.
fn note_text(i: usize) -> String {
    let (topic, follows) = TOPICS[i % TOPICS.len()];
    let mut text = format!(
        "---\ntags:\n  - {topic}\n  - area{}\nstatus: active\npriority: low\n---\n# {topic} {follows} note {i}\n\n",
        i % 12
    );
    for paragraph in 0..4 {
        text.push_str(&format!(
            "Paragraph {paragraph} of note {i} about {topic}: the quarterly review covers \
             roadmap planning, customer interviews and the release checklist for milestone {}.\n\n",
            i % 40
        ));
    }
    text.push_str(&format!(
        "## Actions\n\n- follow up with team {}\n- see [[Note {}]]\n",
        i % 9,
        (i + 1) % NOTES
    ));
    text
}

/// Note `i`'s vault path: a journal day in the default `journal` folder and date format for
/// every tenth, distinct days from 2020 on, else a note in one of nine folders.
fn note_path(i: usize) -> String {
    if !i.is_multiple_of(JOURNAL_EVERY) {
        return format!("f{}/Note {i}.md", i % 9);
    }
    let day = i / JOURNAL_EVERY;
    format!(
        "journal/{}-{:02}-{:02}.md",
        2020 + day / 336,
        1 + day / 28 % 12,
        1 + day % 28
    )
}

/// A deterministic vector, distinct per `i`; unnormalised, as the cosine metric ignores length.
fn seeded_vector(i: usize) -> Vec<f32> {
    (0..EMBEDDING_DIMENSION)
        .map(|j| ((i * 31 + j * 7) % 97) as f32 / 97.0 - 0.5)
        .collect()
}

fn storage(err: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: err.to_string(),
    }
}

/// Fields drop in order: the session and its handles close before the folder is removed.
struct Vault {
    open: OpenVault,
    tasks: Arc<memry_core::api::tasks::Tasks>,
    task_store: TaskStore,
    inbox: Arc<memry_core::api::inbox::Inbox>,
    _session: Session,
    _dir: tempfile::TempDir,
}

fn wait(what: &str, started: Instant, mut done: impl FnMut() -> bool) {
    while !done() {
        assert!(
            started.elapsed() < BUILD_DEADLINE,
            "still waiting for {what}"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn build() -> Vault {
    let started = Instant::now();
    let dir = tempfile::tempdir().expect("temp dir");
    let root = dir.path().join("vault");
    for i in 0..NOTES {
        let path = root.join(note_path(i));
        std::fs::create_dir_all(path.parent().expect("folder")).expect("folder");
        std::fs::write(&path, note_text(i)).expect("note file");
    }
    std::fs::create_dir_all(dir.path().join("app")).expect("app dir");

    let store = device_key::with_device_key();
    let registry = VaultRegistry::new(Arc::new(AppConfig::load(
        dir.path().join("app/memry-config.json"),
    )));
    let session = Session::new(registry);
    let tier = VaultTier::new(store.clone());
    tier.set_identity(NotesIdentity::new(store.clone()));
    tier.register(&session);
    let index = NoteIndex::new(tier.clone(), |_| {}, |_| {}, |_| {});
    index.register(&session);
    let mut facts = tier.subscribe();

    let open = open_vault(&session, &root);
    // Every fact queued since the last poll: one per adopted file, so 15,000 before the walk ends.
    wait("the open walk", started, || {
        loop {
            match facts.try_recv() {
                Ok(Applied::Indexed { complete: true }) => return true,
                // Hit its caps or did not finish clean: fewer notes than the header prints.
                Ok(Applied::Indexed { complete: false }) => {
                    panic!("the open walk did not complete")
                }
                Ok(_) | Err(TryRecvError::Lagged(_)) => {}
                Err(_) => return false,
            }
        }
    });
    wait("the note index", started, || {
        index.indexing().is_none()
            && open
                .search
                .unindexed_notes(false)
                .is_ok_and(|left| left.is_empty())
    });
    eprintln!(
        "{NOTES} notes adopted and indexed in {:.1} s",
        started.elapsed().as_secs_f64()
    );

    let tasks = open.vault.tasks(store.clone()).expect("tasks");
    let task_store = open.vault.task_store(&store).expect("task store");
    let project = tasks
        .create_project(ProjectDraft {
            name: "Bench".into(),
            description: None,
            color: None,
            icon: None,
            statuses: None,
        })
        .expect("project");
    for i in 0..TASKS {
        let (topic, follows) = TOPICS[i % TOPICS.len()];
        tasks
            .create(NewTaskInput {
                title: format!("Review {topic} {follows} item {i}"),
                project_id: project.clone(),
                status_id: None,
                parent_id: None,
                priority: (i % 4) as i64,
                description: None,
                due_date: (i % 3 == 0).then(|| format!("2026-12-{:02}", 1 + i % 28)),
                due_time: None,
                start_date: None,
                repeat: None,
                repeat_from: None,
                tags: vec![topic.to_owned()],
                linked_note_ids: Vec::new(),
                linked_canvas_ids: Vec::new(),
                source_note_id: None,
                position: None,
            })
            .expect("task");
    }
    let inbox = open.vault.inbox(store).expect("inbox");
    for i in 0..INBOX {
        let (topic, follows) = TOPICS[i % TOPICS.len()];
        let captured = inbox
            .capture_text(
                format!("Captured thought {i} on {topic} {follows}"),
                None,
                None,
                true,
            )
            .expect("capture");
        // The desktop inbox service indexes each capture as it lands (`InboxItems::reindex`).
        open.search
            .refresh_inbox_item(&captured.item.id)
            .expect("index the capture");
    }
    open.search
        .index_handle()
        .call_blocking(|conn| {
            let tx = conn.transaction().map_err(storage)?;
            {
                let mut insert = tx
                    .prepare("INSERT INTO vec_notes (note_id, embedding) VALUES (?1, ?2)")
                    .map_err(storage)?;
                for i in 0..VECTORS {
                    insert
                        .execute(rusqlite::params![
                            format!("vector-{i}"),
                            vec::to_blob(&seeded_vector(i))
                        ])
                        .map_err(storage)?;
                }
            }
            tx.commit().map_err(storage)
        })
        .expect("seed the vectors");
    eprintln!(
        "{TASKS} tasks, {INBOX} inbox items and {VECTORS} vectors written; vault built in {:.1} s",
        started.elapsed().as_secs_f64()
    );
    Vault {
        open,
        tasks,
        task_store,
        inbox,
        _session: session,
        _dir: dir,
    }
}

fn open_vault(session: &Session, root: &Path) -> OpenVault {
    session
        .open(root, OpenSource::Select)
        .expect("open the vault")
        .vault
}

fn inbox_page(conn: &rusqlite::Connection) -> rusqlite::Result<Vec<(String, String)>> {
    conn.prepare(INBOX_PAGE)?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect()
}

/// The p50 and p95 of `samples`, nearest rank.
fn percentiles(mut samples: Vec<Duration>) -> (Duration, Duration) {
    samples.sort_unstable();
    let at = |pct: usize| samples[(samples.len() * pct).div_ceil(100).max(1) - 1];
    (at(50), at(95))
}

fn main() {
    let vault = build();
    let search_types = |text: &str, types: Vec<SearchType>| GroupedQuery {
        text: text.to_owned(),
        filter: SearchFilter {
            types,
            modified: None,
            tags: Vec::new(),
        },
        project_id: None,
        folder_path: None,
        note_file_types: Vec::new(),
        limit: 20,
    };
    let search = |text: &str| search_types(text, Vec::new());
    let (topic, follows) = TOPICS[0];
    let (word, phrase) = (search(topic), search(&format!("{topic} {follows}")));
    let inbox_word = search_types(topic, vec![SearchType::Inbox]);
    let all_tasks = TaskViewQuery {
        tab: "all".into(),
        project_id: None,
        filters_json: None,
        sort_json: None,
        now: "2026-12-01T09:00:00".into(),
        week_starts_on: 1,
    };
    // Electron's `listTasks(dataDb, { limit: 100 })`: its defaults are `ListQuery::default()`
    // (`apps/desktop/src/main/database/queries/tasks.ts:97-111`).
    let task_page = ListQuery::default();
    let data = vault.open.vault.db_handle();
    let read_inbox_page = || {
        data.read_blocking(|conn| {
            inbox_page(conn).map_err(|err| StorageError::Failed {
                what: err.to_string(),
            })
        })
        .expect("inbox page")
    };
    // Both rows time a full page, as Electron's do over its corpus.
    let full_task_page = vault.task_store.list(&task_page).expect("task page");
    assert_eq!(full_task_page.tasks.len(), 100, "a full task page");
    assert_eq!(read_inbox_page().len(), 100, "a full inbox page");
    let index = vault.open.search.index_handle();
    let probe = seeded_vector(VECTORS);
    let nearest = || {
        index
            .read_blocking(|conn| vec::nearest(conn, VecTable::Notes, &probe, NEIGHBOURS))
            .expect("nearest vectors")
    };
    assert_eq!(nearest().len(), NEIGHBOURS, "a full neighbour list");
    // Both search rows answer a full group of every type, from index hits alone.
    for query in [&word, &phrase] {
        let response = vault.open.search.grouped(query, &[]).expect("search");
        let full: Vec<_> = response
            .groups
            .iter()
            .map(|group| (group.kind, group.results.len()))
            .collect();
        assert_eq!(
            full,
            SearchType::ALL.map(|kind| (kind, 20)),
            "{:?} answers four full groups",
            query.text
        );
    }
    let graph = || vault.open.search.graph_data().expect("graph");
    let whole = graph();
    let count = |kind: NodeKind| whole.nodes.iter().filter(|node| node.kind == kind).count();
    // At least one node per note file: the journal days count as a note and as a day.
    assert!(
        count(NodeKind::Note) + count(NodeKind::Journal) >= NOTES && count(NodeKind::Task) == TASKS,
        "the graph holds every note, journal day and task"
    );
    assert!(!whole.edges.is_empty(), "the graph has the notes' links");
    eprintln!(
        "graph: {} notes, {} journal days, {} tasks, {} edges",
        count(NodeKind::Note),
        count(NodeKind::Journal),
        count(NodeKind::Task),
        whole.edges.len()
    );
    let inbox_search = || {
        vault
            .open
            .search
            .grouped(&inbox_word, &[])
            .expect("inbox search")
    };
    let inbox_hits = inbox_search();
    assert_eq!(
        inbox_hits
            .groups
            .iter()
            .map(|group| (group.kind, group.results.len()))
            .collect::<Vec<_>>(),
        vec![(SearchType::Inbox, 20)],
        "the inbox search answers one full inbox group"
    );
    let queries: [(&str, Query); 9] = [
        (
            "search: one word",
            Box::new(|| {
                drop(black_box(
                    vault.open.search.grouped(&word, &[]).expect("search"),
                ))
            }),
        ),
        (
            "search: two words",
            Box::new(|| {
                drop(black_box(
                    vault.open.search.grouped(&phrase, &[]).expect("search"),
                ))
            }),
        ),
        (
            "tasks: all view",
            Box::new(|| {
                drop(black_box(
                    vault.tasks.view(all_tasks.clone()).expect("tasks"),
                ))
            }),
        ),
        (
            "inbox: list",
            Box::new(|| drop(black_box(vault.inbox.list(false).expect("inbox")))),
        ),
        (
            "inbox: search",
            Box::new(|| drop(black_box(inbox_search()))),
        ),
        (
            "tasks: list 100",
            Box::new(|| {
                drop(black_box(
                    vault.task_store.list(&task_page).expect("task page"),
                ))
            }),
        ),
        (
            "inbox: list 100",
            Box::new(|| drop(black_box(read_inbox_page()))),
        ),
        ("vector: k=30", Box::new(|| drop(black_box(nearest())))),
        ("graph: data", Box::new(|| drop(black_box(graph())))),
    ];

    let mut criterion = Criterion::default().configure_from_args();
    let mut rows = Vec::new();
    for (name, query) in &queries {
        // Every timed call, warm-up included: criterion reports means, the issue asks for p50
        // and p95.
        let mut samples = Vec::new();
        criterion.bench_function(name, |bencher| {
            bencher.iter_custom(|iterations| {
                let mut total = Duration::ZERO;
                for _ in 0..iterations {
                    let started = Instant::now();
                    query();
                    let took = started.elapsed();
                    samples.push(took);
                    total += took;
                }
                total
            })
        });
        let calls = samples.len();
        let (p50, p95) = percentiles(samples);
        rows.push((*name, calls, p50, p95));
    }
    criterion.final_summary();

    println!(
        "\nvault_queries: {NOTES} notes ({} journal days), {TASKS} tasks, {INBOX} inbox items, {VECTORS} vectors (p50 and p95 over every timed call, criterion's warm-up and cold-cache first calls included)",
        NOTES / JOURNAL_EVERY
    );
    println!(
        "{:<20} {:>8} {:>10} {:>10}",
        "query", "calls", "p50 ms", "p95 ms"
    );
    for (name, calls, p50, p95) in rows {
        println!(
            "{name:<20} {calls:>8} {:>10.3} {:>10.3}",
            p50.as_secs_f64() * 1000.0,
            p95.as_secs_f64() * 1000.0
        );
    }
}

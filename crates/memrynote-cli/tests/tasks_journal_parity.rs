//! Parity and fail-closed regression tests for:
//! - `tasks list` flag matrix (SQL-pushed slice vs Rust fallback, tie-breaking, case-sensitive
//!   tags, `--due-before` undated inclusion, empty `--project`, `--limit 0`, `--offset`)
//! - `journal context` (open due tasks in position order, overdue count excluding completed /
//!   archived / deleted / undated, priority mapping, data-only on corrupt `index.db`)
//! - `journal tags` (`HashMap` aggregation + `locale_compare` ordering)
//! - `journal properties` (`index.db` `note_properties` parity across all types, definitions,
//!   out-of-range summary counting, ambiguous values, stale `file_hash` fail-closed, corrupt
//!   `index.db` fail-closed).

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use memry_core::api::auth::LocalDevice;
use memry_core::crypto::sodium;
use memry_core::domain::external_feed::FeedInput;
use memry_core::domain::note_stats::MeasuredFile;
use memry_core::domain::property_values::indexed_properties;
use memry_core::markdown::convert::api::Converter;
use memry_core::markdown::frontmatter::{YamlValue, parse_markdown_note, split_frontmatter_block};
use memry_core::markdown::schema::callout_types::CalloutTypes;
use memry_core::storage::clean_close;
use memry_desktop::notes::frontmatter::user_properties;
use memry_desktop::registry::{AppConfig, VaultRegistry};
use memry_desktop::seams::secure_store::DEVICE_PUBLIC_FILE;
use memry_desktop::session::{OpenSource, Session};
use memry_desktop::vault::hash::content_hash;
use memrynote_cli::{CliDeps, CliIo, run_cli};
use serde_json::{Value, json};

#[derive(Default)]
struct Captured {
    out: String,
    err: String,
}

impl CliIo for Captured {
    fn out(&mut self, line: &str) {
        self.out.push_str(line);
        self.out.push('\n');
    }
    fn err(&mut self, line: &str) {
        self.err.push_str(line);
        self.err.push('\n');
    }
}

fn setup() -> (tempfile::TempDir, PathBuf, CliDeps, LocalDevice) {
    let tmp = tempfile::tempdir().unwrap();
    let app_data = tmp.path().join("appdata");
    let (public, _) = sodium::sign_seed_keypair(&[19u8; 32]).unwrap();
    let device = LocalDevice::from_public_key(&public).unwrap();
    std::fs::create_dir_all(&app_data).unwrap();
    std::fs::write(
        app_data.join(DEVICE_PUBLIC_FILE),
        format!("{}\n", STANDARD.encode(public)),
    )
    .unwrap();
    let vault = tmp.path().join("vault");
    let deps = CliDeps {
        data_dir: Some(app_data),
        cwd: tmp.path().to_path_buf(),
        home: None,
        electron_profile: None,
        version: String::new(),
    };
    (tmp, vault, deps, device)
}

fn run_json(deps: &CliDeps, vault: &Path, args: &[&str]) -> Value {
    let mut argv = vec![
        "--vault".to_owned(),
        vault.to_str().unwrap().to_owned(),
        "--json".to_owned(),
    ];
    argv.extend(args.iter().map(|s| (*s).to_owned()));
    let mut io = Captured::default();
    let code = run_cli(&argv, &mut io, deps);
    assert_eq!(code, 0, "{args:?} failed: {}", io.err);
    serde_json::from_str(&io.out).expect("JSON stdout")
}

fn index_vault(
    tmp: &Path,
    vault: &Path,
    device: &LocalDevice,
    typed_with: &BTreeMap<String, String>,
) {
    let index_path = vault.join(".memry/core/index.db");
    let _ = clean_close::invalidate(&index_path);
    let _ = clean_close::invalidate(&vault.join(".memry/core/data.db"));

    let registry = VaultRegistry::new(Arc::new(AppConfig::load(tmp.join("memry-config.json"))));
    let session = Session::new(registry);
    let opened = session.open(vault, OpenSource::Select).unwrap();
    let feed = opened.vault.vault.external_feed_for(device);
    let converter = Converter::new(CalloutTypes::new(Vec::new()));
    let defs: HashMap<String, String> = typed_with
        .iter()
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    let mut measured = Vec::new();

    for (note_id, rel) in opened.vault.vault.note_files().list_paths().unwrap() {
        let Some(row) = opened.vault.vault.note_files().by_id(&note_id).unwrap() else {
            continue;
        };
        if row.file_type != "markdown" {
            continue;
        }
        let text = std::fs::read_to_string(vault.join(&rel)).unwrap();
        let hash = content_hash(&text);
        let split = split_frontmatter_block(&text);
        feed.feed(
            &converter,
            FeedInput {
                note_id: &note_id,
                markdown: split.body,
                note_path: Some(&rel),
                writing: None,
                frontmatter: split.block,
                embeds: None,
            },
        )
        .unwrap();
        opened
            .vault
            .vault
            .note_files()
            .set_hash(&note_id, Some(&hash))
            .unwrap();
        let props = match parse_markdown_note(&text) {
            Ok(parsed) => match &parsed.frontmatter {
                YamlValue::Map(map) => {
                    let user = user_properties(map);
                    indexed_properties(user.iter(), |name| defs.get(name).cloned())
                }
                _ => Vec::new(),
            },
            Err(_) => Vec::new(),
        };
        measured.push(MeasuredFile {
            note_id,
            text,
            file_hash: hash,
            properties: props,
        });
    }
    let _ = opened.vault.search.index_note_files(measured).unwrap();
    opened
        .vault
        .search
        .set_properties_typed_with(typed_with.clone())
        .unwrap();
    let future_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
        + 60_000;
    opened
        .vault
        .search
        .index_handle()
        .call_blocking(move |conn| {
            conn.execute("UPDATE note_stats SET indexed_at = ?1", [future_ms])
                .map_err(|e| memry_core::api::errors::StorageError::Failed {
                    what: e.to_string(),
                })?;
            Ok(())
        })
        .unwrap();
    drop(opened);
    session.close();
}

fn remove_index(vault: &Path) {
    for name in [
        "index.db",
        "index.db-wal",
        "index.db-shm",
        "index.db.clean-close",
    ] {
        let _ = std::fs::remove_file(vault.join(".memry/core").join(name));
    }
}

/// Every flag combination of `tasks list` produces identical results whether served by the
/// SQL-pushed slice or the Rust fallback (exact case `--tag`, `--due-before` including undated
/// tasks, empty `--project`, `--limit 0`, `--offset`, `--sort-by` tie-breaking).
#[test]
fn tasks_list_flag_parity_matrix() {
    let (_tmp, vault, deps, _device) = setup();
    let proj = run_json(&deps, &vault, &["projects", "create", "Alpha"]);
    let proj_id = proj["id"].as_str().unwrap().to_owned();

    let t1 = run_json(
        &deps,
        &vault,
        &[
            "tasks",
            "create",
            "Undated Work",
            "--project",
            &proj_id,
            "--priority",
            "2",
            "--tag",
            "Work",
            "--description",
            "Needle in description",
        ],
    );
    let t1_id = t1["id"].as_str().unwrap().to_owned();

    let t2 = run_json(
        &deps,
        &vault,
        &[
            "tasks",
            "create",
            "Early Due",
            "--project",
            &proj_id,
            "--priority",
            "2",
            "--due",
            "2026-05-01",
            "--tag",
            "work",
            "--tag",
            "urgent",
        ],
    );
    let t2_id = t2["id"].as_str().unwrap().to_owned();

    let t3 = run_json(
        &deps,
        &vault,
        &[
            "tasks",
            "create",
            "Late Due Subtask",
            "--project",
            &proj_id,
            "--parent",
            &t1_id,
            "--priority",
            "4",
            "--due",
            "2026-05-20",
            "--tag",
            "work",
        ],
    );
    let t3_id = t3["id"].as_str().unwrap().to_owned();

    let t4 = run_json(
        &deps,
        &vault,
        &["tasks", "create", "Inbox Done", "--due", "2026-05-10"],
    );
    let t4_id = t4["id"].as_str().unwrap().to_owned();
    run_json(&deps, &vault, &["tasks", "done", &t4_id]);

    let t5 = run_json(
        &deps,
        &vault,
        &["tasks", "create", "Inbox Archived", "--due", "2026-05-10"],
    );
    let t5_id = t5["id"].as_str().unwrap().to_owned();
    run_json(&deps, &vault, &["tasks", "archive", &t5_id]);

    let ids = |v: &Value| -> Vec<String> {
        v.as_array()
            .unwrap()
            .iter()
            .map(|t| t["id"].as_str().unwrap().to_owned())
            .collect()
    };

    // Note: t1 (root, pos=0) and t3 (subtask of t1, pos=0) share position 0; ties break by id.
    let (first_pos0, second_pos0) = if t1_id < t3_id {
        (t1_id.clone(), t3_id.clone())
    } else {
        (t3_id.clone(), t1_id.clone())
    };

    // Project + limit + offset (SQL-pushed slice)
    let all_proj = run_json(&deps, &vault, &["tasks", "list", "--project", &proj_id]);
    assert_eq!(
        ids(&all_proj),
        vec![first_pos0.clone(), second_pos0.clone(), t2_id.clone()]
    );

    let page = run_json(
        &deps,
        &vault,
        &[
            "tasks",
            "list",
            "--project",
            &proj_id,
            "--limit",
            "1",
            "--offset",
            "1",
        ],
    );
    assert_eq!(ids(&page), vec![second_pos0.clone()]);

    // Limit 0 and empty --project
    assert_eq!(
        ids(&run_json(&deps, &vault, &["tasks", "list", "--limit", "0"])),
        Vec::<String>::new()
    );
    assert_eq!(
        ids(&run_json(
            &deps,
            &vault,
            &["tasks", "list", "--project", ""]
        )),
        Vec::<String>::new()
    );

    // Position desc (SQL-pushed): t2 (pos=1) first, then pos=0 tie broken by id ASC.
    let desc = run_json(
        &deps,
        &vault,
        &[
            "tasks",
            "list",
            "--project",
            &proj_id,
            "--sort-order",
            "desc",
        ],
    );
    assert_eq!(
        ids(&desc),
        vec![t2_id.clone(), first_pos0.clone(), second_pos0.clone()]
    );

    // Priority desc: t3 (p=4), then t1 (pos=0) and t2 (pos=1) both have p=2 — stable tie-break
    // keeps t1 before t2!
    let by_prio = run_json(
        &deps,
        &vault,
        &[
            "tasks",
            "list",
            "--project",
            &proj_id,
            "--sort-by",
            "priority",
            "--sort-order",
            "desc",
        ],
    );
    assert_eq!(
        ids(&by_prio),
        vec![t3_id.clone(), t1_id.clone(), t2_id.clone()]
    );

    // Parent null vs specific parent (SQL-pushed)
    let roots = run_json(
        &deps,
        &vault,
        &["tasks", "list", "--project", &proj_id, "--parent", "null"],
    );
    assert_eq!(ids(&roots), vec![t1_id.clone(), t2_id.clone()]);
    let subs = run_json(&deps, &vault, &["tasks", "list", "--parent", &t1_id]);
    assert_eq!(ids(&subs), vec![t3_id.clone()]);

    // Exact-case tag matching: "Work" != "work"
    assert_eq!(
        ids(&run_json(
            &deps,
            &vault,
            &["tasks", "list", "--tag", "Work"]
        )),
        vec![t1_id.clone()]
    );
    assert_eq!(
        ids(&run_json(
            &deps,
            &vault,
            &["tasks", "list", "--tag", "work"]
        )),
        vec![t3_id.clone(), t2_id.clone()]
    );
    assert_eq!(
        ids(&run_json(
            &deps,
            &vault,
            &["tasks", "list", "--tag", "work", "--tag", "urgent"]
        )),
        vec![t2_id.clone()]
    );

    // --due-before includes undated tasks (t1 has dueDate = null)
    let before = run_json(
        &deps,
        &vault,
        &[
            "tasks",
            "list",
            "--project",
            &proj_id,
            "--due-before",
            "2026-05-10",
        ],
    );
    assert_eq!(ids(&before), vec![t1_id.clone(), t2_id.clone()]);

    // --due-after excludes undated tasks (SQL-pushed)
    let after = run_json(
        &deps,
        &vault,
        &[
            "tasks",
            "list",
            "--project",
            &proj_id,
            "--due-after",
            "2026-05-05",
        ],
    );
    assert_eq!(ids(&after), vec![t3_id.clone()]);

    // --search matches description case-insensitively
    let searched = run_json(&deps, &vault, &["tasks", "list", "--search", "NEEDLE"]);
    assert_eq!(ids(&searched), vec![t1_id.clone()]);

    // --completed and --archived
    assert_eq!(
        ids(&run_json(&deps, &vault, &["tasks", "list", "--completed"])).len(),
        4
    );
    assert_eq!(
        ids(&run_json(
            &deps,
            &vault,
            &["tasks", "list", "--completed", "--archived"]
        ))
        .len(),
        5
    );
}

/// `journal context` returns only open unarchived tasks due on `date` in position order and
/// counts open unarchived tasks with `due_date < date`, without touching `index.db`.
#[test]
fn journal_context_matches_open_due_and_overdue_and_skips_index_db() {
    let (_tmp, vault, deps, _device) = setup();

    let due1 = run_json(
        &deps,
        &vault,
        &[
            "tasks",
            "create",
            "Due Urgent",
            "--due",
            "2026-06-10",
            "--priority",
            "4",
        ],
    );
    let due2 = run_json(
        &deps,
        &vault,
        &[
            "tasks",
            "create",
            "Due Plain",
            "--due",
            "2026-06-10",
            "--priority",
            "0",
        ],
    );
    let _overdue1 = run_json(
        &deps,
        &vault,
        &["tasks", "create", "Overdue 1", "--due", "2026-06-01"],
    );
    let _overdue2 = run_json(
        &deps,
        &vault,
        &["tasks", "create", "Overdue 2", "--due", "2026-06-09"],
    );
    let _future = run_json(
        &deps,
        &vault,
        &["tasks", "create", "Future", "--due", "2026-06-20"],
    );
    let _undated = run_json(&deps, &vault, &["tasks", "create", "No Due Date"]);
    let done_overdue = run_json(
        &deps,
        &vault,
        &["tasks", "create", "Done Overdue", "--due", "2026-06-02"],
    );
    run_json(
        &deps,
        &vault,
        &["tasks", "done", done_overdue["id"].as_str().unwrap()],
    );
    let archived_due = run_json(
        &deps,
        &vault,
        &["tasks", "create", "Archived Due", "--due", "2026-06-10"],
    );
    run_json(
        &deps,
        &vault,
        &["tasks", "archive", archived_due["id"].as_str().unwrap()],
    );
    let deleted_overdue = run_json(
        &deps,
        &vault,
        &["tasks", "create", "Deleted Overdue", "--due", "2026-06-03"],
    );
    run_json(
        &deps,
        &vault,
        &[
            "tasks",
            "delete",
            deleted_overdue["id"].as_str().unwrap(),
            "--yes",
        ],
    );

    // Corrupt index.db to prove `journal context` is strictly data.db-only.
    std::fs::write(vault.join(".memry/core/index.db"), b"corrupt").unwrap();

    let ctx = run_json(&deps, &vault, &["journal", "context", "2026-06-10"]);
    assert_eq!(ctx["date"], json!("2026-06-10"));
    assert_eq!(ctx["overdueCount"], json!(2));
    assert_eq!(ctx["events"], json!([]));
    assert_eq!(
        ctx["tasks"],
        json!([
            {
                "id": due1["id"],
                "title": "Due Urgent",
                "completed": false,
                "priority": "urgent",
                "isOverdue": false,
            },
            {
                "id": due2["id"],
                "title": "Due Plain",
                "completed": false,
                "isOverdue": false,
            }
        ])
    );
}

/// `journal properties` and `journal tags` match byte-for-byte between fresh `index.db`,
/// partially stale disk edits (fail-closed), and completely unindexed disk scans, including
/// ambiguous values, vault property definitions, and out-of-range summary aggregation.
#[test]
fn journal_properties_and_tags_indexed_stale_and_unindexed_parity() {
    let (tmp, vault, deps, device) = setup();

    // Create 4 journal days: 2 inside [2026-04-01..=2026-04-30] and 2 outside.
    for (date, body) in [
        (
            "2026-03-15",
            concat!(
                "---\n",
                "tags:\n  - zebra\n  - alpha\n  - \"  alpha  \"\n",
                "mood: calm\n",
                "score: 9\n",
                "outside_only: true\n",
                "site: https://memrynote.com\n",
                "---\n\nMarch day\n",
            ),
        ),
        (
            "2026-04-05",
            concat!(
                "---\n",
                "tags:\n  - beta\n  - alpha\n",
                "mood: happy\n",
                "score: 7.5\n",
                "done: true\n",
                "quoted_num: \"42\"\n",
                "when: 2026-04-05\n",
                "project: 2026-04-05\n",
                "items:\n  - a\n  - b\n",
                "empty_val: null\n",
                "---\n\nApril 5\n",
            ),
        ),
        (
            "2026-04-20",
            concat!(
                "---\n",
                "tags:\n  - beta\n",
                "mood: focused\n",
                "score: 8\n",
                "done: false\n",
                "site: https://example.org/docs\n",
                "---\n\nApril 20\n",
            ),
        ),
        (
            "2026-05-02",
            concat!(
                "---\n",
                "tags:\n  - gamma\n",
                "mood: tired\n",
                "project: memry\n",
                "---\n\nMay day\n",
            ),
        ),
    ] {
        run_json(&deps, &vault, &["journal", "write", date, "seed"]);
        std::fs::write(vault.join(format!("journal/{date}.md")), body).unwrap();
    }

    // Index with a conflicting definition for `quoted_num` so disambiguation is exercised.
    let typed_with: BTreeMap<String, String> = [("quoted_num".to_owned(), "number".to_owned())]
        .into_iter()
        .collect();
    index_vault(tmp.path(), &vault, &device, &typed_with);

    let indexed_props = run_json(
        &deps,
        &vault,
        &["journal", "properties", "2026-04-01", "2026-04-30"],
    );
    let indexed_tags = run_json(&deps, &vault, &["journal", "tags"]);

    // Update one in-range day via CLI (`journal write`) WITHOUT reindexing: data.db's
    // `modified_at` and `content_hash` advance past `index.db`, so `journal properties` and
    // `journal tags` must fail closed to disk for that day!
    run_json(
        &deps,
        &vault,
        &["journal", "write", "2026-04-20", "Edited body via CLI"],
    );
    // Also add a new frontmatter property on disk after CLI bumped data.db's hash/mtime.
    let edited_day =
        "---\ntags:\n  - fresh_disk\nmood: energized\nscore: 10\nstale_prop: 123\n---\n\nEdited\n";
    std::fs::write(vault.join("journal/2026-04-20.md"), edited_day).unwrap();
    let stale_props = run_json(
        &deps,
        &vault,
        &["journal", "properties", "2026-04-01", "2026-04-30"],
    );
    let stale_tags = run_json(&deps, &vault, &["journal", "tags"]);

    // Now remove index.db completely and compare both post-edit and pre-edit parity.
    remove_index(&vault);
    let unindexed_after_edit_props = run_json(
        &deps,
        &vault,
        &["journal", "properties", "2026-04-01", "2026-04-30"],
    );
    let unindexed_after_edit_tags = run_json(&deps, &vault, &["journal", "tags"]);
    assert_eq!(stale_props, unindexed_after_edit_props);
    assert_eq!(stale_tags, unindexed_after_edit_tags);

    // Restore 2026-04-20 and verify indexed vs unindexed byte-for-byte parity.
    std::fs::write(
        vault.join("journal/2026-04-20.md"),
        "---\ntags:\n  - beta\nmood: focused\nscore: 8\ndone: false\nsite: https://example.org/docs\n---\n\nApril 20\n",
    )
    .unwrap();
    let unindexed_props = run_json(
        &deps,
        &vault,
        &["journal", "properties", "2026-04-01", "2026-04-30"],
    );
    let unindexed_tags = run_json(&deps, &vault, &["journal", "tags"]);
    assert_eq!(indexed_props, unindexed_props);
    assert_eq!(indexed_tags, unindexed_tags);

    // Verify out-of-range properties are still included in summary while rows hold only April.
    let rows = indexed_props["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["date"], json!("2026-04-05"));
    assert_eq!(rows[0]["properties"]["quoted_num"], json!("42"));
    assert_eq!(
        rows[0]["properties"]["project"],
        json!("2026-04-05T00:00:00.000Z")
    );
    assert_eq!(rows[0]["properties"]["score"], json!(7.5));
    assert_eq!(rows[0]["properties"]["done"], json!(true));
    assert_eq!(rows[0]["properties"]["empty_val"], Value::Null);
    assert_eq!(rows[1]["date"], json!("2026-04-20"));

    let summary: HashMap<&str, (&str, u64)> = indexed_props["properties"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| {
            (
                p["name"].as_str().unwrap(),
                (p["type"].as_str().unwrap(), p["count"].as_u64().unwrap()),
            )
        })
        .collect();
    assert_eq!(summary.get("mood"), Some(&("text", 4)));
    assert_eq!(summary.get("outside_only"), Some(&("checkbox", 1)));
    assert_eq!(summary.get("project"), Some(&("project", 2)));
    assert_eq!(summary.get("quoted_num"), Some(&("text", 1)));

    // Corrupt index.db -> journal properties fails closed to disk without error!
    std::fs::write(vault.join(".memry/core/index.db"), b"corrupt bytes").unwrap();
    let corrupt_props = run_json(
        &deps,
        &vault,
        &["journal", "properties", "2026-04-01", "2026-04-30"],
    );
    assert_eq!(corrupt_props, unindexed_props);
}

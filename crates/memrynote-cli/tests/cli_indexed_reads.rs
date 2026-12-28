//! Output-equivalence and fail-closed regression tests for:
//! - `notes links` and `notes unlinked-mentions` (indexed vs unindexed vs partially stale)
//! - `journal` (`get`, `streak`, `month`, `heatmap`, `stats`, `tags`, `properties`)
//! - `folder-view properties` (all 5 inferred types, reserved keys, indexed vs unindexed)
//! - Clean-close sentinel behavior on `index.db` and data-only domain opens (`tasks`/`inbox`).

use std::collections::HashMap;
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
    let (public, _) = sodium::sign_seed_keypair(&[7u8; 32]).unwrap();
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

fn run(deps: &CliDeps, vault: &Path, args: &[&str]) -> (i32, String, String) {
    let mut argv = vec!["--vault".to_owned(), vault.to_str().unwrap().to_owned()];
    argv.extend(args.iter().map(|s| (*s).to_owned()));
    let mut io = Captured::default();
    let code = run_cli(&argv, &mut io, deps);
    (code, io.out, io.err)
}

fn run_json(deps: &CliDeps, vault: &Path, args: &[&str]) -> Value {
    let mut full = vec!["--json"];
    full.extend_from_slice(args);
    let (code, out, err) = run(deps, vault, &full);
    assert_eq!(code, 0, "{args:?} failed: {err}");
    serde_json::from_str(&out).expect("JSON stdout")
}

/// Opens `vault` through Desktop's `Session`, feeds every `.md` file into its Yjs body via
/// `ExternalFeed` (setting `note_files.content_hash`), runs real `Search::reindex` (populating
/// `fts_notes` and `note_links` for notes and journals), measures `note_stats` +
/// `note_properties`, and closes cleanly so Desktop stamps `index.db.clean-close`.
fn index_vault_with_desktop(tmp: &Path, vault: &Path, device: &LocalDevice) {
    let index_path = vault.join(".memry/core/index.db");
    let _ = clean_close::invalidate(&index_path);
    let _ = clean_close::invalidate(&vault.join(".memry/core/data.db"));

    let registry = VaultRegistry::new(Arc::new(AppConfig::load(tmp.join("memry-config.json"))));
    let session = Session::new(registry);
    let opened = session.open(vault, OpenSource::Select).unwrap();
    let feed = opened.vault.vault.external_feed_for(device);
    let converter = Converter::new(CalloutTypes::new(Vec::new()));
    let empty_defs: HashMap<String, String> = HashMap::new();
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

        let parsed = parse_markdown_note(&text).unwrap();
        let props = match &parsed.frontmatter {
            YamlValue::Map(map) => {
                let user = user_properties(map);
                indexed_properties(user.iter(), |k| empty_defs.get(k).cloned())
            }
            _ => Vec::new(),
        };
        measured.push(MeasuredFile {
            note_id,
            file_hash: hash,
            text,
            properties: props,
        });
    }

    opened.vault.search.reindex().expect("real Search::reindex");
    let _ = opened.vault.search.index_note_files(measured).unwrap();
    // Ensure `note_stats.indexed_at` is strictly newer than the same-ms `modified_at` stamps.
    let future_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
        + 60_000;
    let index_db = opened.vault.search.index_handle();
    index_db
        .call_blocking(|conn| {
            conn.execute("UPDATE note_stats SET indexed_at = ?1", [future_ms])
                .map_err(|err| memry_core::api::errors::StorageError::Failed {
                    what: err.to_string(),
                })?;
            Ok(())
        })
        .unwrap();

    drop((index_db, feed, opened));
    session.close();
    assert!(
        clean_close::matches(&index_path),
        "Desktop clean close must stamp a matching index.db.clean-close sentinel"
    );
}

fn remove_index(vault: &Path) {
    let core = vault.join(".memry/core");
    for name in [
        "index.db",
        "index.db-wal",
        "index.db-shm",
        "index.db.clean-close",
    ] {
        let _ = std::fs::remove_file(core.join(name));
    }
}

/// Captures outputs of all targeted commands in one snapshot for exact JSON-for-JSON comparison.
fn snapshot_all(
    deps: &CliDeps,
    vault: &Path,
    unicode_id: &str,
    sigma_id: &str,
) -> HashMap<&'static str, Value> {
    let cases: [(&'static str, Vec<&str>); 11] = [
        ("links_unicode", vec!["notes", "links", unicode_id]),
        (
            "mentions_unicode",
            vec!["notes", "unlinked-mentions", unicode_id],
        ),
        ("links_sigma", vec!["notes", "links", sigma_id]),
        (
            "mentions_sigma",
            vec!["notes", "unlinked-mentions", sigma_id],
        ),
        ("journal_get", vec!["journal", "get", "2025-05-02"]),
        ("journal_streak", vec!["journal", "streak"]),
        ("journal_month", vec!["journal", "month", "2025", "5"]),
        ("journal_heatmap", vec!["journal", "heatmap", "2025"]),
        ("journal_stats", vec!["journal", "stats", "2025"]),
        ("journal_tags", vec!["journal", "tags"]),
        ("folder_props", vec!["folder-view", "properties", "Work"]),
    ];
    cases
        .into_iter()
        .map(|(name, args)| (name, run_json(deps, vault, &args)))
        .collect()
}

/// Indexed reads (populated by real Desktop Session + ExternalFeed + Search::reindex + NoteIndex)
/// must produce exact JSON-for-JSON identical output to unindexed disk scans across Unicode
/// titles, aliases, duplicate links, Greek sigma folding, all 5 property types, code spans in
/// journals, deleted notes/days, and post-index CLI writes.
#[test]
fn indexed_and_unindexed_cli_reads_are_json_identical_across_edge_cases() {
    let (tmp, vault, deps, device) = setup();

    // 1. Target note with Unicode title and an alias.
    let unicode = run_json(
        &deps,
        &vault,
        &[
            "notes",
            "create",
            "Ödeme Toplantısı",
            "--folder",
            "Work",
            "--tag",
            "Finance",
            "--content",
            "Links out to [[ΟΔΟΣ]] and [[Missing]].",
        ],
    );
    let unicode_id = unicode["id"].as_str().unwrap().to_owned();
    run_json(
        &deps,
        &vault,
        &["notes", "aliases", &unicode_id, "--add", "Budget Review"],
    );

    // 2. Target note with Greek sigma (tests safe FTS fallback for ς/σ folding).
    let sigma = run_json(
        &deps,
        &vault,
        &[
            "notes",
            "create",
            "ΟΔΟΣ",
            "--folder",
            "Work",
            "--content",
            "Greek target note.",
        ],
    );
    let sigma_id = sigma["id"].as_str().unwrap().to_owned();

    // 3. Backlinking note (duplicate links, alias link, heading link, all 5 property types).
    let linker = run_json(
        &deps,
        &vault,
        &[
            "notes",
            "create",
            "Linker",
            "--folder",
            "Work",
            "--content",
            "See [[Ödeme Toplantısı]], [[Ödeme Toplantısı#Notes]], and [[Budget Review|rev]].",
        ],
    );
    let linker_path = vault.join(linker["path"].as_str().unwrap());
    let linker_raw = std::fs::read_to_string(&linker_path).unwrap();
    let with_props = format!(
        "---\nstatus: active\nscore: 42\napproved: true\ndue: 2025-05-10\nlabels:\n  - alpha\n  - beta\ncover: wash:sage\n---\n\n{linker_raw}"
    );
    std::fs::write(&linker_path, with_props).unwrap();

    // 4. Plain-text mention note (mentions alias & Greek final-sigma variant without linking).
    let mentioner = run_json(
        &deps,
        &vault,
        &[
            "notes",
            "create",
            "Mentioner",
            "--folder",
            "Work",
            "--content",
            "We held a budget review yesterday and walked οδοσ calmly.",
        ],
    );
    let mentioner_id = mentioner["id"].as_str().unwrap().to_owned();

    // 5. Deleted note that used to link/mention (must never appear).
    let doomed = run_json(
        &deps,
        &vault,
        &[
            "notes",
            "create",
            "Doomed",
            "--folder",
            "Work",
            "--content",
            "Links [[Ödeme Toplantısı]] and mentions Budget Review.",
        ],
    );
    run_json(
        &deps,
        &vault,
        &["notes", "delete", doomed["id"].as_str().unwrap(), "--yes"],
    );

    // 6. Journal days (one with code block & inline code to test exact wordCount, one deleted).
    run_json(
        &deps,
        &vault,
        &[
            "journal",
            "write",
            "2025-05-01",
            "Intro `inline code` and\n```\nfenced words\n```\nMentions Budget Review.",
        ],
    );
    run_json(
        &deps,
        &vault,
        &[
            "journal",
            "write",
            "2025-05-02",
            "Linked [[Ödeme Toplantısı]] in journal.",
        ],
    );
    run_json(&deps, &vault, &["journal", "write", "2025-05-03", "Temp"]);
    run_json(&deps, &vault, &["journal", "delete", "2025-05-03", "--yes"]);
    // Add frontmatter tags to the two live journal days.
    for (date, tag_line) in [
        ("2025-05-01", "tags:\n  - Daily\n  - café\n"),
        ("2025-05-02", "tags:\n  - Daily\n"),
    ] {
        let jpath = vault.join(format!("journal/{date}.md"));
        let raw = std::fs::read_to_string(&jpath).unwrap();
        std::fs::write(
            &jpath,
            raw.replacen("---\n", &format!("---\n{tag_line}"), 1),
        )
        .unwrap();
    }

    // Feed through Desktop once, then compare indexed (with clean-close sentinel!) vs unindexed
    // (after removing index.db) so timestamps and file contents are identical on both snapshots.
    index_vault_with_desktop(tmp.path(), &vault, &device);
    let indexed = snapshot_all(&deps, &vault, &unicode_id, &sigma_id);
    assert!(
        clean_close::matches(&vault.join(".memry/core/index.db")),
        "CLI read commands must preserve index.db.clean-close"
    );

    remove_index(&vault);
    let unindexed = snapshot_all(&deps, &vault, &unicode_id, &sigma_id);

    // Sanity-check key expectations on the unindexed snapshot.
    assert_eq!(
        unindexed["links_unicode"]["backlinks"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(unindexed["mentions_unicode"].as_array().unwrap().len(), 2);
    assert_eq!(unindexed["mentions_sigma"].as_array().unwrap().len(), 1);
    assert_eq!(
        unindexed["mentions_sigma"][0]["sourceId"],
        json!(mentioner_id)
    );
    assert_eq!(
        unindexed["journal_tags"],
        json!([{ "tag": "café", "count": 1 }, { "tag": "Daily", "count": 2 }])
    );
    // Exact word count preserves inline code and fenced code tokens (not stripped).
    assert_eq!(
        unindexed["journal_stats"],
        json!({ "year": 2025, "entries": 2, "words": 16 })
    );
    let prop_types: HashMap<&str, &str> = unindexed["folder_props"]["properties"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| (p["name"].as_str().unwrap(), p["type"].as_str().unwrap()))
        .collect();
    assert_eq!(prop_types.get("status"), Some(&"text"));
    assert_eq!(prop_types.get("score"), Some(&"number"));
    assert_eq!(prop_types.get("approved"), Some(&"checkbox"));
    assert_eq!(prop_types.get("due"), Some(&"date"));
    assert_eq!(prop_types.get("labels"), Some(&"multiselect"));
    assert!(!prop_types.contains_key("cover"));

    for (name, expected) in &unindexed {
        assert_eq!(
            indexed.get(name).unwrap(),
            expected,
            "indexed output drifted from unindexed baseline for `{name}`"
        );
    }

    // Re-index via Desktop, then verify stale-hash fallback on a freshly CLI-written note.
    index_vault_with_desktop(tmp.path(), &vault, &device);
    let fresh_cli = run_json(
        &deps,
        &vault,
        &[
            "notes",
            "create",
            "AfterIndex",
            "--folder",
            "Work",
            "--content",
            "Fresh CLI link [[Ödeme Toplantısı]]",
        ],
    );
    let fresh_id = fresh_cli["id"].as_str().unwrap().to_owned();
    let links_after = run_json(&deps, &vault, &["notes", "links", &unicode_id]);
    let backlink_ids: Vec<&str> = links_after["backlinks"]
        .as_array()
        .unwrap()
        .iter()
        .map(|b| b["id"].as_str().unwrap())
        .collect();
    assert!(
        backlink_ids.contains(&fresh_id.as_str()),
        "stale-hash fallback must include freshly CLI-written backlink: {backlink_ids:?}"
    );
}

/// Data-only domain commands (`tasks stats|list|tags`, `inbox stats|list|tags`) never open
/// `index.db`, so they keep succeeding even when `index.db` is corrupt — while commands that
/// read `index.db` (`search stats`, `notes links`) still fail closed and leave `index.db`
/// untouched with no clean-close sentinel.
#[test]
fn data_only_domain_reads_skip_index_db_and_index_reads_fail_closed() {
    let (_tmp, vault, deps, _device) = setup();
    let n1 = run_json(
        &deps,
        &vault,
        &["notes", "create", "Alpha", "--content", "x"],
    );
    let n1_id = n1["id"].as_str().unwrap().to_owned();
    run_json(&deps, &vault, &["tasks", "create", "Ship perf PR"]);
    run_json(&deps, &vault, &["inbox", "capture", "Check sentinel"]);

    // Clean run stamps `index.db.clean-close` and preserves it on subsequent reads.
    let index = vault.join(".memry/core/index.db");
    let sentinel = clean_close::sentinel_path(&index);
    let _ = run_json(&deps, &vault, &["search", "stats"]);
    assert!(sentinel.exists(), "clean CLI search must stamp sentinel");
    let _ = run_json(&deps, &vault, &["search", "stats"]);
    assert!(sentinel.exists(), "subsequent read must preserve sentinel");

    // Corrupt index.db on disk (and clear sidecars).
    for side in ["index.db-wal", "index.db-shm", "index.db.clean-close"] {
        let _ = std::fs::remove_file(vault.join(".memry/core").join(side));
    }
    std::fs::write(&index, b"corrupted index bytes").unwrap();

    // Pure data.db domain reads still succeed without touching index.db.
    for cmd in [
        &["tasks", "stats"][..],
        &["tasks", "list"][..],
        &["tasks", "tags"][..],
        &["inbox", "stats"][..],
        &["inbox", "list"][..],
        &["inbox", "tags"][..],
        &["journal", "tags"][..],
        &["folder-view", "properties", "."][..],
    ] {
        let _ = run_json(&deps, &vault, cmd);
    }
    assert_eq!(
        std::fs::read(&index).unwrap(),
        b"corrupted index bytes",
        "data-only and fallback reads must leave damaged index.db untouched"
    );

    // Index-backed commands fail closed and never write a sentinel.
    for cmd in [&["search", "stats"][..], &["notes", "links", &n1_id][..]] {
        let (code, _, err) = run(&deps, &vault, cmd);
        assert_eq!(code, 1, "{cmd:?} must fail closed on corrupt index.db");
        assert!(!err.is_empty());
    }
    assert!(!sentinel.exists(), "corrupt open must never write sentinel");
    assert_eq!(std::fs::read(&index).unwrap(), b"corrupted index bytes");
}

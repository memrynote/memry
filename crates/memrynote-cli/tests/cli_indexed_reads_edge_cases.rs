//! Edge-case regression tests for indexed CLI reads:
//! - Stale `Search::reindex` while `note_stats` is already fresh (Desktop measures `note_stats`
//!   before `Search::reindex_until` runs).
//! - Unicode 7–15 case folding (`unlinked-mentions` fallback for Georgian Mtavruli `ᲑᲐᲠ`/`ბარ`).
//! - Ambiguous `folder-view properties` YAML values (`"42"` under `number`, `"true"` under
//!   `checkbox`, `42` under `text`, `"[1, 2]"` string vs `[1, 2]` array).
//! - Unified `journal tags` parser across indexed (`header_tags`) and disk fallback on scalar
//!   tags and non-string YAML list items.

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
    let (public, _) = sodium::sign_seed_keypair(&[9u8; 32]).unwrap();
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

fn desktop_index(
    tmp: &Path,
    vault: &Path,
    device: &LocalDevice,
    defs: &BTreeMap<String, String>,
    run_search_reindex: bool,
) {
    let index_path = vault.join(".memry/core/index.db");
    let _ = clean_close::invalidate(&index_path);
    let _ = clean_close::invalidate(&vault.join(".memry/core/data.db"));

    let registry = VaultRegistry::new(Arc::new(AppConfig::load(tmp.join("memry-config.json"))));
    let session = Session::new(registry);
    let opened = session.open(vault, OpenSource::Select).unwrap();
    let feed = opened.vault.vault.external_feed_for(device);
    let converter = Converter::new(CalloutTypes::new(Vec::new()));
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
                indexed_properties(user.iter(), |k| defs.get(k).cloned())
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

    if run_search_reindex {
        opened.vault.search.reindex().expect("Search::reindex");
    }
    let _ = opened.vault.search.index_note_files(measured).unwrap();
    opened
        .vault
        .search
        .set_properties_typed_with(defs.clone())
        .unwrap();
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
}

/// Covers blocking review cases:
/// 1. Fresh `note_stats` + stale `Search::reindex` (`notes links` and `notes unlinked-mentions`).
/// 2. Unicode 11.0 Georgian Mtavruli (`ᲑᲐᲠ` / `ბარ`) fallback in `notes unlinked-mentions`.
/// 3. Ambiguous `folder-view properties` YAML values under vault property definitions.
/// 4. Unified `journal tags` parsing on scalar and non-string YAML tag values.
#[test]
fn indexed_reads_match_unindexed_on_stale_reindex_unicode11_ambiguous_props_and_journal_tags() {
    let (tmp, vault, deps, device) = setup();

    // Target 1: ASCII title to test stale Search::reindex while note_stats is fresh.
    let target = run_json(
        &deps,
        &vault,
        &[
            "notes",
            "create",
            "QuarterlyPlan",
            "--folder",
            "Work",
            "--content",
            "Target body.",
        ],
    );
    let target_id = target["id"].as_str().unwrap().to_owned();

    // Target 2: Unicode 11.0 Georgian Mtavruli (SQLite unicode61 does NOT fold ᲑᲐᲠ <-> ბარ).
    let georgian = run_json(
        &deps,
        &vault,
        &[
            "notes",
            "create",
            "ᲑᲐᲠ",
            "--folder",
            "Work",
            "--content",
            "Georgian Mtavruli target.",
        ],
    );
    let georgian_id = georgian["id"].as_str().unwrap().to_owned();

    // Note that starts with no link/mention to QuarterlyPlan, and mentions lowercase Georgian ბარ.
    let editor = run_json(
        &deps,
        &vault,
        &[
            "notes",
            "create",
            "Editor",
            "--folder",
            "Work",
            "--content",
            "Mentions ბარ in lowercase Georgian.",
        ],
    );
    let editor_id = editor["id"].as_str().unwrap().to_owned();
    let editor_path = vault.join(editor["path"].as_str().unwrap());

    // Note holding all 4 ambiguous YAML property shapes plus a real array.
    let props_note = run_json(
        &deps,
        &vault,
        &[
            "notes",
            "create",
            "AmbiguousProps",
            "--folder",
            "Work",
            "--content",
            "Property edge cases.",
        ],
    );
    let props_path = vault.join(props_note["path"].as_str().unwrap());
    std::fs::write(
        &props_path,
        concat!(
            "---\n",
            "quoted_num: \"42\"\n",
            "quoted_bool: \"true\"\n",
            "num_as_text: 42\n",
            "bracket_str: \"[1, 2]\"\n",
            "real_list:\n  - a\n  - b\n",
            "---\n\nProperty edge cases.\n",
        ),
    )
    .unwrap();

    // Journal days with scalar tag and non-string YAML list items.
    run_json(&deps, &vault, &["journal", "write", "2025-06-01", "Day 1"]);
    run_json(&deps, &vault, &["journal", "write", "2025-06-02", "Day 2"]);
    let j1 = vault.join("journal/2025-06-01.md");
    let j2 = vault.join("journal/2025-06-02.md");
    std::fs::write(&j1, "---\ntags: solo\n---\n\nDay 1\n").unwrap();
    std::fs::write(
        &j2,
        "---\ntags:\n  - 2025\n  - true\n  - Daily\n---\n\nDay 2\n",
    )
    .unwrap();

    // Define conflicting property types in `note_properties.typed_with`.
    let defs: BTreeMap<String, String> = [
        ("quoted_num".to_owned(), "number".to_owned()),
        ("quoted_bool".to_owned(), "checkbox".to_owned()),
        ("num_as_text".to_owned(), "text".to_owned()),
    ]
    .into_iter()
    .collect();

    // Full Desktop index (feeds Yjs, runs Search::reindex, indexes note_stats + note_properties).
    desktop_index(tmp.path(), &vault, &device, &defs, true);

    // Verify Unicode 11.0 Georgian Mtavruli, ambiguous folder-view properties, and journal tags
    // match between indexed and unindexed.
    let idx_georgian = run_json(&deps, &vault, &["notes", "unlinked-mentions", &georgian_id]);
    let idx_props = run_json(&deps, &vault, &["folder-view", "properties", "Work"]);
    let idx_jtags = run_json(&deps, &vault, &["journal", "tags"]);

    // Now simulate Desktop editing `Editor` on disk + feeding Yjs + measuring `note_stats`
    // WITHOUT running `Search::reindex` yet: `note_stats` is fresh, `fts_notes`/`note_links` lag!
    std::fs::write(
        &editor_path,
        "Now links [[QuarterlyPlan]] and mentions ბარ.\n",
    )
    .unwrap();
    desktop_index(tmp.path(), &vault, &device, &defs, false);
    let stale_reindex_links = run_json(&deps, &vault, &["notes", "links", &target_id]);

    // Edit again to a plain-text mention (no link) and re-measure note_stats without reindex.
    std::fs::write(&editor_path, "Now mentions QuarterlyPlan in plain text.\n").unwrap();
    desktop_index(tmp.path(), &vault, &device, &defs, false);
    let stale_reindex_mentions =
        run_json(&deps, &vault, &["notes", "unlinked-mentions", &target_id]);

    // Compare everything against unindexed disk scans.
    remove_index(&vault);
    let unidx_mentions = run_json(&deps, &vault, &["notes", "unlinked-mentions", &target_id]);
    let unidx_props = run_json(&deps, &vault, &["folder-view", "properties", "Work"]);
    let unidx_jtags = run_json(&deps, &vault, &["journal", "tags"]);

    assert_eq!(
        stale_reindex_links["backlinks"].as_array().unwrap().len(),
        1,
        "stale Search::reindex with fresh note_stats must fall back and see new backlink"
    );
    assert_eq!(stale_reindex_links["backlinks"][0]["id"], json!(editor_id));
    assert_eq!(stale_reindex_mentions, unidx_mentions);
    assert_eq!(unidx_mentions.as_array().unwrap().len(), 1);
    assert_eq!(unidx_mentions[0]["sourceId"], json!(editor_id));

    assert_eq!(idx_georgian.as_array().unwrap().len(), 1);
    assert_eq!(idx_georgian[0]["sourceId"], json!(editor_id));

    assert_eq!(idx_props, unidx_props);
    let kinds: HashMap<&str, &str> = idx_props["properties"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| (p["name"].as_str().unwrap(), p["type"].as_str().unwrap()))
        .collect();
    assert_eq!(kinds.get("quoted_num"), Some(&"text"));
    assert_eq!(kinds.get("quoted_bool"), Some(&"text"));
    assert_eq!(kinds.get("num_as_text"), Some(&"number"));
    assert_eq!(kinds.get("bracket_str"), Some(&"text"));
    assert_eq!(kinds.get("real_list"), Some(&"multiselect"));

    assert_eq!(idx_jtags, unidx_jtags);
    assert_eq!(
        idx_jtags,
        json!([{ "tag": "Daily", "count": 1 }, { "tag": "solo", "count": 1 }])
    );
}

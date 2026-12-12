//! `search` and `graph` of `memrynote-cli` (#3552) over the app's owners: the real binary, with
//! the app closed, prints the app's graph, counts, tags and recents where the TypeScript CLI
//! computed its own (`deliberate-differences.json`, the `search` and `graph` entries).

#[path = "../../memry-desktop/tests/device_key/mod.rs"]
mod device_key;
#[path = "../../memry-desktop/tests/vault_env/mod.rs"]
mod vault_env;

use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::Arc;

use memry_core::seams::secure_store::SecureStore;
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::vault::consumer::identity::NoteIdentity;
use serde_json::{Value, json};

/// The public half of the key `device-id.pub` names (the golden scenarios' device).
const DEVICE_PUBLIC: &str = "11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=\n";

fn run(app_data: &Path, vault: &Path, args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_memrynote-cli"))
        .arg("--vault")
        .arg(vault)
        .arg("--json")
        .args(args)
        .env("MEMRY_APP_DATA_DIR", app_data)
        .env(
            "MEMRY_ELECTRON_PROFILE_DIR",
            app_data.join("no-electron-profile"),
        )
        .output()
        .expect("run memrynote-cli")
}

fn cli(app_data: &Path, vault: &Path, args: &[&str]) -> Value {
    let out = run(app_data, vault, args);
    assert!(
        out.status.success(),
        "{args:?} failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    serde_json::from_slice(&out.stdout).expect("JSON output")
}

/// The exit code and stderr of a command that fails.
fn refused(app_data: &Path, vault: &Path, args: &[&str]) -> (Option<i32>, String) {
    let out = run(app_data, vault, args);
    assert!(out.stdout.is_empty(), "{args:?} printed output");
    (
        out.status.code(),
        String::from_utf8_lossy(&out.stderr).into_owned(),
    )
}

fn identity(store: Arc<dyn SecureStore>) -> Option<Arc<dyn NoteIdentity>> {
    Some(NotesIdentity::new(store))
}

fn setup() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let app_data = tmp.path().join("appdata");
    std::fs::create_dir_all(&app_data).unwrap();
    std::fs::write(app_data.join("device-id.pub"), DEVICE_PUBLIC).unwrap();
    let vault = tmp.path().join("vault");
    (tmp, app_data, vault)
}

fn create(app_data: &Path, vault: &Path, title: &str, content: &str) -> String {
    let note = cli(
        app_data,
        vault,
        &["notes", "create", title, "--content", content],
    );
    note["id"].as_str().unwrap().to_owned()
}

fn ids(list: &Value) -> Vec<&str> {
    let mut ids: Vec<&str> = list
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["id"].as_str().unwrap())
        .collect();
    ids.sort_unstable();
    ids
}

fn sorted(mut ids: Vec<&str>) -> Vec<&str> {
    ids.sort_unstable();
    ids
}

/// The graph is the app's (Electron's `getGraphData`) over the index the app keeps: a wiki link
/// is an edge `<source>-<target>-wikilink` and a title no note has is a ghost. A local graph
/// walks whole hops: a depth of 1.5 takes two, and 0 or less keeps the note alone.
#[test]
fn the_graph_is_the_apps_graph_and_a_local_graph_walks_whole_hops() {
    let mut e = vault_env::env(identity);
    e.write("Alpha.md", "to [[Beta]] and [[Missing]]\n");
    e.write("Beta.md", "to [[Gamma]]\n");
    e.write("Gamma.md", "gamma body\n");
    e.open();
    e.after_reconcile();
    let id = |path: &str| {
        e.rows()
            .into_iter()
            .find(|(_, at)| at == path)
            .map(|(id, _)| id)
            .unwrap_or_else(|| panic!("{path} not indexed"))
    };
    let (a, b, c) = (id("Alpha.md"), id("Beta.md"), id("Gamma.md"));
    e.close();
    let (app_data, vault) = (e.vault.with_extension("appdata"), e.vault.clone());
    let ghost = "ghost:Missing";
    // The index pass the app runs after an open, here from the command line.
    cli(&app_data, &vault, &["vault", "reindex"]);

    let graph = cli(&app_data, &vault, &["graph", "data"]);
    let notes: Vec<&str> = ids(&graph["nodes"])
        .into_iter()
        .filter(|node| *node != "inbox")
        .collect();
    assert_eq!(notes, sorted(vec![&a, &b, &c, ghost]), "{graph}");
    assert_eq!(
        ids(&graph["edges"]),
        sorted(vec![
            &format!("{a}-{b}-wikilink"),
            &format!("{a}-{ghost}-wikilink"),
            &format!("{b}-{c}-wikilink"),
        ]),
        "{graph}"
    );

    let one_hop = cli(&app_data, &vault, &["graph", "local", &a, "--depth", "1"]);
    assert_eq!(ids(&one_hop["nodes"]), sorted(vec![&a, &b, ghost]));
    let two_hops = cli(&app_data, &vault, &["graph", "local", &a, "--depth", "1.5"]);
    assert_eq!(ids(&two_hops["nodes"]), sorted(vec![&a, &b, &c, ghost]));
    let default = cli(&app_data, &vault, &["graph", "local", &a]);
    assert_eq!(ids(&default["nodes"]), ids(&two_hops["nodes"]));
    let alone = cli(&app_data, &vault, &["graph", "local", &c, "--depth", "-1"]);
    assert_eq!(ids(&alone["nodes"]), [c.as_str()]);
    assert_eq!(alone["edges"], json!([]));
}

/// The recents are the app's: one row per item, `<itemType>:<itemId>`, newest first, none whose
/// item is gone, and an add with no title or query is refused as the app refuses it. They are written under the
/// device of `device-id.pub`; without it the add is refused and the reads still run.
#[test]
fn search_reasons_are_the_apps_recents() {
    let (_tmp, app_data, vault) = setup();
    let a = create(&app_data, &vault, "Alpha", "a");
    let b = create(&app_data, &vault, "Beta", "b");

    cli(
        &app_data,
        &vault,
        &["search", "add-reason", &a, "note", "Alpha", "alp"],
    );
    cli(
        &app_data,
        &vault,
        &["search", "add-reason", &b, "note", "Beta", "bet"],
    );
    let gone = cli(
        &app_data,
        &vault,
        &["search", "add-reason", "no-such-task", "task", "Gone", "go"],
    );
    assert_eq!(gone["id"], "task:no-such-task");
    let again = cli(
        &app_data,
        &vault,
        &["search", "add-reason", &a, "note", "Alpha again", "alpha"],
    );
    assert_eq!(again["id"], format!("note:{a}"));
    assert_eq!(again["itemTitle"], "Alpha again");

    let reasons = cli(&app_data, &vault, &["search", "reasons"]);
    let rows: Vec<(&str, &str)> = reasons
        .as_array()
        .unwrap()
        .iter()
        .map(|row| {
            (
                row["id"].as_str().unwrap(),
                row["searchQuery"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        rows,
        [
            (format!("note:{a}").as_str(), "alpha"),
            (format!("note:{b}").as_str(), "bet")
        ]
    );

    assert_eq!(
        refused(&app_data, &vault, &["search", "add-reason", &a, "note"]),
        (Some(1), "Missing item title\n".to_owned())
    );
    assert_eq!(
        refused(
            &app_data,
            &vault,
            &["search", "add-reason", &a, "note", "Alpha"]
        ),
        (Some(1), "Missing search query\n".to_owned())
    );

    std::fs::remove_file(app_data.join("device-id.pub")).unwrap();
    assert_eq!(
        refused(&app_data, &vault, &["search", "clear-reasons"]),
        (
            Some(1),
            "Open MemryNote once, then run this command again.\n".to_owned()
        )
    );
    assert_eq!(cli(&app_data, &vault, &["search", "reasons"]), reasons);
}

/// The counts are the app's `search:get-stats`, which never dates the index; `search tags` is
/// the app's `search:get-all-tags`: the tags notes, tasks and captures carry, not one only a
/// definition holds. A full text search is not ported yet.
#[test]
fn search_stats_and_tags_are_the_apps_and_a_text_search_is_not_ported() {
    let (_tmp, app_data, vault) = setup();
    cli(
        &app_data,
        &vault,
        &[
            "notes",
            "create",
            "Alpha",
            "--tag",
            "Work",
            "--content",
            "a",
        ],
    );
    cli(
        &app_data,
        &vault,
        &["tags", "set-color", "Defined", "#00ff00"],
    );

    assert_eq!(
        cli(&app_data, &vault, &["search", "stats"]),
        json!({
            "totalNotes": 1,
            "totalJournals": 0,
            "totalTasks": 0,
            "totalInboxItems": 0,
            "totalIndexed": 1,
            "lastIndexedAt": null
        })
    );
    assert_eq!(cli(&app_data, &vault, &["search", "tags"]), json!(["Work"]));
    assert_eq!(
        refused(&app_data, &vault, &["search", "alpha", "--type", "note"]),
        (
            Some(1),
            "`memrynote search alpha` is not available in this build yet.\n".to_owned()
        )
    );
}

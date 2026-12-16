//! `search` and `graph` of `memrynote-cli` (#3552) over the app's owners: the real binary, with
//! the app closed, prints the app's graph, counts, tags and recents where the TypeScript CLI
//! computed its own (`deliberate-differences/`, the `search` and `graph` entries).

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
/// definition holds.
#[test]
fn search_stats_and_tags_are_the_apps() {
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
}

/// `search <text>` is the app's `search:query` as one flat list in the TypeScript's fields:
/// notes, then journal days, tasks and captures, each kind ranked by the app, a snippet only
/// where the app marks a match, a path only for notes. A note this process wrote is found at
/// once, by its body text off Windows: the write runs the index pass (#7697). The kinds only the TypeScript
/// searched find nothing. A text search reads no settings, so it runs before the app has left its device.
#[test]
fn search_text_is_the_apps_search_as_a_flat_list() {
    let (_tmp, app_data, vault) = setup();
    let note = create(&app_data, &vault, "Alpha", "alpha body");
    let task = cli(
        &app_data,
        &vault,
        &["tasks", "create", "alpha task", "--description", "do alpha"],
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let capture = cli(&app_data, &vault, &["inbox", "capture", "alpha capture"])["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let task_hit = json!({
        "kind": "task", "id": task, "title": "alpha task", "snippet": "do <mark>alpha</mark>"
    });
    let capture_hit = json!({
        "kind": "inbox", "id": capture, "title": "alpha capture",
        "snippet": "<mark>alpha</mark> capture"
    });
    #[cfg(unix)]
    let note_hit = json!({
        "kind": "note", "id": note, "title": "Alpha", "path": "Alpha.md",
        "snippet": "<mark>alpha</mark> body"
    });
    // Windows reads no file the app has not fed (`unfed_file`): the title is the match.
    #[cfg(not(unix))]
    let note_hit = json!({ "kind": "note", "id": note, "title": "Alpha", "path": "Alpha.md" });
    assert_eq!(
        cli(&app_data, &vault, &["search", "alpha"]),
        json!([note_hit, task_hit, capture_hit])
    );

    cli(&app_data, &vault, &["vault", "reindex"]);
    assert_eq!(
        cli(&app_data, &vault, &["search", "alpha"]),
        json!([note_hit, task_hit, capture_hit])
    );
    assert_eq!(
        cli(
            &app_data,
            &vault,
            &["search", "alpha", "--type", "inbox,note"]
        ),
        json!([note_hit, capture_hit])
    );
    assert_eq!(
        cli(
            &app_data,
            &vault,
            &["search", "alpha", "--offset", "1", "--limit", "1"]
        ),
        json!([task_hit])
    );
    assert_eq!(
        cli(
            &app_data,
            &vault,
            &[
                "search",
                "alpha",
                "--from",
                "2000-01-01",
                "--to",
                "2000-12-31"
            ]
        ),
        json!([])
    );
    assert_eq!(
        cli(
            &app_data,
            &vault,
            &["search", "alpha", "--type", "reminder,calendar"]
        ),
        json!([])
    );
    assert_eq!(
        refused(&app_data, &vault, &["search", "alpha", "--from", "soon"]),
        (
            Some(1),
            "--from and --to take a date (YYYY-MM-DD) or an ISO time\n".to_owned()
        )
    );

    std::fs::remove_file(app_data.join("device-id.pub")).unwrap();
    assert_eq!(
        cli(&app_data, &vault, &["search", "alpha"]),
        json!([note_hit, task_hit, capture_hit])
    );
    assert_eq!(cli(&app_data, &vault, &["search"]), json!([]));
}

/// An index the search cannot read fails a text search, as it fails `search stats`, so a broken
/// index never reads as no matches.
#[test]
fn search_text_fails_on_an_index_it_cannot_read() {
    let (_tmp, app_data, vault) = setup();
    cli(&app_data, &vault, &["tasks", "create", "alpha task"]);
    let index = vault.join(".memry/core/index.db");
    rusqlite::Connection::open(&index)
        .unwrap()
        // A task table the open keeps (it has the name) and no search can read.
        .execute_batch("DROP TABLE fts_tasks; CREATE TABLE fts_tasks(x);")
        .unwrap();

    let (code, stderr) = refused(&app_data, &vault, &["search", "alpha"]);
    assert_eq!(code, Some(1), "{stderr}");
    assert!(
        stderr.starts_with("The search index cannot be read here (")
            && stderr.ends_with("Open MemryNote, which repairs it, then run this command again.\n"),
        "{stderr}"
    );
}

/// `folders template` reads the template a new note in the folder takes, from the nearest folder
/// that names one, and sets or clears the folder's own in its `.folder.md`, keeping the file's
/// icon and `inherit: false`. An id that is not one of the vault's templates is refused. The read
/// needs no device.
#[test]
fn folders_template_reads_and_sets_the_apps_folder_template() {
    let (_tmp, app_data, vault) = setup();
    let template = cli(&app_data, &vault, &["templates", "create", "Daily"])["id"]
        .as_str()
        .unwrap()
        .to_owned();
    cli(&app_data, &vault, &["folders", "create", "Work/Deep"]);
    std::fs::write(vault.join("Work/.folder.md"), "---\nicon: star\n---\n").unwrap();
    std::fs::write(
        vault.join("Work/Deep/.folder.md"),
        "---\ninherit: false\n---\n",
    )
    .unwrap();

    assert_eq!(
        cli(
            &app_data,
            &vault,
            &["folders", "template", "Work", &template]
        ),
        json!({ "folder": "Work", "template": template })
    );
    assert_eq!(
        cli(&app_data, &vault, &["folders", "template", "Work/Deep"]),
        json!({ "folder": "Work/Deep", "template": null })
    );
    let file = std::fs::read_to_string(vault.join("Work/.folder.md")).unwrap();
    assert!(file.contains("icon: star"), "{file}");
    for args in [
        &["folders", "template", "Work/Deep", &template][..],
        &["folders", "template", "Work/Deep", "--clear"],
    ] {
        cli(&app_data, &vault, args);
        let deep = std::fs::read_to_string(vault.join("Work/Deep/.folder.md")).unwrap();
        assert!(deep.contains("inherit: false"), "{args:?}: {deep}");
    }
    assert_eq!(
        refused(&app_data, &vault, &["folders", "template", ".", "nope"]),
        (Some(1), "Template not found: nope\n".to_owned())
    );
    assert_eq!(
        cli(
            &app_data,
            &vault,
            &["folders", "template", "Work", "--clear"]
        ),
        json!({ "folder": "Work", "template": null })
    );
    assert_eq!(
        cli(&app_data, &vault, &["folders", "template", "."]),
        json!({ "folder": "", "template": null })
    );

    cli(
        &app_data,
        &vault,
        &["folders", "template", "Work", &template],
    );
    std::fs::remove_file(vault.join("Work/Deep/.folder.md")).unwrap();
    std::fs::remove_file(app_data.join("device-id.pub")).unwrap();
    assert_eq!(
        cli(&app_data, &vault, &["folders", "template", "Work/Deep"]),
        json!({ "folder": "Work/Deep", "template": template })
    );
}

//! `tags impact|objects|linked-here|pin|unpin|reorder` of `memrynote-cli` (#3552) on the app's
//! own reads and tag hub: the real binary writes with the app closed, the app's next open
//! indexes what it wrote, and the command line's reads then answer from that index. Where it
//! answers differently from the TypeScript CLI is in `deliberate-differences.json` (the
//! `tags impact|objects|linked-here` and `tags pin|unpin` entries).

#[path = "../../memry-desktop/tests/device_key/mod.rs"]
mod device_key;
#[path = "../../memry-desktop/tests/vault_env/mod.rs"]
mod vault_env;

use std::path::Path;
use std::process::{Command, Output};
use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use memry_core::crypto::sodium;
use memry_core::seams::secure_store::SecureStore;
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::index::NoteIndex;
use memry_desktop::seams::secure_store::DEVICE_PUBLIC_FILE;
use memry_desktop::vault::consumer::identity::NoteIdentity;
use serde_json::{Value, json};

fn identity(store: Arc<dyn SecureStore>) -> Option<Arc<dyn NoteIdentity>> {
    Some(NotesIdentity::new(store))
}

/// Leaves `device-id.pub` in `dir` as the app does, for the key of [`device_key::with_device_key`].
fn publish_device(dir: &Path) {
    let (public, _) = sodium::sign_seed_keypair(&[7u8; 32]).unwrap();
    std::fs::create_dir_all(dir).unwrap();
    std::fs::write(
        dir.join(DEVICE_PUBLIC_FILE),
        format!("{}\n", STANDARD.encode(public)),
    )
    .unwrap();
}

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

/// Opens the vault in the app, with its note index running, until every note is read into it.
fn index_in_app(e: &mut vault_env::Env) {
    e.open();
    e.facts_until(vault_env::indexed);
    let deadline = Instant::now() + Duration::from_secs(60);
    let search = e.session.current().expect("open").search;
    while !search.unindexed_notes(false).unwrap().is_empty() {
        assert!(Instant::now() < deadline, "the app never indexed the notes");
        std::thread::sleep(Duration::from_millis(20));
    }
    e.close();
}

/// The tags a note's record pins.
fn pinned(vault: &Path, id: &str) -> Value {
    let conn = rusqlite::Connection::open(vault.join(".memry/core/data.db")).unwrap();
    let payload: String = conn
        .query_row(
            "SELECT payload FROM sync_items WHERE item_type = 'note' AND item_id = ?1",
            [id],
            |row| row.get(0),
        )
        .unwrap();
    serde_json::from_str::<Value>(&payload).unwrap()["pinnedTags"].clone()
}

fn titles(matches: &Value) -> Vec<&str> {
    matches["matches"]
        .as_array()
        .unwrap()
        .iter()
        .map(|found| found["title"].as_str().unwrap())
        .collect()
}

/// The reads answer from the app's note index: before the app indexed what the command line
/// wrote they count nothing (the TypeScript CLI read the files), after it they count the notes,
/// values, objects and links. A pin is written on the note's record, which the command line's
/// create made, so it lands at once (the TypeScript CLI refused every note it wrote).
#[test]
fn reads_answer_from_the_apps_index_and_a_pin_lands_on_the_record() {
    let mut e = vault_env::env(identity);
    let index = NoteIndex::new(e.tier.clone(), |_| {}, |_| {}, |_| {});
    index.register(&e.session);
    index_in_app(&mut e);
    let app_data = e.vault.with_extension("appdata");
    publish_device(&app_data);
    let vault = e.vault.clone();
    let cli = |args: &[&str]| cli(&app_data, &vault, args);

    cli(&["tags", "color", "Company", "--color", "#111111"]);
    cli(&["tags", "color", "Person", "--color", "#222222"]);
    let schema = ["tags", "schema", "add-field"];
    cli(&[&schema[..], &["Company", "Industry", "--type", "text"]].concat());
    cli(&[
        &schema[..],
        &[
            "Person", "Employer", "--type", "relation", "--target", "Company",
        ],
    ]
    .concat());
    let acme = cli(&[
        "notes",
        "create",
        "Acme",
        "--tag",
        "Company",
        "--properties",
        r#"{"Industry":"Rockets"}"#,
    ]);
    let acme = acme["id"].as_str().unwrap().to_owned();
    let employer = json!({ "Employer": [format!("memry://note/{acme}")] }).to_string();
    let ada = cli(&[
        "notes",
        "create",
        "Ada",
        "--tag",
        "Person",
        "--properties",
        &employer,
        "--content",
        "Works at [[Acme]]",
    ]);
    let ada = ada["id"].as_str().unwrap().to_owned();

    assert_eq!(titles(&cli(&["tags", "objects"])), Vec::<&str>::new());
    assert_eq!(
        cli(&["tags", "impact", "become-objects", "Company"]),
        json!({ "kind": "become-objects", "notes": 0 })
    );

    index_in_app(&mut e);

    assert_eq!(
        cli(&["tags", "impact", "delete-tag", "Company"]),
        json!({
            "kind": "delete-tag", "notes": 1, "tasks": 0, "values": 1, "fields": 1,
            "templateName": null,
        })
    );
    assert_eq!(
        cli(&["tags", "impact", "rename-field", "Industry"]),
        json!({ "kind": "rename-field", "notes": 1, "tasks": 0, "tags": ["company"] })
    );
    assert_eq!(
        cli(&["tags", "impact", "set-extends", "Person", "Company"]),
        json!({ "kind": "set-extends", "notes": 1, "gained": ["Industry"], "lost": [] })
    );
    let objects = cli(&["tags", "objects"]);
    let mut found = titles(&objects);
    found.sort_unstable();
    assert_eq!(found, ["Acme", "Ada"]);
    assert_eq!(
        titles(&cli(&["tags", "objects", "Company", "--query", "ac"])),
        ["Acme"]
    );

    let linked = cli(&["tags", "linked-here", &acme]);
    let relation = &linked[0];
    assert_eq!(
        (&relation["kind"], &relation["field"], &relation["total"]),
        (&json!("relation"), &json!("Employer"), &json!(1))
    );
    assert_eq!(relation["items"][0]["noteId"], json!(ada));

    assert_eq!(
        cli(&["tags", "pin", "Person", &ada]),
        json!({ "success": true })
    );
    assert_eq!(pinned(&vault, &ada), json!(["Person"]));
    assert_eq!(
        cli(&["tags", "unpin", "person", &ada]),
        json!({ "success": true })
    );
    assert_eq!(pinned(&vault, &ada), json!([]));
}

/// A reorder without `--category` keeps each tag in the category it sits in; with one it moves
/// them, and `none` takes them out.
#[test]
fn a_reorder_keeps_each_tags_category_unless_one_is_given() {
    let tmp = tempfile::tempdir().unwrap();
    let app_data = tmp.path().join("appdata");
    publish_device(&app_data);
    let vault = tmp.path().join("vault");
    let cli = |args: &[&str]| cli(&app_data, &vault, args);

    let people = cli(&["tags", "categories", "create", "People"]);
    let people = people["id"].as_str().unwrap();
    cli(&["tags", "reorder", "Ada", "--category", people]);

    assert_eq!(
        cli(&["tags", "reorder", "Bob", "ada"]),
        json!({ "success": true, "tags": [
            { "tag": "bob", "categoryId": null, "sortOrder": 0 },
            { "tag": "ada", "categoryId": people, "sortOrder": 1 },
        ]})
    );
    assert_eq!(
        cli(&["tags", "reorder", "Ada", "--category", "none"])["tags"][0]["categoryId"],
        Value::Null
    );
    assert_eq!(
        cli(&["tags", "categories", "list"])[0]["tagCount"],
        json!(0)
    );
}

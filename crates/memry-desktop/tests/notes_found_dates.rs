//! The first open of a folder keeps each found file's dates (#3547): a new note's record carries
//! the file's modification time as `modifiedAt`, with its frontmatter properties and aliases in
//! the same write, as Electron's indexer gives it (`syncNoteToCache`, `vault/note-sync.ts`).
//! The record a push sends is that one, never one stamped with the open's time.

#[allow(unused_imports)]
use crate::device_key;
#[allow(unused_imports)]
use crate::vault_env;

use std::fs::File;
use std::time::{Duration, UNIX_EPOCH};

use memry_core::storage::repositories::sync_items;
use memry_desktop::notes::identity::NotesIdentity;
use serde_json::{Value, json};
use vault_env::{Env, env, indexed};

/// 2023-11-14T22:13:20Z, long before any test runs.
const TOUCHED_S: u64 = 1_700_000_000;
const TOUCHED: &str = "2023-11-14T22:13:20.000Z";
const PLAN: &str = "---\nstatus: Draft\naliases: [Roadmap]\n---\n# Plan\n";
const OTHER: &str = "---\nowner: Kaan\n---\n# Other\n";

/// A vault holding `files`, each last modified at [`TOUCHED_S`], opened once.
fn opened(files: &[(&str, &str)]) -> Env {
    let mut e = env(|store| Some(NotesIdentity::new(store)));
    for (rel, text) in files {
        e.write(rel, text);
        File::options()
            .write(true)
            .open(e.vault.join(rel))
            .unwrap()
            .set_modified(UNIX_EPOCH + Duration::from_secs(TOUCHED_S))
            .unwrap();
    }
    e.open();
    e.facts_until(indexed);
    e
}

/// The payload a push of the note at `path` sends.
fn pushed(e: &Env, path: &str) -> Value {
    let id = e
        .rows()
        .into_iter()
        .find(|(_, p)| p == path)
        .unwrap_or_else(|| panic!("no row at {path}"))
        .0;
    e.core()
        .db_handle()
        .call_blocking(move |conn| {
            let raw = sync_items::push_payload(conn, "note", &id)?.expect("a payload");
            Ok(serde_json::from_str(&raw).unwrap())
        })
        .unwrap()
}

#[test]
fn a_new_file_alone_keeps_its_date_with_its_properties_and_aliases() {
    let e = opened(&[("Plan.md", PLAN)]);
    let plan = pushed(&e, "Plan.md");
    assert_eq!(plan["modifiedAt"], TOUCHED, "{plan}");
    assert_eq!(plan["properties"], json!({ "status": "Draft" }), "{plan}");
    assert_eq!(plan["aliases"], json!(["Roadmap"]), "{plan}");
}

#[test]
fn new_files_together_and_a_large_one_keep_their_dates_with_their_properties_and_aliases() {
    let big = format!("---\naliases: [Huge]\n---\n{}", "x".repeat(200 * 1024));
    let e = opened(&[("Plan.md", PLAN), ("Other.md", OTHER), ("Big.md", &big)]);
    let plan = pushed(&e, "Plan.md");
    assert_eq!(plan["modifiedAt"], TOUCHED, "{plan}");
    assert_eq!(plan["properties"], json!({ "status": "Draft" }), "{plan}");
    assert_eq!(plan["aliases"], json!(["Roadmap"]), "{plan}");
    let other = pushed(&e, "Other.md");
    assert_eq!(other["modifiedAt"], TOUCHED, "{other}");
    assert_eq!(other["properties"], json!({ "owner": "Kaan" }), "{other}");
    let big = pushed(&e, "Big.md");
    assert_eq!(big["modifiedAt"], TOUCHED, "{big}");
    assert_eq!(big["aliases"], json!(["Huge"]), "{big}");
}

//! `bookmarks`, `home-pages` and `icons` of `memrynote-cli` (#3552) through the app's own
//! owners: the real binary, with the app closed, against a real vault. These pin what the golden
//! scenarios cannot reach (records the TypeScript CLI could not seed, ids it minted at random)
//! and the places where the command line answers differently from the TypeScript CLI
//! (`deliberate-differences.json`, the `bookmarks`, `home-pages` and `icons` entries).

use std::path::{Path, PathBuf};
use std::process::{Command, Output};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use memry_core::api::auth::LocalDevice;
use memry_core::api::home_pages::BoardChanges;
use memry_desktop::seams::secure_store::read_device_public;
use memry_desktop::session::{HeadlessDomain, HeadlessDomainOpen, open_headless_domain};
use serde_json::{Value, json};

/// The public half of the key `device-id.pub` names (the golden scenarios' device).
const DEVICE_PUBLIC: &str = "11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=\n";

/// A grey 200 x 100 PNG: wider than the 128 px an icon keeps.
const WIDE_PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAMgAAABkCAAAAADm7SDXAAAAaElEQVR42u3PQREAAAwCIKMb3Qj776AB6RMREREREREREREREREREREREREREREREREREREREREREREREREREREREREREREREREREREREREREREREREREREREREREREREREREREREbkMTmgSSiV5D/wAAAAASUVORK5CYII=";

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

fn stdout(app_data: &Path, vault: &Path, args: &[&str]) -> String {
    let out = run(app_data, vault, args);
    assert!(
        out.status.success(),
        "{args:?} failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8(out.stdout).expect("utf-8 output")
}

fn cli(app_data: &Path, vault: &Path, args: &[&str]) -> Value {
    serde_json::from_str(&stdout(app_data, vault, args)).expect("JSON output")
}

/// The stderr of a command that must fail.
fn refused(app_data: &Path, vault: &Path, args: &[&str]) -> String {
    let out = run(app_data, vault, args);
    assert_eq!(out.status.code(), Some(1), "{args:?} should fail");
    assert!(out.stdout.is_empty());
    String::from_utf8_lossy(&out.stderr).trim().to_owned()
}

fn setup() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let app_data = tmp.path().join("appdata");
    std::fs::create_dir_all(&app_data).unwrap();
    std::fs::write(app_data.join("device-id.pub"), DEVICE_PUBLIC).unwrap();
    let vault = tmp.path().join("vault");
    (tmp, app_data, vault)
}

fn data_db(vault: &Path) -> rusqlite::Connection {
    rusqlite::Connection::open(vault.join(".memry/core/data.db")).unwrap()
}

/// The devices a record's clock has ticked under, and whether it is a tombstone.
fn record(vault: &Path, item_type: &str, item_id: &str) -> (Vec<String>, bool) {
    let (clock, deleted): (String, Option<i64>) = data_db(vault)
        .query_row(
            "SELECT clock, deleted_at FROM sync_items WHERE item_type = ?1 AND item_id = ?2",
            [item_type, item_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap_or_else(|error| panic!("{item_type} {item_id}: {error}"));
    let clock: Value = serde_json::from_str(&clock).unwrap();
    (
        clock.as_object().unwrap().keys().cloned().collect(),
        deleted.is_some(),
    )
}

fn bookmark_count(vault: &Path) -> i64 {
    data_db(vault)
        .query_row(
            "SELECT count(*) FROM sync_items WHERE item_type = 'bookmark'",
            [],
            |row| row.get(0),
        )
        .unwrap()
}

/// A bookmark write is the app's: a synced record whose clock ticks under the device of
/// `device-id.pub`, and a delete leaves a tombstone for the sync to push rather than removing
/// the row.
#[test]
fn bookmark_writes_tick_under_the_public_device_and_leave_tombstones() {
    let (_tmp, app_data, vault) = setup();
    let device = read_device_public(&app_data).unwrap();

    cli(&app_data, &vault, &["bookmarks", "add", "note", "n1"]);
    assert_eq!(
        record(&vault, "bookmark", "bmk_note_n1"),
        (vec![device.device_id().to_owned()], false)
    );

    cli(
        &app_data,
        &vault,
        &["bookmarks", "delete", "bmk_note_n1", "--yes"],
    );
    assert_eq!(
        record(&vault, "bookmark", "bmk_note_n1"),
        (vec![device.device_id().to_owned()], true)
    );
    assert_eq!(cli(&app_data, &vault, &["bookmarks", "list"]), json!([]));
}

/// `bulk-create` checks every item before it writes, and writes them in one transaction: an
/// item that fails `add`'s checks leaves the vault as it was, where the TypeScript CLI kept the
/// items before it.
#[test]
fn a_bulk_create_with_a_bad_item_writes_nothing() {
    let (_tmp, app_data, vault) = setup();
    cli(&app_data, &vault, &["bookmarks", "list"]);

    let items = r#"[{"itemType":"note","itemId":"a"},{"itemType":"note","itemId":" "}]"#;
    assert_eq!(
        refused(&app_data, &vault, &["bookmarks", "bulk-create", items]),
        "Bookmark item id is required"
    );

    assert_eq!(bookmark_count(&vault), 0);
}

/// A board reads as the app's view: widgets in its key order with only the keys the grid reads
/// (a legacy sized widget placed on the grid), and only the cover fields the band reads.
#[test]
fn home_pages_print_the_apps_board_view() {
    let (_tmp, app_data, vault) = setup();
    assert_eq!(cli(&app_data, &vault, &["home-pages", "list"]), json!([]));
    let device = read_device_public(&app_data).unwrap();
    let domain = domain(&vault, device);
    let boards = domain.open.vault.home_pages_for(&domain.local_device);
    let widgets = json!([
        {"id": "w1", "type": "tasks", "x": 0, "y": 0, "w": 4, "h": 2, "config": {"b": 1, "a": 2}, "pinned": true},
        {"id": "w2", "type": "notes", "size": "S"}
    ]);
    let board = boards
        .create("Work".into(), Some("🏠".into()), 0.0, widgets.to_string())
        .unwrap();
    let cover = json!({"ref": "unsplash:abc", "focus": 40, "extra": "kept in the record"});
    boards
        .update(
            board.id.clone(),
            BoardChanges {
                cover: Some(Some(cover)),
                ..BoardChanges::default()
            },
        )
        .unwrap();
    drop(domain);

    let expected = format!(
        r#"{{"id":"{}","name":"Work","icon":"🏠","position":0,"widgets":[{{"id":"w1","type":"tasks","x":0,"y":0,"w":4,"h":2,"config":{{"b":1,"a":2}}}},{{"id":"w2","type":"notes","x":0,"y":0,"w":2,"h":2,"config":{{}}}}],"cover":{{"ref":"unsplash:abc","focus":40}}}}"#,
        board.id
    );
    assert_eq!(
        stdout(&app_data, &vault, &["home-pages", "get", &board.id]),
        format!("{expected}\n")
    );
    assert_eq!(
        stdout(&app_data, &vault, &["home-pages", "list"]),
        format!("[{expected}]\n")
    );
}

fn domain(vault: &Path, device: LocalDevice) -> HeadlessDomain {
    match open_headless_domain(vault, device).unwrap() {
        HeadlessDomainOpen::Opened(domain) => domain,
        HeadlessDomainOpen::Refused(_) => panic!("the vault refused the domain open"),
    }
}

/// `home-pages` and `icons` open through the app's owners, which write under a device, so even
/// their reads need `device-id.pub`; `bookmarks` reads without it.
#[test]
fn home_pages_and_icons_need_device_id_pub_and_bookmark_reads_do_not() {
    let (_tmp, app_data, vault) = setup();
    std::fs::remove_file(app_data.join("device-id.pub")).unwrap();

    for args in [&["home-pages", "list"][..], &["icons", "list"]] {
        assert_eq!(
            refused(&app_data, &vault, args),
            "Open MemryNote once, then run this command again.",
            "{args:?}"
        );
    }
    assert_eq!(cli(&app_data, &vault, &["bookmarks", "list"]), json!([]));
}

/// An icon is the app's: its id is the core's, its file is under `.memry/icons`, its clock ticks
/// under the device of `device-id.pub`, a rename keeps its file, and a delete leaves a tombstone
/// queued for the sync (`syncPending: true`) and removes the file.
#[test]
fn icons_add_rename_and_delete_through_the_apps_library() {
    let (tmp, app_data, vault) = setup();
    let device = read_device_public(&app_data).unwrap();
    let source = tmp.path().join("Leaf.svg");
    std::fs::write(
        &source,
        r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><script>x</script></svg>"#,
    )
    .unwrap();

    let added = cli(
        &app_data,
        &vault,
        &["icons", "add", source.to_str().unwrap()],
    );
    let id = added["id"].as_str().unwrap().to_owned();
    assert!(!id.starts_with("icon_"), "the core mints the id: {id}");
    assert_eq!(added["name"], "Leaf");
    assert_eq!(added["ext"], "svg");
    let file = vault.join(".memry").join("icons").join(format!("{id}.svg"));
    assert_eq!(added["path"], file.to_str().unwrap());
    let stored = std::fs::read_to_string(&file).unwrap();
    assert!(!stored.contains("script"), "sanitized: {stored}");
    assert_eq!(
        record(&vault, "custom_icon", &id),
        (vec![device.device_id().to_owned()], false)
    );

    let renamed = cli(&app_data, &vault, &["icons", "rename", &id, "  Fern "]);
    assert_eq!(renamed["name"], "Fern");
    assert_eq!(cli(&app_data, &vault, &["icons", "list"]), json!([renamed]));

    let deleted = cli(&app_data, &vault, &["icons", "delete", &id, "--yes"]);
    assert_eq!(deleted, json!({"success": true, "syncPending": true}));
    assert!(!file.exists());
    assert!(record(&vault, "custom_icon", &id).1, "a tombstone");
    assert_eq!(cli(&app_data, &vault, &["icons", "list"]), json!([]));
}

/// The app re-encodes raster icons, so a PNG over 128 px is stored downscaled where the
/// TypeScript CLI refused it, and an extension the app does not take names the ones it does.
#[test]
fn icons_take_the_apps_raster_formats() {
    let (tmp, app_data, vault) = setup();
    let wide = tmp.path().join("wide.png");
    std::fs::write(&wide, STANDARD.decode(WIDE_PNG).unwrap()).unwrap();
    let text = tmp.path().join("notes.txt");
    std::fs::write(&text, "hello").unwrap();

    let added = cli(&app_data, &vault, &["icons", "add", wide.to_str().unwrap()]);
    assert_eq!(added["ext"], "png");
    let stored = std::fs::read(added["path"].as_str().unwrap()).unwrap();
    let edge = |at: usize| u32::from_be_bytes(stored[at..at + 4].try_into().unwrap());
    assert_eq!((edge(16), edge(20)), (128, 64));

    assert_eq!(
        refused(&app_data, &vault, &["icons", "add", text.to_str().unwrap()]),
        "The CLI adds png, jpg, jpeg, gif, webp and svg icons. Convert .txt to PNG first."
    );
}

/// Runs the command with a watchdog: a read that never ends (`/dev/zero`) fails the test instead
/// of hanging the run.
#[cfg(unix)]
fn run_watched(app_data: &Path, vault: &Path, args: &[&str]) -> Output {
    let mut child = Command::new(env!("CARGO_BIN_EXE_memrynote-cli"))
        .arg("--vault")
        .arg(vault)
        .args(args)
        .env("MEMRY_APP_DATA_DIR", app_data)
        .env(
            "MEMRY_ELECTRON_PROFILE_DIR",
            app_data.join("no-electron-profile"),
        )
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .expect("run memrynote-cli");
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(60);
    while child.try_wait().expect("wait").is_none() {
        if std::time::Instant::now() > deadline {
            child.kill().expect("kill");
            panic!("{args:?} did not return");
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    child.wait_with_output().expect("output")
}

/// An icon source is read up to one byte past the 2 MiB cap and only when it is a regular file:
/// `/dev/zero` is refused at once, and a sparse file far larger than memory is refused as too
/// large after reading 2 MiB. Reading the whole file first never returned on `/dev/zero`, and
/// failed to allocate for the sparse file.
#[cfg(unix)]
#[test]
fn an_icon_source_is_read_only_to_the_cap_and_only_from_a_file() {
    let (tmp, app_data, vault) = setup();

    let out = run_watched(&app_data, &vault, &["icons", "add", "/dev/zero"]);
    assert_eq!(out.status.code(), Some(1));
    assert_eq!(
        String::from_utf8_lossy(&out.stderr).trim(),
        "/dev/zero is not a file"
    );

    // As large as the file system takes: past what any allocation can hold.
    let huge = tmp.path().join("huge.png");
    let file = std::fs::File::create(&huge).unwrap();
    let size = [1_u64 << 62, 1 << 43]
        .into_iter()
        .find(|size| file.set_len(*size).is_ok())
        .expect("a sparse file");
    drop(file);
    assert!(size > 1 << 40);
    let out = run_watched(&app_data, &vault, &["icons", "add", huge.to_str().unwrap()]);
    assert_eq!(out.status.code(), Some(1));
    assert_eq!(
        String::from_utf8_lossy(&out.stderr).trim(),
        "Icon must be between 1 byte and 2097152 bytes"
    );
}

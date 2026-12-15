//! `memrynote sync` where it does not print the TypeScript's bytes (golden scenario `sync` holds
//! the rest), each a `deliberate-differences/` entry: what the process cannot know without
//! the app's sync session, the app's synced settings, the history page bounds, the domain
//! open's device, and the pause the app's next start reads.

use std::path::{Path, PathBuf};

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use memry_core::crypto::sodium;
use memry_desktop::seams::secure_store::DEVICE_PUBLIC_FILE;
use memrynote_cli::{CliDeps, CliIo, run_cli};
use serde_json::{Value, json};

const NO_DEVICE: &str = "Open MemryNote once, then run this command again.\n";
const NOTICE: &str = "If MemryNote is open, it keeps its current sync state until it restarts. Pause or resume in the app to change it now.\n";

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

struct Rig {
    dir: tempfile::TempDir,
    deps: CliDeps,
}

impl Rig {
    /// An app data folder that holds `device-id.pub` when `device` is set, and no Electron
    /// profile.
    fn new(device: bool) -> Self {
        let dir = tempfile::tempdir().expect("tempdir");
        let appdata = dir.path().join("appdata");
        std::fs::create_dir(&appdata).expect("mkdir");
        if device {
            let (public, _) = sodium::sign_seed_keypair(&[7u8; 32]).expect("keypair");
            let text = format!("{}\n", STANDARD.encode(public));
            std::fs::write(appdata.join(DEVICE_PUBLIC_FILE), text).expect("write device");
        }
        let deps = CliDeps {
            data_dir: Some(appdata),
            cwd: dir.path().to_path_buf(),
            home: None,
            electron_profile: None,
            version: String::new(),
        };
        Self { dir, deps }
    }

    fn vault(&self) -> PathBuf {
        self.dir.path().join("vault")
    }

    fn run(&self, args: &[&str]) -> (i32, String, String) {
        let vault = self.vault();
        let args: Vec<String> = ["--vault", vault.to_str().expect("utf-8"), "--json"]
            .iter()
            .chain(args)
            .map(|arg| (*arg).to_owned())
            .collect();
        let mut io = Captured::default();
        let code = run_cli(&args, &mut io, &self.deps);
        (code, io.out, io.err)
    }

    fn json(&self, args: &[&str]) -> Value {
        let (code, out, err) = self.run(args);
        assert_eq!(code, 0, "{args:?}: {err}");
        serde_json::from_str(&out).expect("JSON output")
    }

    fn refused(&self, args: &[&str]) -> String {
        let (code, out, err) = self.run(args);
        assert_eq!((code, out.as_str()), (1, ""), "{args:?}");
        err
    }

    /// The `memrynote-cli` binary with `--json`: its stdout and its stderr, after a success.
    fn binary(&self, args: &[&str]) -> (String, String) {
        let out = std::process::Command::new(env!("CARGO_BIN_EXE_memrynote-cli"))
            .arg("--vault")
            .arg(self.vault())
            .arg("--json")
            .args(args)
            .env("MEMRY_APP_DATA_DIR", self.dir.path().join("appdata"))
            .env(
                "MEMRY_ELECTRON_PROFILE_DIR",
                self.dir.path().join("no-electron-profile"),
            )
            .output()
            .expect("run memrynote-cli");
        let text = |bytes: Vec<u8>| String::from_utf8(bytes).expect("utf-8");
        assert!(
            out.status.success(),
            "{args:?}: {}",
            text(out.stderr.clone())
        );
        (text(out.stdout), text(out.stderr))
    }

    fn core(&self) -> rusqlite::Connection {
        rusqlite::Connection::open(core_db(&self.vault())).expect("open core data.db")
    }
}

fn core_db(vault: &Path) -> PathBuf {
    vault.join(".memry").join("core").join("data.db")
}

/// The account's devices and its storage are the server's, reached through the app's session;
/// the TypeScript listed a local device table and summed folder sizes (the default note folder
/// `''` counted the whole vault twice). Both exit 1 without opening the vault for the domain.
#[test]
fn devices_and_storage_need_the_app() {
    let rig = Rig::new(false);

    assert_eq!(
        rig.refused(&["sync", "devices"]),
        "Listing devices needs the Memry desktop app: it holds the sync session and keys.\n"
    );
    assert_eq!(
        rig.refused(&["sync", "storage"]),
        "Storage usage needs the Memry desktop app: it holds the sync session and keys.\n"
    );
}

/// `sync settings` prints the app's synced settings, `{}` on a vault with none (the TypeScript
/// printed `null` for no row); `update-setting` refuses after its argument check, as `settings
/// set` does, and writes nothing.
#[test]
fn synced_settings_are_read_and_never_written() {
    let rig = Rig::new(true);

    assert_eq!(rig.json(&["sync", "settings"]), json!({}));
    assert_eq!(
        rig.refused(&["sync", "update-setting", "general.theme", "dark"]),
        "Changing settings needs the desktop app: it checks each value and syncs it to your other devices. Change it in Memry's Settings.\n"
    );
    assert_eq!(rig.json(&["sync", "settings"]), json!({}));
    assert_eq!(rig.json(&["sync", "queue-size"])["total"], json!(0));
}

/// The app's history reader takes a page of 1 to 1000 whole entries; the TypeScript passed any
/// number to SQLite. A negative offset reads from the start, as SQLite's did.
#[test]
fn history_takes_a_page_the_app_takes() {
    let rig = Rig::new(true);
    let page = "--limit must be an integer from 1 to 1000\n";

    for limit in ["0", "1001", "1.5", "-1"] {
        assert_eq!(rig.refused(&["sync", "history", "--limit", limit]), page);
    }
    assert_eq!(
        rig.refused(&["sync", "history", "--offset", "1.5"]),
        "--offset must be a whole number\n"
    );
    assert_eq!(
        rig.json(&["sync", "history", "--limit", "1000", "--offset", "-3"]),
        json!({ "entries": [], "total": 0 })
    );
}

/// What reads or writes the vault's sync state opens for the app's domain owners, which needs
/// `device-id.pub`; without it the command creates nothing. The commands that answer without
/// the vault's sync state still run.
#[test]
fn sync_state_needs_the_published_device() {
    let rig = Rig::new(false);

    for subcommand in ["status", "queue-size", "pause", "binding", "unsent-notes"] {
        assert_eq!(
            rig.refused(&["sync", subcommand]),
            NO_DEVICE,
            "{subcommand}"
        );
        assert!(!core_db(&rig.vault()).exists(), "{subcommand}");
    }
    assert_eq!(
        rig.json(&["sync", "check-device"]),
        json!({ "status": "unknown" })
    );
    assert_eq!(
        rig.refused(&["sync", "trigger"]),
        "Sync now needs the Memry desktop app: it holds the sync session and keys.\n"
    );
}

/// The pause is the app's persisted one (core `meta` `sync.paused`), which its next sync start
/// reads; the TypeScript wrote Electron's `sync_state` row. A running app keeps the pause it holds
/// until then, so the binary says so on stderr after each pause and resume, past the
/// TypeScript's stdout bytes; `status` reports the saved pause.
#[test]
fn a_pause_is_the_one_the_app_reads_at_its_next_start() {
    let rig = Rig::new(true);

    let (stdout, stderr) = rig.binary(&["sync", "pause"]);
    assert_eq!(stdout, "{\"success\":true,\"wasPaused\":false}\n");
    assert_eq!(stderr, NOTICE);
    assert!(memry_core::sync::pause::read(&rig.core()).expect("read the pause"));
    assert_eq!(rig.json(&["sync", "status"])["status"], json!("paused"));

    let (stdout, stderr) = rig.binary(&["sync", "resume"]);
    assert_eq!(stdout, "{\"success\":true,\"pendingCount\":0}\n");
    assert_eq!(stderr, NOTICE);
    assert!(!memry_core::sync::pause::read(&rig.core()).expect("read the pause"));
    assert_eq!(rig.binary(&["sync", "status"]).1, "", "status adds nothing");
}

/// Pauses from several processes at once: the read and the write are one transaction, so
/// exactly one of them found sync running.
#[test]
fn of_concurrent_pauses_one_finds_sync_running() {
    let rig = Rig::new(true);
    rig.json(&["sync", "status"]);

    let found: Vec<Value> = std::thread::scope(|scope| {
        let runs: Vec<_> = (0..8)
            .map(|_| scope.spawn(|| rig.json(&["sync", "pause"])["wasPaused"].clone()))
            .collect();
        runs.into_iter().map(|run| run.join().unwrap()).collect()
    });

    let running = found.iter().filter(|was| **was == json!(false)).count();
    assert_eq!(running, 1, "{found:?}");
}

/// The queue counts the app's record rows: none is dead-lettered (the core retries without a
/// cap), and `total` is the rows waiting. A note write the app has not pushed is a waiting row,
/// and `status` counts it too.
#[test]
fn the_queue_counts_the_apps_record_rows() {
    let rig = Rig::new(true);
    rig.json(&["notes", "create", "Hello", "--content", "Hi"]);

    let queue = rig.json(&["sync", "queue-size"]);

    let waiting = queue["pending"].as_u64().unwrap() + queue["failed"].as_u64().unwrap();
    assert!(waiting > 0, "{queue}");
    assert_eq!(queue["deadLetter"], json!(0));
    assert_eq!(queue["total"], json!(waiting));
    assert_eq!(
        rig.json(&["sync", "status"])["pendingCount"],
        json!(waiting)
    );
}

/// A vault bound to an account for sync is the one whose notes have a sync state; unbound, or
/// kept on this device, every note is `not_syncing`. The binding is the vault's own.
#[test]
fn a_vault_bound_for_sync_shows_its_notes_waiting() {
    let rig = Rig::new(true);
    let note = rig.json(&["notes", "create", "Hello", "--content", "Hi"]);
    let id = note["id"].as_str().unwrap();
    let state = |rig: &Rig| rig.json(&["sync", "note-state", id])["state"].clone();
    let bind = |mode: &str| {
        let binding = format!(r#"{{"userId":"user-1","mode":"{mode}"}}"#);
        memry_core::sync::account_binding::write(&rig.core(), &binding).expect("bind");
    };
    assert_eq!(state(&rig), json!("not_syncing"));

    bind("local");
    assert_eq!(
        rig.json(&["sync", "binding"]),
        json!({ "status": "local-only", "mode": "local" })
    );
    assert_eq!(state(&rig), json!("not_syncing"));

    bind("sync");
    assert_eq!(
        rig.json(&["sync", "binding"]),
        json!({ "status": "sync", "mode": "sync" })
    );
    assert_eq!(state(&rig), json!("pending"));
    let unsent = rig.json(&["sync", "unsent-notes"]);
    assert_eq!(unsent["notes"][0]["id"], json!(id), "{unsent}");
    assert_eq!(
        rig.json(&["sync", "note-state", "Hello.md"])["state"],
        json!("pending")
    );
}

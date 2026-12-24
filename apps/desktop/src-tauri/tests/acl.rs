//! The app-command ACL: the permissions in `permissions/` name exactly the registered commands,
//! and Tauri's own IPC check, on the ACL that `tauri-build` resolves from this crate's
//! capabilities, lets the main window call every command, the sticky, edge tab, quick capture and
//! preboot windows exactly their own commands, and refuses every other window.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;

use memry_tauri::registry;
use serde_json::Value;
use specta_typescript::Typescript;
use tauri::ipc::{CallbackFn, InvokeBody};
use tauri::test::{INVOKE_KEY, MockRuntime, get_ipc_response, mock_builder};
use tauri::utils::config::CapabilityEntry;
use tauri::webview::InvokeRequest;
use tauri::{App, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

#[cfg(windows)]
const LOCAL_ORIGIN: &str = "http://tauri.localhost";
#[cfg(not(windows))]
const LOCAL_ORIGIN: &str = "tauri://localhost";

fn src_tauri(path: &str) -> std::path::PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join(path)
}

fn read_json(path: &str) -> Value {
    let path = src_tauri(path);
    let text = fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    serde_json::from_str(&text).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

fn strings(value: &Value) -> BTreeSet<String> {
    value
        .as_array()
        .expect("an array")
        .iter()
        .map(|item| item.as_str().expect("a string").to_owned())
        .collect()
}

/// Every permission of `permissions/` and `permissions/e2e/`, by identifier, with the commands it
/// allows.
fn permissions() -> BTreeMap<String, BTreeSet<String>> {
    let mut found = BTreeMap::new();
    for dir in ["permissions", "permissions/e2e"] {
        for entry in fs::read_dir(src_tauri(dir)).expect(dir) {
            let entry = entry.expect("dir entry");
            if entry.file_type().expect("file type").is_dir() {
                continue;
            }
            let name = entry.file_name();
            let name = name.to_str().expect("utf-8 file name");
            assert!(name.ends_with(".json"), "{dir}/{name}: only JSON");
            for permission in read_json(&format!("{dir}/{name}"))["permission"]
                .as_array()
                .expect("[[permission]]")
            {
                let id = permission["identifier"].as_str().expect("identifier");
                let allowed = strings(&permission["commands"]["allow"]);
                assert!(found.insert(id.to_owned(), allowed).is_none(), "{id} twice");
            }
        }
    }
    found
}

/// `generate_context!` embeds every permission `tauri-build` read, granted or not, and the
/// capabilities, so these files are what the binary carries.
const EMBEDDED_ACL: [&str; 2] = [
    include_str!(concat!(env!("OUT_DIR"), "/acl-manifests.json")),
    include_str!(concat!(env!("OUT_DIR"), "/capabilities.json")),
];

#[test]
fn only_an_e2e_build_embeds_e2e_commands() {
    assert_eq!(
        EMBEDDED_ACL.iter().any(|acl| acl.contains("e2e_")),
        cfg!(feature = "e2e"),
        "a build without the e2e feature must embed no e2e_ command"
    );
}

/// The names in the `e2e_commands!` call of `src/e2e/commands.rs`, read from the source because
/// `e2e::commands::NAMES` exists only in an `e2e` build.
fn e2e_names() -> BTreeSet<String> {
    let source = fs::read_to_string(src_tauri("src/e2e/commands.rs")).expect("e2e commands");
    let (_, call) = source
        .split_once("\ne2e_commands! {")
        .expect("e2e_commands! call");
    call.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
        .filter(|token| token.starts_with("e2e_"))
        .map(str::to_owned)
        .collect()
}

#[test]
fn app_all_is_the_registered_command_list() {
    let dir = tempfile::tempdir().expect("temp dir");
    let bindings = dir.path().join("bindings.ts");
    registry::builder()
        .export(Typescript::default(), &bindings)
        .expect("export bindings");
    let fresh = registry::app_all_permission(&fs::read_to_string(&bindings).expect("bindings"))
        .expect("app-all");
    let fresh: Value = serde_json::from_str(&fresh).expect("app-all JSON");
    assert_eq!(
        read_json("permissions/app-all.json"),
        fresh,
        "permissions/app-all.json is stale: run `pnpm ipc:generate`"
    );
    let app_all = &permissions()["app-all"];
    for binary in memry_tauri::binary::COMMANDS {
        assert!(app_all.contains(*binary), "{binary} missing from app-all");
    }
}

#[test]
fn every_permission_names_a_registered_command() {
    let permissions = permissions();
    let app_all = &permissions["app-all"];
    let e2e = e2e_names();
    assert!(!e2e.is_empty());
    assert_eq!(permissions["e2e-all"], e2e, "permissions/e2e/e2e.json");
    #[cfg(feature = "e2e")]
    assert_eq!(
        e2e,
        memry_tauri::e2e::commands::NAMES
            .iter()
            .map(|name| (*name).to_owned())
            .collect::<BTreeSet<_>>()
    );
    for (id, commands) in &permissions {
        for command in commands {
            let registered = if id == "e2e-all" {
                e2e.contains(command)
            } else {
                app_all.contains(command)
            };
            assert!(
                registered,
                "permission {id} names {command}, which is not registered"
            );
        }
    }
}

#[test]
fn only_main_sticky_quick_capture_preboot_and_e2e_builds_get_capabilities_with_app_commands() {
    let set = |names: &[&str]| names.iter().map(|name| (*name).to_owned()).collect();
    let enabled = strings(&read_json("tauri.conf.json")["app"]["security"]["capabilities"]);
    assert_eq!(
        enabled,
        set(&["main", "sticky", "sticky-tab", "quick-capture", "preboot"])
    );
    let main = read_json("capabilities/main.json");
    assert_eq!(strings(&main["windows"]), set(&["main"]));
    assert!(strings(&main["permissions"]).contains("app-all"));
    let sticky = read_json("capabilities/sticky.json");
    assert_eq!(strings(&sticky["windows"]), set(&["sticky"]));
    assert_eq!(
        strings(&sticky["permissions"]),
        set(&[
            "core:default",
            "core:window:allow-start-dragging",
            "boot",
            "sticky"
        ])
    );
    assert_eq!(permissions()["boot"], set(&BOOT));
    assert_eq!(permissions()["sticky"], set(&STICKY));
    let tab = read_json("capabilities/sticky-tab.json");
    assert_eq!(strings(&tab["windows"]), set(&["sticky-tab"]));
    assert_eq!(
        strings(&tab["permissions"]),
        set(&["core:default", "boot", "sticky-tab"])
    );
    assert_eq!(permissions()["sticky-tab"], set(&STICKY_TAB));
    let quick = read_json("capabilities/quick-capture.json");
    assert_eq!(strings(&quick["windows"]), set(&["quick-capture"]));
    assert_eq!(
        strings(&quick["permissions"]),
        set(&[
            "core:default",
            "core:window:allow-start-dragging",
            "boot",
            "quick-capture"
        ])
    );
    assert_eq!(permissions()["quick-capture"], set(&QUICK_CAPTURE));
    // The migration view's commands: the window gate's list, so neither drifts from the other.
    let preboot = read_json("capabilities/preboot.json");
    assert_eq!(strings(&preboot["windows"]), set(&["preboot"]));
    assert_eq!(strings(&preboot["permissions"]), set(&["preboot"]));
    assert_eq!(permissions()["preboot"], set(&registry::PREBOOT_COMMANDS));

    let e2e = read_json("tauri.e2e.conf.json");
    let listed = e2e["app"]["security"]["capabilities"]
        .as_array()
        .expect("e2e capabilities");
    let named: BTreeSet<String> = listed
        .iter()
        .filter_map(|capability| capability.as_str().map(str::to_owned))
        .collect();
    assert_eq!(
        named, enabled,
        "an e2e build keeps every release capability"
    );
    let granted: BTreeSet<String> = listed
        .iter()
        .filter(|capability| capability.is_object())
        .flat_map(|capability| strings(&capability["permissions"]))
        .collect();
    assert!(granted.contains("e2e-all") && granted.contains("app-all"));
}

/// An app on the ACL `tauri-build` resolved for this crate, whose handler answers every command,
/// so a refusal can only come from the ACL.
fn app() -> App<MockRuntime> {
    mock_builder()
        .invoke_handler(|invoke| {
            invoke.resolver.resolve(());
            true
        })
        .build(tauri::generate_context!(test = true))
        .expect("mock app")
}

fn window(app: &App<MockRuntime>, label: &str) -> WebviewWindow<MockRuntime> {
    WebviewWindowBuilder::new(app, label, WebviewUrl::default())
        .build()
        .expect("window")
}

fn call(window: &WebviewWindow<MockRuntime>, command: &str) -> Result<(), String> {
    get_ipc_response(
        window,
        InvokeRequest {
            cmd: command.into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: LOCAL_ORIGIN.parse().expect("url"),
            body: InvokeBody::default(),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.to_string(),
        },
    )
    .map(drop)
    .map_err(|error| error.to_string())
}

/// App commands the tables expect a window without `app-all` to be refused.
const APP_SAMPLE: [&str; 4] = ["app_info", "log_write", "account_get_info", "crdt_open_doc"];

/// The `boot` permission: what every window that loads `index.html` calls while it starts.
const BOOT: [&str; 7] = [
    "app_info",
    "app_set_zoom_factor",
    "locale_get",
    "log_write",
    "settings_get_group",
    "shell_open_link",
    "telemetry_track",
];

/// The `sticky` permission: what the sticky renderer calls besides `boot`.
const STICKY: [&str; 13] = [
    "flush_done",
    "flush_ready",
    "settings_get_ai",
    "settings_get_path",
    "sticky_delete_draft",
    "sticky_get_session",
    "sticky_list_drafts",
    "sticky_open_target",
    "sticky_resize",
    "sticky_save_draft",
    "sticky_send",
    "sticky_tuck",
    "sticky_undo_send",
];

/// The `sticky-tab` permission: what the edge tab renderer calls besides `boot`.
const STICKY_TAB: [&str; 6] = [
    "settings_get_ai",
    "settings_get_path",
    "sticky_list_drafts",
    "sticky_peek",
    "sticky_peek_state",
    "sticky_unfold",
];

/// The `quick-capture` permission: what the quick capture renderer calls besides `boot`.
const QUICK_CAPTURE: [&str; 14] = [
    "clipboard_read_image",
    "inbox_capture_image",
    "inbox_capture_link",
    "inbox_capture_text",
    "inbox_capture_voice",
    "inbox_preview_link",
    "quick_capture_open_settings",
    "quick_capture_resize",
    "settings_get_ai",
    "settings_get_path",
    "settings_get_voice_recording_readiness",
    "settings_open_os_microphone_settings",
    "shell_clipboard_read_text",
    "window_close",
];

/// Labels no capability names in either config.
const NO_CAPABILITY: [&str; 2] = ["pdf-print-1", "unknown"];

/// Each window label with the commands it must reach and the commands it must be refused.
fn table(e2e: bool) -> Vec<(&'static str, Vec<String>, Vec<String>)> {
    let permissions = permissions();
    let app_all: Vec<String> = permissions["app-all"].iter().cloned().collect();
    let e2e_all: Vec<String> = permissions["e2e-all"].iter().cloned().collect();
    let names = |names: &[&str]| {
        names
            .iter()
            .map(|name| (*name).to_owned())
            .collect::<Vec<_>>()
    };
    let none_of_them = [names(&APP_SAMPLE), names(&["e2e_app_info"])].concat();
    // The sticky reaches exactly `boot` + `sticky` of the app commands and is refused the rest.
    let sticky: BTreeSet<String> = names(&BOOT).into_iter().chain(names(&STICKY)).collect();
    let sticky_reaches: Vec<String> = sticky.iter().cloned().collect();
    let sticky_refused: Vec<String> = app_all
        .iter()
        .filter(|command| !sticky.contains(*command))
        .cloned()
        .collect();
    // The edge tab reaches exactly `boot` + `sticky-tab`.
    let tab: BTreeSet<String> = names(&BOOT).into_iter().chain(names(&STICKY_TAB)).collect();
    let tab_reaches: Vec<String> = tab.iter().cloned().collect();
    let tab_refused: Vec<String> = app_all
        .iter()
        .filter(|command| !tab.contains(*command))
        .cloned()
        .collect();
    // The quick capture window reaches exactly `boot` + `quick-capture`.
    let quick: BTreeSet<String> = names(&BOOT)
        .into_iter()
        .chain(names(&QUICK_CAPTURE))
        .collect();
    let quick_reaches: Vec<String> = quick.iter().cloned().collect();
    let quick_refused: Vec<String> = app_all
        .iter()
        .filter(|command| !quick.contains(*command))
        .cloned()
        .collect();
    // The preboot window reaches exactly its migration view's commands, in either build.
    let preboot: Vec<String> = names(&registry::PREBOOT_COMMANDS);
    let preboot_refused: Vec<String> = app_all
        .iter()
        .filter(|command| !preboot.contains(*command))
        .cloned()
        .chain(names(&["e2e_app_info"]))
        .collect();
    let mut rows = if e2e {
        let everything = [app_all, e2e_all.clone()].concat();
        vec![
            ("main", everything.clone(), names(&["not_a_command"])),
            ("e2e-1", everything, names(&["not_a_command"])),
            // `startup-recovery.e2e.ts` drives the startup-error window through `e2e_*` calls.
            ("startup-error", e2e_all.clone(), names(&APP_SAMPLE)),
            // `sticky.e2e.ts` calls `e2e_*` with the sticky window selected.
            (
                "sticky",
                [sticky_reaches, e2e_all.clone()].concat(),
                sticky_refused,
            ),
            // `tauri.e2e.conf.json` gives the tab window the e2e capability, as it does the sticky.
            (
                "sticky-tab",
                [tab_reaches, e2e_all.clone()].concat(),
                tab_refused,
            ),
            // The e2e capability names the quick capture window too, so a spec can drive it.
            (
                "quick-capture",
                [quick_reaches, e2e_all].concat(),
                quick_refused,
            ),
        ]
    } else {
        vec![
            (
                "main",
                app_all,
                names(&["e2e_app_info", "e2e_vault_write_outside", "not_a_command"]),
            ),
            ("startup-error", Vec::new(), none_of_them.clone()),
            ("e2e-1", Vec::new(), none_of_them.clone()),
            (
                "sticky",
                sticky_reaches,
                [sticky_refused, names(&["e2e_app_info"])].concat(),
            ),
            (
                "sticky-tab",
                tab_reaches,
                [tab_refused, names(&["e2e_app_info"])].concat(),
            ),
            (
                "quick-capture",
                quick_reaches,
                [quick_refused, names(&["e2e_app_info"])].concat(),
            ),
        ]
    };
    rows.push(("preboot", preboot, preboot_refused));
    for label in NO_CAPABILITY {
        rows.push((label, Vec::new(), none_of_them.clone()));
    }
    rows
}

/// The inline capabilities of `tauri.e2e.conf.json`, without the `wdio` plugin permissions: the
/// plugin, and so its ACL manifest, exists only in an `e2e` build, and they grant no app command.
fn e2e_capabilities() -> Vec<String> {
    read_json("tauri.e2e.conf.json")["app"]["security"]["capabilities"]
        .as_array()
        .expect("e2e capabilities")
        .iter()
        .filter(|capability| capability.is_object())
        .map(|capability| {
            let mut capability = capability.clone();
            capability["permissions"]
                .as_array_mut()
                .expect("permissions")
                .retain(|permission| !permission.as_str().is_some_and(|p| p.starts_with("wdio")));
            capability.to_string()
        })
        .collect()
}

/// Checks every row of the table on the resolved ACL. The e2e config's capabilities are added at
/// run time unless the build already has them (`--features e2e` with the e2e `TAURI_CONFIG`, as
/// `pnpm build:e2e` passes); such a build checks the e2e table in both tests.
fn check_table(e2e: bool) {
    let app = app();
    let built_in = app.config().app.security.capabilities.iter().any(
        |entry| matches!(entry, CapabilityEntry::Inlined(capability) if capability.identifier == "e2e"),
    );
    if e2e && !built_in {
        for capability in e2e_capabilities() {
            app.add_capability(capability).expect("e2e capability");
        }
    }
    let refused = |result: Result<(), String>| result.is_err_and(|e| e.contains("not allowed"));
    for (label, reaches, refuses) in table(e2e || built_in) {
        let window = window(&app, label);
        for command in &reaches {
            assert_eq!(
                call(&window, command),
                Ok(()),
                "{label} must reach {command}"
            );
        }
        for command in &refuses {
            assert!(
                refused(call(&window, command)),
                "{label} must not reach {command}"
            );
        }
    }
}

#[test]
fn each_window_reaches_only_its_commands_in_a_release_build() {
    check_table(false);
}

/// Only an `e2e` build has the `e2e-all` permission to grant (`build.rs`).
#[cfg(feature = "e2e")]
#[test]
fn each_window_reaches_only_its_commands_in_an_e2e_build() {
    check_table(true);
}

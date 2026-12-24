//! The canvas and canvas folder commands on a mock app over a real temp vault (#3547 30e1):
//! Electron's event payloads, a refused save's wording, a folder refusal's code and
//! `errors:canvasFolder.*` key, the update input's absent-versus-`null` fields, and (30e3) the
//! asset and live-canvas commands. Deletes go to
//! the OS trash, so they are proved in `memry-desktop/tests/canvas_*.rs` with a stand-in trash.

use std::fs;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use memry_core::crypto::sodium;
use memry_core::domain::canvas::CANVAS_SCENE_SYNC_CAP_BYTES;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_desktop::canvas::live::LiveCanvases;
use memry_desktop::canvas::service::{CanvasCreateInput, CanvasUpdateInput};
use memry_desktop::locale::LocaleService;
use memry_desktop::registry::{AppConfig, VaultRegistry};
use memry_desktop::seams::secure_store::{DeviceIdentityStore, KeyringStore, Store, StoreFactory};
use memry_desktop::seams::transport::NativeTransport;
use memry_desktop::session::{OpenSource, Session};
use memry_desktop::shell::shutdown::{Deadline, ShutdownContext, ShutdownReason};
use memry_desktop::telemetry::{Context, Sender, Service};
use memry_tauri::commands::canvas::{
    canvas_can_upload_asset, canvas_create, canvas_duplicate, canvas_get, canvas_get_asset,
    canvas_list, canvas_list_assets, canvas_live_closed, canvas_live_opened, canvas_update,
    canvas_upload_asset,
};
use memry_tauri::commands::canvas_folders::{canvas_folder_create, canvas_folder_rename};
use memry_tauri::events::{
    CanvasCreatedEvent, CanvasDeletedEvent, CanvasFolderUpdatedEvent, CanvasTooLargeEvent,
    CanvasUpdatedEvent, CanvasUpdates, announce_canvas_deleted, watch_canvas_updates,
};
use memry_tauri::guards::process_gone::release_page_resources;
use serde_json::{Value, json};
use tauri::test::{MockRuntime, mock_app};
use tauri::{App, Listener, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_specta::Event;

const WAIT: Duration = Duration::from_secs(25);

struct Keychain(Store);

impl StoreFactory for Keychain {
    fn build(&self) -> keyring_core::Result<Store> {
        Ok(self.0.clone())
    }
}

struct Fixture {
    dir: tempfile::TempDir,
    app: App<MockRuntime>,
    heard: Arc<Mutex<Vec<(String, Value)>>>,
}

fn opened() -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let vault = dir.path().join("vault");
    fs::create_dir_all(&vault).unwrap();
    fs::create_dir_all(dir.path().join("app")).unwrap();
    let keychain = Keychain(keyring_core::mock::Store::new().unwrap());
    let keyring = Arc::new(KeyringStore::with_factory(keychain, None, WAIT));
    let store = Arc::new(DeviceIdentityStore::with_probe(
        &keyring,
        dir.path(),
        || false,
    ));
    let (_, secret) = sodium::sign_seed_keypair(&[7u8; 32]).unwrap();
    store
        .set(SecureStoreKey::DeviceSigningKey, secret.to_vec())
        .unwrap();
    let config = AppConfig::load(dir.path().join("app/memry-config.json"));
    let session = Session::new(VaultRegistry::new(Arc::new(config)));
    session.open(&vault, OpenSource::Select).unwrap();

    let app = mock_app();
    app.manage(session);
    app.manage(store);
    app.manage(Arc::new(LocaleService::new("en")));
    let heard = Arc::new(Mutex::new(Vec::new()));
    for name in [
        CanvasCreatedEvent::NAME,
        CanvasUpdatedEvent::NAME,
        CanvasDeletedEvent::NAME,
        CanvasFolderUpdatedEvent::NAME,
        CanvasTooLargeEvent::NAME,
    ] {
        let sink = Arc::clone(&heard);
        app.listen_any(name, move |event| {
            let payload = serde_json::from_str(event.payload()).unwrap();
            sink.lock().unwrap().push((name.to_owned(), payload));
        });
    }
    Fixture { dir, app, heard }
}

impl Fixture {
    fn heard(&self) -> Vec<(String, Value)> {
        std::mem::take(&mut *self.heard.lock().unwrap())
    }
}

#[test]
fn a_canvas_written_through_its_commands_is_announced_with_electrons_payloads() {
    let f = opened();
    let app = || f.app.handle().clone();
    let input = CanvasCreateInput {
        title: Some("Plan".into()),
        ..CanvasCreateInput::default()
    };
    let created = tauri::async_runtime::block_on(canvas_create(app(), input)).unwrap();
    let id = created.summary.id.clone();
    assert!(
        f.dir
            .path()
            .join("vault/canvases/Plan.excalidraw")
            .is_file()
    );
    let heard = f.heard();
    assert_eq!(heard.len(), 1);
    assert_eq!(heard[0].0, CanvasCreatedEvent::NAME);
    assert_eq!(heard[0].1["canvas"]["id"], json!(id));
    assert_eq!(heard[0].1["canvas"]["title"], json!("Plan"));
    assert!(heard[0].1["canvas"].get("scene").is_none());

    let read = tauri::async_runtime::block_on(canvas_get(app(), id.clone()))
        .unwrap()
        .unwrap();
    assert_eq!(read.sha256, created.sha256);
    assert!(serde_json::to_value(&read).unwrap()["sha256"].is_string());
    let stale: CanvasUpdateInput = serde_json::from_value(json!({
        "id": id,
        "scene": read.scene,
        "expectedUpdatedAt": read.summary.updated_at - 1,
    }))
    .unwrap();
    let refused = tauri::async_runtime::block_on(canvas_update(app(), stale)).unwrap_err();
    assert_eq!(refused.code, "canvas_conflict");
    assert_eq!(
        refused.message,
        "Canvas was modified by someone else since it was read"
    );
    assert!(f.heard().is_empty());

    // `null` clears, absent leaves: the icon goes, the title stays.
    let edit: CanvasUpdateInput =
        serde_json::from_value(json!({ "id": id, "icon": null })).unwrap();
    assert_eq!(edit.icon, Some(None));
    assert_eq!(edit.title, None);
    let saved = tauri::async_runtime::block_on(canvas_update(app(), edit)).unwrap();
    assert_eq!(saved.summary.title.as_deref(), Some("Plan"));
    assert!(!saved.too_large);
    let heard = f.heard();
    assert_eq!(heard[0].0, CanvasUpdatedEvent::NAME);
    assert_eq!(heard[0].1["canvas"]["id"], json!(id));
}

/// A scene the canvas stores at exactly `len` bytes: the canonical head, the asset sidecar the
/// save adds (`memryAssets`), then padding.
fn scene_of_len(len: usize) -> String {
    let head = r#"{"type":"excalidraw","version":2,"source":"memry","elements":[],"appState":{},"files":{},"memryAssets":[],"pad":""#;
    let tail = r#""}"#;
    format!("{head}{}{tail}", "x".repeat(len - head.len() - tail.len()))
}

/// `canvas-handlers.ts:150-167`: a save over `CANVAS_SCENE_SYNC_CAP_BYTES` (3,000,000) is kept
/// here, answers `tooLarge: true`, and announces `canvas:too-large` with Electron's `{ id }`.
/// A save at the cap syncs and announces nothing.
#[test]
fn a_save_over_the_sync_cap_announces_canvas_too_large() {
    use tauri::async_runtime::block_on as block;
    let f = opened();
    let app = || f.app.handle().clone();
    let id = block(canvas_create(app(), CanvasCreateInput::default()))
        .unwrap()
        .summary
        .id;
    let save = |len: usize| {
        let input: CanvasUpdateInput =
            serde_json::from_value(json!({ "id": id, "scene": scene_of_len(len) })).unwrap();
        let saved = block(canvas_update(app(), input)).unwrap();
        let stored = block(canvas_get(app(), id.clone())).unwrap().unwrap();
        assert_eq!(
            stored.scene.len(),
            len,
            "the scene is saved here either way"
        );
        saved
    };
    let too_large = |heard: Vec<(String, Value)>| -> Vec<Value> {
        heard
            .into_iter()
            .filter(|(name, _)| name == CanvasTooLargeEvent::NAME)
            .map(|(_, payload)| payload)
            .collect()
    };
    f.heard();

    let at_cap = save(CANVAS_SCENE_SYNC_CAP_BYTES);
    assert!(!at_cap.too_large);
    assert!(too_large(f.heard()).is_empty());

    let over = save(CANVAS_SCENE_SYNC_CAP_BYTES + 1);
    assert_eq!(over.summary.id, id);
    assert_eq!(
        serde_json::to_value(&over).unwrap()["tooLarge"],
        json!(true)
    );
    assert_eq!(too_large(f.heard()), [json!({ "id": id })]);
}

/// `sync-bridge.test.ts:71,106` (#7328): an over-cap update or create sends
/// `canvas_too_large` with `reportTooLarge`'s properties and the scene's byte count; a save at
/// the cap sends nothing, and nothing is sent while the user has opted out.
#[test]
fn a_canvas_held_back_from_sync_is_tracked_as_canvas_too_large() {
    use tauri::async_runtime::block_on as block;
    let f = opened();
    let app = || f.app.handle().clone();
    let context = Context {
        install_id: "i".into(),
        session_id: "s".into(),
        app_version: "1.0.0".into(),
        build_channel: "production".into(),
        platform: "linux".into(),
        arch: "x64".into(),
        locale: "en".into(),
        timezone_offset_minutes: 0,
    };
    let sender = Sender::new("http://127.0.0.1:1/x", NativeTransport::loopback());
    let telemetry = Arc::new(Service::start(f.dir.path(), context, sender, true));
    f.app.manage(telemetry.clone());
    let created = block(canvas_create(app(), CanvasCreateInput::default())).unwrap();
    let id = created.summary.id;
    // Each save is drawn over the last, so none keeps the scene before it as a copy.
    let drawn_over = std::cell::RefCell::new(created.sha256);
    let save = |len: usize| {
        let input: CanvasUpdateInput = serde_json::from_value(json!({
            "id": id, "scene": scene_of_len(len), "expectedSha256": *drawn_over.borrow(),
        }))
        .unwrap();
        *drawn_over.borrow_mut() = block(canvas_update(app(), input)).unwrap().sha256;
    };
    let sent = || -> Vec<Value> {
        let queued = telemetry.queued();
        telemetry.set_enabled(false);
        telemetry.set_enabled(true);
        queued
            .into_iter()
            .filter(|event| event.name == "canvas_too_large")
            .map(|event| {
                json!([
                    event.surface,
                    event.action,
                    event.object_type,
                    event.result,
                    event.metrics.and_then(|m| m.byte_count)
                ])
            })
            .collect()
    };
    let event = |bytes: usize| json!(["sync", "push_blocked", "canvas", "skipped", bytes as f64]);

    save(CANVAS_SCENE_SYNC_CAP_BYTES);
    assert!(sent().is_empty());
    save(CANVAS_SCENE_SYNC_CAP_BYTES + 1);
    assert_eq!(sent(), [event(CANVAS_SCENE_SYNC_CAP_BYTES + 1)]);

    let input = CanvasCreateInput {
        scene: Some(scene_of_len(CANVAS_SCENE_SYNC_CAP_BYTES + 1)),
        ..CanvasCreateInput::default()
    };
    let created = block(canvas_create(app(), input)).unwrap();
    assert_eq!(sent(), [event(created.scene.len())]);
    assert!(created.scene.len() > CANVAS_SCENE_SYNC_CAP_BYTES);

    telemetry.set_enabled(false);
    save(CANVAS_SCENE_SYNC_CAP_BYTES + 2);
    assert!(telemetry.queued().is_empty(), "opted out");
    let too_large = f
        .heard()
        .into_iter()
        .filter(|(name, _)| name == CanvasTooLargeEvent::NAME);
    assert_eq!(too_large.count(), 3, "the renderer is told either way");
}

fn scene(label: &str) -> String {
    format!(
        r#"{{"type":"excalidraw","version":2,"source":"memry","elements":[{{"id":"{label}","type":"rectangle"}}],"appState":{{}},"files":{{}}}}"#
    )
}

/// `canvas-management.e2e.ts:92-131` as the renderer issues it: the open editor keeps the token
/// of its one read (`canvas-editor.tsx:516-518`) while the tree renames the canvas and its folder.
#[test]
fn a_rename_or_folder_rename_beside_an_open_editor_makes_no_conflict_copy() {
    use tauri::async_runtime::block_on as block;
    let f = opened();
    let app = || f.app.handle().clone();
    let count = || block(canvas_list(app())).unwrap().canvases.len();
    let save = |id: &str, label: &str, over: Option<String>| {
        let input: CanvasUpdateInput = serde_json::from_value(json!({
            "id": id, "scene": scene(label), "expectedSha256": over,
        }))
        .unwrap();
        block(canvas_update(app(), input)).unwrap().sha256
    };
    block(canvas_folder_create(app(), None, "Work".into())).unwrap();
    let input = CanvasCreateInput {
        title: Some("Plan".into()),
        folder: Some("Work".into()),
        scene: Some(scene("a")),
        ..CanvasCreateInput::default()
    };
    let id = block(canvas_create(app(), input)).unwrap().summary.id;
    let editor = block(canvas_get(app(), id.clone())).unwrap().unwrap();

    let rename: CanvasUpdateInput =
        serde_json::from_value(json!({ "id": id, "title": "Roadmap" })).unwrap();
    block(canvas_update(app(), rename)).unwrap();
    let drawn = save(&id, "b", editor.sha256);
    assert_eq!(
        count(),
        1,
        "a rename under the editor is not an edit on disk"
    );

    block(canvas_folder_rename(app(), "Work".into(), "Studio".into())).unwrap();
    let drawn = save(&id, "c", drawn);
    assert!(
        block(canvas_duplicate(app(), id.clone()))
            .unwrap()
            .is_some()
    );
    assert_eq!(count(), 2, "the canvas and its duplicate, no conflict copy");
    let file = f
        .dir
        .path()
        .join("vault/canvases/Studio/Roadmap.excalidraw");
    let text = fs::read_to_string(&file).unwrap();
    assert!(
        text.contains(r#""c""#),
        "the editor's last save is in the moved document"
    );

    // A real edit on disk since the editor's last save is still kept as a copy.
    fs::write(&file, text.replace(r#""c""#, r#""disk""#)).unwrap();
    save(&id, "d", drawn);
    assert_eq!(count(), 3, "the disk edit is kept as a conflict copy");
}

#[test]
fn a_folder_refusal_reaches_the_renderer_as_its_code_and_key() {
    let f = opened();
    let app = || f.app.handle().clone();
    tauri::async_runtime::block_on(canvas_folder_create(app(), None, "Work".into())).unwrap();
    fs::create_dir_all(f.dir.path().join("vault/canvases/Archive")).unwrap();
    let refused = tauri::async_runtime::block_on(canvas_folder_rename(
        app(),
        "Work".into(),
        "Archive".into(),
    ))
    .unwrap_err();
    assert_eq!(refused.code, "CANVAS_FOLDER_EXISTS");
    assert_eq!(refused.message, "errors:canvasFolder.exists");

    // A canvas command refuses a folder in the same words as the folder commands.
    let deep = CanvasCreateInput {
        folder: Some("A/B/C/D/E/F/G/H/I".into()),
        ..CanvasCreateInput::default()
    };
    let refused = tauri::async_runtime::block_on(canvas_create(app(), deep)).unwrap_err();
    assert_eq!(refused.code, "CANVAS_FOLDER_DEPTH");
    assert_eq!(refused.message, "errors:canvasFolder.depth");

    let renamed =
        tauri::async_runtime::block_on(canvas_folder_rename(app(), "work".into(), "Plans".into()))
            .unwrap();
    assert_eq!(renamed.folder.unwrap().path, "Plans");
    let updated: Vec<_> = f
        .heard()
        .into_iter()
        .filter(|(name, _)| name == CanvasFolderUpdatedEvent::NAME)
        .collect();
    assert_eq!(updated.len(), 1);
    assert_eq!(updated[0].1["previousPath"], json!("work"));
    assert_eq!(updated[0].1["folder"]["path"], json!("Plans"));
}

#[test]
fn the_asset_commands_answer_as_electron_does_with_no_sync() {
    let f = opened();
    let app = || f.app.handle().clone();
    let id = tauri::async_runtime::block_on(canvas_create(app(), CanvasCreateInput::default()))
        .unwrap()
        .summary
        .id;

    let can = tauri::async_runtime::block_on(canvas_can_upload_asset(app())).unwrap();
    assert_eq!(
        serde_json::to_value(can).unwrap(),
        json!({ "canUpload": false })
    );
    let listed = tauri::async_runtime::block_on(canvas_list_assets(app(), id.clone())).unwrap();
    assert_eq!(
        serde_json::to_value(listed).unwrap(),
        json!({ "assets": [] })
    );
    let got =
        tauri::async_runtime::block_on(canvas_get_asset(app(), id.clone(), "f1".into())).unwrap();
    assert_eq!(serde_json::to_value(got).unwrap(), json!({ "ref": null }));

    let input = serde_json::from_value(json!({
        "canvasId": id, "fileId": "f1", "mimeType": "image/png", "data": [1, 2, 3]
    }))
    .unwrap();
    let refused = tauri::async_runtime::block_on(canvas_upload_asset(app(), input)).unwrap_err();
    assert_eq!(refused.code, "canvas_asset_upload_unavailable");
    assert!(
        !f.dir
            .path()
            .join("vault/attachments/canvas-assets")
            .exists()
    );
}

#[test]
fn a_window_owns_the_canvas_it_opened_until_it_closes_it() {
    let f = opened();
    let app = || f.app.handle().clone();
    let main = WebviewWindowBuilder::new(&f.app, "main", WebviewUrl::default())
        .build()
        .unwrap();
    let window = || main.as_ref().window();
    let opened =
        tauri::async_runtime::block_on(canvas_live_opened(app(), window(), "c1".into())).unwrap();
    assert!(opened.ok);
    assert_eq!(
        f.app.state::<LiveCanvases>().window_of("c1").as_deref(),
        Some("main")
    );
    let empty =
        tauri::async_runtime::block_on(canvas_live_opened(app(), window(), String::new())).unwrap();
    assert!(!empty.ok);

    let closed =
        tauri::async_runtime::block_on(canvas_live_closed(app(), window(), "c1".into())).unwrap();
    assert!(closed.ok);
    assert_eq!(f.app.state::<LiveCanvases>().window_of("c1"), None);
}

#[test]
fn a_window_that_goes_forgets_the_canvases_it_had_open() {
    let f = opened();
    let app = || f.app.handle().clone();
    let main = WebviewWindowBuilder::new(&f.app, "main", WebviewUrl::default())
        .build()
        .unwrap();
    let board = WebviewWindowBuilder::new(&f.app, "board", WebviewUrl::default())
        .build()
        .unwrap();
    for (window, id) in [(&board, "c1"), (&board, "c2"), (&main, "c3")] {
        let window = window.as_ref().window();
        tauri::async_runtime::block_on(canvas_live_opened(app(), window, id.into())).unwrap();
    }

    // What the window's `Destroyed` (and a page reload) runs: the page-watch plugin's hooks
    // cannot be driven (`RunEvent` is non-exhaustive).
    release_page_resources(&app(), "board");

    let live = f.app.state::<LiveCanvases>();
    assert_eq!(live.window_of("c1"), None);
    assert_eq!(live.window_of("c2"), None);
    assert_eq!(live.window_of("c3").as_deref(), Some("main"));
}

#[test]
fn a_window_keeps_a_canvas_while_another_of_its_editors_has_it_mounted() {
    let f = opened();
    let app = || f.app.handle().clone();
    let main = WebviewWindowBuilder::new(&f.app, "main", WebviewUrl::default())
        .build()
        .unwrap();
    let window = || main.as_ref().window();
    let owner = || f.app.state::<LiveCanvases>().window_of("c1");
    // Its tab and an editing board in a split pane; the pane closes.
    for _ in 0..2 {
        tauri::async_runtime::block_on(canvas_live_opened(app(), window(), "c1".into())).unwrap();
    }
    tauri::async_runtime::block_on(canvas_live_closed(app(), window(), "c1".into())).unwrap();
    assert_eq!(owner().as_deref(), Some("main"));

    // A reload forgets both mounts; the reloaded editor mounts the canvas again.
    release_page_resources(&app(), "main");
    assert_eq!(owner(), None);
    tauri::async_runtime::block_on(canvas_live_opened(app(), window(), "c1".into())).unwrap();
    assert_eq!(owner().as_deref(), Some("main"));
    tauri::async_runtime::block_on(canvas_live_closed(app(), window(), "c1".into())).unwrap();
    assert_eq!(owner(), None);
}

fn titled(id: &str, title: &str) -> CanvasUpdateInput {
    serde_json::from_value(json!({ "id": id, "title": title })).unwrap()
}

fn titles(heard: &[(String, Value)]) -> Vec<Value> {
    heard
        .iter()
        .filter(|(name, _)| name == CanvasUpdatedEvent::NAME)
        .map(|(_, payload)| payload["canvas"]["title"].clone())
        .collect()
}

/// #3547 Events: an editor saving 20 times a second sends one `canvas:updated` per window, and
/// the window's end sends the newest save. An hour-long window holds every save after the first.
#[test]
fn saves_inside_one_window_announce_the_canvas_once() {
    use tauri::async_runtime::block_on as block;
    let f = opened();
    f.app
        .manage(CanvasUpdates::with_window(Duration::from_secs(3600)));
    let app = || f.app.handle().clone();
    let id = block(canvas_create(app(), CanvasCreateInput::default()))
        .unwrap()
        .summary
        .id;
    for n in 0..20 {
        block(canvas_update(app(), titled(&id, &format!("t{n}")))).unwrap();
    }
    let updated: Vec<_> = f
        .heard()
        .into_iter()
        .filter(|(name, _)| name == CanvasUpdatedEvent::NAME)
        .collect();
    assert_eq!(updated.len(), 1);
    assert_eq!(updated[0].1["canvas"]["title"], json!("t0"));
}

/// The window's end delivers the newest save, and a delete drops a save still held, so no
/// update follows the delete.
#[test]
fn the_last_save_arrives_and_none_follows_a_delete() {
    use tauri::async_runtime::block_on as block;
    let f = opened();
    f.app
        .manage(CanvasUpdates::with_window(Duration::from_millis(100)));
    let app = || f.app.handle().clone();
    let id = block(canvas_create(app(), CanvasCreateInput::default()))
        .unwrap()
        .summary
        .id;
    for n in 0..5 {
        block(canvas_update(app(), titled(&id, &format!("t{n}")))).unwrap();
    }
    let mut heard = Vec::new();
    let deadline = std::time::Instant::now() + WAIT;
    while titles(&heard).last() != Some(&json!("t4")) {
        assert!(std::time::Instant::now() < deadline, "t4 never arrived");
        std::thread::sleep(Duration::from_millis(20));
        heard.extend(f.heard());
    }

    block(canvas_update(app(), titled(&id, "kept"))).unwrap();
    block(canvas_update(app(), titled(&id, "dropped"))).unwrap();
    announce_canvas_deleted(&app(), id.clone());
    std::thread::sleep(Duration::from_millis(500));
    let after: Vec<_> = f.heard();
    let deleted = after
        .iter()
        .position(|(name, _)| name == CanvasDeletedEvent::NAME)
        .unwrap();
    assert!(titles(&after[deleted..]).is_empty(), "{after:?}");
}

/// A held update is sent by the quit's `stop-schedulers` step and by the vault's close, so the
/// last save is never lost to a quit and never reaches the next vault's windows.
#[test]
fn held_updates_are_sent_at_quit_and_at_vault_close() {
    use tauri::async_runtime::block_on as block;
    let f = opened();
    f.app
        .manage(CanvasUpdates::with_window(Duration::from_secs(3600)));
    let app = || f.app.handle().clone();
    let session = f.app.state::<Session>().inner().clone();
    let quit = watch_canvas_updates(&app(), &session);
    let id = block(canvas_create(app(), CanvasCreateInput::default()))
        .unwrap()
        .summary
        .id;
    let save = |title: &str| block(canvas_update(app(), titled(&id, title))).unwrap();

    save("a");
    save("held at quit");
    f.heard();
    let context = ShutdownContext {
        installing_update: false,
        reason: ShutdownReason::Quit,
    };
    block(quit(context, Deadline::after(WAIT))).unwrap();
    assert_eq!(titles(&f.heard()), [json!("held at quit")]);

    save("b");
    save("held at close");
    f.heard();
    session.close();
    assert_eq!(titles(&f.heard()), [json!("held at close")]);
}

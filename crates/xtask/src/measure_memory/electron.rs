//! `--electron`: the Electron release measured the way the Tauri app is, for the 0.5x idle memory
//! budget of #3558. It replaces `apps/desktop/scripts/measure-memory.ts`, which launched the local
//! build `out/main/index.js` and summed `app.getAppMetrics()`: here the release binary runs, and
//! its process tree is summed with the Tauri app's charge ([`super::processes`]). Chromium's
//! `--type=renderer` and `--type=gpu-process` helpers land in the web view and GPU subtotals,
//! every other helper (utility, zygote, network) in the helper subtotal, as `getAppMetrics`
//! listed them.
//!
//! Isolation: Electron ignores `MEMRY_APP_DATA_DIR`. `--user-data-dir` puts its userData in the
//! run's temp profile, and the `MEMRY_DEVICE` of the run suffixes it
//! (`apps/desktop/src/main/index.ts`, the `if (deviceId)` block: `<dir>-<device>`), its app
//! name and its keychain accounts. `MEMRY_TEST_LOG_DIR` holds `main.log`
//! (`apps/desktop/src/main/lib/logger.ts`), and on macOS `--use-mock-keychain` keeps Chromium's
//! Safe Storage item out of the login keychain.

use std::ffi::OsString;
use std::fs;
use std::io::{Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde_json::{Map, Value, json};

use super::interrupt;
use super::launch::{self, Running};
use memry_desktop::telemetry::config::FILE_NAME as TELEMETRY_FILE;

/// `logger.info('Vault open timing', ...)` of `apps/desktop/src/main/vault/index.ts`, logged once
/// the vault status turns open.
pub const READY_LINE: &str = "Vault open timing";
const IO_TIMEOUT: Duration = Duration::from_secs(1);
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);
const POLL: Duration = Duration::from_millis(250);

/// The executable of the Electron build at `app` and the arguments it needs first. Anything that
/// is not an Electron build is refused, and so is an install under `/Applications`, which this
/// tool never runs (L190).
pub fn resolve(app: &Path) -> Result<(PathBuf, Vec<OsString>), String> {
    let not_electron = || format!("{} is not an Electron build", app.display());
    // APFS is case-insensitive: `/applications/...` is the same folder.
    if app
        .to_string_lossy()
        .to_ascii_lowercase()
        .starts_with("/applications/")
    {
        return Err(format!(
            "{} is an installed app; unpack the release into a temp folder",
            app.display()
        ));
    }
    match app.extension().and_then(|ext| ext.to_str()) {
        Some("app") => {
            if !app
                .join("Contents/Frameworks/Electron Framework.framework")
                .exists()
            {
                return Err(not_electron());
            }
            Ok((launch::bundle_executable(app)?, Vec::new()))
        }
        // The AppImage runtime unpacks itself first: no FUSE on CI runners.
        Some("AppImage") => Ok((app.to_owned(), vec!["--appimage-extract-and-run".into()])),
        _ => {
            let beside = app.parent().unwrap_or(Path::new("."));
            if !beside.join("resources/app.asar").exists() {
                return Err(not_electron());
            }
            Ok((app.to_owned(), Vec::new()))
        }
    }
}

/// Electron's userData for the run: `--user-data-dir`, suffixed with the device.
pub fn user_data(profile: &Path, device: &str) -> PathBuf {
    profile.join(format!("electron-{device}"))
}

/// Puts the profile's `memry-config.json` and `telemetry.json` (Electron reads the same names
/// and shapes from its userData) where Electron reads them, and returns its arguments.
pub fn prepare(
    profile: &Path,
    device: &str,
    lead: &[OsString],
    debug_port: Option<u16>,
) -> std::io::Result<Vec<OsString>> {
    let user_data = user_data(profile, device);
    fs::create_dir_all(&user_data)?;
    for file in ["memry-config.json", TELEMETRY_FILE] {
        fs::copy(profile.join(file), user_data.join(file))?;
    }
    let mut args = lead.to_vec();
    let mut flag = OsString::from("--user-data-dir=");
    flag.push(profile.join("electron"));
    args.push(flag);
    if cfg!(target_os = "macos") {
        args.push("--use-mock-keychain".into());
    }
    if let Some(port) = debug_port {
        args.push(format!("--remote-debugging-port={port}").into());
    }
    Ok(args)
}

/// A port no one listens on now, for `--remote-debugging-port`.
pub fn free_port() -> std::io::Result<u16> {
    Ok(TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?
        .local_addr()?
        .port())
}

/// The main window's page in a `/json/list` answer: `index.html` with no route, which the quick
/// capture window and the PDF host never are.
pub fn main_page_socket(list: &Value) -> Option<String> {
    list.as_array()?.iter().find_map(|target| {
        let url = target["url"].as_str()?;
        (target["type"] == "page" && url.starts_with("file://") && url.ends_with("/index.html"))
            .then(|| target["webSocketDebuggerUrl"].as_str().map(str::to_owned))?
    })
}

/// The body of a GET, read up to its `Content-Length`: Chromium keeps the connection open.
fn http_get(port: u16, path: &str) -> std::io::Result<String> {
    let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port))?;
    stream.set_read_timeout(Some(IO_TIMEOUT))?;
    write!(
        stream,
        "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"
    )?;
    let mut response = Vec::new();
    let mut chunk = [0; 8192];
    loop {
        let read = stream.read(&mut chunk)?;
        response.extend_from_slice(&chunk[..read]);
        let text = String::from_utf8_lossy(&response);
        if let Some((head, body)) = text.split_once("\r\n\r\n") {
            let length = head.lines().find_map(|line| {
                let (name, value) = line.split_once(':')?;
                name.eq_ignore_ascii_case("content-length")
                    .then(|| value.trim().parse::<usize>().ok())?
            });
            if read == 0 || length.is_some_and(|length| body.len() >= length) {
                return Ok(body.to_owned());
            }
        } else if read == 0 {
            return Ok(String::new());
        }
    }
}

/// The script that sets `entries` in localStorage before the page's own scripts run.
pub fn prime_script(entries: &Map<String, Value>) -> String {
    let entries = Value::Object(entries.clone())
        .to_string()
        .replace('<', "\\u003c");
    format!(
        "(() => {{ try {{ for (const [k, v] of Object.entries({entries})) localStorage.setItem(k, v) }} catch {{}} }})()"
    )
}

/// The check that `title` is the active tab and its editor holds text.
pub fn note_shown_script(title: &str) -> String {
    let title = Value::String(title.to_owned()).to_string();
    format!(
        "(() => {{ const tab = document.querySelector('[role=\"tab\"][aria-selected=\"true\"]'); \
         const editor = document.querySelector('[contenteditable=\"true\"]'); \
         return !!tab && tab.textContent.includes({title}) && !!editor && editor.textContent.trim().length > 0 }})()"
    )
}

/// A CDP connection to one page.
struct Cdp {
    socket: tungstenite::WebSocket<TcpStream>,
    next_id: u64,
    events: Vec<String>,
}

impl Cdp {
    /// One message, `None` when none came within [`IO_TIMEOUT`]; fails past `until`, when the app
    /// exits or the user interrupts.
    fn read(&mut self, app: &mut Running, until: Instant) -> Result<Option<Value>, String> {
        if Instant::now() > until {
            return Err("CDP: no answer before the deadline".to_owned());
        }
        app.ensure_alive()?;
        interrupt::check()?;
        match self.socket.read() {
            Ok(message) => Ok(Some(
                message
                    .into_text()
                    .ok()
                    .and_then(|text| serde_json::from_str(text.as_str()).ok())
                    .unwrap_or(Value::Null),
            )),
            Err(tungstenite::Error::Io(error))
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) =>
            {
                Ok(None)
            }
            Err(error) => Err(format!("CDP: {error}")),
        }
    }

    /// Sends a call and returns its result; events read meanwhile are kept by name.
    fn call(
        &mut self,
        method: &str,
        params: Value,
        app: &mut Running,
        until: Instant,
    ) -> Result<Value, String> {
        self.next_id += 1;
        let id = self.next_id;
        let call = json!({"id": id, "method": method, "params": params});
        self.socket
            .send(call.to_string().into())
            .map_err(|error| format!("CDP: {error}"))?;
        loop {
            let Some(message) = self.read(app, until)? else {
                continue;
            };
            if message["id"] == id {
                if let Some(error) = message.get("error") {
                    return Err(format!("CDP {method}: {error}"));
                }
                return Ok(message["result"].clone());
            }
            if let Some(event) = message["method"].as_str() {
                self.events.push(event.to_owned());
            }
        }
    }

    fn wait_event(&mut self, event: &str, app: &mut Running, until: Instant) -> Result<(), String> {
        while !self.events.iter().any(|seen| seen == event) {
            if let Some(name) = self
                .read(app, until)?
                .and_then(|m| m["method"].as_str().map(str::to_owned))
            {
                self.events.push(name);
            }
        }
        Ok(())
    }
}

/// Restores the note tab in the running Electron app: adds [`prime_script`] to the main page's
/// new documents, reloads it, then polls [`note_shown_script`] until the note `title` is the
/// active tab with its text in the editor. Fails past `deadline`, so a restore that shows another
/// tab never becomes a `note` sample. The script is the CDP session's and goes when the
/// connection closes.
pub fn prime(
    port: u16,
    entries: &Map<String, Value>,
    title: &str,
    app: &mut Running,
    deadline: Duration,
) -> Result<(), String> {
    let until = Instant::now() + deadline;
    let socket = loop {
        let page = http_get(port, "/json/list")
            .ok()
            .and_then(|body| serde_json::from_str(&body).ok())
            .and_then(|list: Value| main_page_socket(&list));
        if let Some(socket) = page {
            break socket;
        }
        app.ensure_alive()?;
        interrupt::check()?;
        if Instant::now() > until {
            return Err(format!("no main window page on debugging port {port}"));
        }
        std::thread::sleep(POLL);
    };
    let stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).map_err(|e| e.to_string())?;
    // A handshake that times out fails the run instead of hanging it.
    stream
        .set_read_timeout(Some(HANDSHAKE_TIMEOUT))
        .map_err(|e| e.to_string())?;
    let (socket, _) = tungstenite::client(socket.as_str(), stream).map_err(|e| e.to_string())?;
    socket
        .get_ref()
        .set_read_timeout(Some(IO_TIMEOUT))
        .map_err(|e| e.to_string())?;
    let mut cdp = Cdp {
        socket,
        next_id: 0,
        events: Vec::new(),
    };
    cdp.call("Page.enable", json!({}), app, until)?;
    cdp.call(
        "Page.addScriptToEvaluateOnNewDocument",
        json!({"source": prime_script(entries)}),
        app,
        until,
    )?;
    cdp.call("Page.reload", json!({}), app, until)?;
    cdp.wait_event("Page.loadEventFired", app, until)?;
    let check = json!({"expression": note_shown_script(title), "returnByValue": true});
    loop {
        if Instant::now() > until {
            return Err(format!(
                "the note tab {title:?} never showed with its text in the editor"
            ));
        }
        let shown = cdp.call("Runtime.evaluate", check.clone(), app, until);
        if shown.is_ok_and(|result| result["result"]["value"] == true) {
            break;
        }
        std::thread::sleep(POLL);
    }
    let _ = cdp.socket.close(None);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_unpacked_electron_build_resolves() {
        let dir = tempfile::tempdir().expect("dir");
        let electron = dir.path().join("MemryNote.app");
        fs::create_dir_all(electron.join("Contents/Frameworks/Electron Framework.framework"))
            .expect("framework");
        fs::write(
            electron.join("Contents/Info.plist"),
            "<key>CFBundleExecutable</key>\n\t<string>MemryNote</string>",
        )
        .expect("plist");
        assert_eq!(
            resolve(&electron),
            Ok((electron.join("Contents/MacOS/MemryNote"), Vec::new()))
        );

        let tauri = dir.path().join("Tauri.app");
        fs::create_dir_all(tauri.join("Contents")).expect("contents");
        assert!(resolve(&tauri).is_err_and(|e| e.contains("not an Electron build")));
        assert!(resolve(&dir.path().join("memry-tauri.exe")).is_err());

        fs::create_dir_all(dir.path().join("win/resources")).expect("resources");
        fs::write(dir.path().join("win/resources/app.asar"), "").expect("asar");
        let exe = dir.path().join("win/MemryNote.exe");
        assert_eq!(resolve(&exe), Ok((exe.clone(), Vec::new())));

        let appimage = dir.path().join("MemryNote.AppImage");
        assert_eq!(
            resolve(&appimage),
            Ok((appimage.clone(), vec!["--appimage-extract-and-run".into()]))
        );
        assert!(resolve(Path::new("/Applications/MemryNote.app")).is_err());
        assert!(resolve(Path::new("/applications/MemryNote.app")).is_err());
    }

    #[test]
    fn the_user_data_holds_the_profile_files_and_stays_in_the_run_folder() {
        let profile = launch::fresh_profile(Path::new("/tmp/bench")).expect("profile");
        let args = prepare(profile.path(), "memory-bench", &[], Some(9333)).expect("prepared");
        let user_data = user_data(profile.path(), "memory-bench");
        assert!(user_data.starts_with(profile.path()));
        for file in ["memry-config.json", "telemetry.json"] {
            assert_eq!(
                fs::read(user_data.join(file)).expect("copied"),
                fs::read(profile.path().join(file)).expect("profile file")
            );
        }
        let args: Vec<String> = args
            .iter()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert!(args.contains(&format!(
            "--user-data-dir={}",
            profile.path().join("electron").display()
        )));
        assert!(args.contains(&"--remote-debugging-port=9333".to_owned()));
        let without = prepare(profile.path(), "memory-bench", &[], None).expect("prepared");
        assert!(
            !without
                .iter()
                .any(|a| a.to_string_lossy().starts_with("--remote-debugging"))
        );
    }

    /// The arguments `prepare` builds reach the started process, in order, and the userData
    /// Electron derives from them (`<--user-data-dir>-<device>`, `index.ts` `if (deviceId)`) is
    /// the one `prepare` filled.
    #[cfg(unix)]
    #[test]
    fn the_prepared_arguments_reach_the_app() {
        let dir = tempfile::tempdir().expect("dir");
        let profile = launch::fresh_profile(Path::new("/tmp/bench")).expect("profile");
        let args =
            prepare(profile.path(), launch::DEVICE, &["lead".into()], Some(9)).expect("args");
        let stub = launch::stub_app(
            dir.path(),
            r#"printf '%s\n' "$@" > "$MEMRY_TEST_LOG_DIR/argv"
echo "launch mark vault_open_ready at 1" >> "$MEMRY_TEST_LOG_DIR/main.log"
exec sleep 30"#,
        );
        let mut app = launch::launch(
            &stub,
            &args,
            profile.path(),
            launch::DEVICE,
            launch::READY_LINE,
        )
        .expect("started");
        let ready = app.wait_ready();
        let argv = fs::read_to_string(profile.path().join("logs/argv")).unwrap_or_default();
        let _ = app.quit();
        ready.expect("ready");
        let args: Vec<String> = args
            .iter()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert_eq!(argv.lines().collect::<Vec<_>>(), args);
        assert_eq!(args[0], "lead");
        assert_eq!(
            args.contains(&"--use-mock-keychain".to_owned()),
            cfg!(target_os = "macos")
        );
        let flag = args
            .iter()
            .find_map(|a| a.strip_prefix("--user-data-dir="))
            .expect("--user-data-dir");
        assert_eq!(
            user_data(profile.path(), launch::DEVICE),
            PathBuf::from(format!("{flag}-{}", launch::DEVICE))
        );
    }

    /// A DevTools endpoint with one main page that answers every call, sends the load event
    /// after the reload, and answers the note check with `shown`.
    #[cfg(unix)]
    fn fake_devtools(shown: bool) -> (u16, std::thread::JoinHandle<()>) {
        let server = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("bind");
        let port = server.local_addr().expect("addr").port();
        let serve = std::thread::spawn(move || {
            let (mut http, _) = server.accept().expect("list");
            let _ = http.read(&mut [0; 1024]).expect("request");
            let body = json!([{
                "type": "page",
                "url": "file:///x/renderer/index.html",
                "webSocketDebuggerUrl": format!("ws://127.0.0.1:{port}/devtools/page/1"),
            }])
            .to_string();
            write!(
                http,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{body}",
                body.len()
            )
            .expect("answer");
            let (stream, _) = server.accept().expect("socket");
            let mut socket = tungstenite::accept(stream).expect("handshake");
            while let Ok(message) = socket.read() {
                let Some(call) = message
                    .into_text()
                    .ok()
                    .and_then(|text| serde_json::from_str::<Value>(text.as_str()).ok())
                else {
                    continue;
                };
                let result = if call["method"] == "Runtime.evaluate" {
                    json!({"result": {"type": "boolean", "value": shown}})
                } else {
                    json!({})
                };
                let answer = json!({"id": call["id"], "result": result});
                if socket.send(answer.to_string().into()).is_err() {
                    break;
                }
                if call["method"] == "Page.reload" {
                    let loaded = json!({"method": "Page.loadEventFired", "params": {}});
                    let _ = socket.send(loaded.to_string().into());
                }
            }
        });
        (port, serve)
    }

    /// A restore that never shows the note fails the run; one that shows it passes.
    #[cfg(unix)]
    #[test]
    fn a_note_tab_that_never_shows_fails_the_run() {
        let dir = tempfile::tempdir().expect("dir");
        let profile = launch::fresh_profile(Path::new("/tmp/bench")).expect("profile");
        let stub = launch::stub_app(dir.path(), "exec sleep 30");
        let mut app = launch::launch(
            &stub,
            &[],
            profile.path(),
            launch::DEVICE,
            launch::READY_LINE,
        )
        .expect("started");
        let mut entries = Map::new();
        entries.insert("memry_tab_state:/v".into(), json!("{}"));
        let mut outcomes = Vec::new();
        for shown in [false, true] {
            let (port, serve) = fake_devtools(shown);
            outcomes.push(prime(
                port,
                &entries,
                "One",
                &mut app,
                Duration::from_secs(3),
            ));
            serve.join().expect("server");
        }
        let _ = app.quit();
        assert!(
            outcomes[0]
                .as_ref()
                .is_err_and(|e| e.contains("never showed")),
            "{:?}",
            outcomes[0]
        );
        assert_eq!(outcomes[1], Ok(()));
    }

    #[test]
    fn the_note_check_names_the_active_tab_and_the_editor() {
        let script = note_shown_script(r#"A "quoted" title"#);
        assert!(
            script.contains(r#"includes("A \"quoted\" title")"#),
            "{script}"
        );
        assert!(script.contains(r#"[aria-selected="true"]"#));
        assert!(script.contains("contenteditable"));
    }

    #[test]
    fn the_main_window_page_is_picked_from_the_target_list() {
        let list = json!([
            {"type": "page", "url": "file:///x/renderer/index.html#/quick-capture", "webSocketDebuggerUrl": "ws://q"},
            {"type": "service_worker", "url": "file:///x/renderer/index.html", "webSocketDebuggerUrl": "ws://sw"},
            {"type": "page", "url": "file:///x/renderer/pdf-host.html", "webSocketDebuggerUrl": "ws://pdf"},
            {"type": "page", "url": "file:///x/renderer/index.html", "webSocketDebuggerUrl": "ws://main"},
        ]);
        assert_eq!(main_page_socket(&list).as_deref(), Some("ws://main"));
        assert_eq!(main_page_socket(&json!([])), None);
    }

    /// Chromium's DevTools server answers and keeps the connection open.
    #[test]
    fn a_get_returns_its_body_while_the_server_keeps_the_connection() {
        let server = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("bind");
        let port = server.local_addr().expect("addr").port();
        let (release, released) = std::sync::mpsc::channel::<()>();
        let serve = std::thread::spawn(move || {
            let (mut client, _) = server.accept().expect("accept");
            let mut request = [0; 1024];
            let _ = client.read(&mut request).expect("request");
            let body = r#"[{"type":"page"}]"#;
            write!(
                client,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{body}",
                body.len()
            )
            .expect("answer");
            let _ = released.recv();
        });
        assert_eq!(
            http_get(port, "/json/list").expect("body"),
            r#"[{"type":"page"}]"#
        );
        drop(release);
        serve.join().expect("server");
    }

    #[test]
    fn the_prime_script_sets_each_entry_and_escapes_markup() {
        let mut entries = Map::new();
        entries.insert("memry_tab_state:/v".into(), json!("</script>"));
        let script = prime_script(&entries);
        assert!(
            script.contains(r#""memry_tab_state:/v":"\u003c/script>""#),
            "{script}"
        );
        assert!(!script.contains("</script>"));
    }
}

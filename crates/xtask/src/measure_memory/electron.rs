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
const PAGE_DEADLINE: Duration = Duration::from_secs(60);
const IO_TIMEOUT: Duration = Duration::from_secs(1);
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);
const POLL: Duration = Duration::from_millis(250);

/// The executable of the Electron build at `app` and the arguments it needs first. Anything that
/// is not an Electron build is refused, and so is an install under `/Applications`, which this
/// tool never runs (L190).
pub fn resolve(app: &Path) -> Result<(PathBuf, Vec<OsString>), String> {
    let not_electron = || format!("{} is not an Electron build", app.display());
    if app.starts_with("/Applications") {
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

/// Restores the note tab in the running Electron app: adds [`prime_script`] to the main page's
/// new documents and reloads it, then waits for the load, after which the restored tab is the
/// note. The script is the CDP session's and goes when the connection closes.
pub fn prime(port: u16, entries: &Map<String, Value>, app: &mut Running) -> Result<(), String> {
    let started = Instant::now();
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
        if started.elapsed() > PAGE_DEADLINE {
            return Err(format!("no main window page on debugging port {port}"));
        }
        std::thread::sleep(POLL);
    };
    let cdp = |error: tungstenite::Error| format!("CDP: {error}");
    let stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).map_err(|e| e.to_string())?;
    // A handshake that times out fails the run instead of hanging it.
    stream
        .set_read_timeout(Some(HANDSHAKE_TIMEOUT))
        .map_err(|e| e.to_string())?;
    let (mut socket, _) =
        tungstenite::client(socket.as_str(), stream).map_err(|e| e.to_string())?;
    socket
        .get_mut()
        .set_read_timeout(Some(IO_TIMEOUT))
        .map_err(|e| e.to_string())?;
    let calls = [
        json!({"id": 1, "method": "Page.enable"}),
        json!({"id": 2, "method": "Page.addScriptToEvaluateOnNewDocument", "params": {"source": prime_script(entries)}}),
        json!({"id": 3, "method": "Page.reload"}),
    ];
    for call in calls {
        socket.send(call.to_string().into()).map_err(cdp)?;
    }
    let mut answered = 0;
    loop {
        match socket.read() {
            Ok(message) => {
                let message: Value = message
                    .into_text()
                    .ok()
                    .and_then(|text| serde_json::from_str(&text).ok())
                    .unwrap_or(Value::Null);
                if let Some(error) = message.get("error") {
                    return Err(format!("CDP call {}: {error}", message["id"]));
                }
                answered += usize::from(message.get("id").is_some());
                if answered == 3 && message["method"] == "Page.loadEventFired" {
                    break;
                }
            }
            Err(tungstenite::Error::Io(error))
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) => {}
            Err(error) => return Err(cdp(error)),
        }
        app.ensure_alive()?;
        interrupt::check()?;
        if started.elapsed() > PAGE_DEADLINE {
            return Err("the main window did not load after the reload".to_owned());
        }
    }
    let _ = socket.close(None);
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

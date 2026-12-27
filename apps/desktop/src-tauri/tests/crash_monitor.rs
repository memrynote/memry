use std::fmt;
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, ExitStatus, Stdio};
use std::thread::sleep;
use std::time::Duration;

use memry_tauri::guards::crash_dump::MONITOR_SWITCH;
use minidumper::{Client, Error as MinidumperError, SocketName};
use tempfile::TempDir;

/// Polls `probe` every 20 ms, up to `tries` times.
fn poll<T>(tries: u32, mut probe: impl FnMut() -> Option<T>) -> Option<T> {
    for _ in 0..tries {
        if let Some(value) = probe() {
            return Some(value);
        }
        sleep(Duration::from_millis(20));
    }
    None
}

/// Up to 30 s: a deadline that only a broken monitor reaches.
const DEADLINE_TRIES: u32 = 1_500;

/// Short, unique socket path independent of checkout path length and `.cargo/config.toml`'s
/// `TMPDIR = crates/.tmp` override, which pushes Unix socket paths past `SUN_LEN` (104 bytes on
/// macOS, 108 on Linux) in long worktrees (#8007).
struct TestSocket {
    _dir: TempDir,
    path: PathBuf,
}

impl TestSocket {
    fn new() -> Self {
        #[cfg(unix)]
        let dir = tempfile::Builder::new()
            .prefix("mcm-")
            .tempdir_in("/tmp")
            .expect("short socket temp dir under /tmp");
        #[cfg(not(unix))]
        let dir = tempfile::Builder::new()
            .prefix("mcm-")
            .tempdir()
            .expect("socket temp dir");
        let path = dir.path().join("m.sock");
        Self { _dir: dir, path }
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

struct ConnectFailure {
    socket: PathBuf,
    attempts: u32,
    client_error: Option<String>,
    monitor_status: Option<ExitStatus>,
    monitor_stderr: String,
}

impl fmt::Display for ConnectFailure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "could not connect to crash monitor on {} ({} bytes) after {} attempt(s); client error: {}; monitor status: {:?}; monitor stderr: {}",
            self.socket.display(),
            self.socket.as_os_str().len(),
            self.attempts,
            self.client_error.as_deref().unwrap_or("<none>"),
            self.monitor_status,
            if self.monitor_stderr.is_empty() {
                "<empty>"
            } else {
                self.monitor_stderr.trim()
            }
        )
    }
}

/// Distinguishes permanent socket-address failures (such as Unix `SUN_LEN` overflow in #8007)
/// from transient startup races while the monitor is still initializing (including macOS Mach
/// bootstrap registration `PortError(Kernel(1102))` in #3956).
fn is_permanent_connect_error(error: &MinidumperError) -> bool {
    match error {
        MinidumperError::InvalidName => true,
        #[cfg(target_os = "macos")]
        MinidumperError::InvalidPortName => true,
        MinidumperError::Io(io_err) => matches!(
            io_err.kind(),
            ErrorKind::InvalidInput | ErrorKind::InvalidData
        ),
        _ => false,
    }
}

fn read_monitor_stderr(monitor: &mut Child) -> String {
    let mut out = String::new();
    if let Some(mut stderr) = monitor.stderr.take() {
        let _ = stderr.read_to_string(&mut out);
    }
    out
}

fn stop_monitor_for_diagnostics(monitor: &mut Child) -> (Option<ExitStatus>, String) {
    let status = match monitor.try_wait().expect("poll the monitor") {
        Some(status) => Some(status),
        None => {
            let _ = monitor.kill();
            monitor.wait().ok()
        }
    };
    let stderr = read_monitor_stderr(monitor);
    (status, stderr)
}

fn spawn_monitor(dir: &Path, socket: &Path) -> (Child, ChildStdin) {
    let mut monitor = Command::new(env!("CARGO_BIN_EXE_memry-tauri"))
        .arg(MONITOR_SWITCH)
        .arg(socket)
        .arg(dir.join("crash-dumps"))
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn the monitor");
    let stdin = monitor.stdin.take().expect("the monitor's stdin");
    (monitor, stdin)
}

/// Connects as the app's crash handler does: the socket file is no readiness signal, because on
/// macOS the client also looks up a Mach service the monitor registers after it creates the file
/// (#3956). Permanent socket errors and early monitor exits fail immediately with diagnostics
/// instead of waiting out the deadline (#8007).
fn try_connect(socket: &Path, monitor: &mut Child) -> Result<Client, ConnectFailure> {
    let socket_name = socket.to_string_lossy();
    let mut last_error = None;

    for attempt in 1..=DEADLINE_TRIES {
        match Client::with_name(SocketName::path(&socket_name)) {
            Ok(client) => {
                client.ping().expect("the monitor answers a ping");
                return Ok(client);
            }
            Err(error) => {
                let permanent = is_permanent_connect_error(&error);
                last_error = Some(error.to_string());

                if let Some(status) = monitor.try_wait().expect("poll the monitor") {
                    return Err(ConnectFailure {
                        socket: socket.to_path_buf(),
                        attempts: attempt,
                        client_error: last_error,
                        monitor_status: Some(status),
                        monitor_stderr: read_monitor_stderr(monitor),
                    });
                }

                if permanent {
                    let (monitor_status, monitor_stderr) = stop_monitor_for_diagnostics(monitor);
                    return Err(ConnectFailure {
                        socket: socket.to_path_buf(),
                        attempts: attempt,
                        client_error: last_error,
                        monitor_status,
                        monitor_stderr,
                    });
                }
            }
        }
        sleep(Duration::from_millis(20));
    }

    let (monitor_status, monitor_stderr) = stop_monitor_for_diagnostics(monitor);
    Err(ConnectFailure {
        socket: socket.to_path_buf(),
        attempts: DEADLINE_TRIES,
        client_error: last_error,
        monitor_status,
        monitor_stderr,
    })
}

fn connect(socket: &Path, monitor: &mut Child) -> Client {
    try_connect(socket, monitor).unwrap_or_else(|error| panic!("{error}"))
}

fn exit_status(monitor: &mut Child) -> ExitStatus {
    let status = poll(DEADLINE_TRIES, || {
        monitor.try_wait().expect("poll the monitor")
    });
    if status.is_none() {
        let _ = monitor.kill();
    }
    status.expect("the monitor outlived its app")
}

/// The monitor serves while its app holds stdin, and ends once stdin closes even though no client
/// disconnected: an app that ends before its handler connects (a quit or a kill during the boot)
/// leaves the monitor nothing else to see.
#[test]
fn the_monitor_ends_when_its_app_is_gone_without_a_disconnect() {
    let dir = tempfile::tempdir().expect("temp dir");
    let socket = TestSocket::new();
    let (mut monitor, stdin) = spawn_monitor(dir.path(), socket.path());
    // Held until the end: the exit below has to come from stdin, not from a disconnect.
    let client = connect(socket.path(), &mut monitor);
    assert!(
        monitor.try_wait().expect("poll the monitor").is_none(),
        "the monitor ended while its app held stdin"
    );

    drop(stdin);

    let status = exit_status(&mut monitor);
    assert!(status.success(), "the monitor exited with {status}");
    drop(client);
}

/// A client that leaves is not its app leaving: a connect attempt that fails halfway (on macOS,
/// before the monitor registered its Mach service) still reaches the socket and then closes it.
/// The monitor keeps serving the app until stdin closes.
#[test]
fn a_client_that_leaves_does_not_end_the_monitor() {
    let dir = tempfile::tempdir().expect("temp dir");
    let socket = TestSocket::new();
    let (mut monitor, stdin) = spawn_monitor(dir.path(), socket.path());

    drop(connect(socket.path(), &mut monitor));
    // A monitor that took the disconnect for its app's exit ends within one 10 ms loop pass.
    assert!(
        poll(50, || monitor.try_wait().expect("poll the monitor")).is_none(),
        "the monitor ended when a client left"
    );
    let client = connect(socket.path(), &mut monitor);

    drop(stdin);

    let status = exit_status(&mut monitor);
    assert!(status.success(), "the monitor exited with {status}");
    drop(client);
}

/// Regression for #8007: an overlong Unix socket path must surface the socket error on the first
/// connect attempt and fail monitor bind directly, rather than timing out after 30 s.
#[test]
fn overlong_socket_path_surfaces_error_instead_of_timing_out() {
    let dir = tempfile::tempdir().expect("temp dir");
    let long_segment = "a".repeat(120);
    let socket = dir.path().join(format!("{long_segment}.sock"));
    let (mut monitor, stdin) = spawn_monitor(dir.path(), &socket);

    let failure = match try_connect(&socket, &mut monitor) {
        Ok(_) => panic!("overlong socket path unexpectedly connected"),
        Err(failure) => failure,
    };
    drop(stdin);

    assert_eq!(
        failure.attempts, 1,
        "permanent socket error should fail immediately, got: {failure}"
    );
    assert!(
        failure.client_error.is_some(),
        "expected client socket error, got: {failure}"
    );
    #[cfg(target_os = "macos")]
    assert!(
        failure
            .client_error
            .as_deref()
            .is_some_and(|err| err.contains("SUN_LEN")),
        "expected macOS SUN_LEN client error, got: {failure}"
    );

    let output = Command::new(env!("CARGO_BIN_EXE_memry-tauri"))
        .arg(MONITOR_SWITCH)
        .arg(&socket)
        .arg(dir.path().join("crash-dumps"))
        .stdin(Stdio::null())
        .output()
        .expect("run monitor with overlong socket path");
    assert!(
        !output.status.success(),
        "monitor should exit non-zero on overlong socket path"
    );
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        stderr.contains("could not listen on"),
        "expected monitor bind error in stderr, got: {stderr}"
    );
    #[cfg(target_os = "macos")]
    assert!(
        stderr.contains("SUN_LEN"),
        "expected macOS SUN_LEN in monitor stderr, got: {stderr}"
    );
}

/// Regression for #8007: when the monitor exits because it cannot bind its socket (with a valid
/// short path), `try_connect` surfaces the exit status and stderr instead of waiting out the
/// deadline.
#[test]
fn monitor_bind_failure_surfaces_stderr_instead_of_timing_out() {
    let dir = tempfile::tempdir().expect("temp dir");
    let socket_root = TestSocket::new();
    let missing_parent_socket = socket_root
        .path()
        .parent()
        .expect("socket parent dir")
        .join("missing")
        .join("m.sock");
    let (mut monitor, stdin) = spawn_monitor(dir.path(), &missing_parent_socket);

    let failure = match try_connect(&missing_parent_socket, &mut monitor) {
        Ok(_) => panic!("monitor with missing socket parent unexpectedly connected"),
        Err(failure) => failure,
    };
    drop(stdin);

    assert!(
        failure.attempts < DEADLINE_TRIES,
        "early monitor exit should abort connect before deadline, got: {failure}"
    );
    assert!(
        failure
            .monitor_status
            .is_some_and(|status| !status.success()),
        "expected non-zero monitor exit status, got: {failure}"
    );
    assert!(
        failure.monitor_stderr.contains("could not listen on"),
        "expected monitor bind error in stderr, got: {failure}"
    );
}

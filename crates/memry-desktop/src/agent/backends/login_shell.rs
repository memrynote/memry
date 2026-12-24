//! The login shell's PATH: the port of `cli/login-shell-path.ts`. A macOS or Linux app opened
//! from Finder, the Dock or a launcher inherits only the minimal system PATH, not the one the
//! user's shell builds (`~/.local/bin`, `/opt/homebrew/bin`, npm-global, volta, nvm), so an
//! installed `claude` or `codex` reads as missing and its own `env node` shebang fails. Boot
//! starts one read of `$SHELL -ilc` ([`start`]) and moves on; every detection and spawn of an
//! agent CLI awaits it ([`cli_path`]).
//!
//! Unlike Electron, which rewrites `process.env.PATH` for every child of the app, the merged
//! PATH goes only to the agent CLIs: the app's own environment is never written.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::OnceLock;
use std::time::Duration;

use futures_util::FutureExt as _;
use futures_util::future::{BoxFuture, Shared};
use tokio::process::Command;

/// `PATH_MARKER` (`login-shell-path.ts:30`): printed before the PATH so it is found past rc
/// noise.
pub const PATH_MARKER: &str = "__MEMRY_LOGIN_PATH__";

/// `PROBE_TIMEOUT_MS` (`login-shell-path.ts:65`).
pub const PROBE_TIMEOUT: Duration = Duration::from_secs(3);

/// `parseShellPath` (`login-shell-path.ts:36-46`): what follows the marker on the last line
/// that holds it.
pub fn parse_shell_path(stdout: &str) -> Option<&str> {
    let line = stdout
        .lines()
        .rev()
        .find(|line| line.contains(PATH_MARKER))?;
    let at = line.find(PATH_MARKER)? + PATH_MARKER.len();
    Some(line[at..].trim()).filter(|value| !value.is_empty())
}

/// `mergePaths` (`login-shell-path.ts:49-63`): `resolved`'s entries first, then `current`'s,
/// each once, in order, without empty entries. Entries compare as strings: `/a/` and `/a` both stay.
pub fn merge_paths(current: &OsStr, resolved: &OsStr) -> OsString {
    let mut merged: Vec<OsString> = Vec::new();
    for entry in std::env::split_paths(resolved).chain(std::env::split_paths(current)) {
        let entry = entry.into_os_string();
        if !entry.is_empty() && !merged.contains(&entry) {
            merged.push(entry);
        }
    }
    // An entry split off a PATH holds no separator, so the join cannot fail.
    std::env::join_paths(merged).unwrap_or_else(|_| current.to_os_string())
}

/// `readLoginShellPath` (`login-shell-path.ts:106-140`): `shell -ilc` printing the marker and
/// `$PATH`, with stdin closed (an rc chain that reads stdin gets EOF, not a hang) and killed
/// after [`PROBE_TIMEOUT`]. `None` on any failure, logged by class with the shell's file name
/// only.
pub async fn read_login_shell_path(shell: &Path) -> Option<String> {
    let name = shell
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let failed = |class: String| {
        tracing::warn!(
            scope = "AgentCli",
            shell = %name,
            failure = %class,
            "Login shell PATH probe failed"
        );
        None
    };
    let mut command = Command::new(shell);
    command
        .arg("-ilc")
        .arg(format!("printf '%s\\n' \"{PATH_MARKER}$PATH\""))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let child = match command.spawn() {
        Ok(child) => child,
        Err(_) => return failed("spawn_error".to_owned()),
    };
    // A timeout drops the run, and with it the shell, which gets SIGKILL: an interactive shell
    // ignores SIGTERM.
    let output = match tokio::time::timeout(PROBE_TIMEOUT, child.wait_with_output()).await {
        Ok(Ok(output)) => output,
        Ok(Err(_)) => return failed("spawn_error".to_owned()),
        Err(_) => return failed("status_none".to_owned()),
    };
    if !output.status.success() {
        return failed(match output.status.code() {
            Some(code) => format!("status_{code}"),
            None => "status_none".to_owned(),
        });
    }
    match parse_shell_path(&String::from_utf8_lossy(&output.stdout)) {
        Some(path) => Some(path.to_owned()),
        None => failed("marker_missing".to_owned()),
    }
}

/// `applyLoginShellPath` for one shell: `current` with the login shell's PATH merged in front,
/// or `current` when the shell gives none.
pub async fn augmented_path(shell: &Path, current: OsString) -> OsString {
    let Some(resolved) = read_login_shell_path(shell).await else {
        return current;
    };
    let merged = merge_paths(&current, OsStr::new(&resolved));
    if merged != current {
        tracing::info!(
            scope = "AgentCli",
            "Augmented PATH from login shell for packaged launch"
        );
    }
    merged
}

static AUGMENTATION: OnceLock<Shared<BoxFuture<'static, OsString>>> = OnceLock::new();

fn app_path() -> OsString {
    std::env::var_os("PATH").unwrap_or_default()
}

/// `startLoginShellPathAugmentation`: reads the login shell's PATH on `runtime` once, for a
/// packaged build on macOS or Linux (Windows apps inherit the system PATH, and a dev build runs
/// from a terminal that has it). Repeat calls join the first read.
pub fn start(runtime: &tokio::runtime::Handle, packaged: bool) {
    if cfg!(windows) || !packaged {
        return;
    }
    AUGMENTATION.get_or_init(|| {
        let shell = std::env::var_os("SHELL")
            .filter(|shell| !shell.is_empty())
            .map_or_else(|| PathBuf::from("/bin/bash"), PathBuf::from);
        let read = runtime.spawn(async move { augmented_path(&shell, app_path()).await });
        async move { read.await.unwrap_or_else(|_| app_path()) }
            .boxed()
            .shared()
    });
}

/// The PATH every agent CLI is found on and run with: the app's, augmented once [`start`]'s
/// read settles (`whenLoginShellPathApplied`). Without a read it is the app's at once.
pub async fn cli_path() -> OsString {
    match AUGMENTATION.get() {
        Some(read) => read.clone().await,
        None => app_path(),
    }
}

#[cfg(test)]
#[path = "login_shell_tests.rs"]
mod tests;

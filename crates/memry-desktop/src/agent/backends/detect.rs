//! Finding an agent CLI and reading its version: the port of `cli/binary-detection.ts` and
//! `cli/claude-binary.ts`. A usable result is trusted for [`BINARY_DETECTION_TTL`]; a miss is
//! never remembered, and concurrent callers share one probe (`binary-detection.ts:60-103`).

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use futures_util::FutureExt as _;
use futures_util::future::{BoxFuture, Shared};
use tokio::process::Command;

use super::process;

/// `BINARY_DETECTION_TTL_MS` (`binary-detection.ts:20`).
pub const BINARY_DETECTION_TTL: Duration = Duration::from_secs(5 * 60);

/// How long `<cli> --version` may take. Electron waits forever (`binary-detection.ts:37`); a
/// wedged probe would hold every later turn's detection, so it reads as no version instead.
pub const VERSION_PROBE_TIMEOUT: Duration = Duration::from_secs(10);

/// One agent CLI as the detection and the spawn name it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Cli {
    /// The executable looked up on PATH (`locateBinary(name)`).
    pub name: &'static str,
    /// The start of a spawn failure (`<label> failed to start: <reason>`).
    pub label: &'static str,
    pub minimum: &'static str,
    pub install_hint: &'static str,
    /// Codex and agy print their version on stderr as well (`codex-binary.ts:15`).
    pub version_on_stderr: bool,
}

/// `claude-binary.ts:5-8`.
pub const CLAUDE: Cli = Cli {
    name: "claude",
    label: "Claude CLI",
    minimum: "2.1.0",
    install_hint: "Install Claude Code CLI from https://claude.ai/code, then run `claude login` to sign in to your subscription.",
    version_on_stderr: false,
};

/// `codex-binary.ts:5-7`. Only the first-run wizard looks for it until the Codex backend ports.
pub const CODEX: Cli = Cli {
    name: "codex",
    label: "Codex CLI",
    minimum: "0.130.0",
    install_hint: "Install Codex CLI, then run `codex login` to sign in to your OpenAI account.",
    version_on_stderr: true,
};

/// `agy-binary.ts:12-15`. Only the first-run wizard looks for it until the Antigravity backend
/// ports.
pub const AGY: Cli = Cli {
    name: "agy",
    label: "Antigravity CLI",
    minimum: "1.2.7",
    install_hint: "Install Antigravity CLI (agy) from https://antigravity.google/docs/cli, then run `agy` once to sign in to your Google account.",
    version_on_stderr: true,
};

/// `BinaryStatus` of `ipc-agent.ts`, plus where the CLI was found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BinaryStatus {
    pub path: Option<PathBuf>,
    pub version: Option<String>,
    pub meets_minimum: bool,
    pub minimum_required: &'static str,
    pub install_hint: Option<&'static str>,
}

impl BinaryStatus {
    /// The path to spawn when the CLI is there and new enough.
    pub fn usable(&self) -> Option<&Path> {
        self.path.as_deref().filter(|_| self.meets_minimum)
    }
}

type Probe = Shared<BoxFuture<'static, BinaryStatus>>;

#[derive(Default)]
struct State {
    cached: Option<(BinaryStatus, Instant)>,
    in_flight: Option<Probe>,
}

/// `cacheBinaryDetection` over one CLI.
pub struct Detector {
    cli: Cli,
    state: Mutex<State>,
}

impl Detector {
    pub fn new(cli: Cli) -> Self {
        Self {
            cli,
            state: Mutex::default(),
        }
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// The CLI on `path_var`, the PATH every spawn gets.
    pub async fn detect(&self, path_var: OsString) -> BinaryStatus {
        let probe = {
            let mut state = self.state();
            if let Some((status, at)) = &state.cached
                && at.elapsed() < BINARY_DETECTION_TTL
            {
                return status.clone();
            }
            state.cached = None;
            match &state.in_flight {
                Some(probe) => probe.clone(),
                None => {
                    let probe = probe(self.cli, path_var).boxed().shared();
                    state.in_flight = Some(probe.clone());
                    probe
                }
            }
        };
        let status = probe.await;
        let mut state = self.state();
        state.in_flight = None;
        if status.usable().is_some() {
            state.cached = Some((status.clone(), Instant::now()));
        }
        status
    }
}

/// `probeClaudeBinary` and its twins, uncached.
pub async fn probe(cli: Cli, path_var: OsString) -> BinaryStatus {
    let missing = |path: Option<PathBuf>| BinaryStatus {
        path,
        version: None,
        meets_minimum: false,
        minimum_required: cli.minimum,
        install_hint: Some(cli.install_hint),
    };
    let Some(path) = locate(cli.name, &path_var) else {
        return missing(None);
    };
    let Some(version) = read_version(&path, &path_var, cli.version_on_stderr).await else {
        return missing(Some(path));
    };
    let meets_minimum = compare_semver(&version, cli.minimum).is_ge();
    BinaryStatus {
        path: Some(path),
        version: Some(version),
        meets_minimum,
        minimum_required: cli.minimum,
        install_hint: (!meets_minimum).then_some(cli.install_hint),
    }
}

/// `locateBinary`: the first match on `path_var`, as `which` (and `where`, through `PATHEXT`)
/// finds it.
pub fn locate(name: &str, path_var: &OsString) -> Option<PathBuf> {
    std::env::split_paths(path_var)
        .filter(|dir| !dir.as_os_str().is_empty())
        .flat_map(|dir| candidates(&dir, name))
        .find(|candidate| is_executable(candidate))
}

#[cfg(unix)]
fn candidates(dir: &Path, name: &str) -> Vec<PathBuf> {
    vec![dir.join(name)]
}

#[cfg(windows)]
fn candidates(dir: &Path, name: &str) -> Vec<PathBuf> {
    let exts = std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".to_owned());
    exts.split(';')
        .filter(|ext| !ext.is_empty())
        .map(|ext| dir.join(format!("{name}{}", ext.to_ascii_lowercase())))
        .collect()
}

#[cfg(unix)]
fn is_executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt as _;
    path.metadata()
        .is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
}

#[cfg(windows)]
fn is_executable(path: &Path) -> bool {
    path.is_file()
}

/// `readVersion`: `<cli> --version`, `null` on a failed run or no `x.y.z` in its output. Spawned
/// like a turn's CLI ([`process::spawn_tree`]), so a probe that times out ends with everything
/// it started (a `.cmd` shim's node, say) and opens no console window.
async fn read_version(path: &Path, path_var: &OsString, on_stderr: bool) -> Option<String> {
    let mut command = Command::new(path);
    command
        .arg("--version")
        .env("PATH", path_var)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let (child, mut tree) = process::spawn_tree(&mut command).ok()?;
    let run = child.wait_with_output();
    tokio::pin!(run);
    let Ok(output) = tokio::time::timeout(VERSION_PROBE_TIMEOUT, &mut run).await else {
        // Before `run` drops the CLI unreaped.
        tree.force();
        return None;
    };
    tree.exited();
    let output = output.ok().filter(|output| output.status.success())?;
    let mut text = String::from_utf8_lossy(&output.stdout).into_owned();
    if on_stderr {
        text.push('\n');
        text.push_str(&String::from_utf8_lossy(&output.stderr));
    }
    find_semver(&text).map(str::to_owned)
}

/// The first match of `(\d+\.\d+\.\d+)`.
pub fn find_semver(text: &str) -> Option<&str> {
    let bytes = text.as_bytes();
    let digits = |from: usize| {
        bytes[from..]
            .iter()
            .take_while(|b| b.is_ascii_digit())
            .count()
    };
    (0..bytes.len()).find_map(|start| {
        let mut at = start;
        for part in 0..3 {
            let run = digits(at);
            if run == 0 {
                return None;
            }
            at += run;
            if part < 2 {
                if bytes.get(at) != Some(&b'.') {
                    return None;
                }
                at += 1;
            }
        }
        Some(&text[start..at])
    })
}

/// `compareSemver`: major, minor, patch, a part that is not a number counting as 0.
pub fn compare_semver(a: &str, b: &str) -> std::cmp::Ordering {
    let parts = |version: &str| -> [u64; 3] {
        let mut parts = version.split('.').map(|part| part.parse().unwrap_or(0));
        [0; 3].map(|_| parts.next().unwrap_or(0))
    };
    parts(a).cmp(&parts(b))
}

#[cfg(test)]
mod tests {
    use std::cmp::Ordering;

    use super::*;

    #[test]
    fn the_version_is_the_first_dotted_triple() {
        assert_eq!(find_semver("2.1.5 (Claude Code)"), Some("2.1.5"));
        assert_eq!(find_semver("codex-cli 0.130.0\n"), Some("0.130.0"));
        assert_eq!(find_semver("v1.2 then 1.2.7.9"), Some("1.2.7"));
        assert_eq!(find_semver("1.2"), None);
        assert_eq!(find_semver(""), None);
    }

    #[test]
    fn versions_compare_by_number_not_text() {
        assert_eq!(compare_semver("2.10.0", "2.9.9"), Ordering::Greater);
        assert_eq!(compare_semver("2.1.0", "2.1.0"), Ordering::Equal);
        assert_eq!(compare_semver("2.0.99", "2.1.0"), Ordering::Less);
    }
}

//! One CLI run: the spawn, the prompt on stdin, the parsed stdout as [`BackendEvents`], and the
//! kill. The port of the spawn adapters of `bootstrap.ts:118-290`, `cli/kill.ts` and the exit
//! handling of `runtime/turn.ts:353-370`.
//!
//! Unlike Electron, which signals the CLI alone, a stop ends the CLI's whole process tree: on
//! Unix the CLI leads its own process group, and on Windows it runs in a job object of its own.
//! [`spawn_tree`] puts it there before it runs anything.

use std::ffi::OsString;
use std::io;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use tokio::io::{
    AsyncBufReadExt as _, AsyncRead, AsyncReadExt as _, AsyncWriteExt as _, BufReader,
};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;
use tokio_util::task::task_tracker::TaskTrackerToken;

use crate::agent::chat::{AgentBackendId, BackendEvent, BackendEvents};

/// `KILL_ESCALATION_MS` (`kill.ts:21`): how long a CLI gets to honour SIGTERM.
pub const KILL_ESCALATION: Duration = Duration::from_millis(900);

/// `KILL_REAP_BUDGET_MS` (`runtime.ts:65`): how long quit waits for the killed CLIs to be gone,
/// the [`KILL_ESCALATION`] and time for the SIGKILL to land.
pub const KILL_REAP: Duration = Duration::from_millis(1200);

/// `STDERR_TAIL_LIMIT` (`turn.ts:49`): the end of stderr a failed run reports.
pub const STDERR_TAIL_LIMIT: usize = 8 * 1024;

/// One [`spawn_tree`] at a time. On macOS, std creates a spawn's pipes with `pipe` and marks
/// them close-on-exec only afterwards, so a CLI spawned by another thread in between inherits
/// this CLI's stdin. This CLI then gets no end of its prompt until the other CLI exits.
static SPAWNING: Mutex<()> = Mutex::new(());

/// Turns one stdout line into events (`createStreamParser` and its twins).
pub trait LineParser: Send + 'static {
    fn line(&mut self, line: &str) -> Vec<BackendEvent>;
}

pub struct CliCommand {
    pub program: PathBuf,
    pub args: Vec<OsString>,
    /// Added to the app's environment, which the CLI inherits as Electron's does.
    pub env: Vec<(&'static str, String)>,
    /// The PATH the CLI was found on.
    pub path_var: OsString,
    pub cwd: PathBuf,
    /// Written to stdin, which is then closed; `None` gives the CLI no stdin.
    pub stdin: Option<Vec<u8>>,
    /// `Claude CLI`, for `<label> failed to start: <reason>`.
    pub label: &'static str,
    pub backend: AgentBackendId,
    /// Removed once the CLI is gone: the per-turn MCP config holds the bearer token.
    pub scratch: Option<tempfile::TempDir>,
}

/// Every CLI one set of backends started and has not reaped yet: what quit's kill-all ends
/// (`AgentRuntime.killAll`, `runtime.ts:338-361`).
#[derive(Default)]
pub(super) struct CliProcesses {
    quit: CancellationToken,
    live: TaskTracker,
}

impl CliProcesses {
    /// Kills every CLI, and every one that starts from here on, then waits up to `within` until
    /// each is reaped. False when one still runs then. Idempotent.
    pub(super) async fn kill_all(&self, within: Duration) -> bool {
        self.quit.cancel();
        self.live.close();
        tokio::time::timeout(within, self.live.wait()).await.is_ok()
    }

    pub(super) fn alive(&self) -> usize {
        self.live.len()
    }

    pub(super) fn quit(&self) -> CancellationToken {
        self.quit.clone()
    }

    pub(super) fn track(&self) -> TaskTrackerToken {
        self.live.token()
    }
}

/// Spawns the CLI. A failure to start is the turn's error (`spawn.ts:116-128`); every later
/// failure arrives as a [`BackendEvent::Error`]. The run ends its stream when the CLI exits, and
/// kills the CLI's process tree when `cancel` fires, `processes` kills them all or the stream is
/// dropped.
pub(super) fn start(
    cli: CliCommand,
    parser: impl LineParser,
    cancel: CancellationToken,
    processes: &CliProcesses,
) -> Result<BackendEvents, String> {
    let mut command = Command::new(&cli.program);
    command
        .args(&cli.args)
        .envs(cli.env.iter().map(|(key, value)| (*key, value)))
        .env("PATH", &cli.path_var)
        .current_dir(&cli.cwd)
        .stdin(if cli.stdin.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let (mut child, tree) = spawn_tree(&mut command)
        .map_err(|error| format!("{} failed to start: {error}", cli.label))?;
    tracing::info!(scope = "AgentCli", cli = cli.label, "spawned");
    if let (Some(stdin), Some(prompt)) = (child.stdin.take(), cli.stdin) {
        tokio::spawn(write_prompt(stdin, prompt, cli.label));
    }
    let (Some(stdout), Some(stderr)) = (child.stdout.take(), child.stderr.take()) else {
        return Err(format!("{} subprocess stdio unavailable", cli.label));
    };
    let (events, receiver) = mpsc::unbounded_channel();
    let run = Run {
        tree,
        child,
        events,
        cancel,
        quit: processes.quit.clone(),
        backend: cli.backend,
        scratch: cli.scratch,
        _live: processes.live.token(),
    };
    tokio::spawn(run.supervise(stdout, stderr, parser));
    Ok(Box::pin(futures_util::stream::unfold(
        receiver,
        |mut receiver| async move { receiver.recv().await.map(|event| (event, receiver)) },
    )))
}

/// Spawns `command` where a stop reaches everything it starts: on Unix it leads a process group
/// of its own; on Windows it starts suspended, joins a job of its own and only then runs, so no
/// process it starts escapes the job. Without a window on Windows.
pub(super) fn spawn_tree(command: &mut Command) -> io::Result<(Child, Tree)> {
    #[cfg(unix)]
    command.process_group(0);
    #[cfg(windows)]
    command.creation_flags(windows_tree::CREATE_NO_WINDOW | windows_tree::CREATE_SUSPENDED);
    let mut child = {
        let _one = SPAWNING.lock().unwrap_or_else(PoisonError::into_inner);
        command.spawn()?
    };
    match Tree::new(&child) {
        Ok(tree) => Ok((child, tree)),
        Err(error) => {
            // Started but not where a stop reaches its children (on Windows, still suspended).
            let _ = child.start_kill();
            Err(error)
        }
    }
}

/// EPIPE from a CLI that exits before it has read the whole prompt is a warning, not a failure
/// (`spawn.ts:129-135`).
async fn write_prompt(mut stdin: ChildStdin, prompt: Vec<u8>, label: &'static str) {
    if let Err(error) = stdin.write_all(&prompt).await {
        tracing::warn!(scope = "AgentCli", cli = label, %error, "stdin error");
    }
}

struct Run {
    /// Before `child`: dropped first, it signals the group while the CLI is not yet reaped.
    tree: Tree,
    child: Child,
    events: mpsc::UnboundedSender<BackendEvent>,
    cancel: CancellationToken,
    quit: CancellationToken,
    backend: AgentBackendId,
    scratch: Option<tempfile::TempDir>,
    /// Dropped with the run, after the CLI is reaped: quit's kill-all waits for it.
    _live: TaskTrackerToken,
}

enum End {
    Exited,
    Stopped,
}

impl Run {
    async fn supervise(
        mut self,
        stdout: impl AsyncRead + Unpin,
        stderr: impl AsyncRead + Send + Unpin + 'static,
        mut parser: impl LineParser,
    ) {
        // Drained from the start: a CLI whose stderr pipe fills blocks and never exits
        // (`turn.ts:535-539`).
        let stderr = tokio::spawn(stderr_tail(stderr));
        let mut stdout = BufReader::new(stdout);
        let mut line = Vec::new();
        let mut failed = false;
        let end = loop {
            line.clear();
            tokio::select! {
                biased;
                () = self.cancel.cancelled() => break End::Stopped,
                () = self.quit.cancelled() => break End::Stopped,
                () = self.events.closed() => break End::Stopped,
                read = stdout.read_until(b'\n', &mut line) => match read {
                    Ok(0) => break End::Exited,
                    Ok(_) => {
                        let text = String::from_utf8_lossy(&line);
                        let text = text.trim();
                        if text.is_empty() {
                            continue;
                        }
                        for event in parser.line(text) {
                            failed |= matches!(event, BackendEvent::Error { .. });
                            let _ = self.events.send(event);
                        }
                    }
                    Err(error) => {
                        tracing::warn!(scope = "AgentCli", %error, "stdout read failed");
                        break End::Exited;
                    }
                },
            }
        };
        let code = match end {
            End::Stopped => None,
            End::Exited => tokio::select! {
                biased;
                () = self.cancel.cancelled() => None,
                () = self.quit.cancelled() => None,
                () = self.events.closed() => None,
                status = self.child.wait() => Some(status.ok().and_then(|status| status.code())),
            },
        };
        let Some(code) = code else {
            self.kill().await;
            return;
        };
        self.tree.exited();
        // A CLI ended by a signal has no code, which Electron reads as 0 (`bootstrap.ts:162`).
        let code = code.unwrap_or(0);
        if code != 0 && !failed {
            let tail = stderr.await.unwrap_or_default();
            tracing::warn!(
                scope = "AgentCli",
                backend = self.backend.as_str(),
                code,
                stderr_bytes = tail.len(),
                "agent backend exited non-zero"
            );
            let tail = tail.trim();
            let message = if tail.is_empty() {
                format!("{} exited with code {code}", self.backend.as_str())
            } else {
                tail.to_owned()
            };
            let _ = self.events.send(BackendEvent::Error { message });
        }
        drop(self.scratch.take());
    }

    /// `createEscalatingKill`, over the tree: SIGTERM to the group, then SIGKILL to whatever of
    /// it is left once the CLI is gone or [`KILL_ESCALATION`] has passed. The CLI is reaped only
    /// after the SIGKILL, so the group's id cannot have been reused by then.
    async fn kill(mut self) {
        self.tree.terminate();
        if !self
            .tree
            .exits_within(&mut self.child, KILL_ESCALATION)
            .await
        {
            tracing::warn!(
                scope = "AgentCli",
                "agent CLI ignored SIGTERM; escalating to SIGKILL"
            );
        }
        self.tree.force();
        let _ = self.child.wait().await;
        self.tree.exited();
        drop(self.scratch.take());
    }
}

/// The last [`STDERR_TAIL_LIMIT`] bytes of stderr.
async fn stderr_tail(mut stderr: impl AsyncRead + Unpin) -> String {
    let mut tail = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        match stderr.read(&mut chunk).await {
            Ok(0) => break,
            Ok(read) => {
                tail.extend_from_slice(&chunk[..read]);
                if tail.len() > STDERR_TAIL_LIMIT {
                    tail.drain(..tail.len() - STDERR_TAIL_LIMIT);
                }
            }
            Err(error) => {
                tracing::warn!(scope = "AgentCli", %error, "failed to read backend stderr");
                break;
            }
        }
    }
    String::from_utf8_lossy(&tail).into_owned()
}

/// The CLI's process group (Unix). Dropped while the CLI may still run, it kills the group.
#[cfg(unix)]
pub(super) struct Tree {
    group: Option<libc::pid_t>,
}

/// How often [`Tree::exits_within`] looks.
#[cfg(unix)]
const EXIT_POLL: Duration = Duration::from_millis(10);

#[cfg(unix)]
impl Tree {
    fn new(child: &Child) -> std::io::Result<Self> {
        let pid = child
            .id()
            .ok_or_else(|| std::io::Error::other("the CLI exited at once"))?;
        let group = libc::pid_t::try_from(pid).map_err(std::io::Error::other)?;
        Ok(Self { group: Some(group) })
    }

    fn signal(&self, signal: libc::c_int) {
        if let Some(group) = self.group {
            // SAFETY: a plain signal to the group this run created; ESRCH (gone) is fine.
            unsafe { libc::kill(-group, signal) };
        }
    }

    fn terminate(&self) {
        self.signal(libc::SIGTERM);
    }

    pub(super) fn force(&self) {
        self.signal(libc::SIGKILL);
    }

    /// The CLI was reaped and its group is no longer this run's to signal.
    pub(super) fn exited(&mut self) {
        self.group = None;
    }

    /// Whether the CLI exits within `within`, without reaping it: until it is reaped, neither
    /// its pid nor its group's id can be reused.
    async fn exits_within(&self, child: &mut Child, within: Duration) -> bool {
        let Some(pid) = child.id() else {
            return true;
        };
        let deadline = tokio::time::Instant::now() + within;
        while !exited_unreaped(pid) {
            if tokio::time::Instant::now() >= deadline {
                return false;
            }
            tokio::time::sleep(EXIT_POLL).await;
        }
        true
    }
}

/// `waitid(WNOWAIT)`: whether `pid` has exited, leaving it to its `Child` to reap.
#[cfg(unix)]
fn exited_unreaped(pid: u32) -> bool {
    // SAFETY: a zeroed `siginfo_t` is a valid out-parameter; WNOWAIT leaves the child unreaped.
    let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
    let flags = libc::WEXITED | libc::WNOHANG | libc::WNOWAIT;
    let found = unsafe { libc::waitid(libc::P_PID, pid as libc::id_t, &raw mut info, flags) };
    if found != 0 {
        // Not a child of ours any more (ECHILD): nothing left to wait for.
        return io::Error::last_os_error().raw_os_error() != Some(libc::EINTR);
    }
    // SAFETY: `waitid` filled `info`, or left it zeroed when the CLI still runs.
    unsafe { info.si_pid() != 0 }
}

#[cfg(unix)]
impl Drop for Tree {
    fn drop(&mut self) {
        self.force();
    }
}

#[cfg(windows)]
pub(super) use windows_tree::Tree;

#[cfg(windows)]
mod windows_tree {
    use std::time::Duration;

    use tokio::process::Child;
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, TH32CS_SNAPTHREAD, THREADENTRY32, Thread32First, Thread32Next,
    };
    use windows::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
        SetInformationJobObject, TerminateJobObject,
    };
    use windows::Win32::System::Threading::{OpenThread, ResumeThread, THREAD_SUSPEND_RESUME};

    pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    pub const CREATE_SUSPENDED: u32 = 0x0000_0004;

    /// A job of the CLI's own that kills everything in it when its handle closes. A raw handle
    /// is not `Send`, so it is kept as an integer.
    pub struct Tree {
        job: isize,
    }

    impl Tree {
        /// Puts the suspended `child` in a new job, then lets it run.
        pub fn new(child: &Child) -> std::io::Result<Self> {
            let gone = || std::io::Error::other("the CLI exited at once");
            let process = child.raw_handle().ok_or_else(gone)?;
            let pid = child.id().ok_or_else(gone)?;
            // SAFETY: FFI on a job this run creates and owns, and the child's live handle.
            unsafe {
                let job = CreateJobObjectW(None, windows::core::PCWSTR::null())
                    .map_err(std::io::Error::other)?;
                let tree = Self {
                    job: job.0 as isize,
                };
                let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
                limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                SetInformationJobObject(
                    job,
                    JobObjectExtendedLimitInformation,
                    std::ptr::from_ref(&limits).cast(),
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                )
                .map_err(std::io::Error::other)?;
                AssignProcessToJobObject(job, HANDLE(process)).map_err(std::io::Error::other)?;
                resume(pid)?;
                Ok(tree)
            }
        }

        fn handle(&self) -> HANDLE {
            HANDLE(self.job as *mut std::ffi::c_void)
        }

        /// Windows has no SIGTERM: Node's `kill('SIGTERM')` is `TerminateProcess` there, so the
        /// tree ends at once.
        pub fn terminate(&self) {
            // SAFETY: the job handle is open until drop.
            if let Err(error) = unsafe { TerminateJobObject(self.handle(), 1) } {
                tracing::warn!(scope = "AgentCli", %error, "TerminateJobObject failed");
            }
        }

        pub fn force(&self) {
            self.terminate();
        }

        pub fn exited(&mut self) {}

        /// A job handle cannot be reused while it is open, so waiting reaps nothing that matters.
        pub async fn exits_within(&self, child: &mut Child, within: Duration) -> bool {
            tokio::time::timeout(within, child.wait()).await.is_ok()
        }
    }

    /// Resumes the threads of a process started with `CREATE_SUSPENDED` (one, its main thread);
    /// `Child` keeps no thread handle, so they are found through a Toolhelp snapshot.
    fn resume(pid: u32) -> std::io::Result<()> {
        let mut resumed = false;
        // SAFETY: FFI on a snapshot and thread handles this function opens and closes.
        unsafe {
            let snapshot =
                CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0).map_err(std::io::Error::other)?;
            let mut entry = THREADENTRY32 {
                dwSize: std::mem::size_of::<THREADENTRY32>() as u32,
                ..Default::default()
            };
            let mut next = Thread32First(snapshot, &raw mut entry);
            while next.is_ok() {
                if entry.th32OwnerProcessID == pid
                    && let Ok(thread) = OpenThread(THREAD_SUSPEND_RESUME, false, entry.th32ThreadID)
                {
                    resumed |= ResumeThread(thread) != u32::MAX;
                    let _ = CloseHandle(thread);
                }
                next = Thread32Next(snapshot, &raw mut entry);
            }
            let _ = CloseHandle(snapshot);
        }
        if resumed {
            Ok(())
        } else {
            Err(std::io::Error::other("the CLI could not be resumed"))
        }
    }

    impl Drop for Tree {
        /// Closing the job ends whatever of the tree is still running.
        fn drop(&mut self) {
            // SAFETY: the job handle this run created, closed once.
            let _ = unsafe { CloseHandle(self.handle()) };
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[tokio::test]
    async fn the_wait_before_the_sigkill_leaves_the_cli_unreaped() {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", "exit 0"]);
        let (mut child, mut tree) = spawn_tree(&mut command).unwrap();
        let pid = libc::pid_t::try_from(child.id().unwrap()).unwrap();
        assert!(tree.exits_within(&mut child, Duration::from_secs(60)).await);
        // A zombie still holds its pid, so the group's id is not free for reuse yet.
        // SAFETY: signal 0 only checks that `pid` exists.
        assert_eq!(unsafe { libc::kill(pid, 0) }, 0);
        assert_eq!(child.wait().await.unwrap().code(), Some(0));
        tree.exited();
    }
}

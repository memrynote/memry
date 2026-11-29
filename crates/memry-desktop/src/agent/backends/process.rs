//! One CLI run: the spawn, the prompt on stdin, the parsed stdout as [`BackendEvents`], and the
//! kill. The port of the spawn adapters of `bootstrap.ts:118-290`, `cli/kill.ts` and the exit
//! handling of `runtime/turn.ts:353-370`.
//!
//! Unlike Electron, which signals the CLI alone, a stop ends the CLI's whole process tree: on
//! Unix the CLI leads its own process group, and on Windows it runs in a job object of its own.

use std::ffi::OsString;
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;

use tokio::io::{
    AsyncBufReadExt as _, AsyncRead, AsyncReadExt as _, AsyncWriteExt as _, BufReader,
};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use crate::agent::chat::{AgentBackendId, BackendEvent, BackendEvents};

/// `KILL_ESCALATION_MS` (`kill.ts:21`): how long a CLI gets to honour SIGTERM.
pub const KILL_ESCALATION: Duration = Duration::from_millis(900);

/// `STDERR_TAIL_LIMIT` (`turn.ts:49`): the end of stderr a failed run reports.
pub const STDERR_TAIL_LIMIT: usize = 8 * 1024;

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

/// Spawns the CLI. A failure to start is the turn's error (`spawn.ts:116-128`); every later
/// failure arrives as a [`BackendEvent::Error`]. The run ends its stream when the CLI exits, and
/// kills the CLI's process tree when `cancel` fires or the stream is dropped.
pub fn start(
    cli: CliCommand,
    parser: impl LineParser,
    cancel: CancellationToken,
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
    #[cfg(unix)]
    command.process_group(0);
    #[cfg(windows)]
    command.creation_flags(windows_tree::CREATE_NO_WINDOW);
    let mut child = command
        .spawn()
        .map_err(|error| format!("{} failed to start: {error}", cli.label))?;
    let tree = match Tree::new(&child) {
        Ok(tree) => tree,
        Err(error) => {
            // The CLI is running but could not be put where a stop reaches its children.
            let _ = child.start_kill();
            return Err(format!("{} failed to start: {error}", cli.label));
        }
    };
    tracing::info!(scope = "AgentCli", cli = cli.label, "spawned");
    if let (Some(stdin), Some(prompt)) = (child.stdin.take(), cli.stdin) {
        tokio::spawn(write_prompt(stdin, prompt, cli.label));
    }
    let (Some(stdout), Some(stderr)) = (child.stdout.take(), child.stderr.take()) else {
        return Err(format!("{} subprocess stdio unavailable", cli.label));
    };
    let (events, receiver) = mpsc::unbounded_channel();
    let run = Run {
        child,
        tree,
        events,
        cancel,
        backend: cli.backend,
        scratch: cli.scratch,
    };
    tokio::spawn(run.supervise(stdout, stderr, parser));
    Ok(Box::pin(futures_util::stream::unfold(
        receiver,
        |mut receiver| async move { receiver.recv().await.map(|event| (event, receiver)) },
    )))
}

/// EPIPE from a CLI that exits before it has read the whole prompt is a warning, not a failure
/// (`spawn.ts:129-135`).
async fn write_prompt(mut stdin: ChildStdin, prompt: Vec<u8>, label: &'static str) {
    if let Err(error) = stdin.write_all(&prompt).await {
        tracing::warn!(scope = "AgentCli", cli = label, %error, "stdin error");
    }
}

struct Run {
    child: Child,
    tree: Tree,
    events: mpsc::UnboundedSender<BackendEvent>,
    cancel: CancellationToken,
    backend: AgentBackendId,
    scratch: Option<tempfile::TempDir>,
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
    /// it is left once the CLI is gone or [`KILL_ESCALATION`] has passed.
    async fn kill(mut self) {
        self.tree.terminate();
        if tokio::time::timeout(KILL_ESCALATION, self.child.wait())
            .await
            .is_err()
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
struct Tree {
    group: Option<libc::pid_t>,
}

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

    fn force(&self) {
        self.signal(libc::SIGKILL);
    }

    /// The CLI was reaped and its group is no longer this run's to signal.
    fn exited(&mut self) {
        self.group = None;
    }
}

#[cfg(unix)]
impl Drop for Tree {
    fn drop(&mut self) {
        self.force();
    }
}

#[cfg(windows)]
use windows_tree::Tree;

#[cfg(windows)]
mod windows_tree {
    use tokio::process::Child;
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
        SetInformationJobObject, TerminateJobObject,
    };

    pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    /// A job of the CLI's own that kills everything in it when its handle closes. A raw handle
    /// is not `Send`, so it is kept as an integer.
    pub struct Tree {
        job: isize,
    }

    impl Tree {
        pub fn new(child: &Child) -> std::io::Result<Self> {
            let process = child
                .raw_handle()
                .ok_or_else(|| std::io::Error::other("the CLI exited at once"))?;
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
    }

    impl Drop for Tree {
        /// Closing the job ends whatever of the tree is still running.
        fn drop(&mut self) {
            // SAFETY: the job handle this run created, closed once.
            let _ = unsafe { CloseHandle(self.handle()) };
        }
    }
}

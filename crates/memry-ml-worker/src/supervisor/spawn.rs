//! Spawning a worker child (either standard or OS-confined) and abstracting its process handle.

use std::ffi::OsString;
use std::io::{self, Read, Write};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::{Arc, Mutex, mpsc};
use std::thread;

use super::child::{forward_stderr, read_replies};
use super::{INHERITED_ENV, Pending, Reply, Running, Shared, State, WorkerError, lock};
#[cfg(windows)]
use crate::sandbox::Confinement;
use crate::serve::READY_ID;
use crate::{lifetime, priority};

/// Live child process owned by a [`super::Supervisor`].
pub(super) enum WorkerProcess {
    Std(Child),
    #[cfg(windows)]
    Confined(crate::sandbox::windows::WindowsConfinedChild),
}

impl WorkerProcess {
    pub(super) fn id(&self) -> u32 {
        match self {
            Self::Std(child) => child.id(),
            #[cfg(windows)]
            Self::Confined(child) => child.id(),
        }
    }

    pub(super) fn kill(&mut self) -> io::Result<()> {
        match self {
            Self::Std(child) => child.kill(),
            #[cfg(windows)]
            Self::Confined(child) => child.kill(),
        }
    }

    pub(super) fn try_wait(&mut self) -> io::Result<Option<ExitStatus>> {
        match self {
            Self::Std(child) => child.try_wait(),
            #[cfg(windows)]
            Self::Confined(child) => child.try_wait(),
        }
    }

    pub(super) fn wait(&mut self) -> io::Result<ExitStatus> {
        match self {
            Self::Std(child) => child.wait(),
            #[cfg(windows)]
            Self::Confined(child) => child.wait(),
        }
    }

    #[cfg(windows)]
    pub(super) fn raw_process_handle(&self) -> *mut std::ffi::c_void {
        use std::os::windows::io::AsRawHandle;
        match self {
            Self::Std(child) => child.as_raw_handle(),
            Self::Confined(child) => child.raw_process_handle(),
        }
    }
}

struct SpawnedIo {
    process: WorkerProcess,
    stdin: Box<dyn Write + Send>,
    stdout: Box<dyn Read + Send>,
    stderr: Box<dyn Read + Send>,
    #[cfg(unix)]
    fd_channel: Option<std::os::fd::OwnedFd>,
}

/// Spawns a child and puts it in the state before its `Ready`; the receiver gets the `Ready`.
pub(super) fn spawn(
    shared: &Arc<Shared>,
    state: &mut State,
) -> Result<(u64, u32, mpsc::Receiver<Reply>), WorkerError> {
    let spawned = spawn_process(shared)?;
    if let WorkerProcess::Std(ref child) = spawned.process
        && let Err(error) = lifetime::bind_to_app(child)
    {
        tracing::warn!(
            scope = "MlWorker",
            "could not tie the worker to the app's lifetime: {error}"
        );
    }
    let background = shared.background && state.lifted == 0;
    #[cfg(windows)]
    let lower_result = priority::lower_raw(
        spawned.process.id(),
        spawned.process.raw_process_handle(),
        background,
    );
    #[cfg(not(windows))]
    let lower_result = priority::lower_raw(spawned.process.id(), background);
    if let Err(error) = lower_result {
        tracing::debug!(
            scope = "MlWorker",
            "could not lower the worker's priority: {error}"
        );
    }

    state.generation += 1;
    let generation = state.generation;
    let pending: Pending = Arc::default();
    let (ready_tx, ready_rx) = mpsc::channel();
    lock(&pending).insert(READY_ID, ready_tx);
    let weak = Arc::downgrade(shared);
    let reader_pending = pending.clone();
    let stdout = spawned.stdout;
    let stderr = spawned.stderr;
    thread::Builder::new()
        .name("ml-worker-stdout".into())
        .spawn(move || read_replies(weak, stdout, reader_pending, generation))
        .map_err(|error| WorkerError::Start(error.to_string()))?;
    thread::Builder::new()
        .name("ml-worker-stderr".into())
        .spawn(move || forward_stderr(stderr))
        .map_err(|error| WorkerError::Start(error.to_string()))?;

    let pid = spawned.process.id();
    state.running = Some(Running {
        child: spawned.process,
        stdin: Arc::new(Mutex::new(spawned.stdin)),
        #[cfg(unix)]
        fd_channel: spawned.fd_channel.map(|fd| Arc::new(Mutex::new(fd))),
        pending,
        generation,
        last_used: shared.clock.now(),
        leases: 0,
    });
    Ok((generation, pid, ready_rx))
}

fn spawn_process(shared: &Shared) -> Result<SpawnedIo, WorkerError> {
    let mut args: Vec<OsString> = shared.args.clone();
    let inherited: Vec<(&str, OsString)> = INHERITED_ENV
        .iter()
        .filter_map(|key| Some((*key, std::env::var_os(key)?)))
        .collect();

    #[cfg(windows)]
    if let Confinement::Pdf { pdfium_dir } = &shared.confinement {
        if !args.iter().any(|arg| arg == "--sandbox") {
            args.push("--sandbox".into());
        }
        let (child, stdin, stdout, stderr) =
            crate::sandbox::windows::spawn_confined(&shared.program, &args, pdfium_dir, &inherited)
                .map_err(|error| {
                    WorkerError::Start(format!(
                        "confined spawn {}: {error}",
                        shared.program.display()
                    ))
                })?;
        return Ok(SpawnedIo {
            process: WorkerProcess::Confined(child),
            stdin: Box::new(stdin),
            stdout: Box::new(stdout),
            stderr: Box::new(stderr),
        });
    }

    #[cfg(unix)]
    let (parent_fd, child_fd) = if shared.confinement.is_pdf() {
        let (parent, child) = crate::sandbox::fd_pass::socketpair()
            .map_err(|error| WorkerError::Start(format!("socketpair failed: {error}")))?;
        if !args.iter().any(|arg| arg == "--sandbox") {
            args.push("--sandbox".into());
        }
        use std::os::fd::AsRawFd;
        args.push("--fd-channel".into());
        args.push(child.as_raw_fd().to_string().into());
        (Some(parent), Some(child))
    } else {
        (None, None)
    };

    let mut command = Command::new(&shared.program);
    command
        .args(&args)
        .env_clear()
        .envs(inherited.iter().map(|(k, v)| (*k, v)))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // The app's install dir, never the app's cwd, which Windows searches for DLLs at load.
    if let Some(dir) = shared
        .program
        .parent()
        .filter(|d| !d.as_os_str().is_empty())
    {
        command.current_dir(dir);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(windows::Win32::System::Threading::CREATE_NO_WINDOW.0);
    }
    #[cfg(unix)]
    if let Some(ref child_fd) = child_fd {
        use std::os::fd::AsRawFd;
        use std::os::unix::process::CommandExt;
        let raw_child_fd = child_fd.as_raw_fd();
        // SAFETY: `clear_cloexec` calls only `fcntl(F_SETFD, 0)`, which is async-signal-safe.
        unsafe {
            command.pre_exec(move || crate::sandbox::fd_pass::clear_cloexec(raw_child_fd));
        }
    }

    let mut child = command
        .spawn()
        .map_err(|error| WorkerError::Start(format!("{}: {error}", shared.program.display())))?;
    #[cfg(unix)]
    drop(child_fd);

    let stdin = child.stdin.take().expect("piped");
    let stdout = child.stdout.take().expect("piped");
    let stderr = child.stderr.take().expect("piped");
    Ok(SpawnedIo {
        process: WorkerProcess::Std(child),
        stdin: Box::new(stdin),
        stdout: Box::new(stdout),
        stderr: Box::new(stderr),
        #[cfg(unix)]
        fd_channel: parent_fd,
    })
}

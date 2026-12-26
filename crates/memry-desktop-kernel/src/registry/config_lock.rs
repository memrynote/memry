//! The advisory lock that serialises every write of a shared config file across processes: the
//! app and the command line (`memrynote-cli`) both write `memry-config.json` and each vault's
//! `.memry/config.json`. [`super::config::AppConfig::update`] and [`crate::vault::config::update`]
//! re-read the file before each write, but between that read and the rename another process
//! could write a key that this rename then drops (#4278).

use std::fs::{File, OpenOptions};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::time::Duration;

/// Why the lock was not taken: the lock file, the reason and its kind (`PermissionDenied` when
/// the folder refuses the lock file, so a caller can report it as the write's own permission
/// error).
#[derive(Debug)]
pub(crate) struct LockError {
    pub path: PathBuf,
    pub message: String,
    pub kind: ErrorKind,
}

/// The lock file beside `config`.
pub(crate) fn lock_path(config: &Path) -> PathBuf {
    PathBuf::from(format!("{}.lock", config.display()))
}

/// How long a write waits for another process's write. A write holds the lock for one read,
/// write and rename, well under a second.
const WAIT: Duration = Duration::from_secs(5);

/// Holds the lock on `<config>.lock` until the returned file is dropped. The file is never
/// removed: a process that removes it could leave two holders of two different files.
///
/// `Ok(None)` where the file system has no locks ([`unsupported`]: an NFS or SMB home): the write goes ahead unlocked, as before, with a warning, because refusing
/// would stop every config write of the app there. A lock still held after [`WAIT`] is an error.
///
/// The wait is the OS's blocking lock (`flock`, `LockFileEx`), not a `try_lock` poll: a process
/// writing back to back re-took a polled lock between two polls of the other and starved it past
/// [`WAIT`] (#3967). The blocking call runs on a helper thread so the deadline still holds; one
/// that outlives it lets go of the lock as soon as it gets it ([`LockWait`]).
///
/// A lock file this user may not write (another user's, left by `sudo memrynote`) is locked
/// through a read-only handle: on a local file system `flock` and `LockFileEx` both lock one.
/// Linux NFSv4 emulates `flock` with POSIX locks and refuses that handle with `EBADF`, which is
/// not [`unsupported`], so there `hold` returns the error and the config write fails with it. One
/// this user cannot open at all takes the no-locks path, so it never stops the app's config
/// writes.
pub(crate) fn hold(config: &Path) -> Result<Option<File>, LockError> {
    LockWait::new(lock_path(config)).hold(WAIT)
}

/// [`hold`]'s wait for the lock file at a path, which a caller may give up and take up again:
/// the row lane's `.memry/core/rows.lock` (`vault::consumer::rows`) keeps one per vault session
/// and waits on it again after each give-up. A wait taken up again joins the helper thread still
/// blocked in the OS's lock instead of starting another, so a holder that never lets go keeps one
/// thread waiting, not one more per try. One caller waits at a time.
pub(crate) struct LockWait {
    path: PathBuf,
    slot: Arc<(Mutex<Slot>, Condvar)>,
}

#[derive(Default)]
struct Slot {
    /// A helper thread is blocked in the lock.
    running: bool,
    /// A caller waits for the helper: one that takes the lock while none does lets go of it.
    wanted: bool,
    got: Option<std::io::Result<File>>,
}

impl LockWait {
    pub(crate) fn new(path: PathBuf) -> Self {
        Self {
            path,
            slot: Arc::default(),
        }
    }

    /// The lock, held until the returned file is dropped, waiting at most `wait` ([`hold`]).
    pub(crate) fn hold(&self, wait: Duration) -> Result<Option<File>, LockError> {
        let fail = |error: std::io::Error| LockError {
            path: self.path.clone(),
            message: error.to_string(),
            kind: error.kind(),
        };
        let (slot, ready) = &*self.slot;
        let mut state = slot.lock().unwrap_or_else(PoisonError::into_inner);
        if !state.running {
            let Some(file) = open(&self.path).map_err(fail)? else {
                return Ok(None);
            };
            let shared = self.slot.clone();
            std::thread::Builder::new()
                .name("config-lock-wait".into())
                .spawn(move || {
                    let result = file.lock().map(|()| file);
                    let (slot, ready) = &*shared;
                    let mut state = slot.lock().unwrap_or_else(PoisonError::into_inner);
                    state.running = false;
                    // Else no caller waits: dropping the file lets go of the lock.
                    if state.wanted {
                        state.got = Some(result);
                        ready.notify_all();
                    }
                })
                .map_err(fail)?;
            state.running = true;
        }
        state.wanted = true;
        let (mut state, _) = ready
            .wait_timeout_while(state, wait, |state| state.got.is_none())
            .unwrap_or_else(PoisonError::into_inner);
        state.wanted = false;
        match state.got.take() {
            Some(Ok(file)) => Ok(Some(file)),
            Some(Err(error)) if unsupported(&error) => {
                tracing::warn!(
                    path = %self.path.display(),
                    %error,
                    "no file locks here; the write goes ahead without the lock"
                );
                Ok(None)
            }
            Some(Err(error)) => Err(fail(error)),
            None => Err(fail(std::io::Error::new(
                ErrorKind::WouldBlock,
                format!(
                    "another process held the lock for more than {} s",
                    wait.as_secs_f32()
                ),
            ))),
        }
    }
}

/// A handle on the lock file at `path`, created if missing; `Ok(None)` when this user can open it
/// neither to write nor to read ([`hold`]).
fn open(path: &Path) -> std::io::Result<Option<File>> {
    match OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(path)
    {
        Ok(file) => Ok(Some(file)),
        Err(error) if error.kind() == ErrorKind::PermissionDenied => match File::open(path) {
            Ok(file) => Ok(Some(file)),
            Err(read) if read.kind() == ErrorKind::PermissionDenied => {
                tracing::warn!(
                    path = %path.display(),
                    %read,
                    "the lock file cannot be opened; the write goes ahead without the lock"
                );
                Ok(None)
            }
            // No lock file and a folder that refuses one: the write would be refused too.
            Err(_) => Err(error),
        },
        Err(error) => Err(error),
    }
}

/// A file system that has no locks: `ENOLCK` (NFS without a lock daemon), `ENOTSUP` and
/// `EOPNOTSUPP` (macOS SMB and some FUSE mounts; one value on Linux), or no lock support at all.
pub(crate) fn unsupported(error: &std::io::Error) -> bool {
    #[cfg(unix)]
    if let Some(errno) = error.raw_os_error()
        && [libc::ENOLCK, libc::ENOTSUP, libc::EOPNOTSUPP].contains(&errno)
    {
        return true;
    }
    error.kind() == std::io::ErrorKind::Unsupported
}

#[cfg(test)]
mod tests {
    use serde_json::{Map, Value};

    use super::super::config::{AppConfig, ConfigError};

    use std::path::Path;
    use std::time::Duration;

    /// Set in the child processes of the test below: `<config path>|<key prefix>`.
    const WORKER: &str = "MEMRY_CONFIG_LOCK_WORKER";
    const UPDATES: usize = 50;

    fn wait_for(path: &Path) {
        for _ in 0..6000 {
            if path.exists() {
                return;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        panic!("{} never appeared", path.display());
    }

    /// Two processes each write their own keys into one file, back to back and starting
    /// together; every key survives, and neither starves the other past `WAIT`.
    #[test]
    fn updates_from_two_processes_do_not_lose_each_other() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("memry-config.json");
        let exe = std::env::current_exe().expect("test binary");
        let children: Vec<_> = ["a", "b"]
            .into_iter()
            .map(|tag| {
                std::process::Command::new(&exe)
                    .args([
                        "--exact",
                        "registry::config_lock::tests::worker",
                        "--test-threads=1",
                        "--nocapture",
                    ])
                    .env(WORKER, format!("{}|{tag}", path.display()))
                    .stdout(std::process::Stdio::piped())
                    .stderr(std::process::Stdio::piped())
                    .spawn()
                    .expect("spawn worker")
            })
            .collect();
        for tag in ["a", "b"] {
            wait_for(&dir.path().join(format!("ready-{tag}")));
        }
        std::fs::write(dir.path().join("go"), b"").expect("go");
        for child in children {
            let out = child.wait_with_output().expect("wait");
            assert!(
                out.status.success(),
                "worker failed: {}\nstdout:\n{}\nstderr:\n{}",
                out.status,
                String::from_utf8_lossy(&out.stdout),
                String::from_utf8_lossy(&out.stderr)
            );
        }
        let written = AppConfig::load_strict(path).expect("load");
        assert_eq!(written.read(Map::len), 2 * UPDATES);
    }

    /// The child side of the test above; does nothing in a normal run.
    #[test]
    fn worker() {
        let Some(spec) = std::env::var_os(WORKER) else {
            return;
        };
        let spec = spec.into_string().expect("utf-8 spec");
        let (path, tag) = spec.rsplit_once('|').expect("spec");
        let dir = Path::new(path).parent().expect("dir");
        let config = AppConfig::load(path.into());
        std::fs::write(dir.join(format!("ready-{tag}")), b"").expect("ready");
        wait_for(&dir.join("go"));
        for n in 0..UPDATES {
            config
                .update(|map| {
                    map.insert(format!("{tag}{n}"), Value::from(n));
                    Ok::<_, ConfigError>(())
                })
                .expect("update");
        }
    }

    /// The errors of a file system without locks: the write goes ahead unlocked. Any other
    /// error refuses it.
    #[cfg(unix)]
    #[test]
    fn a_file_system_without_locks_is_told_from_other_errors() {
        use std::io::{Error, ErrorKind};
        for errno in [libc::ENOLCK, libc::ENOTSUP, libc::EOPNOTSUPP] {
            assert!(
                super::unsupported(&Error::from_raw_os_error(errno)),
                "errno {errno}"
            );
        }
        assert!(super::unsupported(&Error::from(ErrorKind::Unsupported)));
        for errno in [libc::EACCES, libc::EIO, libc::EBADF] {
            assert!(
                !super::unsupported(&Error::from_raw_os_error(errno)),
                "errno {errno}"
            );
        }
    }

    /// A lock another process does not let go of fails the write instead of hanging it.
    #[test]
    fn a_lock_held_past_the_wait_fails_the_write() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("memry-config.json");
        let held = std::fs::File::create(dir.path().join("memry-config.json.lock")).expect("lock");
        held.lock().expect("hold");
        let config = AppConfig::load(path.clone());
        let error = config
            .update(|map| {
                map.insert("a".into(), Value::Null);
                Ok::<_, ConfigError>(())
            })
            .expect_err("held");
        assert!(error.to_string().contains("held the lock"), "{error}");
        assert!(!path.exists(), "nothing written");
        // The wait that gave up does not keep the lock once the holder lets go.
        drop(held);
        config
            .update(|map| {
                map.insert("b".into(), Value::Null);
                Ok::<_, ConfigError>(())
            })
            .expect("written after the holder let go");
    }

    /// A wait given up and taken up again while another handle holds the lock: each try fails,
    /// the one after the holder lets go takes the lock, and a wait no one takes up again lets go
    /// of it, so another taker gets it.
    #[test]
    fn a_wait_taken_up_again_takes_the_lock_once_it_is_free() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("rows.lock");
        let held = std::fs::File::create(&path).expect("lock");
        held.lock().expect("hold");
        let wait = super::LockWait::new(path.clone());
        for _ in 0..5 {
            let error = wait.hold(Duration::from_millis(20)).expect_err("held");
            assert_eq!(
                error.kind,
                std::io::ErrorKind::WouldBlock,
                "{}",
                error.message
            );
        }
        drop(held);
        let file = wait.hold(Duration::from_secs(30)).expect("let go");
        assert!(file.is_some(), "locked");
        drop(file);

        let held = std::fs::File::open(&path).expect("lock");
        held.lock().expect("hold");
        let given_up = super::LockWait::new(path.clone());
        given_up.hold(Duration::from_millis(20)).expect_err("held");
        drop(held);
        let other = super::LockWait::new(path).hold(Duration::from_secs(30));
        assert!(other.expect("the given-up wait let go").is_some());
    }
}

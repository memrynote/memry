//! The advisory lock that serialises every write of a shared config file across processes: the
//! app and the command line (`memrynote-cli`) both write `memry-config.json` and each vault's
//! `.memry/config.json`. [`super::config::AppConfig::update`] and [`crate::vault::config::update`]
//! re-read the file before each write, but between that read and the rename another process
//! could write a key that this rename then drops (#4278).

use std::fs::{File, OpenOptions};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{RecvTimeoutError, sync_channel};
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
/// that outlives it lets go of the lock as soon as it gets it.
///
/// A lock file this user may not write (another user's, left by `sudo memrynote`) is locked
/// through a read-only handle: `flock` and `LockFileEx` both lock one. One this user cannot open
/// at all takes the no-locks path, so it never stops the app's config writes.
pub(crate) fn hold(config: &Path) -> Result<Option<File>, LockError> {
    hold_file(&lock_path(config), WAIT)
}

/// [`hold`] of the lock file at `path`, waiting at most `wait`: the row lane's
/// `.memry/core/rows.lock` (`vault::consumer::rows`) takes it so when another process holds it.
pub(crate) fn hold_file(path: &Path, wait: Duration) -> Result<Option<File>, LockError> {
    let path = path.to_path_buf();
    let fail = |error: std::io::Error| LockError {
        path: path.clone(),
        message: error.to_string(),
        kind: error.kind(),
    };
    let file = match OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(&path)
    {
        Ok(file) => file,
        Err(error) if error.kind() == ErrorKind::PermissionDenied => match File::open(&path) {
            Ok(file) => file,
            Err(read) if read.kind() == ErrorKind::PermissionDenied => {
                tracing::warn!(
                    path = %path.display(),
                    %read,
                    "the lock file cannot be opened; the write goes ahead without the lock"
                );
                return Ok(None);
            }
            // No lock file and a folder that refuses one: the write would be refused too.
            Err(_) => return Err(fail(error)),
        },
        Err(error) => return Err(fail(error)),
    };
    let (sender, receiver) = sync_channel(1);
    std::thread::Builder::new()
        .name("config-lock-wait".into())
        .spawn(move || {
            // Past the deadline the receiver is gone: the send fails or its message is
            // discarded, and either drops the file, which lets go of the lock.
            let _ = sender.send(file.lock().map(|()| file));
        })
        .map_err(fail)?;
    match receiver.recv_timeout(wait) {
        Ok(Ok(file)) => Ok(Some(file)),
        Ok(Err(error)) if unsupported(&error) => {
            tracing::warn!(
                path = %path.display(),
                %error,
                "no file locks here; the write goes ahead without the lock"
            );
            Ok(None)
        }
        Ok(Err(error)) => Err(fail(error)),
        Err(RecvTimeoutError::Timeout) => Err(fail(std::io::Error::new(
            ErrorKind::WouldBlock,
            format!(
                "another process held the lock for more than {} s",
                wait.as_secs_f32()
            ),
        ))),
        Err(RecvTimeoutError::Disconnected) => Err(fail(std::io::Error::other(
            "the lock wait stopped without a result",
        ))),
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
}

//! Cross-process Windows named mutex serializing Credential Manager calls (#3716).
//!
//! Windows Credential Manager silently loses deletes (and under heavy overlap drops reads
//! immediately after writes) whenever writers overlap on the same user's credential store, even
//! when every writer targets a distinct service or account name. One user-session-scoped named
//! mutex (`Local\MemryNoteCredentialManager`) serializes every Credential Manager access across
//! all MemryNote processes and worker threads in the session.

use std::marker::PhantomData;
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::Duration;

use windows::Win32::Foundation::{
    CloseHandle, HANDLE, WAIT_ABANDONED, WAIT_OBJECT_0, WAIT_TIMEOUT,
};
use windows::Win32::System::Threading::{CreateMutexW, ReleaseMutex, WaitForSingleObject};
use windows::core::{Error as WinError, HSTRING};

/// Session-scoped named mutex shared by all MemryNote processes in the current user session.
/// `Local\` (not `Global\`) matches Credential Manager's per-user/per-session scope and requires
/// no elevated `SeCreateGlobalPrivilege`.
pub const CREDENTIAL_MANAGER_MUTEX: &str = r"Local\MemryNoteCredentialManager";

#[derive(Debug, thiserror::Error)]
pub enum WinMutexError {
    #[error("CreateMutexW failed for the Windows Credential Manager lock: {0}")]
    CreateFailed(WinError),
    #[error("timed out after {0:?} waiting for the Windows Credential Manager lock")]
    Timeout(Duration),
    #[error(
        "WaitForSingleObject failed for the Windows Credential Manager lock ({code:#x}): {source}"
    )]
    WaitFailed { code: u32, source: WinError },
}

pub(crate) fn into_keyring_error(error: WinMutexError) -> keyring_core::Error {
    match error {
        WinMutexError::CreateFailed(_) | WinMutexError::Timeout(_) => {
            keyring_core::Error::NoStorageAccess(Box::new(error))
        }
        WinMutexError::WaitFailed { .. } => keyring_core::Error::PlatformFailure(Box::new(error)),
    }
}

struct OwnedHandle(HANDLE);

// SAFETY: Win32 mutex handles can be waited on and closed from any thread; actual lock ownership
// (`WaitForSingleObject` -> `ReleaseMutex`) is pinned to one thread by `HeldMutex` (`!Send`).
unsafe impl Send for OwnedHandle {}
unsafe impl Sync for OwnedHandle {}

impl Drop for OwnedHandle {
    fn drop(&mut self) {
        // SAFETY: Valid handle owned exclusively by this wrapper; closed once on final Arc drop.
        let _ = unsafe { CloseHandle(self.0) };
    }
}

/// Lazily opened handle to one named Windows mutex, reused across calls.
pub(crate) struct WinMutex {
    name: String,
    handle: Mutex<Option<Arc<OwnedHandle>>>,
}

impl Default for WinMutex {
    fn default() -> Self {
        Self::named(CREDENTIAL_MANAGER_MUTEX)
    }
}

impl WinMutex {
    pub(crate) fn named(name: impl Into<String>) -> Self {
        Self {
            name: name.into(),
            handle: Mutex::new(None),
        }
    }

    fn open_or_reuse(&self) -> Result<Arc<OwnedHandle>, WinMutexError> {
        let mut slot = self.handle.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(handle) = slot.as_ref() {
            return Ok(Arc::clone(handle));
        }
        // SAFETY: Default user-session security descriptor (`None`), `bInitialOwner = false` so
        // ownership is never assumed from `CreateMutexW` (safe whether newly created or reopened
        // with `ERROR_ALREADY_EXISTS`), and the `HSTRING` outlives the call.
        let handle = unsafe { CreateMutexW(None, false, &HSTRING::from(&self.name)) }
            .map_err(WinMutexError::CreateFailed)?;
        if handle.is_invalid() {
            return Err(WinMutexError::CreateFailed(WinError::from_thread()));
        }
        let handle = Arc::new(OwnedHandle(handle));
        *slot = Some(Arc::clone(&handle));
        Ok(handle)
    }

    /// Acquires the mutex for at most `wait`. Never waits `INFINITE`: durations are clamped to
    /// `u32::MAX - 1` ms.
    pub(crate) fn acquire(&self, wait: Duration) -> Result<HeldMutex, WinMutexError> {
        let handle = self.open_or_reuse()?;
        let millis = u32::try_from(wait.as_millis())
            .unwrap_or(u32::MAX - 1)
            .min(u32::MAX - 1);
        // SAFETY: `handle.0` is kept alive by `Arc<OwnedHandle>` for the duration of the wait.
        let waited = unsafe { WaitForSingleObject(handle.0, millis) };
        match waited {
            WAIT_OBJECT_0 => Ok(HeldMutex {
                handle,
                abandoned: false,
                _not_send: PhantomData,
            }),
            WAIT_ABANDONED => {
                tracing::warn!(
                    scope = "Keychain",
                    "acquired abandoned Windows Credential Manager mutex; a previous holder exited without releasing it"
                );
                Ok(HeldMutex {
                    handle,
                    abandoned: true,
                    _not_send: PhantomData,
                })
            }
            WAIT_TIMEOUT => Err(WinMutexError::Timeout(wait)),
            other => {
                let source = WinError::from_thread();
                let mut slot = self.handle.lock().unwrap_or_else(PoisonError::into_inner);
                if slot
                    .as_ref()
                    .is_some_and(|cached| Arc::ptr_eq(cached, &handle))
                {
                    *slot = None;
                }
                Err(WinMutexError::WaitFailed {
                    code: other.0,
                    source,
                })
            }
        }
    }
}

/// RAII guard for an acquired Windows named mutex.
///
/// `!Send` via `PhantomData<*mut ()>` so `ReleaseMutex` is guaranteed at compile time to run on
/// the same thread that acquired the mutex. Struct drop order runs `Drop::drop` (`ReleaseMutex`)
/// before dropping `handle` (`CloseHandle` on final `Arc`).
pub struct HeldMutex {
    handle: Arc<OwnedHandle>,
    abandoned: bool,
    _not_send: PhantomData<*mut ()>,
}

impl HeldMutex {
    /// Whether this acquisition recovered an abandoned mutex (`WAIT_ABANDONED`).
    pub fn was_abandoned(&self) -> bool {
        self.abandoned
    }
}

impl std::fmt::Debug for HeldMutex {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HeldMutex")
            .field("abandoned", &self.abandoned)
            .finish()
    }
}

impl Drop for HeldMutex {
    fn drop(&mut self) {
        // SAFETY: This thread owns the mutex (`!Send`), and `self.handle` stays alive until after
        // `Drop::drop` returns.
        if let Err(error) = unsafe { ReleaseMutex(self.handle.0) } {
            tracing::warn!(
                scope = "Keychain",
                "ReleaseMutex failed for the Windows Credential Manager lock: {error}"
            );
        }
    }
}

/// Acquires the process-shared handle to [`CREDENTIAL_MANAGER_MUTEX`] for up to `wait`.
/// Used by read-only Credential Manager callers outside `KeyringStore` (such as Step 37 keytar
/// enumeration/reads) so they never overlap writes from another MemryNote process.
pub fn acquire_credential_manager_lock(wait: Duration) -> Result<HeldMutex, WinMutexError> {
    static SHARED: OnceLock<WinMutex> = OnceLock::new();
    SHARED.get_or_init(WinMutex::default).acquire(wait)
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::mpsc;

    use super::*;

    fn test_mutex_name(tag: &str) -> String {
        static COUNTER: AtomicUsize = AtomicUsize::new(0);
        let seq = COUNTER.fetch_add(1, Ordering::Relaxed);
        format!(
            r"Local\MemryNoteTestMutex-{}-{tag}-{seq}",
            std::process::id()
        )
    }

    #[test]
    fn acquiring_and_reopening_an_existing_named_mutex_serializes_threads() {
        let name = test_mutex_name("reopen");
        let active = Arc::new(AtomicUsize::new(0));
        let max_active = Arc::new(AtomicUsize::new(0));
        let completed = Arc::new(AtomicUsize::new(0));

        // Open the first handle on the main thread so worker threads exercise `ERROR_ALREADY_EXISTS`.
        let seed = WinMutex::named(name.clone());
        let seed_guard = seed.acquire(Duration::from_secs(5)).expect("seed acquire");
        drop(seed_guard);

        let threads: Vec<_> = (0..4)
            .map(|_| {
                let name = name.clone();
                let active = Arc::clone(&active);
                let max_active = Arc::clone(&max_active);
                let completed = Arc::clone(&completed);
                std::thread::spawn(move || {
                    let mutex = WinMutex::named(name);
                    for _ in 0..10 {
                        let guard = mutex.acquire(Duration::from_secs(5)).expect("acquire");
                        assert!(!guard.was_abandoned());
                        let now = active.fetch_add(1, Ordering::SeqCst) + 1;
                        max_active.fetch_max(now, Ordering::SeqCst);
                        std::thread::sleep(Duration::from_millis(2));
                        active.fetch_sub(1, Ordering::SeqCst);
                        completed.fetch_add(1, Ordering::SeqCst);
                        drop(guard);
                    }
                })
            })
            .collect();

        for thread in threads {
            thread.join().expect("worker joined");
        }
        assert_eq!(completed.load(Ordering::SeqCst), 40);
        assert_eq!(max_active.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn timeout_returns_err_without_hanging() {
        let name = test_mutex_name("timeout");
        let (held_tx, held_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel::<()>();

        let holder = std::thread::spawn({
            let name = name.clone();
            move || {
                let mutex = WinMutex::named(name);
                let guard = mutex.acquire(Duration::from_secs(5)).expect("holder");
                held_tx.send(()).expect("signal held");
                let _ = release_rx.recv();
                drop(guard);
            }
        });
        held_rx.recv().expect("holder acquired mutex");

        let contender = WinMutex::named(name);
        let timed_out = contender.acquire(Duration::from_millis(50));
        assert!(
            matches!(timed_out, Err(WinMutexError::Timeout(_))),
            "expected Timeout, got {timed_out:?}"
        );

        release_tx.send(()).expect("signal release");
        holder.join().expect("holder joined");

        let guard = contender
            .acquire(Duration::from_secs(5))
            .expect("acquired after release");
        assert!(!guard.was_abandoned());
    }

    #[test]
    fn abandoned_mutex_is_recovered_and_released_cleanly() {
        let name = test_mutex_name("abandoned");

        std::thread::spawn({
            let name = name.clone();
            move || {
                let mutex = WinMutex::named(name);
                let guard = mutex.acquire(Duration::from_secs(5)).expect("first");
                // Exiting without `ReleaseMutex` marks the Win32 mutex abandoned.
                std::mem::forget(guard);
            }
        })
        .join()
        .expect("abandoning thread joined");

        let recovered = std::thread::spawn({
            let name = name.clone();
            move || {
                let mutex = WinMutex::named(name);
                let guard = mutex.acquire(Duration::from_secs(5)).expect("recover");
                let abandoned = guard.was_abandoned();
                drop(guard);
                abandoned
            }
        })
        .join()
        .expect("recovering thread joined");
        assert!(recovered, "first waiter must observe WAIT_ABANDONED");

        let after_clean_release = WinMutex::named(name);
        let guard = after_clean_release
            .acquire(Duration::from_secs(5))
            .expect("third acquire");
        assert!(
            !guard.was_abandoned(),
            "dropping the recovered guard must clear abandoned state"
        );
    }
}

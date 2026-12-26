//! The process's peak resident set for the import perf reports (#3553, #3554).

/// The process's peak resident set in MiB (`ru_maxrss`: bytes on macOS, KiB elsewhere).
#[cfg(unix)]
pub fn peak_rss_mib() -> String {
    let mut usage = std::mem::MaybeUninit::<libc::rusage>::zeroed();
    // SAFETY: `getrusage` fills the struct it is given.
    let usage = unsafe {
        assert_eq!(libc::getrusage(libc::RUSAGE_SELF, usage.as_mut_ptr()), 0);
        usage.assume_init()
    };
    let bytes = if cfg!(target_os = "macos") {
        usage.ru_maxrss as u64
    } else {
        usage.ru_maxrss as u64 * 1024
    };
    format!("{} MiB", bytes / (1024 * 1024))
}

#[cfg(not(unix))]
pub fn peak_rss_mib() -> String {
    "n/a".to_owned()
}

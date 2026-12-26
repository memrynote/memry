//! Lightweight process RSS memory sampler for `app_memory_sampled` telemetry.

use super::events::{Metrics, TelemetryEvent};
use super::service::Service;

const BYTES_PER_MIB: f64 = 1024.0 * 1024.0;

fn round_one_decimal(value: f64) -> f64 {
    (value * 10.0).round() / 10.0
}

#[cfg(target_os = "macos")]
pub fn sample_process_memory_rss_mb() -> Option<f64> {
    let mut info = std::mem::MaybeUninit::<libc::rusage_info_v2>::zeroed();
    // SAFETY: `proc_pid_rusage` writes a `rusage_info_v2` struct for `RUSAGE_INFO_V2` into the
    // valid stack buffer for the current process id.
    let rc = unsafe {
        libc::proc_pid_rusage(
            std::process::id() as libc::c_int,
            libc::RUSAGE_INFO_V2,
            info.as_mut_ptr().cast::<libc::rusage_info_t>(),
        )
    };
    if rc != 0 {
        return None;
    }
    // SAFETY: `proc_pid_rusage` returned 0 and initialized `info`.
    let info = unsafe { info.assume_init() };
    let bytes = if info.ri_resident_size > 0 {
        info.ri_resident_size
    } else {
        info.ri_phys_footprint
    };
    (bytes > 0).then(|| round_one_decimal(bytes as f64 / BYTES_PER_MIB))
}

#[cfg(target_os = "linux")]
pub fn sample_process_memory_rss_mb() -> Option<f64> {
    let statm = std::fs::read_to_string("/proc/self/statm").ok()?;
    let resident_pages: u64 = statm.split_whitespace().nth(1)?.parse().ok()?;
    // SAFETY: `sysconf(_SC_PAGESIZE)` is a thread-safe POSIX query with no pointer arguments.
    let page_size = unsafe { libc::sysconf(libc::_SC_PAGESIZE) };
    if page_size <= 0 || resident_pages == 0 {
        return None;
    }
    let bytes = (resident_pages as f64) * (page_size as f64);
    Some(round_one_decimal(bytes / BYTES_PER_MIB))
}

#[cfg(target_os = "windows")]
pub fn sample_process_memory_rss_mb() -> Option<f64> {
    #[repr(C)]
    #[allow(non_snake_case)]
    struct ProcessMemoryCounters {
        cb: u32,
        PageFaultCount: u32,
        PeakWorkingSetSize: usize,
        WorkingSetSize: usize,
        QuotaPeakPagedPoolUsage: usize,
        QuotaPagedPoolUsage: usize,
        QuotaPeakNonPagedPoolUsage: usize,
        QuotaNonPagedPoolUsage: usize,
        PagefileUsage: usize,
        PeakPagefileUsage: usize,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetCurrentProcess() -> *mut std::ffi::c_void;
        fn K32GetProcessMemoryInfo(
            process: *mut std::ffi::c_void,
            counters: *mut ProcessMemoryCounters,
            cb: u32,
        ) -> i32;
    }

    let mut counters = ProcessMemoryCounters {
        cb: std::mem::size_of::<ProcessMemoryCounters>() as u32,
        PageFaultCount: 0,
        PeakWorkingSetSize: 0,
        WorkingSetSize: 0,
        QuotaPeakPagedPoolUsage: 0,
        QuotaPagedPoolUsage: 0,
        QuotaPeakNonPagedPoolUsage: 0,
        QuotaNonPagedPoolUsage: 0,
        PagefileUsage: 0,
        PeakPagefileUsage: 0,
    };
    // SAFETY: `GetCurrentProcess` returns a pseudo-handle valid for the current process, and
    // `counters` is initialized with its exact byte size.
    let ok = unsafe { K32GetProcessMemoryInfo(GetCurrentProcess(), &mut counters, counters.cb) };
    if ok == 0 || counters.WorkingSetSize == 0 {
        return None;
    }
    Some(round_one_decimal(
        counters.WorkingSetSize as f64 / BYTES_PER_MIB,
    ))
}

#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
pub fn sample_process_memory_rss_mb() -> Option<f64> {
    None
}

/// Builds an `app_memory_sampled` event carrying the sampled main-process RSS in MiB.
pub fn memory_sampled_event(rss_mb: f64) -> TelemetryEvent {
    let mut event = Service::event("app_memory_sampled", "app", "sampled");
    event.source = Some("main_process".to_owned());
    event.result = Some("success".to_owned());
    event.metrics = Some(Metrics {
        memory_rss_mb: Some(rss_mb),
        ..Metrics::default()
    });
    event
}

/// Samples current process RSS and records `app_memory_sampled` on `service` when available.
pub fn record_memory_sample(service: &Service) -> Option<f64> {
    let rss_mb = sample_process_memory_rss_mb()?;
    service.track(memory_sampled_event(rss_mb));
    Some(rss_mb)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sample_process_memory_returns_positive_mib_and_valid_event() {
        let rss_mb = sample_process_memory_rss_mb().expect("rss on supported platform");
        assert!(rss_mb.is_finite() && rss_mb > 0.0, "got {rss_mb}");
        let event = memory_sampled_event(rss_mb);
        assert!(event.is_known());
        assert_eq!(event.name, "app_memory_sampled");
        assert_eq!(
            event.metrics.as_ref().and_then(|m| m.memory_rss_mb),
            Some(rss_mb)
        );
    }
}

//! The GPU crash guard around the Tauri webview. The decision and the marker file are
//! `memry_desktop::shell::gpu_guard`; this module applies the decision before the webview exists
//! and records a GPU fault so the next launch renders in software. macOS has no switch, so it
//! never disables acceleration. The Electron `enable-unsafe-swiftshader` switch has no
//! equivalent and is dropped.

use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use memry_desktop::launch_timeline::{self, LaunchPhase};
use memry_desktop::paths::AppPaths;
use memry_desktop::shell::gpu_guard::{self, GpuExit};
use memry_desktop::telemetry::main_warning::Level;
use tauri::{AppHandle, Manager, Wry};

use crate::commands::error::CommandError;
use crate::shell::services::telemetry;

/// What this launch decided, managed so the window builder and the recorders can read it.
pub struct GpuGuard {
    pub disabled: bool,
    data_dir: PathBuf,
    version: String,
    /// Whether a real GPU process failure is on record for this version: seen in this launch, or
    /// by an earlier one whose marker made this launch run in software. Every marker write and
    /// clear holds it, so clearing the reveal fallback's marker after a late paint never erases
    /// that record.
    real_exit: Mutex<bool>,
}

impl GpuGuard {
    fn new(disabled: bool, data_dir: PathBuf, version: String) -> Self {
        Self {
            disabled,
            data_dir,
            version,
            real_exit: Mutex::new(disabled),
        }
    }

    fn real_exit(&self) -> MutexGuard<'_, bool> {
        self.real_exit
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    fn write_marker(&self) {
        match gpu_guard::record(&self.data_dir, &self.version) {
            Ok(()) => tracing::warn!(
                scope = "GpuCrashGuard",
                "recorded GPU crash; hardware acceleration will be disabled on next launch"
            ),
            Err(error) => tracing::warn!(
                scope = "GpuCrashGuard",
                "failed to write gpu-crash marker: {error}"
            ),
        }
    }
}

/// A development run (`tauri dev`) never reads or writes the marker, as an unpackaged Electron
/// run did not.
fn packaged() -> bool {
    !tauri::is_dev()
}

/// Runs before any window: reads the marker and, when this version crashed the GPU, switches the
/// rendering to software where the platform has a switch.
pub fn apply(app: &AppHandle<Wry>) -> Result<(), CommandError> {
    let data_dir = app.state::<AppPaths>().data_dir.clone();
    let version = app.package_info().version.to_string();
    let disabled = packaged()
        && gpu_guard::decide(&data_dir, &version).unwrap_or_else(|error| {
            tracing::warn!(
                scope = "GpuCrashGuard",
                "could not read the gpu-crash marker: {error}"
            );
            false
        });
    if disabled {
        tracing::warn!(
            scope = "GpuCrashGuard",
            "hardware acceleration disabled after a prior GPU crash on this version"
        );
        #[cfg(target_os = "linux")]
        disable_webkit_acceleration();
    }
    app.manage(GpuGuard::new(disabled, data_dir, version));
    Ok(())
}

/// WebKitGTK reads these when it starts its web process, which happens at the first webview.
#[cfg(target_os = "linux")]
fn disable_webkit_acceleration() {
    // SAFETY: runs in the startup stage, before the first webview starts its web process, which
    // is the only reader of these two variables.
    unsafe {
        std::env::set_var("WEBKIT_DISABLE_COMPOSITING_MODE", "1");
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
}

/// The telemetry half of [`apply`]: runs once the telemetry service exists.
pub fn report(app: &AppHandle<Wry>) -> Result<(), CommandError> {
    if app.state::<GpuGuard>().disabled
        && let Some(service) = telemetry(app)
    {
        service.track_main_log(
            Level::Warn,
            "GpuCrashGuard",
            "hw_accel_disabled",
            None,
            None,
            None,
        );
    }
    Ok(())
}

/// The arguments of the Windows webview for this launch. Before the guard stage ran (a startup
/// failure), acceleration counts as on.
#[cfg(windows)]
pub fn browser_args(app: &AppHandle<Wry>) -> Option<String> {
    gpu_guard::windows_browser_args(
        app.try_state::<GpuGuard>()
            .is_some_and(|guard| guard.disabled),
    )
}

/// Records that the GPU process died, so the next launch falls back to software rendering.
pub fn record(app: &AppHandle<Wry>, exit: GpuExit) {
    if !packaged() || !gpu_guard::should_record_gpu_crash(exit) {
        return;
    }
    let Some(guard) = app.try_state::<GpuGuard>() else {
        return;
    };
    let mut real_exit = guard.real_exit();
    *real_exit = true;
    guard.write_marker();
}

/// The window was revealed by the 10 s fallback, not by a first paint: on Windows and Linux that
/// is what a GPU that never composites looks like. The marker is written at once, as Electron
/// records a GPU fault the moment it sees it (`electron-final:src/main/gpu-crash-guard.ts:120-128`),
/// so a quit, kill or crash right after keeps it. A page that paints within
/// [`gpu_guard::REVEAL_FALLBACK_GRACE`] was only a slow start, and the marker is cleared again.
pub fn record_reveal_fallback(app: &AppHandle<Wry>) {
    if !cfg!(any(windows, target_os = "linux")) || !packaged() {
        return;
    }
    let Some(guard) = app.try_state::<GpuGuard>() else {
        return;
    };
    {
        let _real_exit = guard.real_exit();
        guard.write_marker();
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let started = Instant::now();
        while started.elapsed() < gpu_guard::REVEAL_FALLBACK_GRACE {
            tokio::time::sleep(Duration::from_millis(500)).await;
            let Some(guard) = app.try_state::<GpuGuard>() else {
                return;
            };
            if !guard.clear_after_late_paint(&launch_timeline::global().marks()) {
                return;
            }
        }
    });
}

impl GpuGuard {
    /// Clears the reveal fallback's marker once the page has painted, unless a real GPU process
    /// failure is on record. Returns whether to keep watching.
    fn clear_after_late_paint(&self, marks: &[(LaunchPhase, u64)]) -> bool {
        let real_exit = self.real_exit();
        if gpu_guard::keep_fallback_marker(marks, *real_exit) {
            return !*real_exit;
        }
        match gpu_guard::clear(&self.data_dir) {
            Ok(()) => tracing::info!(
                scope = "GpuCrashGuard",
                "the first paint came after the reveal fallback, a slow start; cleared the gpu-crash marker"
            ),
            Err(error) => tracing::warn!(
                scope = "GpuCrashGuard",
                "could not clear the gpu-crash marker after a late first paint: {error}"
            ),
        }
        false
    }
}

/// Subscribes to an app webview's process failures: every one is reported, a browser or
/// renderer process that ended releases the flush waits on the page, a renderer that ended is
/// recovered, and a GPU process that crashed, ended unexpectedly or failed to launch is recorded.
/// The browser process is also watched directly ([`super::process_gone::watch_browser_exit`]),
/// because `ProcessFailed` can come seconds late.
#[cfg(windows)]
pub fn watch_process_failures(app: &AppHandle<Wry>, window: &tauri::Webview<Wry>) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED, COREWEBVIEW2_PROCESS_FAILED_REASON,
        COREWEBVIEW2_PROCESS_FAILED_REASON_CRASHED,
        COREWEBVIEW2_PROCESS_FAILED_REASON_LAUNCH_FAILED,
        COREWEBVIEW2_PROCESS_FAILED_REASON_OUT_OF_MEMORY,
        COREWEBVIEW2_PROCESS_FAILED_REASON_TERMINATED,
        COREWEBVIEW2_PROCESS_FAILED_REASON_UNEXPECTED,
        COREWEBVIEW2_PROCESS_FAILED_REASON_UNRESPONSIVE, ICoreWebView2ProcessFailedEventArgs2,
    };
    use webview2_com::ProcessFailedEventHandler;
    use windows_core::Interface;

    let app = app.clone();
    let page = window.clone();
    let result = window.with_webview(move |webview| {
        // SAFETY: the controller and its core are live COM objects owned by the webview, used on
        // the main thread that `with_webview` runs on.
        unsafe {
            let Ok(core) = webview.controller().CoreWebView2() else {
                tracing::warn!(
                    scope = "Shell",
                    "no WebView2 core; process failures go unreported"
                );
                return;
            };
            let mut pid = 0_u32;
            match core.BrowserProcessId(&mut pid) {
                Ok(()) => super::process_gone::watch_browser_exit(&app, page.label(), pid),
                Err(error) => tracing::warn!(
                    scope = "Shell",
                    "no WebView2 browser process id; its exit is heard late: {error}"
                ),
            }
            let handler = ProcessFailedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut kind = Default::default();
                args.ProcessFailedKind(&mut kind)?;
                let mut reason = COREWEBVIEW2_PROCESS_FAILED_REASON::default();
                let known = args
                    .cast::<ICoreWebView2ProcessFailedEventArgs2>()
                    .and_then(|args| args.Reason(&mut reason))
                    .is_ok();
                let (name, exit) = if !known {
                    ("unknown", None)
                } else if reason == COREWEBVIEW2_PROCESS_FAILED_REASON_CRASHED {
                    ("crash", Some(GpuExit::Crashed))
                } else if reason == COREWEBVIEW2_PROCESS_FAILED_REASON_UNEXPECTED {
                    ("unexpected", Some(GpuExit::Unexpected))
                } else if reason == COREWEBVIEW2_PROCESS_FAILED_REASON_LAUNCH_FAILED {
                    ("launch-failed", Some(GpuExit::LaunchFailed))
                } else if reason == COREWEBVIEW2_PROCESS_FAILED_REASON_TERMINATED {
                    ("terminated", Some(GpuExit::Terminated))
                } else if reason == COREWEBVIEW2_PROCESS_FAILED_REASON_OUT_OF_MEMORY {
                    ("out-of-memory", Some(GpuExit::OutOfMemory))
                } else if reason == COREWEBVIEW2_PROCESS_FAILED_REASON_UNRESPONSIVE {
                    ("unresponsive", None)
                } else {
                    ("unknown", None)
                };
                super::process_gone::report(&app, name);
                // The browser process takes every other one with it; a renderer that ended leaves
                // the page without its script until it is reloaded. A hung renderer
                // (`RENDER_PROCESS_UNRESPONSIVE`, a big paste or import) is alive: a reload would
                // discard the edits it flushes once it recovers, and the heartbeat already logs
                // the stall.
                if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED
                    || kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
                {
                    super::process_gone::page_gone(&app, page.label());
                }
                if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
                    super::process_gone::recover(page.clone(), name);
                }
                if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED
                    && let Some(exit) = exit
                {
                    record(&app, exit);
                }
                Ok(())
            }));
            let mut token = 0_i64;
            if let Err(error) = core.add_ProcessFailed(&handler, &mut token) {
                tracing::warn!(
                    scope = "Shell",
                    "could not subscribe to process failures: {error}"
                );
            }
        }
    });
    if let Err(error) = result {
        tracing::warn!(scope = "Shell", "could not reach the webview: {error}");
    }
}

/// WebKitGTK reports a web process that crashed, ran out of memory or was killed; the page then
/// has no script to answer a flush until it is recovered.
#[cfg(target_os = "linux")]
pub fn watch_process_failures(app: &AppHandle<Wry>, window: &tauri::Webview<Wry>) {
    use webkit2gtk::{WebProcessTerminationReason, WebViewExt};

    let app = app.clone();
    let page = window.clone();
    let result = window.with_webview(move |webview| {
        webview
            .inner()
            .connect_web_process_terminated(move |_, reason| {
                let name = match reason {
                    WebProcessTerminationReason::Crashed => "crash",
                    WebProcessTerminationReason::ExceededMemoryLimit => "out-of-memory",
                    WebProcessTerminationReason::TerminatedByApi => "terminated",
                    _ => "unknown",
                };
                super::process_gone::report(&app, name);
                super::process_gone::page_gone(&app, page.label());
                super::process_gone::recover(page.clone(), name);
            });
    });
    if let Err(error) = result {
        tracing::warn!(scope = "Shell", "could not reach the webview: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PAINTED_LATE: [(LaunchPhase, u64); 2] = [
        (LaunchPhase::WindowShown, 10_400),
        (LaunchPhase::WindowReadyToShow, 14_000),
    ];

    #[test]
    fn a_late_paint_in_a_software_launch_keeps_the_earlier_marker() {
        let dir = tempfile::tempdir().expect("tmp");
        gpu_guard::record(dir.path(), "1.0.0").expect("record");
        let software = GpuGuard::new(true, dir.path().to_owned(), "1.0.0".to_owned());
        assert!(!software.clear_after_late_paint(&PAINTED_LATE));
        assert!(gpu_guard::read(dir.path()).is_some());
    }

    #[test]
    fn a_late_paint_in_a_hardware_launch_clears_the_fallback_marker() {
        let dir = tempfile::tempdir().expect("tmp");
        gpu_guard::record(dir.path(), "1.0.0").expect("record");
        let hardware = GpuGuard::new(false, dir.path().to_owned(), "1.0.0".to_owned());
        assert!(!hardware.clear_after_late_paint(&PAINTED_LATE));
        assert!(gpu_guard::read(dir.path()).is_none());
    }
}

//! OS-level confinement for the PDF worker process (#4655).
//!
//! Each platform enforces default-deny filesystem, network, and process-spawn confinement:
//! - macOS: Seatbelt (`sandbox_init_with_parameters`).
//! - Linux: `PR_SET_NO_NEW_PRIVS` + Landlock LSM + seccomp-bpf.
//! - Windows: zero-capability AppContainer + hardened Job Object + restricted handle inheritance.
//!
//! Confinement is strictly fail-closed: any setup error terminates startup before `Ready`.

pub mod fd_pass;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
pub(crate) mod windows;

use std::path::{Path, PathBuf};

use crate::op::Request;

/// Confinement mode configured on a [`crate::Supervisor`].
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum Confinement {
    /// No OS confinement (used by embedding, transcription, OCR, and stub workers).
    #[default]
    None,
    /// Fail-closed OS confinement for PDF parsing: permits reading only `pdfium_dir` and system
    /// runtime/font libraries, denies all user/vault filesystem reads, writes, network sockets,
    /// and child process creation. Permitted PDFs are opened read-only in the parent and
    /// transferred via OS handle/FD passing (`PdfOpenHandle`).
    Pdf { pdfium_dir: PathBuf },
}

impl Confinement {
    pub fn is_pdf(&self) -> bool {
        matches!(self, Self::Pdf { .. })
    }
}

/// Optional op-dispatch role passed to `memry-ml-worker --role <pdf|ocr>`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum WorkerRole {
    /// Default when `--role` is omitted (model workers, smoke tests).
    #[default]
    All,
    /// Confined PDF parsing worker: only PDF ops and `Shutdown` are permitted.
    Pdf,
    /// Dedicated OCR worker: only `Ocr` and `Shutdown` are permitted.
    Ocr,
}

impl WorkerRole {
    pub fn from_arg(value: &str) -> Option<Self> {
        match value {
            "pdf" => Some(Self::Pdf),
            "ocr" => Some(Self::Ocr),
            _ => None,
        }
    }

    pub fn allows(self, request: &Request) -> bool {
        match self {
            Self::All => true,
            Self::Pdf => matches!(
                request,
                Request::PdfOpen { .. }
                    | Request::PdfOpenHandle { .. }
                    | Request::PdfPageText { .. }
                    | Request::PdfRenderPage { .. }
                    | Request::PdfPageSize { .. }
                    | Request::PdfClose { .. }
                    | Request::Shutdown
            ),
            Self::Ocr => matches!(request, Request::Ocr { .. } | Request::Shutdown),
        }
    }
}

/// Applies (on macOS/Linux) or verifies (on Windows AppContainer) fail-closed OS confinement for
/// the current child process. Must be called before `serve()` emits `Response::Ready` and before
/// any untrusted input is read.
pub fn apply_child_sandbox(pdfium_dir: &Path) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        macos::apply(pdfium_dir)
    }
    #[cfg(target_os = "linux")]
    {
        linux::apply(pdfium_dir)
    }
    #[cfg(windows)]
    {
        let _ = pdfium_dir;
        windows::verify_in_app_container()
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
    {
        let _ = pdfium_dir;
        Err("PDF worker OS sandboxing is not supported on this platform".into())
    }
}

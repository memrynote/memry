//! The app's handle on the `memry-ml-worker` sidecar, which runs pdfium and Tesseract out of
//! process (#3542, R1 and R2). Replaces the Electron app's hidden PDF host page
//! (`apps/desktop/src/main/file-text/pdf-host.ts`) and its OCR utility process: the child starts
//! on the first call, a call past its timeout kills it, it is restarted by the next call, it
//! exits after a minute idle, and three crashes in a row pause it for ten minutes (`memry_ml_worker::Supervisor`). Its stderr goes to `main.log`.
//! It runs in the background as Electron's OCR utility process does (`ocr-engine.ts:102-111,164`):
//! macOS background QoS, and timeouts that read its state (`Supervisor::in_background`). PDF reads
//! share the child, so they run there too, where Electron's PDF host page is only niced
//! (`pdf-host.ts:84`).
//!
//! It stops when the vault closes (the runner's `release`, `file-text/index.ts:26-29`) and in the
//! `stop-utility-processes` shutdown step.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use memry_ml_worker::{Confinement, Limits, PdfDocument, Supervisor, SystemClock, WorkerError};

/// Where the sidecar and the pdfium library are; the shell resolves both.
#[derive(Debug, Clone)]
pub struct WorkerPaths {
    pub program: PathBuf,
    pub pdfium_dir: PathBuf,
}

impl WorkerPaths {
    /// The sidecar sits next to the app's executable: Tauri's `externalBin` layout in a bundle,
    /// and Cargo's target dir in a dev build, which holds every workspace binary. pdfium sits
    /// under `pdfium/` in the resource dir, where `scripts/fetch-pdfium.mjs` writes it.
    pub fn new(exe_dir: &Path, resource_dir: &Path) -> Self {
        Self {
            program: exe_dir.join(memry_ml_worker::WORKER_BIN),
            pdfium_dir: resource_dir.join("pdfium"),
        }
    }
}

pub struct WorkerHandle {
    pdf: Supervisor,
    ocr: Supervisor,
}

impl WorkerHandle {
    /// Starts nothing: each child starts on its first call. The PDF worker runs under fail-closed
    /// OS confinement (`Confinement::Pdf`) with `--role pdf`; OCR runs in a separate `--role ocr`
    /// child so Tesseract never shares a process with pdfium (#4655).
    pub fn new(paths: WorkerPaths) -> Arc<Self> {
        let pdf = Supervisor::new(
            paths.program.clone(),
            vec![
                "--role".into(),
                "pdf".into(),
                "--pdfium-dir".into(),
                paths.pdfium_dir.clone().into(),
            ],
            Limits::default(),
            Arc::new(SystemClock),
        )
        .with_confinement(Confinement::Pdf {
            pdfium_dir: paths.pdfium_dir,
        })
        .in_background();
        let ocr = Supervisor::new(
            paths.program,
            vec!["--role".into(), "ocr".into()],
            Limits::default(),
            Arc::new(SystemClock),
        )
        .in_background();
        Arc::new(Self { pdf, ocr })
    }

    /// Unconfined handle strictly for `memry-ml-worker-stub` tests that write/delete crash marker
    /// files in `--pdfium-dir`. Production code must always use [`Self::new`].
    pub fn new_for_stub(paths: WorkerPaths) -> Arc<Self> {
        let args = vec!["--pdfium-dir".into(), paths.pdfium_dir.into()];
        let pdf = Supervisor::new(
            paths.program.clone(),
            args.clone(),
            Limits::default(),
            Arc::new(SystemClock),
        )
        .in_background();
        let ocr = Supervisor::new(
            paths.program,
            args,
            Limits::default(),
            Arc::new(SystemClock),
        )
        .in_background();
        Arc::new(Self { pdf, ocr })
    }

    pub fn open_pdf(&self, path: &Path) -> Result<PdfDocument<'_>, WorkerError> {
        self.pdf.open_pdf(path)
    }

    /// Tesseract's text in `png`, a prepared image ([`super::ocr::to_ocr_png`]), with the
    /// `.traineddata` of `languages` from `datapath`.
    pub fn recognize(
        &self,
        datapath: &Path,
        languages: &[String],
        png: Vec<u8>,
    ) -> Result<String, WorkerError> {
        self.ocr.recognize(datapath, languages, png)
    }

    /// Kills both children, if either runs, and fails the calls waiting on them.
    pub fn stop(&self) {
        self.pdf.stop();
        self.ocr.stop();
    }
}

/// What the file text runner reads PDFs with: the worker in the app (`openPdf` and `release` of
/// Electron's `FileTextDeps`, `runner.ts:89-92`). Errors are the worker's message.
pub trait PdfReader: Send + Sync {
    fn open(&self, path: &Path) -> Result<Box<dyn PdfPages + '_>, String>;

    /// Fails the calls in flight now (a stop).
    fn release(&self);

    /// `true` lifts the reader out of background QoS while someone waits on it, such as the
    /// agent's `vault_view_file`, until the matching `false` ([`Supervisor::foreground`]). The
    /// file text runner's background reads never call it.
    fn foreground(&self, _on: bool) {}
}

/// One open document (`PdfDocument` of `pdf-host.ts:26-39`). Pages count from 1.
pub trait PdfPages {
    fn page_count(&self) -> u32;
    fn page_text(&self, page: u32) -> Result<String, String>;
    /// The page as PNG, its long edge at most `max_edge` px.
    fn render_page(&self, page: u32, max_edge: u32) -> Result<Vec<u8>, String>;
    fn close(self: Box<Self>) -> Result<(), String>;
}

impl PdfReader for WorkerHandle {
    fn open(&self, path: &Path) -> Result<Box<dyn PdfPages + '_>, String> {
        let doc = self.open_pdf(path).map_err(|error| error.to_string())?;
        Ok(Box::new(doc))
    }

    fn release(&self) {
        self.stop();
    }

    fn foreground(&self, on: bool) {
        self.pdf.foreground(on);
    }
}

impl PdfPages for PdfDocument<'_> {
    fn page_count(&self) -> u32 {
        PdfDocument::page_count(self)
    }

    fn page_text(&self, page: u32) -> Result<String, String> {
        PdfDocument::page_text(self, page).map_err(|error| error.to_string())
    }

    fn render_page(&self, page: u32, max_edge: u32) -> Result<Vec<u8>, String> {
        PdfDocument::render_page(self, page, max_edge)
            .map(|rendered| rendered.png)
            .map_err(|error| error.to_string())
    }

    fn close(self: Box<Self>) -> Result<(), String> {
        PdfDocument::close(*self).map_err(|error| error.to_string())
    }
}

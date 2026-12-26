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

use memry_ml_worker::{
    Confinement, ExitObserver, Limits, PdfDocument, Supervisor, SystemClock, WorkerError,
};

use crate::telemetry::events::Metrics;
use crate::telemetry::main_warning::Level;
use crate::telemetry::service::Service;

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
        Self::new_with_exits(
            paths,
            exit_telemetry("pdf", || None),
            exit_telemetry("ocr", || None),
        )
    }

    /// [`Self::new`] wired to telemetry so unexpected PDF and OCR worker exits emit
    /// `app_log_recorded` events matching [`crate::embedding::worker::exit_telemetry`].
    pub fn with_telemetry(
        paths: WorkerPaths,
        telemetry: impl Fn() -> Option<Arc<Service>> + Send + Sync + 'static,
    ) -> Arc<Self> {
        let telemetry = Arc::new(telemetry);
        let pdf_telemetry = Arc::clone(&telemetry);
        let ocr_telemetry = Arc::clone(&telemetry);
        Self::new_with_exits(
            paths,
            exit_telemetry("pdf", move || pdf_telemetry()),
            exit_telemetry("ocr", move || ocr_telemetry()),
        )
    }

    /// [`Self::new`] with explicit exit observers for the PDF and OCR workers.
    pub fn new_with_exits(
        paths: WorkerPaths,
        pdf_exits: ExitObserver,
        ocr_exits: ExitObserver,
    ) -> Arc<Self> {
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
        .in_background()
        .observing_exits(pdf_exits);
        let ocr = Supervisor::new(
            paths.program,
            vec!["--role".into(), "ocr".into()],
            Limits::default(),
            Arc::new(SystemClock),
        )
        .in_background()
        .observing_exits(ocr_exits);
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

/// Unexpected sidecar exit observer for PDF and OCR workers, matching
/// [`crate::embedding::worker::exit_telemetry`]. Never throttled: crash cadence is the signal.
pub fn exit_telemetry(
    role: &'static str,
    telemetry: impl Fn() -> Option<Arc<Service>> + Send + Sync + 'static,
) -> ExitObserver {
    let error_code = match role {
        "pdf" => "PdfWorkerExit",
        "ocr" => "OcrWorkerExit",
        _ => "MlWorkerExit",
    };
    Arc::new(move |phase, code| {
        tracing::error!(
            scope = "MlWorker",
            role,
            phase = phase.as_str(),
            code,
            "the {role} worker exited"
        );
        if let Some(service) = telemetry() {
            service.track_main_log(
                Level::Error,
                "MlWorker",
                &format!("worker_exit_{role}_{}", phase.as_str()),
                Some(error_code),
                None,
                Some(Metrics {
                    value: code.map(f64::from),
                    ..Metrics::default()
                }),
            );
        }
    })
}

#[cfg(test)]
mod tests {
    use memry_ml_worker::ExitPhase;

    use super::*;
    use crate::telemetry::service::{Context, Sender};

    #[test]
    fn exit_telemetry_emits_structured_log_events_for_pdf_and_ocr() {
        let dir = tempfile::tempdir().expect("tmp");
        let context = Context {
            install_id: "550e8400-e29b-41d4-a716-446655440000".into(),
            session_id: "550e8400-e29b-41d4-a716-446655440001".into(),
            app_version: "1.0.0".into(),
            build_channel: "production".into(),
            platform: "darwin".into(),
            arch: "arm64".into(),
            locale: "en".into(),
            timezone_offset_minutes: 0,
        };
        let service = Arc::new(Service::start(
            dir.path(),
            context,
            Sender::new(
                "http://127.0.0.1:1/telemetry/batch",
                crate::seams::transport::NativeTransport::loopback(),
            ),
            true,
        ));
        let pdf_obs = exit_telemetry("pdf", {
            let s = Arc::clone(&service);
            move || Some(Arc::clone(&s))
        });
        let ocr_obs = exit_telemetry("ocr", {
            let s = Arc::clone(&service);
            move || Some(Arc::clone(&s))
        });

        pdf_obs(ExitPhase::InFlight, Some(139));
        ocr_obs(ExitPhase::Idle, Some(1));

        let queued = service.queued();
        assert_eq!(queued.len(), 2, "{queued:?}");
        assert_eq!(queued[0].name, "app_log_recorded");
        assert_eq!(queued[0].error_code.as_deref(), Some("PdfWorkerExit"));
        assert_eq!(
            queued[0].dimensions.as_ref().expect("d")["log_action"],
            "worker_exit_pdf_in_flight"
        );
        assert_eq!(queued[0].metrics.as_ref().expect("m").value, Some(139.0));

        assert_eq!(queued[1].name, "app_log_recorded");
        assert_eq!(queued[1].error_code.as_deref(), Some("OcrWorkerExit"));
        assert_eq!(
            queued[1].dimensions.as_ref().expect("d")["log_action"],
            "worker_exit_ocr_idle"
        );
        assert_eq!(queued[1].metrics.as_ref().expect("m").value, Some(1.0));
    }
}

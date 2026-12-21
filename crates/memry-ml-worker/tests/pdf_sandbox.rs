//! OS-level confinement proofs for the sandboxed PDF worker (#4655):
//! 1. Permitted PDF read via handle/FD transfer succeeds (text + render) under OS confinement.
//! 2. Direct path-based read (`Request::PdfOpen`) of an unrelated file on the confined
//!    `memry-ml-worker` is denied by the OS and the worker stays alive for permitted reads.
//! 3. `memry-ml-worker-sandbox-probe` running the exact same OS sandbox is denied unrelated file
//!    reads, file writes, TCP bind/connect, and child process spawn at the OS level.
//! 4. Invalid sandbox setup fails closed (non-zero exit code 4 before `Ready`).

use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;

use memry_ml_worker::{
    Confinement, Limits, Request, Response, Supervisor, SystemClock, WorkerError,
};

fn pdfium_dir() -> PathBuf {
    let dir = std::env::var_os("MEMRY_PDFIUM_DIR").map_or_else(
        || {
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../../apps/desktop-tauri/src-tauri/resources/pdfium")
        },
        PathBuf::from,
    );
    assert!(
        dir.is_dir(),
        "pdfium is missing at {}: run `node scripts/fetch-pdfium.mjs`",
        dir.display()
    );
    dir
}

fn confined_pdf_worker(pdfium: &Path) -> Supervisor {
    Supervisor::new(
        PathBuf::from(env!("CARGO_BIN_EXE_memry-ml-worker")),
        vec![
            "--role".into(),
            "pdf".into(),
            "--pdfium-dir".into(),
            pdfium.into(),
        ],
        Limits::default(),
        Arc::new(SystemClock),
    )
    .with_confinement(Confinement::Pdf {
        pdfium_dir: pdfium.to_path_buf(),
    })
}

fn confined_probe(pdfium: &Path) -> Supervisor {
    Supervisor::new(
        PathBuf::from(env!("CARGO_BIN_EXE_memry-ml-worker-sandbox-probe")),
        vec!["--pdfium-dir".into(), pdfium.into()],
        Limits::default(),
        Arc::new(SystemClock),
    )
    .with_confinement(Confinement::Pdf {
        pdfium_dir: pdfium.to_path_buf(),
    })
}

fn fixture(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name)
}

fn probe(worker: &Supervisor, cmd: String) -> String {
    match worker.call(&Request::PdfOpen { path: cmd }).expect("probe") {
        Response::Text(outcome) => outcome,
        other => panic!("unexpected probe response: {other:?}"),
    }
}

#[test]
fn confined_pdf_worker_reads_permitted_pdf_and_denies_unrelated_path() {
    let worker = confined_pdf_worker(&pdfium_dir());
    let allowed = fixture("two-pages.pdf");

    // 1. Permitted PDF opened through supervisor handle/FD transfer succeeds.
    let doc = worker.open_pdf(&allowed).expect("open permitted PDF");
    assert_eq!(doc.page_count(), 2);
    assert!(
        doc.page_text(1)
            .expect("page 1 text")
            .contains("Alpha harbor lantern")
    );
    let rendered = doc.render_page(1, 200).expect("render page 1");
    assert_eq!(&rendered.png[..8], b"\x89PNG\r\n\x1a\n");
    let pid = worker.pid().expect("running");
    doc.close().expect("close");

    // 2. Direct path open of an unrelated file outside pdfium_dir is denied by the OS sandbox.
    let dir = tempfile::tempdir().expect("temp dir");
    let secret = dir.path().join("unrelated.pdf");
    std::fs::copy(&allowed, &secret).expect("copy pdf");
    let denied = worker.call(&Request::PdfOpen {
        path: secret.to_string_lossy().into_owned(),
    });
    assert!(
        matches!(denied, Err(WorkerError::Failed(_))),
        "expected OS-level denial on direct path read, got {denied:?}"
    );

    // 3. Role enforcement rejects non-PDF ops (e.g. OCR) inside the PDF worker.
    let wrong_role = worker.call(&Request::Ocr {
        datapath: dir.path().to_string_lossy().into_owned(),
        languages: vec!["eng".into()],
        png: vec![1, 2, 3],
    });
    assert!(
        matches!(wrong_role, Err(WorkerError::Failed(ref m)) if m.contains("not permitted")),
        "expected role rejection, got {wrong_role:?}"
    );

    // 4. Worker stays alive and continues serving permitted PDFs.
    assert_eq!(worker.pid(), Some(pid));
    let reopened = worker.open_pdf(&allowed).expect("reopen permitted PDF");
    assert_eq!(reopened.page_count(), 2);
}

#[test]
fn sandbox_probe_denies_unrelated_reads_writes_network_and_spawn() {
    let pdfium = tempfile::tempdir().expect("pdfium dir");
    let probe_worker = confined_probe(pdfium.path());

    let outside = tempfile::tempdir().expect("outside dir");
    let secret = outside.path().join("secret.txt");
    std::fs::write(&secret, b"top-secret").expect("write secret");
    let write_target = outside.path().join("escape.txt");

    // Listener in the parent to verify outbound TCP connect is denied by the OS.
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind parent listener");
    let addr = listener.local_addr().expect("local addr");

    let read_res = probe(&probe_worker, format!("read:{}", secret.display()));
    assert!(
        read_res.starts_with("err:PermissionDenied:"),
        "unrelated file read must be denied by OS, got {read_res}"
    );

    let write_res = probe(&probe_worker, format!("write:{}", write_target.display()));
    assert!(
        write_res.starts_with("err:PermissionDenied:"),
        "file write must be denied by OS, got {write_res}"
    );
    assert!(
        !write_target.exists(),
        "denied write must not create the file"
    );

    // macOS Seatbelt and Linux seccomp-bpf deny socket/bind outright; Windows zero-cap
    // AppContainer enforces network capabilities in WFP on outbound connect() (verified below).
    #[cfg(unix)]
    {
        let bind_res = probe(&probe_worker, "net-bind".into());
        assert!(
            bind_res.starts_with("err:"),
            "TCP bind must be denied by OS, got {bind_res}"
        );
    }

    let connect_res = probe(&probe_worker, format!("net-connect:{addr}"));
    assert!(
        connect_res.starts_with("err:"),
        "TCP connect must be denied by OS, got {connect_res}"
    );

    let spawn_res = probe(&probe_worker, "spawn".into());
    assert!(
        spawn_res.starts_with("err:"),
        "child process spawn must be denied by OS, got {spawn_res}"
    );
}

#[test]
fn fail_closed_on_invalid_sandbox_startup() {
    let worker_bin = PathBuf::from(env!("CARGO_BIN_EXE_memry-ml-worker"));

    // Non-existent pdfium dir (Unix) or running --sandbox outside AppContainer (Windows)
    // must fail closed with exit code 4 before emitting Ready.
    let missing = tempfile::tempdir()
        .expect("temp dir")
        .path()
        .join("does-not-exist");
    let status = Command::new(&worker_bin)
        .args([
            "--role",
            "pdf",
            "--sandbox",
            "--pdfium-dir",
            &missing.to_string_lossy(),
        ])
        .status()
        .expect("spawn worker");
    assert_eq!(
        status.code(),
        Some(4),
        "sandbox failure must exit with code 4 (fail-closed), got {status:?}"
    );

    #[cfg(unix)]
    {
        let existing = tempfile::tempdir().expect("temp dir");
        let status = Command::new(&worker_bin)
            .args([
                "--role",
                "pdf",
                "--sandbox",
                "--pdfium-dir",
                &existing.path().to_string_lossy(),
                "--fd-channel",
                "999999",
            ])
            .status()
            .expect("spawn worker with bad fd");
        assert_eq!(
            status.code(),
            Some(4),
            "bad --fd-channel must fail closed with exit code 4, got {status:?}"
        );
    }
}

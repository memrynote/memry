//! `memry-ml-worker --pdfium-dir <dir> [--model-cache <dir>]`: answers the app's frames on stdin and
//! stdout. Logs go to stderr, which the app forwards to `main.log`. pdfium is bound from its dir
//! on the first PDF, and the embedding model loads from its directory under the cache on the first
//! embedding op, so a worker without either still starts and fails those ops with the reason. OCR
//! runs on the Tesseract linked into this binary; a build without the `ocr` feature (a dev machine
//! without cmake) fails every OCR op with the reason. Transcription runs on the whisper.cpp linked
//! into this binary, the model loaded from the path each op names; a build without the
//! `transcribe` feature fails every transcription op with the reason.

#[cfg(feature = "embed")]
mod embed;
#[cfg(feature = "ocr")]
mod ocr;
mod pdf;
#[cfg(feature = "transcribe")]
mod transcribe;

use std::path::PathBuf;
use std::process::ExitCode;

use memry_ml_worker::serve::serve;
use memry_ml_worker::{Request, Response, WorkerRole, apply_child_sandbox};

fn main() -> ExitCode {
    #[cfg(windows)]
    {
        use windows::Win32::System::LibraryLoader::{
            LOAD_LIBRARY_SEARCH_DEFAULT_DIRS, SetDefaultDllDirectories,
        };
        // pdfium loads by its full path, and the DLLs it needs only from the app dir and System32,
        // never from the cwd or PATH. SAFETY: plain FFI call that narrows this process's search.
        if let Err(error) = unsafe { SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_DEFAULT_DIRS) } {
            eprintln!("could not narrow the DLL search path: {error}");
        }
    }
    let mut args = std::env::args_os().skip(1);
    let mut pdfium_dir = None;
    let mut model_cache = None;
    let mut role = WorkerRole::All;
    let mut sandbox = false;
    #[cfg(unix)]
    let mut raw_fd_channel: Option<std::os::fd::RawFd> = None;

    while let Some(arg) = args.next() {
        if arg == "--pdfium-dir" {
            pdfium_dir = args.next().map(PathBuf::from);
        } else if arg == "--model-cache" {
            model_cache = args.next().map(PathBuf::from);
        } else if arg == "--role" {
            let Some(value) = args.next().and_then(|v| v.into_string().ok()) else {
                eprintln!("--role requires pdf or ocr");
                return ExitCode::from(2);
            };
            let Some(parsed) = WorkerRole::from_arg(&value) else {
                eprintln!("unknown --role {value}");
                return ExitCode::from(2);
            };
            role = parsed;
        } else if arg == "--sandbox" {
            sandbox = true;
        } else if arg == "--fd-channel" {
            let Some(value) = args.next().and_then(|v| v.into_string().ok()) else {
                eprintln!("--fd-channel requires a numeric descriptor");
                return ExitCode::from(4);
            };
            #[cfg(unix)]
            {
                let Ok(fd) = value.parse::<std::os::fd::RawFd>() else {
                    eprintln!("invalid --fd-channel {value}");
                    return ExitCode::from(4);
                };
                raw_fd_channel = Some(fd);
            }
            #[cfg(not(unix))]
            {
                let _ = value;
                eprintln!("--fd-channel is only supported on Unix");
                return ExitCode::from(4);
            }
        } else {
            eprintln!("unknown argument {}", arg.to_string_lossy());
            return ExitCode::from(2);
        }
    }

    #[cfg(unix)]
    let fd_channel = match raw_fd_channel {
        Some(raw) => match memry_ml_worker::sandbox::fd_pass::adopt_child_fd(raw) {
            Ok(fd) => Some(fd),
            Err(error) => {
                eprintln!("sandbox fd channel setup failed: {error}");
                return ExitCode::from(4);
            }
        },
        None => None,
    };

    if role != WorkerRole::Ocr && pdfium_dir.is_none() {
        eprintln!("--pdfium-dir is required");
        return ExitCode::from(2);
    }

    if sandbox {
        let Some(ref dir) = pdfium_dir else {
            eprintln!("--sandbox requires --pdfium-dir");
            return ExitCode::from(4);
        };
        if let Err(error) = apply_child_sandbox(dir) {
            eprintln!("sandbox setup failed: {error}");
            return ExitCode::from(4);
        }
    }

    let mut pdfs = pdfium_dir.map(|dir| {
        #[cfg(unix)]
        {
            pdf::Pdfs::new(dir, fd_channel)
        }
        #[cfg(not(unix))]
        {
            pdf::Pdfs::new(dir)
        }
    });
    #[cfg(feature = "ocr")]
    let mut ocr = ocr::Ocr::default();
    #[cfg(feature = "embed")]
    let mut embedder = embed::Embedder::new(model_cache);
    #[cfg(not(feature = "embed"))]
    let _ = model_cache;
    #[cfg(feature = "transcribe")]
    let mut transcriber = transcribe::Transcriber::default();

    match serve(
        std::io::stdin().lock(),
        std::io::stdout().lock(),
        |request| {
            if !role.allows(&request) {
                return Response::Failed(format!(
                    "{} is not permitted for this worker role",
                    request.name()
                ));
            }
            match request {
                #[cfg(feature = "ocr")]
                Request::Ocr {
                    datapath,
                    languages,
                    png,
                } => ocr.handle(&datapath, &languages, &png),
                #[cfg(not(feature = "ocr"))]
                Request::Ocr { .. } => Response::Failed(
                    "this worker was built without OCR (cargo feature `ocr`)".into(),
                ),
                Request::EmbedLoad
                | Request::EmbedText { .. }
                | Request::EmbedTextBatch { .. }
                | Request::EmbedImage { .. }
                | Request::ModelManifest { .. }
                | Request::AudioOpen { .. }
                | Request::EmbedAudioWindow { .. }
                | Request::AudioClose { .. } => {
                    #[cfg(feature = "embed")]
                    {
                        embedder.handle(request)
                    }
                    #[cfg(not(feature = "embed"))]
                    {
                        Response::Failed(
                            "this worker was built without the embedding model (cargo feature `embed`)"
                                .into(),
                        )
                    }
                }
                Request::TranscribeLoad { .. } | Request::Transcribe { .. } => {
                    #[cfg(feature = "transcribe")]
                    {
                        transcriber.handle(request)
                    }
                    #[cfg(not(feature = "transcribe"))]
                    {
                        Response::Failed(
                            "this worker was built without transcription (cargo feature `transcribe`)"
                                .into(),
                        )
                    }
                }
                request => match pdfs.as_mut() {
                    Some(pdfs) => pdfs.handle(request),
                    None => Response::Failed(format!(
                        "{} is not available without --pdfium-dir",
                        request.name()
                    )),
                },
            }
        },
    ) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("frame stream broke: {error}");
            ExitCode::from(3)
        }
    }
}

//! Test-only binary that applies the exact same PDF worker OS sandbox as `memry-ml-worker` and
//! answers probe requests attempting forbidden filesystem, network, and process-spawn operations
//! so `tests/pdf_sandbox.rs` can assert OS-level denial on macOS, Linux, and Windows. Never bundled.

use std::fs::OpenOptions;
use std::io::{self, Read};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::{Command, ExitCode};

use memry_ml_worker::serve::serve;
use memry_ml_worker::{Request, Response, apply_child_sandbox};

fn format_outcome<T>(result: io::Result<T>) -> String {
    match result {
        Ok(_) => "ok".to_owned(),
        Err(error) => format!(
            "err:{:?}:{}",
            error.kind(),
            error.raw_os_error().unwrap_or(0)
        ),
    }
}

fn probe_spawn() -> io::Result<()> {
    #[cfg(unix)]
    let mut cmd = Command::new("/bin/echo");
    #[cfg(windows)]
    let mut cmd = {
        let mut c = Command::new("cmd.exe");
        c.args(["/c", "exit", "0"]);
        c
    };
    let mut child = cmd.spawn()?;
    let _ = child.wait();
    Ok(())
}

fn main() -> ExitCode {
    let mut args = std::env::args_os().skip(1);
    let mut pdfium_dir = None;
    let mut sandbox = false;
    #[cfg(unix)]
    let mut raw_fd_channel: Option<std::os::fd::RawFd> = None;

    while let Some(arg) = args.next() {
        if arg == "--pdfium-dir" {
            pdfium_dir = args.next().map(PathBuf::from);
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

    match serve(
        std::io::stdin().lock(),
        std::io::stdout().lock(),
        |request| match request {
            Request::PdfOpen { path } => {
                if let Some(target) = path.strip_prefix("read:") {
                    Response::Text(format_outcome(std::fs::File::open(target)))
                } else if let Some(target) = path.strip_prefix("write:") {
                    Response::Text(format_outcome(
                        OpenOptions::new()
                            .create(true)
                            .write(true)
                            .truncate(true)
                            .open(target),
                    ))
                } else if path == "net-bind" {
                    Response::Text(format_outcome(TcpListener::bind("127.0.0.1:0")))
                } else if let Some(addr) = path.strip_prefix("net-connect:") {
                    Response::Text(format_outcome(TcpStream::connect(addr)))
                } else if path == "spawn" {
                    Response::Text(format_outcome(probe_spawn()))
                } else {
                    Response::Failed(format!("unknown probe command {path}"))
                }
            }
            Request::PdfOpenHandle { handle } => {
                #[cfg(unix)]
                let file = {
                    use std::os::fd::AsFd;
                    let _ = handle;
                    match fd_channel.as_ref() {
                        Some(ch) => memry_ml_worker::sandbox::fd_pass::recv_file(ch.as_fd())
                            .map_err(|e| e.to_string()),
                        None => Err("no --fd-channel".into()),
                    }
                };
                #[cfg(windows)]
                let file = memry_ml_worker::sandbox::fd_pass::adopt_handle(handle);
                #[cfg(not(any(unix, windows)))]
                let file: Result<std::fs::File, String> = {
                    let _ = handle;
                    Err("unsupported platform".into())
                };
                match file {
                    Ok(mut file) => {
                        let mut buf = Vec::new();
                        match file.read_to_end(&mut buf) {
                            Ok(len) => Response::Text(format!("ok:{len}")),
                            Err(error) => Response::Failed(error.to_string()),
                        }
                    }
                    Err(error) => Response::Failed(error),
                }
            }
            _ => Response::Done,
        },
    ) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("frame stream broke: {error}");
            ExitCode::from(3)
        }
    }
}

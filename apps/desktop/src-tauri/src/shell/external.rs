//! Handing a URL or a file to the OS: links, `memry-file:` files, and the three commands the
//! renderer calls. Every entry applies the same allowlist, so a note's link cannot launch a
//! protocol handler and a path cannot name a file outside the app's own directories. Every program
//! the app starts to open a URL or a file starts here.

use std::path::{Path, PathBuf};

use memry_desktop::paths::AppPaths;
use memry_desktop::shell::external::{OsAction, external_url_to_open, os_action, resolve_for_os};
use memry_desktop::shell::file_open::Resolution;
use memry_desktop::shell::local_scheme::{
    LocalScheme, locate, normalize_absolute, resolve_local_scheme_path,
};
#[cfg(target_os = "linux")]
use memry_desktop::shell::os_open;
use tauri::{AppHandle, Manager, Runtime, Wry};
use tauri_plugin_opener::OpenerExt;

use crate::commands::error::{CommandError, ErrorKind};
use crate::events::{ExternalLinkOfferedEvent, broadcast};
use crate::protocols;

const WINDOWS: bool = cfg!(windows);

fn refused(message: &str) -> CommandError {
    CommandError::new(ErrorKind::Invalid, "not_allowed", message)
}

fn open_failed(message: String) -> CommandError {
    CommandError::new(ErrorKind::Internal, "open_failed", message)
}

/// Opens an `https:`, `http:` or `mailto:` URL in the OS, as the parsed URL: the opener never
/// sees the caller's string. Returns once the opener started: on Linux a launcher that fails
/// later is only logged, so a link click or menu item never waits on it.
pub fn open_url<R: Runtime>(app: &AppHandle<R>, url: &str) -> Result<(), CommandError> {
    start_url(app, url).map(|_| ())
}

/// [`open_url`] for a caller that must know whether a browser opened: waits for
/// the launcher's verdict, handing the async runtime worker's other tasks on while it does.
pub fn open_url_confirmed<R: Runtime>(app: &AppHandle<R>, url: &str) -> Result<(), CommandError> {
    start_url(app, url)?.confirm()
}

/// [`open_url_confirmed`] for a page the user waits on: a sign-in, the checkout, the billing
/// portal. When no browser opened, the windows offer `url` to copy and open by hand
/// ([`ExternalLinkOfferedEvent`]), and the caller still gets the error. A refused URL is never
/// offered.
pub fn open_url_or_offer<R: Runtime>(app: &AppHandle<R>, url: &str) -> Result<(), CommandError> {
    open_url_confirmed(app, url).inspect_err(|error| {
        if error.code == "open_failed" {
            broadcast(
                app,
                ExternalLinkOfferedEvent {
                    url: url.to_owned(),
                },
            );
        }
    })
}

fn start_url<R: Runtime>(app: &AppHandle<R>, url: &str) -> Result<Opening, CommandError> {
    let Some(url) = external_url_to_open(url) else {
        tracing::warn!(
            scope = "External",
            "refused a link that is not a well-formed web or mail URL"
        );
        return Err(refused("only web and mail links open outside the app"));
    };
    #[cfg(feature = "e2e")]
    if crate::e2e::record_os_open(app, &format!("url {url}")) {
        return Ok(Opening::done());
    }
    #[cfg(target_os = "linux")]
    let opening = {
        // The launch reads no state: `app` is only the e2e recorder's.
        let _ = app;
        launch_on_linux(url.as_ref())
    };
    #[cfg(not(target_os = "linux"))]
    let opening = app
        .opener()
        .open_url(&url, None::<&str>)
        .map(|()| Opening::done())
        .map_err(|error| error.to_string());
    opening.map_err(open_failed)
}

/// An open the OS opener took. On Linux the launcher is still being watched on its own thread
/// (`os_open::launch`), and `verdict` gets the outcome; elsewhere the opener has answered.
struct Opening {
    #[cfg(target_os = "linux")]
    verdict: Option<std::sync::mpsc::Receiver<std::io::Result<()>>>,
}

impl Opening {
    /// An open with nothing left to watch: the opener plugin answered, or the e2e recorder took it.
    #[cfg(any(feature = "e2e", not(target_os = "linux")))]
    fn done() -> Self {
        Self {
            #[cfg(target_os = "linux")]
            verdict: None,
        }
    }

    fn confirm(self) -> Result<(), CommandError> {
        #[cfg(target_os = "linux")]
        if let Some(verdict) = self.verdict {
            let wait = move || match verdict.recv() {
                Ok(outcome) => outcome.map_err(|error| error.to_string()),
                Err(error) => Err(error.to_string()),
            };
            // Sign-ins call this from a runtime worker: `block_in_place` moves the worker's other
            // tasks to another thread while this one waits (it panics on a current-thread runtime).
            let multi_thread = tokio::runtime::Handle::try_current().is_ok_and(|handle| {
                handle.runtime_flavor() == tokio::runtime::RuntimeFlavor::MultiThread
            });
            let outcome = if multi_thread {
                tokio::task::block_in_place(wait)
            } else {
                wait()
            };
            return outcome.map_err(open_failed);
        }
        Ok(())
    }
}

/// `xdg-open` and its fallbacks (`open::commands`), started without the AppImage's environment
/// and outside its mount, and watched on a thread of their own for [`os_open::LAUNCH_WINDOW`] to
/// report that nothing handles the target (#7445). The opener plugin runs the same launchers on
/// the caller's thread, with this process's environment and a 250 ms window.
#[cfg(target_os = "linux")]
fn launch_on_linux(target: &std::ffi::OsStr) -> Result<Opening, String> {
    let env: Vec<(String, String)> = std::env::vars_os()
        .filter_map(|(key, value)| Some((key.into_string().ok()?, value.into_string().ok()?)))
        .collect();
    let mut launchers = open::commands(target);
    let cwd = std::env::current_dir().ok();
    if let Some(dir) = cwd.and_then(|cwd| os_open::host_cwd(&env, &cwd)) {
        for launcher in &mut launchers {
            launcher.current_dir(&dir);
        }
    }
    os_open::launch(launchers, os_open::host_env(&env), os_open::LAUNCH_WINDOW)
        .map(|verdict| Opening {
            verdict: Some(verdict),
        })
        .map_err(|error| error.to_string())
}

/// A path the OS may be handed: canonical, inside one of the app's directories.
struct Allowed {
    real: PathBuf,
    /// The vault or the app data directory itself, which a person may always open.
    is_root: bool,
}

/// The real path of `path` when it lies inside the open vault or the app data directory and
/// resolves there (a link out of the root is refused).
fn allowed_path(app: &AppHandle<Wry>, path: &str) -> Result<Allowed, CommandError> {
    let roots = protocols::roots(app);
    let mut candidates: Vec<&Path> = roots.vault.iter().map(PathBuf::as_path).collect();
    candidates.push(&roots.app_data);
    let texts: Vec<String> = candidates
        .iter()
        .filter_map(|root| normalize_absolute(&root.to_string_lossy(), WINDOWS))
        .collect();
    let normalized =
        normalize_absolute(path, WINDOWS).ok_or_else(|| refused("not an absolute path"))?;
    let found = locate(&normalized, &texts, WINDOWS).ok_or_else(|| {
        tracing::warn!(
            scope = "External",
            "refused a path outside the app's directories"
        );
        refused("the path is outside the vault and the app data directory")
    })?;
    match resolve_for_os(candidates[found.root], &found.rel) {
        Ok(Resolution::Inside(real)) => Ok(Allowed {
            real,
            is_root: found.rel.is_empty(),
        }),
        Ok(_) => Err(refused("the path does not resolve inside its directory")),
        Err(error) => Err(CommandError::new(
            ErrorKind::Storage,
            "path_failed",
            error.to_string(),
        )),
    }
}

/// `openMemryFileInOs`: the file a `memry-file:` URL names, in the OS.
pub fn open_memry_file(app: &AppHandle<Wry>, url: &str) -> Result<(), CommandError> {
    let path = resolve_local_scheme_path(url, LocalScheme::File, WINDOWS)
        .ok_or_else(|| refused("not a memry-file URL"))?;
    open_path(app, &path)
}

/// Opens the file in its app when [`os_action`] says so, and otherwise shows it in the file
/// manager. The decision and the open read the same path, byte for byte.
pub fn open_path(app: &AppHandle<Wry>, path: &str) -> Result<(), CommandError> {
    let Allowed { real, is_root } = allowed_path(app, path)?;
    // `canonicalize` gives a verbatim `\\?\` path on Windows, which `ShellExecuteExW` does not
    // take for a file; `simplified` drops the prefix only when the path means the same without
    // it. No-op elsewhere.
    let target = dunce::simplified(&real);
    let action = os_action(target, is_root)
        .map_err(|error| CommandError::new(ErrorKind::Storage, "path_failed", error.to_string()))?;
    match action {
        OsAction::Refuse => {
            tracing::warn!(
                scope = "External",
                rule = "link_swapped_in",
                "refused to open a file"
            );
            Err(refused("the file changed into a link"))
        }
        OsAction::Reveal(rule) => {
            tracing::info!(
                scope = "External",
                rule = rule.as_str(),
                "showed a file in the file manager instead of opening it"
            );
            reveal(app, target)
        }
        OsAction::Open => launch_path(app, target),
    }
}

/// The native Help menu opens the active logger's directory, which may sit outside app data.
/// No renderer-supplied path reaches this entry point.
pub(crate) fn open_log_directory(app: &AppHandle<Wry>) -> Result<(), CommandError> {
    let paths = app.state::<AppPaths>();
    if !paths.log_dir.is_dir() {
        return Err(open_failed(
            "the active log directory is unavailable".to_owned(),
        ));
    }
    launch_path(app, &paths.log_dir)
}

fn launch_path(_app: &AppHandle<Wry>, target: &Path) -> Result<(), CommandError> {
    #[cfg(feature = "e2e")]
    if crate::e2e::record_os_open(_app, &format!("path {}", target.display())) {
        return Ok(());
    }
    // A `Path`, not a string: a name that is not UTF-8 reaches the OS unchanged.
    #[cfg(target_os = "linux")]
    let opened = launch_on_linux(target.as_os_str()).map(|_| ());
    #[cfg(not(target_os = "linux"))]
    let opened =
        tauri_plugin_opener::open_path(target, None::<&str>).map_err(|error| error.to_string());
    opened.map_err(open_failed)
}

pub fn reveal_path(app: &AppHandle<Wry>, path: &str) -> Result<(), CommandError> {
    reveal(app, &allowed_path(app, path)?.real)
}

pub(crate) fn reveal<R: Runtime>(app: &AppHandle<R>, target: &Path) -> Result<(), CommandError> {
    #[cfg(feature = "e2e")]
    if crate::e2e::record_os_open(app, &format!("reveal {}", target.display())) {
        return Ok(());
    }
    app.opener()
        .reveal_item_in_dir(target)
        .map_err(|error| CommandError::new(ErrorKind::Internal, "reveal_failed", error.to_string()))
}

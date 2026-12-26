//! Starting the desktop's opener (`xdg-open` and its fallbacks) on Linux. The AppImage's `AppRun`
//! and its GTK hook (`linuxdeploy-plugin-gtk.sh`) point GTK, GIO and the library path into the
//! mounted image, and a browser started with that environment loads the image's modules (#7445).
//! [`host_env`] takes those variables out, and [`launch`] watches the launcher on a thread of its
//! own long enough for one that finds no handler to say so, so a sign-in reports it instead of
//! waiting for a browser that never opened, and no caller waits on the launcher.

use std::path::{Path, PathBuf};
#[cfg(unix)]
use std::process::{Child, Command, ExitStatus, Stdio};
#[cfg(unix)]
use std::sync::mpsc;
#[cfg(unix)]
use std::time::{Duration, Instant};
#[cfg(unix)]
use std::{io, thread};

/// How long a launcher has to fail before it counts as handed off. `xdg-open` that finds no
/// handler exits within a few hundred milliseconds, after the `open` crate's 250 ms window; one
/// still running now has started a program that keeps it (a browser in the foreground).
#[cfg(unix)]
pub const LAUNCH_WINDOW: Duration = Duration::from_secs(1);

/// One change to the environment a launched program gets.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EnvChange {
    Set(String, String),
    Remove(String),
}

/// Set by the AppImage runtime and `AppRun`; meaningless outside the image.
const RUNTIME_VARS: &[&str] = &["APPDIR", "APPIMAGE", "ARGV0", "OWD"];
/// Forced by the GTK hook with no path in them; the value it replaced is lost.
const HOOK_FORCED: &[&str] = &["GTK_THEME", "GDK_BACKEND"];

/// The changes that give a program started from inside an AppImage the environment it would get
/// outside it. A variable whose original the runtime saved (`<NAME>_ORIG`,
/// `APPIMAGE_ORIGINAL_<NAME>`) gets it back. The runtime's own variables go, and so do the GTK
/// hook's forced theme and backend when the hook ran (`GTK_DATA_PREFIX` is `APPDIR`). Every other
/// variable keeps only its `:`-separated entries outside `APPDIR`, and goes when none is left.
/// Outside an AppImage (no absolute `APPDIR`) nothing changes.
pub fn host_env(env: &[(String, String)]) -> Vec<EnvChange> {
    let get = |key: &str| lookup(env, key);
    let Some((raw_appdir, appdir)) = appdir(env) else {
        return Vec::new();
    };
    let gtk_hook = get("GTK_DATA_PREFIX").map(|p| p.trim_end_matches('/')) == Some(appdir);
    let inside = |entry: &str| inside(appdir, entry);
    // The GTK hook prepends exactly this to `XDG_DATA_DIRS`, so what follows is the original.
    let xdg_prefix = format!("{raw_appdir}/usr/share:/usr/share:");
    let mut changes = Vec::new();
    for (key, value) in env {
        let saved =
            get(&format!("{key}_ORIG")).or_else(|| get(&format!("APPIMAGE_ORIGINAL_{key}")));
        let forced = RUNTIME_VARS.contains(&key.as_str())
            || (gtk_hook && HOOK_FORCED.contains(&key.as_str()));
        let kept = if let Some(saved) = saved {
            saved.to_owned()
        } else if forced {
            String::new()
        } else if let Some(rest) = value
            .strip_prefix(&xdg_prefix)
            .filter(|_| gtk_hook && key == "XDG_DATA_DIRS")
        {
            rest.to_owned()
        } else {
            value
                .split(':')
                .filter(|entry| !inside(entry))
                .collect::<Vec<_>>()
                .join(":")
        };
        // A variable set empty stays: set-empty and unset differ for some programs.
        if saved.is_none() && kept.is_empty() && (forced || !value.is_empty()) {
            changes.push(EnvChange::Remove(key.clone()));
        } else if kept != *value {
            changes.push(EnvChange::Set(key.clone(), kept));
        }
    }
    changes
}

/// The directory a launched program starts in when this process's `cwd` lies inside the mounted
/// image, which goes away when the app quits: the user's (`OWD`), else `/`. `None` keeps `cwd`.
pub fn host_cwd(env: &[(String, String)], cwd: &Path) -> Option<PathBuf> {
    let (_, appdir) = appdir(env)?;
    if !inside(appdir, &cwd.to_string_lossy()) {
        return None;
    }
    let owd = lookup(env, "OWD").filter(|dir| dir.starts_with('/'));
    Some(PathBuf::from(owd.unwrap_or("/")))
}

fn lookup<'a>(env: &'a [(String, String)], key: &str) -> Option<&'a str> {
    env.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str())
}

/// `APPDIR` as set and without its trailing `/`, when it is an absolute path other than `/`.
fn appdir(env: &[(String, String)]) -> Option<(&str, &str)> {
    let raw = lookup(env, "APPDIR").filter(|dir| dir.starts_with('/'))?;
    let trimmed = raw.trim_end_matches('/');
    (!trimmed.is_empty()).then_some((raw, trimmed))
}

fn inside(appdir: &str, entry: &str) -> bool {
    entry
        .strip_prefix(appdir)
        .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

/// Starts `launchers` in order on a thread of its own, with `env` applied, and returns at once.
/// As `open::that_detached` does, a launcher that is missing or exits unsuccessfully within
/// `window` passes to the next, and one that exits successfully or is still running at `window`
/// has opened the target. The receiver gets that verdict; a failure is also logged, so a caller
/// that does not need it drops the receiver. The thread then reaps every launcher it started.
/// Errors name the launcher and its status, never the target, which can carry a sign-in state.
#[cfg(unix)]
pub fn launch(
    launchers: Vec<Command>,
    env: Vec<EnvChange>,
    window: Duration,
) -> io::Result<mpsc::Receiver<io::Result<()>>> {
    let (sender, verdict) = mpsc::channel();
    thread::Builder::new()
        .name("os-open".to_owned())
        .spawn(move || {
            let mut started = Vec::new();
            let outcome = run(launchers, &env, window, &mut started);
            if let Err(error) = &outcome {
                tracing::warn!(scope = "External", "the OS opener failed: {error}");
            }
            // A dropped receiver is a caller that only needed the log above.
            let _ = sender.send(outcome);
            for (program, mut child) in started {
                if let Err(error) = child.wait() {
                    tracing::warn!(scope = "External", "{program} was not reaped: {error}");
                }
            }
        })?;
    Ok(verdict)
}

/// Tries each launcher in turn; one it cannot watch to the end lands in `started`.
#[cfg(unix)]
fn run(
    launchers: Vec<Command>,
    env: &[EnvChange],
    window: Duration,
    started: &mut Vec<(String, Child)>,
) -> io::Result<()> {
    use std::os::unix::process::CommandExt;

    let mut exit_failure = None;
    let mut spawn_failure = None;
    for mut command in launchers {
        for change in env {
            match change {
                EnvChange::Set(key, value) => command.env(key, value),
                EnvChange::Remove(key) => command.env_remove(key),
            };
        }
        command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        // SAFETY: runs in the forked child before exec and calls only `setsid`, which is
        // async-signal-safe. A session of its own keeps the launcher and the program it starts
        // off this process's controlling terminal, as `open` does.
        unsafe {
            command.pre_exec(|| {
                if libc::setsid() == -1 {
                    return Err(io::Error::last_os_error());
                }
                Ok(())
            });
        }
        let program = command.get_program().to_string_lossy().into_owned();
        let mut child = match command.spawn() {
            Ok(child) => child,
            Err(error) => {
                spawn_failure.get_or_insert(io::Error::new(
                    error.kind(),
                    format!("{program} did not start: {error}"),
                ));
                continue;
            }
        };
        match watch(&mut child, window) {
            Ok(Some(status)) if status.success() => return Ok(()),
            Ok(Some(status)) => {
                exit_failure.get_or_insert(io::Error::other(format!(
                    "{program} could not open it ({status})"
                )));
            }
            Ok(None) => {
                started.push((program, child));
                return Ok(());
            }
            Err(error) => {
                exit_failure.get_or_insert(io::Error::new(
                    error.kind(),
                    format!("{program} could not be watched: {error}"),
                ));
                started.push((program, child));
            }
        }
    }
    Err(exit_failure
        .or(spawn_failure)
        .unwrap_or_else(|| io::Error::new(io::ErrorKind::NotFound, "no launcher to open it")))
}

/// The launcher's exit status, or `None` while it still runs at `window`.
#[cfg(unix)]
fn watch(child: &mut Child, window: Duration) -> io::Result<Option<ExitStatus>> {
    let deadline = Instant::now() + window;
    loop {
        match child.try_wait()? {
            Some(status) => return Ok(Some(status)),
            None if Instant::now() >= deadline => return Ok(None),
            None => thread::sleep(Duration::from_millis(20)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
        pairs
            .iter()
            .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
            .collect()
    }

    fn set(key: &str, value: &str) -> EnvChange {
        EnvChange::Set(key.to_owned(), value.to_owned())
    }

    fn remove(key: &str) -> EnvChange {
        EnvChange::Remove(key.to_owned())
    }

    const APPDIR: &str = "/tmp/.mount_MemryNabc";

    #[test]
    fn the_appimage_and_gtk_hook_variables_are_taken_out() {
        let changes = host_env(&env(&[
            ("APPDIR", APPDIR),
            ("APPIMAGE", "/home/ada/Apps/MemryNote.AppImage"),
            ("OWD", "/home/ada"),
            ("ARGV0", "./MemryNote.AppImage"),
            ("GTK_DATA_PREFIX", APPDIR),
            ("GTK_THEME", "Adwaita"),
            ("GDK_BACKEND", "x11"),
            (
                "XDG_DATA_DIRS",
                &format!("{APPDIR}/usr/share:/usr/share:/usr/local/share:/usr/share"),
            ),
            ("GIO_MODULE_DIR", &format!("{APPDIR}/usr/lib/gio/modules")),
            (
                "GIO_EXTRA_MODULES",
                &format!("{APPDIR}/usr/lib/x86_64-linux-gnu/gio/modules"),
            ),
            ("GTK_PATH", &format!("{APPDIR}//usr/lib/gtk-3.0")),
            (
                "GDK_PIXBUF_MODULE_FILE",
                &format!("{APPDIR}//usr/lib/loaders.cache"),
            ),
            (
                "LD_LIBRARY_PATH",
                &format!("{APPDIR}/usr/lib:/opt/cuda/lib64"),
            ),
            ("PATH", "/usr/local/bin:/usr/bin"),
            ("HOME", "/home/ada"),
            ("APPIMAGE_GTK_THEME", "Adwaita"),
        ]));
        assert_eq!(
            changes,
            vec![
                remove("APPDIR"),
                remove("APPIMAGE"),
                remove("OWD"),
                remove("ARGV0"),
                remove("GTK_DATA_PREFIX"),
                remove("GTK_THEME"),
                remove("GDK_BACKEND"),
                set("XDG_DATA_DIRS", "/usr/local/share:/usr/share"),
                remove("GIO_MODULE_DIR"),
                remove("GIO_EXTRA_MODULES"),
                remove("GTK_PATH"),
                remove("GDK_PIXBUF_MODULE_FILE"),
                set("LD_LIBRARY_PATH", "/opt/cuda/lib64"),
            ]
        );
    }

    #[test]
    fn a_saved_original_is_restored_and_an_unset_one_goes() {
        let changes = host_env(&env(&[
            ("APPDIR", APPDIR),
            ("GTK_DATA_PREFIX", APPDIR),
            ("LD_LIBRARY_PATH", &format!("{APPDIR}/usr/lib")),
            ("LD_LIBRARY_PATH_ORIG", "/opt/lib"),
            ("PYTHONHOME", &format!("{APPDIR}/usr")),
            ("APPIMAGE_ORIGINAL_PYTHONHOME", "/usr"),
            ("XDG_DATA_DIRS", &format!("{APPDIR}/usr/share:/usr/share:")),
        ]));
        assert_eq!(
            changes,
            vec![
                remove("APPDIR"),
                remove("GTK_DATA_PREFIX"),
                set("LD_LIBRARY_PATH", "/opt/lib"),
                set("PYTHONHOME", "/usr"),
                remove("XDG_DATA_DIRS"),
            ]
        );
    }

    #[test]
    fn without_the_gtk_hook_a_users_theme_and_a_sibling_directory_stay() {
        let changes = host_env(&env(&[
            ("APPDIR", &format!("{APPDIR}/")),
            ("GTK_THEME", "Adwaita:dark"),
            ("GDK_BACKEND", "wayland"),
            (
                "XDG_DATA_DIRS",
                &format!("{APPDIR}/usr/share:{APPDIR}-other/share"),
            ),
        ]));
        assert_eq!(
            changes,
            vec![
                remove("APPDIR"),
                set("XDG_DATA_DIRS", &format!("{APPDIR}-other/share")),
            ]
        );
    }

    #[test]
    fn outside_an_appimage_nothing_changes() {
        let plain = env(&[("LD_LIBRARY_PATH", "/opt/lib"), ("GTK_THEME", "Adwaita")]);
        assert_eq!(host_env(&plain), vec![]);
        let relative = env(&[
            ("APPDIR", "squashfs-root"),
            ("GTK_DATA_PREFIX", "squashfs-root"),
        ]);
        assert_eq!(host_env(&relative), vec![]);
        assert_eq!(host_env(&env(&[("APPDIR", "/")])), vec![]);
    }

    #[test]
    fn a_variable_set_empty_stays() {
        let changes = host_env(&env(&[
            ("APPDIR", APPDIR),
            ("MANPATH", ""),
            ("APPIMAGE", ""),
        ]));
        assert_eq!(changes, vec![remove("APPDIR"), remove("APPIMAGE")]);
    }

    #[test]
    fn a_working_directory_inside_the_image_moves_out() {
        let appimage = env(&[("APPDIR", APPDIR), ("OWD", "/home/ada")]);
        let inner = format!("{APPDIR}/usr");
        assert_eq!(
            host_cwd(&appimage, Path::new(&inner)),
            Some(PathBuf::from("/home/ada"))
        );
        assert_eq!(host_cwd(&appimage, Path::new("/home/ada/notes")), None);
        let no_owd = env(&[("APPDIR", APPDIR)]);
        assert_eq!(
            host_cwd(&no_owd, Path::new(APPDIR)),
            Some(PathBuf::from("/"))
        );
        assert_eq!(host_cwd(&env(&[]), Path::new(APPDIR)), None);
    }

    #[cfg(unix)]
    fn sh(script: &str) -> Command {
        let mut command = Command::new("sh");
        command.args(["-c", script]);
        command
    }

    /// A named pipe a launcher blocks on until [`Gate::open`], so a test decides when it exits.
    #[cfg(unix)]
    struct Gate(tempfile::TempDir);

    #[cfg(unix)]
    impl Gate {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            let status = Command::new("mkfifo").arg(dir.path().join("gate")).status();
            assert!(status.unwrap().success());
            Self(dir)
        }

        /// A launcher that waits for the gate, then exits with `code`.
        fn launcher(&self, code: u8) -> Command {
            let mut command = sh(r#"read _ < "$0"; exit "$1""#);
            command
                .arg(self.0.path().join("gate"))
                .arg(code.to_string());
            command
        }

        fn open(&self) {
            std::fs::write(self.0.path().join("gate"), "go\n").unwrap();
        }
    }

    #[cfg(unix)]
    fn verdict(launchers: Vec<Command>, env: Vec<EnvChange>, window: Duration) -> io::Result<()> {
        launch(launchers, env, window).unwrap().recv().unwrap()
    }

    /// The launch returns while its launcher still runs, so no caller (the main thread for a
    /// link click) waits on it; the verdict follows when the launcher exits.
    #[cfg(unix)]
    #[test]
    fn the_caller_does_not_wait_for_the_launcher() {
        let gate = Gate::new();
        let pending = launch(vec![gate.launcher(4)], vec![], Duration::from_secs(600)).unwrap();
        assert!(matches!(pending.try_recv(), Err(mpsc::TryRecvError::Empty)));
        gate.open();
        let error = pending.recv().unwrap().unwrap_err();
        assert_eq!(error.to_string(), "sh could not open it (exit status: 4)");
    }

    /// `xdg-open` finding no handler exits after the `open` crate's 250 ms check: the launch
    /// still reports it.
    #[cfg(unix)]
    #[test]
    fn a_launcher_that_finds_no_handler_late_is_a_failure() {
        let error = verdict(
            vec![sh("sleep 0.4; exit 4")],
            vec![],
            Duration::from_secs(600),
        )
        .unwrap_err();
        assert_eq!(error.to_string(), "sh could not open it (exit status: 4)");
    }

    #[cfg(unix)]
    #[test]
    fn a_missing_or_failing_launcher_passes_to_the_next() {
        let missing = Command::new("/nonexistent/xdg-open");
        verdict(
            vec![missing, sh("exit 3"), sh("exit 0")],
            vec![],
            LAUNCH_WINDOW,
        )
        .unwrap();
        let error = verdict(
            vec![Command::new("/nonexistent/xdg-open"), sh("exit 3")],
            vec![],
            LAUNCH_WINDOW,
        )
        .unwrap_err();
        assert_eq!(error.to_string(), "sh could not open it (exit status: 3)");
    }

    #[cfg(unix)]
    #[test]
    fn a_launcher_still_running_has_handed_off() {
        let gate = Gate::new();
        verdict(vec![gate.launcher(0), sh("exit 1")], vec![], Duration::ZERO).unwrap();
        gate.open();
    }

    #[cfg(unix)]
    #[test]
    fn the_launcher_gets_the_changed_environment() {
        let changes = vec![set("MEMRY_OS_OPEN_SET", "1"), remove("HOME")];
        verdict(
            vec![sh(
                r#"test "$MEMRY_OS_OPEN_SET" = 1 && test -z "${HOME+set}""#,
            )],
            changes,
            LAUNCH_WINDOW,
        )
        .unwrap();
    }
}

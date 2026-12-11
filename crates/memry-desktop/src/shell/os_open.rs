//! Starting the desktop's opener (`xdg-open` and its fallbacks) on Linux. The AppImage's `AppRun`
//! and its GTK hook (`linuxdeploy-plugin-gtk.sh`) point GTK, GIO and the library path into the
//! mounted image, and a browser started with that environment loads the image's modules (#7445).
//! [`host_env`] takes those variables out, and [`launch`] waits long enough for a launcher that
//! finds no handler to say so, so a sign-in reports it instead of waiting for a browser that
//! never opened.

#[cfg(unix)]
use std::io;
#[cfg(unix)]
use std::process::{Command, Stdio};
#[cfg(unix)]
use std::time::{Duration, Instant};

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
    let get = |key: &str| env.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str());
    let Some(raw_appdir) = get("APPDIR").filter(|dir| dir.starts_with('/')) else {
        return Vec::new();
    };
    let appdir = raw_appdir.trim_end_matches('/');
    if appdir.is_empty() {
        return Vec::new();
    }
    let gtk_hook = get("GTK_DATA_PREFIX").map(|p| p.trim_end_matches('/')) == Some(appdir);
    let inside = |entry: &str| {
        entry
            .strip_prefix(appdir)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
    };
    // The GTK hook prepends exactly this to `XDG_DATA_DIRS`, so what follows is the original.
    let xdg_prefix = format!("{raw_appdir}/usr/share:/usr/share:");
    let mut changes = Vec::new();
    for (key, value) in env {
        let saved =
            get(&format!("{key}_ORIG")).or_else(|| get(&format!("APPIMAGE_ORIGINAL_{key}")));
        let kept = if let Some(saved) = saved {
            saved.to_owned()
        } else if RUNTIME_VARS.contains(&key.as_str())
            || (gtk_hook && HOOK_FORCED.contains(&key.as_str()))
        {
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
        if kept.is_empty() && saved.is_none() {
            changes.push(EnvChange::Remove(key.clone()));
        } else if kept != *value {
            changes.push(EnvChange::Set(key.clone(), kept));
        }
    }
    changes
}

/// Runs `launchers` in order with `env` applied, as `open::that_detached` does: a launcher that
/// is missing or exits unsuccessfully within `window` passes to the next, one that exits
/// successfully or is still running at `window` has opened the target. The error names the
/// launcher and its status, never the target, which can carry a sign-in state.
#[cfg(unix)]
pub fn launch(launchers: Vec<Command>, env: &[EnvChange], window: Duration) -> io::Result<()> {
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
            .stderr(Stdio::null())
            .process_group(0);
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
        let deadline = Instant::now() + window;
        loop {
            match child.try_wait()? {
                Some(status) if status.success() => return Ok(()),
                Some(status) => {
                    exit_failure.get_or_insert(io::Error::other(format!(
                        "{program} could not open it ({status})"
                    )));
                    break;
                }
                None if Instant::now() >= deadline => {
                    std::thread::spawn(move || {
                        if let Err(error) = child.wait() {
                            tracing::warn!(scope = "External", "{program} was not reaped: {error}");
                        }
                    });
                    return Ok(());
                }
                None => std::thread::sleep(Duration::from_millis(20)),
            }
        }
    }
    Err(exit_failure
        .or(spawn_failure)
        .unwrap_or_else(|| io::Error::new(io::ErrorKind::NotFound, "no launcher to open it")))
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

    #[cfg(unix)]
    fn sh(script: &str) -> Command {
        let mut command = Command::new("sh");
        command.args(["-c", script]);
        command
    }

    /// `xdg-open` finding no handler exits after the `open` crate's 250 ms check: the launch
    /// still reports it.
    #[cfg(unix)]
    #[test]
    fn a_launcher_that_finds_no_handler_late_is_a_failure() {
        let error = launch(vec![sh("sleep 0.4; exit 4")], &[], LAUNCH_WINDOW).unwrap_err();
        assert_eq!(error.to_string(), "sh could not open it (exit status: 4)");
    }

    #[cfg(unix)]
    #[test]
    fn a_missing_or_failing_launcher_passes_to_the_next() {
        let missing = Command::new("/nonexistent/xdg-open");
        launch(
            vec![missing, sh("exit 3"), sh("exit 0")],
            &[],
            LAUNCH_WINDOW,
        )
        .unwrap();
        let error = launch(
            vec![Command::new("/nonexistent/xdg-open"), sh("exit 3")],
            &[],
            LAUNCH_WINDOW,
        )
        .unwrap_err();
        assert_eq!(error.to_string(), "sh could not open it (exit status: 3)");
    }

    #[cfg(unix)]
    #[test]
    fn a_launcher_still_running_has_handed_off() {
        launch(vec![sh("sleep 30"), sh("exit 1")], &[], Duration::ZERO).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn the_launcher_gets_the_changed_environment() {
        let changes = [set("MEMRY_OS_OPEN_SET", "1"), remove("HOME")];
        launch(
            vec![sh(
                r#"test "$MEMRY_OS_OPEN_SET" = 1 && test -z "${HOME+set}""#,
            )],
            &changes,
            LAUNCH_WINDOW,
        )
        .unwrap();
    }
}

use super::*;

#[test]
fn the_path_is_what_follows_the_last_marker_past_rc_noise() {
    let stdout =
        format!("nvm: loaded\nsome rc banner\n{PATH_MARKER}/Users/me/.local/bin:/usr/bin\n");
    assert_eq!(
        parse_shell_path(&stdout),
        Some("/Users/me/.local/bin:/usr/bin")
    );
    assert_eq!(
        parse_shell_path(&format!("{PATH_MARKER}/usr/bin:/bin  \r\n")),
        Some("/usr/bin:/bin")
    );
    assert_eq!(parse_shell_path("/usr/bin:/bin\n"), None);
    assert_eq!(parse_shell_path(&format!("{PATH_MARKER}\n")), None);
}

#[cfg(unix)]
#[test]
fn resolved_entries_come_first_each_once() {
    let merge = |current: &str, resolved: &str| {
        merge_paths(OsStr::new(current), OsStr::new(resolved))
            .into_string()
            .unwrap()
    };
    assert_eq!(
        merge("/usr/bin:/bin", "/opt/homebrew/bin:/usr/bin"),
        "/opt/homebrew/bin:/usr/bin:/bin"
    );
    assert_eq!(merge("/usr/bin:/usr/bin", "/usr/bin"), "/usr/bin");
    // Entries compare as strings, as in Electron.
    assert_eq!(merge("/usr/bin/", "/usr/bin"), "/usr/bin:/usr/bin/");
    assert_eq!(merge("", "/opt/homebrew/bin"), "/opt/homebrew/bin");
    assert_eq!(merge("/usr/bin", ""), "/usr/bin");
}

/// `login-shell-path.test.ts:140,239`: a dev build starts no read, and with no read the CLIs
/// get the app's PATH at once.
#[tokio::test]
async fn without_a_packaged_start_the_clis_get_the_apps_path() {
    start(&tokio::runtime::Handle::current(), false);
    assert!(AUGMENTATION.get().is_none());
    assert_eq!(cli_path().await, app_path());
}

#[cfg(unix)]
mod shell {
    use std::os::unix::fs::PermissionsExt as _;
    use std::time::Instant;

    use super::*;

    /// A fake login shell running `body`, which records its arguments in `args`.
    fn shell(dir: &Path, body: &str) -> PathBuf {
        let path = dir.join("fake-sh");
        let args = dir.join("args");
        let script = format!(
            "#!/bin/sh\nPATH=/bin:/usr/bin\nprintf '%s\\n' \"$@\" > '{}'\n{body}\n",
            args.display()
        );
        std::fs::write(&path, script).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        path
    }

    #[tokio::test]
    async fn the_login_shell_path_goes_in_front_of_the_apps() {
        let dir = tempfile::tempdir().unwrap();
        // The rc chain prints noise, reads stdin (closed, so it gets EOF at once) and then the
        // probe's command runs with the PATH the rc chain built.
        let shell = shell(
            dir.path(),
            r#"echo 'rc banner'
cat > /dev/null
PATH=/opt/homebrew/bin:/usr/bin
eval "$2""#,
        );
        let merged = augmented_path(&shell, OsString::from("/usr/bin:/bin")).await;
        assert_eq!(merged, "/opt/homebrew/bin:/usr/bin:/bin");
        let args = std::fs::read_to_string(dir.path().join("args")).unwrap();
        assert_eq!(
            args,
            format!("-ilc\nprintf '%s\\n' \"{PATH_MARKER}$PATH\"\n"),
            "an interactive login shell runs only the probe's printf"
        );
    }

    /// What this thread logs, as `login-shell-path.test.ts:99-125` reads the logger's warnings.
    #[derive(Clone, Default)]
    struct Log(std::sync::Arc<std::sync::Mutex<Vec<u8>>>);

    impl std::io::Write for Log {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(bytes);
            Ok(bytes.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    impl Log {
        /// Takes what was logged so far.
        fn take(&self) -> String {
            String::from_utf8(std::mem::take(&mut *self.0.lock().unwrap())).unwrap()
        }
    }

    #[tokio::test]
    async fn a_shell_that_fails_or_prints_no_marker_leaves_the_apps_path() {
        let log = Log::default();
        let writer = log.clone();
        let subscriber = tracing_subscriber::fmt()
            .with_writer(move || writer.clone())
            .with_max_level(tracing::Level::WARN)
            .with_ansi(false)
            .finish();
        let _logging = tracing::subscriber::set_default(subscriber);
        let dir = tempfile::tempdir().unwrap();
        for (body, failure) in [
            ("exit 3", "status_3"),
            ("echo /opt/homebrew/bin:/usr/bin", "marker_missing"),
        ] {
            let shell = shell(dir.path(), body);
            let path = augmented_path(&shell, OsString::from("/usr/bin")).await;
            assert_eq!(path, "/usr/bin", "{body}");
            let logged = log.take();
            assert!(logged.contains(&format!("failure={failure}")), "{logged}");
        }
        let missing = dir.path().join("no-such-shell");
        assert_eq!(
            augmented_path(&missing, OsString::from("/usr/bin")).await,
            "/usr/bin"
        );
        let logged = log.take();
        assert!(logged.contains("failure=spawn_error"), "{logged}");
    }

    #[tokio::test]
    async fn a_shell_that_hangs_is_killed_at_the_timeout() {
        let dir = tempfile::tempdir().unwrap();
        let pid = dir.path().join("pid");
        let shell = shell(
            dir.path(),
            &format!(
                "trap '' TERM\necho $$ > '{}'\nexec sleep 600",
                pid.display()
            ),
        );
        let started = Instant::now();
        let path = augmented_path(&shell, OsString::from("/usr/bin")).await;
        // The probe gave up at the timeout with the fallback, and the shell is then killed.
        assert_eq!(path, "/usr/bin");
        assert!(started.elapsed() >= PROBE_TIMEOUT);
        let pid = std::fs::read_to_string(&pid).unwrap();
        let deadline = Instant::now() + Duration::from_secs(10);
        while running(pid.trim()) {
            assert!(Instant::now() < deadline, "the shell outlived the probe");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    /// Running and not a zombie: the killed shell may wait a while to be reaped.
    fn running(pid: &str) -> bool {
        let out = std::process::Command::new("ps")
            .args(["-o", "stat=", "-p", pid])
            .output()
            .unwrap();
        let stat = String::from_utf8_lossy(&out.stdout);
        let stat = stat.trim();
        !stat.is_empty() && !stat.starts_with('Z')
    }
}

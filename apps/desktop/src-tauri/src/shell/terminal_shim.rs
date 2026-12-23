//! Refreshes the `memrynote` terminal command shims once per launch, in the background of the
//! first vault open (#3552 design). Electron has no refresh: its shim ran the app with `--cli`
//! (`electron-final:src/main/cli/terminal-command.ts:156-177`), as ours does. This rewrites a shim
//! that names another binary (an Electron install elsewhere, Electron's Linux headless switches)
//! to the current template through
//! `memrynote_cli::shim::refresh`, which keeps Electron's safe-write rules (`O_NOFOLLOW`, marker
//! files only, mode 0755: `terminal-command.ts:227-250`) and only ever replaces an existing shim.
//! Electron rewrote a shim only on an explicit install (`terminal-command.ts:289-300`), so only a
//! packaged release copy refreshes ([`refresh_allowed`]): a dev, e2e, DMG or translocated copy
//! would point the user's command at a binary that goes away. A failure is logged with its path
//! and never blocks the open.

use std::io;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use memry_desktop::e2e::E2E_VAR;
use memry_desktop::session::Session;
use memrynote_cli::shim::{self, ShimOptions};

/// A copy may repoint the user's shims only when it is a release build outside an e2e run,
/// started from where it was installed: not from a mounted disk image (`/Volumes/...`, which
/// also skips a copy installed on an external volume) or a Gatekeeper App Translocation path.
pub fn refresh_allowed(release_build: bool, e2e_run: bool, exe: &Path) -> bool {
    let transient = exe.starts_with("/Volumes")
        || exe
            .components()
            .any(|part| part.as_os_str() == "AppTranslocation");
    release_build && !e2e_run && !transient
}

/// [`refresh_allowed`] for this process.
pub fn this_launch_may_refresh() -> bool {
    match std::env::current_exe() {
        Ok(exe) => refresh_allowed(
            !cfg!(debug_assertions),
            std::env::var_os(E2E_VAR).is_some(),
            &exe,
        ),
        Err(error) => {
            tracing::warn!(
                scope = "terminal_command",
                "the terminal command shims were not refreshed: {error}"
            );
            false
        }
    }
}

/// `options` gives the platform, launcher and candidate directories (`ShimOptions::current` in
/// the app); it is read only when the refresh runs.
pub fn register(
    session: &Session,
    options: impl Fn() -> io::Result<ShimOptions> + Send + Sync + 'static,
) {
    let refreshed = AtomicBool::new(false);
    session.on_background(
        "terminal-shim",
        Arc::new(move |_, cancel| {
            if cancel.is_cancelled() || refreshed.swap(true, Ordering::SeqCst) {
                return Ok(());
            }
            match options() {
                Ok(options) => {
                    for (path, error) in shim::refresh(&options) {
                        tracing::warn!(
                            scope = "terminal_command",
                            path = %path.display(),
                            "the terminal command shim was not refreshed: {error}"
                        );
                    }
                }
                Err(error) => tracing::warn!(
                    scope = "terminal_command",
                    "the terminal command shims were not refreshed: {error}"
                ),
            }
            Ok(())
        }),
    );
}

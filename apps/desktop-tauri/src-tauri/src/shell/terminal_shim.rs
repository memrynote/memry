//! Refreshes the `memrynote` terminal command shims once per launch, in the background of the
//! first vault open (#3552 design). Electron has no refresh: its shim ran the app with `--cli`
//! (`apps/desktop/src/main/cli/terminal-command.ts:156-177`). This rewrites such a legacy shim,
//! or one whose sidecar path moved with an update, to the current template through
//! `memrynote_cli::shim::refresh`, which keeps Electron's safe-write rules (`O_EXCL|O_NOFOLLOW`,
//! marker files only, mode 0755: `terminal-command.ts:227-250`). A failure is logged with its
//! path and never blocks the open.

use std::io;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use memry_desktop::session::Session;
use memrynote_cli::shim::{self, ShimOptions};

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

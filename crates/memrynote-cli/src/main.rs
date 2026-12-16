//! The `memrynote-cli` binary: the command line with no app around it, for this crate's tests and
//! `scripts/cli-bench.mjs`. Releases do not ship it: the terminal command runs the app binary
//! with `--cli` (`shim`, #7590).

fn main() {
    let args = std::env::args_os()
        .skip(1)
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect();
    // A release build is what the installers ship; only a `dev` device profile tells them apart.
    // With no app around it, `version` prints the crate's version.
    let deps = memrynote_cli::CliDeps::from_env(
        &memry_desktop::launch_env::LaunchEnv::from_process(),
        !cfg!(debug_assertions),
        env!("CARGO_PKG_VERSION"),
    );
    std::process::exit(memrynote_cli::run_process(args, &deps));
}

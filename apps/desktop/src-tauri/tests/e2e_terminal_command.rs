//! Under an open e2e gate the terminal command touches only the directories a spec set, never the
//! host's PATH directories (#3552, `src/e2e/terminal_command.rs`).

use memry_tauri::e2e::terminal_command::TerminalCommandDirs;
use memrynote_cli::shim;

#[test]
fn an_e2e_run_without_dirs_has_no_shim_options() {
    let error = TerminalCommandDirs::default()
        .options()
        .expect_err("no directories set");

    assert!(
        error.to_string().contains("e2e_terminal_command_dirs"),
        "{error}"
    );
}

#[test]
fn an_e2e_install_writes_only_into_the_set_directory() {
    let temp = tempfile::tempdir().expect("tempdir");
    let bin = temp.path().join("bin");
    let dirs = TerminalCommandDirs::default();
    dirs.set(vec![bin.clone()]);
    let options = dirs.options().expect("options");

    let status = shim::install(&options).expect("install");

    assert_eq!(options.bin_dirs, std::slice::from_ref(&bin));
    assert!(status.installed);
    assert_eq!(status.bin_dir, bin);
    assert!(status.shim_path.starts_with(&bin), "{:?}", status.shim_path);
}

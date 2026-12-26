//! A GUI-subsystem launch from `cmd.exe` (a legacy `memrynote.cmd` shim running the release
//! `Memrynote.exe --cli`) keeps `> file` and `| findstr` after the console attach (#7491).
//!
//! The release app is GUI-subsystem and a test binary is console-subsystem, so the test runs a
//! copy of this test binary with the PE subsystem field set to GUI, the field
//! `windows_subsystem = "windows"` sets at link time. `cmd.exe` starts it the way it starts a
//! shim's target: inherited handles, no `STARTF_USESTDHANDLES`.
#![cfg(windows)]

use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

use memrynote_cli::console::attach_parent_console;

/// Set only in the GUI copy, where `gui_child` does its work.
const CHILD_ENV: &str = "MEMRY_TEST_GUI_CONSOLE_CHILD";
const OUT_MARK: &str = "gui-child-stdout-7491";
const ERR_MARK: &str = "gui-child-stderr-7491";
const CHILD_EXIT: i32 = 7;
/// A console for `cmd.exe` without a window on a developer's screen.
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
/// The `IMAGE_SUBSYSTEM_WINDOWS_GUI` value of the PE optional header's Subsystem field.
const SUBSYSTEM_GUI: u16 = 2;

/// The work of the GUI copy: what `main.rs` does before a `--cli` command prints.
#[test]
fn gui_child() {
    if std::env::var_os(CHILD_ENV).is_none() {
        return;
    }
    attach_parent_console();
    println!("{OUT_MARK}");
    eprintln!("{ERR_MARK}");
    std::process::exit(CHILD_EXIT);
}

/// A copy of this test binary beside it (same DLL search path) with the GUI subsystem.
struct GuiCopy(PathBuf);

impl GuiCopy {
    fn new(test: &str) -> Self {
        let exe = std::env::current_exe().unwrap();
        let mut image = std::fs::read(&exe).unwrap();
        let pe = u32::from_le_bytes(image[0x3c..0x40].try_into().unwrap()) as usize;
        assert_eq!(&image[pe..pe + 4], b"PE\0\0", "a PE image");
        // Signature (4) + COFF header (20) + the Subsystem offset in the optional header (68),
        // the same for PE32 and PE32+.
        let field = pe + 4 + 20 + 68;
        image[field..field + 2].copy_from_slice(&SUBSYSTEM_GUI.to_le_bytes());
        let copy = exe.with_file_name(format!(
            "{}-gui-{test}-{}.exe",
            exe.file_stem().unwrap().to_string_lossy(),
            std::process::id()
        ));
        std::fs::write(&copy, image).unwrap();
        Self(copy)
    }
}

impl Drop for GuiCopy {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// Runs `line` from a batch file under `cmd.exe`, the way a shim runs from a terminal.
fn run_batch(dir: &Path, line: &str) -> Output {
    let batch = dir.join("run.cmd");
    std::fs::write(
        &batch,
        format!("@echo off\r\n{line}\r\nexit /b %ERRORLEVEL%\r\n"),
    )
    .unwrap();
    Command::new("cmd.exe")
        .arg("/d")
        .arg("/c")
        .arg(&batch)
        .env(CHILD_ENV, "1")
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .unwrap()
}

fn child_line(copy: &GuiCopy) -> String {
    format!(
        "\"{}\" --exact gui_child --nocapture --test-threads=1",
        copy.0.display()
    )
}

#[test]
fn redirected_output_reaches_the_files_and_the_exit_code_the_shell() {
    let copy = GuiCopy::new("redirect");
    let dir = tempfile::tempdir().unwrap();
    let out = dir.path().join("out.txt");
    let err = dir.path().join("err.txt");
    let output = run_batch(
        dir.path(),
        &format!(
            "{} > \"{}\" 2> \"{}\"",
            child_line(&copy),
            out.display(),
            err.display()
        ),
    );
    let out = std::fs::read_to_string(&out).unwrap();
    let err = std::fs::read_to_string(&err).unwrap();
    assert!(out.contains(OUT_MARK), "stdout file: {out:?}");
    assert!(err.contains(ERR_MARK), "stderr file: {err:?}");
    assert_eq!(output.status.code(), Some(CHILD_EXIT), "%ERRORLEVEL%");
}

#[test]
fn piped_output_reaches_the_next_command() {
    let copy = GuiCopy::new("pipe");
    let dir = tempfile::tempdir().unwrap();
    let output = run_batch(
        dir.path(),
        &format!("{} | findstr {OUT_MARK}", child_line(&copy)),
    );
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(stdout.contains(OUT_MARK), "findstr output: {stdout:?}");
    assert_eq!(output.status.code(), Some(0), "findstr found the line");
}

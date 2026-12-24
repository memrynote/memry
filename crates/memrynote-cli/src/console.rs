//! The console of a `--cli` launch of the app binary on Windows.
//!
//! A release `Memrynote.exe` is a GUI-subsystem binary (`windows_subsystem = "windows"`), so
//! Windows gives it no console and no standard handles unless the caller redirected them. The
//! `memrynote.cmd` shim runs it from a terminal, where its output must reach that terminal. A batch
//! file waits for the GUI program it starts, so the prompt returns after the command's output and
//! `%ERRORLEVEL%` is its exit code.

/// Attaches the parent's console and points stdout and stderr at it when they have no handle.
/// A redirected handle (a pipe, a file, `NUL`) is kept. Rust's std reads the handle at each
/// write, so this runs before the first line is printed. No-op elsewhere.
pub fn attach_parent_console() {
    #[cfg(windows)]
    windows::attach();
}

#[cfg(windows)]
mod windows {
    use std::os::windows::io::IntoRawHandle;

    use windows_sys::Win32::Foundation::{HANDLE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Console::{
        ATTACH_PARENT_PROCESS, AttachConsole, CONSOLE_MODE, GetConsoleMode, GetStdHandle,
        STD_ERROR_HANDLE, STD_HANDLE, STD_OUTPUT_HANDLE, SetStdHandle,
    };

    const STREAMS: [STD_HANDLE; 2] = [STD_OUTPUT_HANDLE, STD_ERROR_HANDLE];

    pub fn attach() {
        // Read before the attach: `cmd.exe` hands `> file` and `| cmd` to a GUI child as
        // inherited standard handles, and AttachConsole points those at the console (#7491).
        let inherited = STREAMS.map(std_handle);
        // SAFETY: plain Win32 calls with constant arguments. AttachConsole fails without a
        // parent console (a launch from Explorer); output then has nowhere to go, as before.
        if unsafe { AttachConsole(ATTACH_PARENT_PROCESS) } == 0 {
            return;
        }
        for (which, inherited) in STREAMS.into_iter().zip(inherited) {
            match inherited.filter(|handle| !is_console(*handle)) {
                // SAFETY: `handle` is the process's own inherited standard handle, still open.
                Some(handle) => unsafe {
                    SetStdHandle(which, handle);
                },
                None => point_at_console(which),
            }
        }
    }

    fn std_handle(which: STD_HANDLE) -> Option<HANDLE> {
        // SAFETY: GetStdHandle only reads the process's standard handle table.
        let handle: HANDLE = unsafe { GetStdHandle(which) };
        (!handle.is_null() && handle != INVALID_HANDLE_VALUE).then_some(handle)
    }

    /// Whether `handle` is a handle of the console this process is attached to.
    fn is_console(handle: HANDLE) -> bool {
        let mut mode: CONSOLE_MODE = 0;
        // SAFETY: `mode` is a valid out pointer; a handle that is not a console fails the call.
        unsafe { GetConsoleMode(handle, &mut mode) != 0 }
    }

    fn point_at_console(which: STD_HANDLE) {
        if std_handle(which).is_some() {
            return;
        }
        let console = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open("CONOUT$");
        if let Ok(console) = console {
            // The handle lives as long as the process: the std handle table owns it now.
            let handle = console.into_raw_handle() as HANDLE;
            // SAFETY: `handle` is an open console handle this process owns.
            unsafe { SetStdHandle(which, handle) };
        }
    }
}

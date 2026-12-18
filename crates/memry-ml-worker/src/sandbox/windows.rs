//! Windows zero-capability AppContainer + hardened Job Object confinement for the PDF worker
//! (#4655).
//!
//! Spawns the PDF worker suspended with `STARTUPINFOEXW`:
//! - `PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES`: zero-capability AppContainer SID
//!   (`MemryNote.PdfWorker`), enforcing kernel default-deny on user/vault filesystem reads and
//!   writes and all network sockets.
//! - `PROC_THREAD_ATTRIBUTE_HANDLE_LIST`: restricts inherited handles strictly to the child's
//!   stdin/stdout/stderr pipe ends.
//! - Hardened Job Object assigned before `ResumeThread`: `KILL_ON_JOB_CLOSE`,
//!   `ACTIVE_PROCESS = 1` (prevents child spawning), `DIE_ON_UNHANDLED_EXCEPTION`, and all
//!   `JOB_OBJECT_UILIMIT_*` flags.
//!
//! Any failure terminates the suspended child and returns an error (fail-closed).

use std::ffi::{OsStr, OsString, c_void};
use std::fs::File;
use std::io;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::os::windows::process::ExitStatusExt;
use std::path::Path;
use std::process::ExitStatus;
use std::ptr;

use windows::Win32::Foundation::{
    CloseHandle, ERROR_ACCESS_DENIED, ERROR_ALREADY_EXISTS, ERROR_SUCCESS, HANDLE,
    HANDLE_FLAG_INHERIT, HLOCAL, LocalFree, SetHandleInformation, WAIT_OBJECT_0,
};
use windows::Win32::Security::Authorization::{
    EXPLICIT_ACCESS_W, GRANT_ACCESS, GetNamedSecurityInfoW, SE_FILE_OBJECT, SetEntriesInAclW,
    SetNamedSecurityInfoW, TRUSTEE_IS_SID, TRUSTEE_IS_UNKNOWN, TRUSTEE_W,
};
use windows::Win32::Security::Isolation::{
    CreateAppContainerProfile, DeriveAppContainerSidFromAppContainerName,
};
use windows::Win32::Security::{
    ACL, DACL_SECURITY_INFORMATION, FreeSid, GetTokenInformation, NO_INHERITANCE,
    PSECURITY_DESCRIPTOR, PSID, SECURITY_CAPABILITIES, SUB_CONTAINERS_AND_OBJECTS_INHERIT,
    TOKEN_QUERY, TokenIsAppContainer,
};
use windows::Win32::Storage::FileSystem::{FILE_GENERIC_EXECUTE, FILE_GENERIC_READ};
use windows::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_ACTIVE_PROCESS,
    JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    JOB_OBJECT_UILIMIT_DESKTOP, JOB_OBJECT_UILIMIT_DISPLAYSETTINGS, JOB_OBJECT_UILIMIT_EXITWINDOWS,
    JOB_OBJECT_UILIMIT_GLOBALATOMS, JOB_OBJECT_UILIMIT_HANDLES, JOB_OBJECT_UILIMIT_READCLIPBOARD,
    JOB_OBJECT_UILIMIT_SYSTEMPARAMETERS, JOB_OBJECT_UILIMIT_WRITECLIPBOARD,
    JOBOBJECT_BASIC_UI_RESTRICTIONS, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JobObjectBasicUIRestrictions, JobObjectExtendedLimitInformation, SetInformationJobObject,
};
use windows::Win32::System::Pipes::CreatePipe;
use windows::Win32::System::Threading::{
    CREATE_NO_WINDOW, CREATE_SUSPENDED, CREATE_UNICODE_ENVIRONMENT, CreateProcessW,
    DeleteProcThreadAttributeList, EXTENDED_STARTUPINFO_PRESENT, GetCurrentProcess,
    GetExitCodeProcess, INFINITE, InitializeProcThreadAttributeList, LPPROC_THREAD_ATTRIBUTE_LIST,
    OpenProcessToken, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
    PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, PROCESS_INFORMATION, ResumeThread,
    STARTF_USESTDHANDLES, STARTUPINFOEXW, TerminateProcess, UpdateProcThreadAttribute,
    WaitForSingleObject,
};
use windows::core::{PCWSTR, PWSTR};

const APP_CONTAINER_NAME: &str = "MemryNote.PdfWorker";
const APP_CONTAINER_DISPLAY: &str = "MemryNote PDF Worker";
const APP_CONTAINER_DESC: &str = "Sandboxed PDF parsing worker";

/// Live confined child process and its dedicated hardened Job Object.
pub struct WindowsConfinedChild {
    process: OwnedHandle,
    _job: OwnedHandle,
    pid: u32,
}

impl WindowsConfinedChild {
    pub fn id(&self) -> u32 {
        self.pid
    }

    pub fn raw_process_handle(&self) -> *mut c_void {
        self.process.as_raw_handle()
    }

    pub fn kill(&mut self) -> io::Result<()> {
        // SAFETY: `self.process` is a valid open process handle.
        unsafe { TerminateProcess(HANDLE(self.process.as_raw_handle()), 1) }
            .map_err(io::Error::other)
    }

    pub fn try_wait(&mut self) -> io::Result<Option<ExitStatus>> {
        let handle = HANDLE(self.process.as_raw_handle());
        // SAFETY: zero-timeout wait checks whether the process has exited.
        if unsafe { WaitForSingleObject(handle, 0) } != WAIT_OBJECT_0 {
            return Ok(None);
        }
        let mut code = 0u32;
        // SAFETY: `handle` has exited and is still open.
        unsafe { GetExitCodeProcess(handle, &mut code) }.map_err(io::Error::other)?;
        Ok(Some(ExitStatus::from_raw(code)))
    }

    pub fn wait(&mut self) -> io::Result<ExitStatus> {
        let handle = HANDLE(self.process.as_raw_handle());
        // SAFETY: waits until `self.process` exits.
        if unsafe { WaitForSingleObject(handle, INFINITE) } != WAIT_OBJECT_0 {
            return Err(io::Error::other(
                "WaitForSingleObject did not return WAIT_OBJECT_0",
            ));
        }
        let mut code = 0u32;
        // SAFETY: `handle` has exited and is still open.
        unsafe { GetExitCodeProcess(handle, &mut code) }.map_err(io::Error::other)?;
        Ok(ExitStatus::from_raw(code))
    }
}

/// Verifies from inside the child process that it is running in an AppContainer token.
/// Fail-closed if `--sandbox` is invoked outside an AppContainer.
pub fn verify_in_app_container() -> Result<(), String> {
    let mut token = HANDLE::default();
    // SAFETY: opens the current process's access token for querying.
    unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) }
        .map_err(|error| format!("OpenProcessToken failed: {error}"))?;
    let mut is_app_container: u32 = 0;
    let mut ret_len: u32 = 0;
    // SAFETY: `is_app_container` is a 4-byte buffer matching `TokenIsAppContainer`.
    let query = unsafe {
        GetTokenInformation(
            token,
            TokenIsAppContainer,
            Some(ptr::from_mut(&mut is_app_container).cast()),
            std::mem::size_of::<u32>() as u32,
            &mut ret_len,
        )
    };
    // SAFETY: `token` was opened above.
    let _ = unsafe { CloseHandle(token) };
    query.map_err(|error| format!("GetTokenInformation(TokenIsAppContainer) failed: {error}"))?;
    if is_app_container == 0 {
        return Err("process is not running inside a Windows AppContainer".into());
    }
    Ok(())
}

/// Spawns `program` with `args` inside a zero-capability AppContainer and hardened Job Object.
/// Returns the child handle and `(stdin, stdout, stderr)` parent pipe ends.
pub fn spawn_confined(
    program: &Path,
    args: &[OsString],
    pdfium_dir: &Path,
    inherited_env: &[(&str, OsString)],
) -> io::Result<(WindowsConfinedChild, File, File, File)> {
    let sid = ensure_app_container_sid()?;
    grant_read_execute(program, sid.0);
    if pdfium_dir.exists() {
        grant_read_execute(pdfium_dir, sid.0);
    }

    let (stdin_r, stdin_w) = create_pipe(true)?;
    let (stdout_r, stdout_w) = create_pipe(false)?;
    let (stderr_r, stderr_w) = create_pipe(false)?;

    let child_handles = [
        HANDLE(stdin_r.as_raw_handle()),
        HANDLE(stdout_w.as_raw_handle()),
        HANDLE(stderr_w.as_raw_handle()),
    ];
    let mut capabilities = SECURITY_CAPABILITIES {
        AppContainerSid: sid.0,
        Capabilities: ptr::null_mut(),
        CapabilityCount: 0,
        Reserved: 0,
    };

    let mut attr_list = ProcThreadAttrList::new(2)?;
    attr_list.update(
        PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES as usize,
        ptr::from_mut(&mut capabilities).cast(),
        std::mem::size_of::<SECURITY_CAPABILITIES>(),
    )?;
    attr_list.update(
        PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
        child_handles.as_ptr().cast(),
        std::mem::size_of_val(&child_handles),
    )?;

    let mut si = STARTUPINFOEXW::default();
    si.StartupInfo.cb = std::mem::size_of::<STARTUPINFOEXW>() as u32;
    si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    si.StartupInfo.hStdInput = child_handles[0];
    si.StartupInfo.hStdOutput = child_handles[1];
    si.StartupInfo.hStdError = child_handles[2];
    si.lpAttributeList = attr_list.as_raw();

    let app_w = to_wide(program.as_os_str());
    let mut cmdline_w = build_command_line(program, args);
    let env_w = build_env_block(inherited_env);
    let cwd_w = program
        .parent()
        .filter(|dir| !dir.as_os_str().is_empty())
        .map(|dir| to_wide(dir.as_os_str()));

    let mut pi = PROCESS_INFORMATION::default();
    let flags = EXTENDED_STARTUPINFO_PRESENT
        | CREATE_NO_WINDOW
        | CREATE_SUSPENDED
        | CREATE_UNICODE_ENVIRONMENT;

    // SAFETY: all wide strings, `env_w`, `si`, and `attr_list` stay alive across `CreateProcessW`.
    let created = unsafe {
        CreateProcessW(
            PCWSTR(app_w.as_ptr()),
            Some(PWSTR(cmdline_w.as_mut_ptr())),
            None,
            None,
            true,
            flags,
            Some(env_w.as_ptr().cast()),
            cwd_w
                .as_ref()
                .map_or(PCWSTR::null(), |w| PCWSTR(w.as_ptr())),
            ptr::from_ref(&si.StartupInfo),
            &mut pi,
        )
    };
    // Close child ends of the pipes in the parent immediately, whether spawn succeeded or failed.
    drop(stdin_r);
    drop(stdout_w);
    drop(stderr_w);
    created.map_err(io::Error::other)?;

    // SAFETY: `CreateProcessW` succeeded and returned owned process and primary thread handles.
    let process = unsafe { OwnedHandle::from_raw_handle(pi.hProcess.0) };
    // SAFETY: same as above.
    let thread = unsafe { OwnedHandle::from_raw_handle(pi.hThread.0) };

    let job = match create_and_assign_hardened_job(HANDLE(process.as_raw_handle())) {
        Ok(job) => job,
        Err(error) => {
            // SAFETY: fail-closed termination of the suspended child before returning error.
            let _ = unsafe { TerminateProcess(HANDLE(process.as_raw_handle()), 4) };
            return Err(error);
        }
    };

    // SAFETY: resumes the suspended child's primary thread after job confinement is active.
    if unsafe { ResumeThread(HANDLE(thread.as_raw_handle())) } == u32::MAX {
        let error = io::Error::last_os_error();
        // SAFETY: fail-closed termination if resuming fails.
        let _ = unsafe { TerminateProcess(HANDLE(process.as_raw_handle()), 4) };
        return Err(error);
    }
    drop(thread);

    let child = WindowsConfinedChild {
        process,
        _job: job,
        pid: pi.dwProcessId,
    };
    // SAFETY: `stdin_w`, `stdout_r`, and `stderr_r` are valid owned pipe handles.
    let stdin = File::from(stdin_w);
    let stdout = File::from(stdout_r);
    let stderr = File::from(stderr_r);
    Ok((child, stdin, stdout, stderr))
}

struct AppContainerSid(PSID);

impl Drop for AppContainerSid {
    fn drop(&mut self) {
        if !self.0.0.is_null() {
            // SAFETY: SID was allocated by `CreateAppContainerProfile` or
            // `DeriveAppContainerSidFromAppContainerName`.
            unsafe { FreeSid(self.0) };
        }
    }
}

fn ensure_app_container_sid() -> io::Result<AppContainerSid> {
    let name = to_wide(OsStr::new(APP_CONTAINER_NAME));
    let display = to_wide(OsStr::new(APP_CONTAINER_DISPLAY));
    let desc = to_wide(OsStr::new(APP_CONTAINER_DESC));
    // SAFETY: all wide strings are NUL-terminated; zero capabilities passed (`None`).
    match unsafe {
        CreateAppContainerProfile(
            PCWSTR(name.as_ptr()),
            PCWSTR(display.as_ptr()),
            PCWSTR(desc.as_ptr()),
            None,
        )
    } {
        Ok(sid) => Ok(AppContainerSid(sid)),
        Err(error) if error.code() == ERROR_ALREADY_EXISTS.to_hresult() => {
            // SAFETY: `name` is NUL-terminated.
            let sid = unsafe { DeriveAppContainerSidFromAppContainerName(PCWSTR(name.as_ptr())) }
                .map_err(io::Error::other)?;
            Ok(AppContainerSid(sid))
        }
        Err(error) => Err(io::Error::other(error)),
    }
}

/// Grants `FILE_GENERIC_READ | FILE_GENERIC_EXECUTE` on `path` (worker exe or `pdfium_dir` only,
/// never user files) to the AppContainer SID so dev/CI/per-user install directories can launch the
/// AppContainer binary and load `pdfium.dll`. Ignores `ERROR_ACCESS_DENIED` on read-only system
/// install dirs where `ALL APPLICATION PACKAGES` already grants RX.
fn grant_read_execute(path: &Path, sid: PSID) {
    let wide = to_wide(path.as_os_str());
    let mut old_dacl: *mut ACL = ptr::null_mut();
    let mut sd = PSECURITY_DESCRIPTOR::default();
    // SAFETY: reads existing DACL from `path`.
    let rc = unsafe {
        GetNamedSecurityInfoW(
            PCWSTR(wide.as_ptr()),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            None,
            None,
            Some(&mut old_dacl),
            None,
            &mut sd,
        )
    };
    if rc != ERROR_SUCCESS {
        if rc != ERROR_ACCESS_DENIED {
            tracing::debug!(
                scope = "MlWorker",
                path = %path.display(),
                code = rc.0,
                "GetNamedSecurityInfoW failed"
            );
        }
        return;
    }

    let ea = EXPLICIT_ACCESS_W {
        grfAccessPermissions: (FILE_GENERIC_READ | FILE_GENERIC_EXECUTE).0,
        grfAccessMode: GRANT_ACCESS,
        grfInheritance: if path.is_dir() {
            SUB_CONTAINERS_AND_OBJECTS_INHERIT
        } else {
            NO_INHERITANCE
        },
        Trustee: TRUSTEE_W {
            pMultipleTrustee: ptr::null_mut(),
            MultipleTrusteeOperation: Default::default(),
            TrusteeForm: TRUSTEE_IS_SID,
            TrusteeType: TRUSTEE_IS_UNKNOWN,
            ptstrName: PWSTR(sid.0.cast()),
        },
    };
    let mut new_dacl: *mut ACL = ptr::null_mut();
    // SAFETY: merges `ea` into `old_dacl` to produce `new_dacl`.
    let merged = unsafe { SetEntriesInAclW(Some(&[ea]), Some(old_dacl), &mut new_dacl) };
    if merged == ERROR_SUCCESS {
        // SAFETY: applies `new_dacl` to `path`.
        let set_rc = unsafe {
            SetNamedSecurityInfoW(
                PCWSTR(wide.as_ptr()),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION,
                None,
                None,
                Some(new_dacl),
                None,
            )
        };
        if set_rc != ERROR_SUCCESS && set_rc != ERROR_ACCESS_DENIED {
            tracing::debug!(
                scope = "MlWorker",
                path = %path.display(),
                code = set_rc.0,
                "SetNamedSecurityInfoW failed"
            );
        }
        // SAFETY: `new_dacl` was allocated by `SetEntriesInAclW`.
        unsafe { LocalFree(Some(HLOCAL(new_dacl.cast()))) };
    }
    if !sd.0.is_null() {
        // SAFETY: `sd` was allocated by `GetNamedSecurityInfoW`.
        unsafe { LocalFree(Some(HLOCAL(sd.0))) };
    }
}

fn create_and_assign_hardened_job(process: HANDLE) -> io::Result<OwnedHandle> {
    // SAFETY: creates an anonymous Job Object owned by this process.
    let job = unsafe { CreateJobObjectW(None, PCWSTR::null()) }.map_err(io::Error::other)?;
    // SAFETY: `job` is a freshly created valid handle.
    let job = unsafe { OwnedHandle::from_raw_handle(job.0) };
    let raw = HANDLE(job.as_raw_handle());

    let mut ext = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    ext.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        | JOB_OBJECT_LIMIT_ACTIVE_PROCESS
        | JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION;
    ext.BasicLimitInformation.ActiveProcessLimit = 1;
    // SAFETY: `ext` matches `JobObjectExtendedLimitInformation`.
    unsafe {
        SetInformationJobObject(
            raw,
            JobObjectExtendedLimitInformation,
            ptr::from_ref(&ext).cast(),
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        )
    }
    .map_err(io::Error::other)?;

    let ui = JOBOBJECT_BASIC_UI_RESTRICTIONS {
        UIRestrictionsClass: JOB_OBJECT_UILIMIT_DESKTOP
            | JOB_OBJECT_UILIMIT_DISPLAYSETTINGS
            | JOB_OBJECT_UILIMIT_EXITWINDOWS
            | JOB_OBJECT_UILIMIT_GLOBALATOMS
            | JOB_OBJECT_UILIMIT_HANDLES
            | JOB_OBJECT_UILIMIT_READCLIPBOARD
            | JOB_OBJECT_UILIMIT_SYSTEMPARAMETERS
            | JOB_OBJECT_UILIMIT_WRITECLIPBOARD,
    };
    // SAFETY: `ui` matches `JobObjectBasicUIRestrictions`.
    unsafe {
        SetInformationJobObject(
            raw,
            JobObjectBasicUIRestrictions,
            ptr::from_ref(&ui).cast(),
            std::mem::size_of::<JOBOBJECT_BASIC_UI_RESTRICTIONS>() as u32,
        )
    }
    .map_err(io::Error::other)?;

    // SAFETY: assigns the suspended child process to the hardened job.
    unsafe { AssignProcessToJobObject(raw, process) }.map_err(io::Error::other)?;
    Ok(job)
}

/// Creates a pipe pair and marks only the child end (`inherit_read` ? read : write) inheritable.
fn create_pipe(inherit_read: bool) -> io::Result<(OwnedHandle, OwnedHandle)> {
    let mut read = HANDLE::default();
    let mut write = HANDLE::default();
    // SAFETY: creates an anonymous pipe pair.
    unsafe { CreatePipe(&mut read, &mut write, None, 0) }.map_err(io::Error::other)?;
    // SAFETY: both handles were just created by `CreatePipe`.
    let read_owned = unsafe { OwnedHandle::from_raw_handle(read.0) };
    // SAFETY: both handles were just created by `CreatePipe`.
    let write_owned = unsafe { OwnedHandle::from_raw_handle(write.0) };

    let child_end = if inherit_read {
        HANDLE(read_owned.as_raw_handle())
    } else {
        HANDLE(write_owned.as_raw_handle())
    };
    // SAFETY: marks only the child's pipe end as inheritable.
    unsafe { SetHandleInformation(child_end, HANDLE_FLAG_INHERIT.0, HANDLE_FLAG_INHERIT) }
        .map_err(io::Error::other)?;
    Ok((read_owned, write_owned))
}

struct ProcThreadAttrList {
    buf: Vec<u8>,
}

impl ProcThreadAttrList {
    fn new(count: u32) -> io::Result<Self> {
        let mut size = 0usize;
        // SAFETY: size query call; expected to return ERROR_INSUFFICIENT_BUFFER and populate `size`.
        let _ = unsafe { InitializeProcThreadAttributeList(None, count, None, &mut size) };
        if size == 0 {
            return Err(io::Error::last_os_error());
        }
        let mut buf = vec![0u8; size];
        let raw = LPPROC_THREAD_ATTRIBUTE_LIST(buf.as_mut_ptr().cast());
        // SAFETY: `buf` has the exact size requested by Windows.
        unsafe { InitializeProcThreadAttributeList(Some(raw), count, None, &mut size) }
            .map_err(io::Error::other)?;
        Ok(Self { buf })
    }

    fn as_raw(&mut self) -> LPPROC_THREAD_ATTRIBUTE_LIST {
        LPPROC_THREAD_ATTRIBUTE_LIST(self.buf.as_mut_ptr().cast())
    }

    fn update(&mut self, attribute: usize, value: *const c_void, size: usize) -> io::Result<()> {
        let raw = self.as_raw();
        // SAFETY: `raw` is initialized and `value` points to `size` valid bytes that outlive the
        // `CreateProcessW` call.
        unsafe { UpdateProcThreadAttribute(raw, 0, attribute, Some(value), size, None, None) }
            .map_err(io::Error::other)
    }
}

impl Drop for ProcThreadAttrList {
    fn drop(&mut self) {
        // SAFETY: `self.buf` was initialized by `InitializeProcThreadAttributeList`.
        unsafe { DeleteProcThreadAttributeList(self.as_raw()) };
    }
}

fn to_wide(s: &OsStr) -> Vec<u16> {
    s.encode_wide().chain(std::iter::once(0)).collect()
}

fn build_command_line(program: &Path, args: &[OsString]) -> Vec<u16> {
    let mut out = Vec::new();
    push_quoted_arg(&mut out, program.as_os_str());
    for arg in args {
        out.push(b' ' as u16);
        push_quoted_arg(&mut out, arg);
    }
    out.push(0);
    out
}

fn push_quoted_arg(out: &mut Vec<u16>, arg: &OsStr) {
    let units: Vec<u16> = arg.encode_wide().collect();
    let needs_quotes = units.is_empty()
        || units
            .iter()
            .any(|&c| c == b' ' as u16 || c == b'\t' as u16 || c == b'"' as u16);
    if !needs_quotes {
        out.extend_from_slice(&units);
        return;
    }
    out.push(b'"' as u16);
    let mut backslashes = 0usize;
    for c in units {
        if c == b'\\' as u16 {
            backslashes += 1;
        } else if c == b'"' as u16 {
            for _ in 0..(backslashes * 2 + 1) {
                out.push(b'\\' as u16);
            }
            out.push(b'"' as u16);
            backslashes = 0;
        } else {
            for _ in 0..backslashes {
                out.push(b'\\' as u16);
            }
            backslashes = 0;
            out.push(c);
        }
    }
    for _ in 0..(backslashes * 2) {
        out.push(b'\\' as u16);
    }
    out.push(b'"' as u16);
}

fn build_env_block(vars: &[(&str, OsString)]) -> Vec<u16> {
    let mut out = Vec::new();
    for (key, value) in vars {
        out.extend(key.encode_utf16());
        out.push(b'=' as u16);
        out.extend(value.encode_wide());
        out.push(0);
    }
    if out.is_empty() {
        out.push(0);
    }
    out.push(0);
    out
}

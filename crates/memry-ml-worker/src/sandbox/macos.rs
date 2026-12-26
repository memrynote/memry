//! macOS Seatbelt (`sandbox_init_with_parameters`) confinement for the PDF worker (#4655).
//!
//! Default-deny profile: allows reading only system runtime libraries, fonts, the worker binary,
//! and `pdfium_dir`. Denies all user/vault filesystem reads, all writes (except `/dev/null`),
//! all network sockets, and all process creation.

use std::ffi::{CStr, CString};
use std::os::unix::ffi::OsStrExt;
use std::path::Path;
use std::ptr;

const PROFILE: &str = r#"(version 1)
(deny default)
(allow process-info-pidinfo (target self))
(allow sysctl-read)
(allow file-read-metadata)
(allow file-read* file-map-executable
    (subpath "/usr/lib")
    (subpath "/System/Library")
    (subpath "/Library/Apple/System/Library")
    (subpath "/System/Volumes/Preboot/Cryptexes/OS/System/Library")
    (subpath "/System/Volumes/Preboot/Cryptexes/OS/usr/lib")
    (literal (param "WORKER_BIN"))
    (subpath (param "PDFIUM_DIR")))
(allow file-read*
    (subpath "/Library/Fonts")
    (subpath "/private/var/db/timezone")
    (subpath "/usr/share/zoneinfo")
    (literal "/dev/null")
    (literal "/dev/urandom")
    (literal "/dev/random"))
(allow file-write-data
    (literal "/dev/null"))
"#;

unsafe extern "C" {
    fn sandbox_init_with_parameters(
        profile: *const libc::c_char,
        flags: u64,
        parameters: *const *const libc::c_char,
        errorbuf: *mut *mut libc::c_char,
    ) -> libc::c_int;
    fn sandbox_free_error(errorbuf: *mut libc::c_char);
}

pub fn apply(pdfium_dir: &Path) -> Result<(), String> {
    let canonical_pdfium = std::fs::canonicalize(pdfium_dir).map_err(|error| {
        format!(
            "cannot canonicalize pdfium dir {}: {error}",
            pdfium_dir.display()
        )
    })?;
    let exe = std::env::current_exe()
        .and_then(std::fs::canonicalize)
        .map_err(|error| format!("cannot canonicalize worker binary: {error}"))?;

    let profile = CString::new(PROFILE).map_err(|error| error.to_string())?;
    let k_pdfium = CString::new("PDFIUM_DIR").map_err(|error| error.to_string())?;
    let v_pdfium = CString::new(canonical_pdfium.as_os_str().as_bytes())
        .map_err(|_| "pdfium dir path contains NUL byte".to_owned())?;
    let k_worker = CString::new("WORKER_BIN").map_err(|error| error.to_string())?;
    let v_worker = CString::new(exe.as_os_str().as_bytes())
        .map_err(|_| "worker binary path contains NUL byte".to_owned())?;

    let params: [*const libc::c_char; 5] = [
        k_pdfium.as_ptr(),
        v_pdfium.as_ptr(),
        k_worker.as_ptr(),
        v_worker.as_ptr(),
        ptr::null(),
    ];
    let mut errorbuf: *mut libc::c_char = ptr::null_mut();

    // SAFETY: `profile` and all `params` strings are valid NUL-terminated C strings for the call;
    // `flags = 0` passes an inline SBPL profile; `errorbuf` is freed below if non-null.
    let rc = unsafe {
        sandbox_init_with_parameters(profile.as_ptr(), 0, params.as_ptr(), &mut errorbuf)
    };
    if rc == 0 {
        if !errorbuf.is_null() {
            // SAFETY: `errorbuf` was allocated by `sandbox_init_with_parameters`.
            unsafe { sandbox_free_error(errorbuf) };
        }
        return Ok(());
    }
    let detail = if errorbuf.is_null() {
        format!("exit status {rc}")
    } else {
        // SAFETY: `errorbuf` is a NUL-terminated string allocated by `sandbox_init_with_parameters`.
        let message = unsafe { CStr::from_ptr(errorbuf) }
            .to_string_lossy()
            .into_owned();
        // SAFETY: `errorbuf` was allocated by `sandbox_init_with_parameters`.
        unsafe { sandbox_free_error(errorbuf) };
        message
    };
    Err(format!(
        "Seatbelt sandbox_init_with_parameters failed: {detail}"
    ))
}

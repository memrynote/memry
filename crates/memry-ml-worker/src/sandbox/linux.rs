//! Linux confinement for the PDF worker (#4655):
//! 1. `PR_SET_NO_NEW_PRIVS`
//! 2. Landlock LSM read-only allowlist (system runtime/fonts + `pdfium_dir`; zero user/vault/tmp)
//! 3. seccomp-bpf filter denying network socket creation/connection and process exec/fork/escape
//!    syscalls while leaving inherited `AF_UNIX` `recvmsg` (`SCM_RIGHTS`) and threads working.

use std::ffi::CString;
use std::io;
use std::os::unix::ffi::OsStrExt;
use std::path::Path;

// Linux unified syscall numbers >= 424 are identical across x86_64 and aarch64.
const SYS_LANDLOCK_CREATE_RULESET: libc::c_long = 444;
const SYS_LANDLOCK_ADD_RULE: libc::c_long = 445;
const SYS_LANDLOCK_RESTRICT_SELF: libc::c_long = 446;

const LANDLOCK_CREATE_RULESET_VERSION: u32 = 1 << 0;
const LANDLOCK_RULE_PATH_BENEATH: u32 = 1;

const ACCESS_FS_EXECUTE: u64 = 1 << 0;
const ACCESS_FS_WRITE_FILE: u64 = 1 << 1;
const ACCESS_FS_READ_FILE: u64 = 1 << 2;
const ACCESS_FS_READ_DIR: u64 = 1 << 3;
const ACCESS_FS_V1_ALL: u64 = (1 << 13) - 1;
const ACCESS_FS_REFER: u64 = 1 << 13;
const ACCESS_FS_TRUNCATE: u64 = 1 << 14;

const READ_DIR_ACCESS: u64 = ACCESS_FS_READ_FILE | ACCESS_FS_READ_DIR;
const EXEC_DIR_ACCESS: u64 = READ_DIR_ACCESS | ACCESS_FS_EXECUTE;

#[repr(C)]
struct LandlockRulesetAttr {
    handled_access_fs: u64,
}

#[repr(C, packed)]
struct LandlockPathBeneathAttr {
    allowed_access: u64,
    parent_fd: i32,
}

const SYSTEM_EXEC_DIRS: &[&str] = &["/lib", "/lib64", "/usr/lib", "/usr/lib64"];

const SYSTEM_READ_PATHS: &[&str] = &[
    "/etc/ld.so.cache",
    "/etc/ld.so.conf",
    "/etc/ld.so.conf.d",
    "/usr/share/fonts",
    "/usr/local/share/fonts",
    "/etc/fonts",
    "/dev/null",
    "/dev/urandom",
    "/proc/self",
];

pub fn apply(pdfium_dir: &Path) -> Result<(), String> {
    let canonical_pdfium = std::fs::canonicalize(pdfium_dir).map_err(|error| {
        format!(
            "cannot canonicalize pdfium dir {}: {error}",
            pdfium_dir.display()
        )
    })?;
    if !canonical_pdfium.is_dir() {
        return Err(format!(
            "pdfium dir {} is not a directory",
            canonical_pdfium.display()
        ));
    }

    // SAFETY: plain prctl setting PR_SET_NO_NEW_PRIVS on the current process.
    if unsafe { libc::prctl(libc::PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) } != 0 {
        return Err(format!(
            "prctl(PR_SET_NO_NEW_PRIVS) failed: {}",
            io::Error::last_os_error()
        ));
    }

    apply_landlock(&canonical_pdfium)?;
    apply_seccomp()?;
    Ok(())
}

fn apply_landlock(pdfium_dir: &Path) -> Result<(), String> {
    // SAFETY: querying the Landlock ABI version with NULL attr and size 0.
    let abi = unsafe {
        libc::syscall(
            SYS_LANDLOCK_CREATE_RULESET,
            std::ptr::null::<LandlockRulesetAttr>(),
            0usize,
            LANDLOCK_CREATE_RULESET_VERSION,
        )
    };
    if abi < 1 {
        return Err(format!(
            "Landlock LSM unavailable (abi={abi}): {}",
            io::Error::last_os_error()
        ));
    }

    let mut handled = ACCESS_FS_V1_ALL;
    if abi >= 2 {
        handled |= ACCESS_FS_REFER;
    }
    if abi >= 3 {
        handled |= ACCESS_FS_TRUNCATE;
    }

    let attr = LandlockRulesetAttr {
        handled_access_fs: handled,
    };
    // SAFETY: `attr` is a valid `LandlockRulesetAttr` for the syscall.
    let ruleset_fd = unsafe {
        libc::syscall(
            SYS_LANDLOCK_CREATE_RULESET,
            &attr,
            std::mem::size_of::<LandlockRulesetAttr>(),
            0u32,
        )
    } as libc::c_int;
    if ruleset_fd < 0 {
        return Err(format!(
            "landlock_create_ruleset failed: {}",
            io::Error::last_os_error()
        ));
    }

    let result = (|| -> Result<(), String> {
        add_path_rule(ruleset_fd, pdfium_dir, EXEC_DIR_ACCESS, true)?;
        for path in SYSTEM_EXEC_DIRS {
            add_path_rule(ruleset_fd, Path::new(path), EXEC_DIR_ACCESS, false)?;
        }
        for path in SYSTEM_READ_PATHS {
            let p = Path::new(path);
            let access = if *path == "/dev/null" {
                ACCESS_FS_READ_FILE | ACCESS_FS_WRITE_FILE
            } else {
                READ_DIR_ACCESS
            };
            add_path_rule(ruleset_fd, p, access, false)?;
        }
        // SAFETY: `ruleset_fd` is a valid Landlock ruleset descriptor.
        if unsafe { libc::syscall(SYS_LANDLOCK_RESTRICT_SELF, ruleset_fd, 0u32) } != 0 {
            return Err(format!(
                "landlock_restrict_self failed: {}",
                io::Error::last_os_error()
            ));
        }
        Ok(())
    })();

    // SAFETY: `ruleset_fd` was opened above and is closed here on all paths.
    unsafe { libc::close(ruleset_fd) };
    result
}

fn add_path_rule(
    ruleset_fd: libc::c_int,
    path: &Path,
    dir_access: u64,
    required: bool,
) -> Result<(), String> {
    let c_path = CString::new(path.as_os_str().as_bytes())
        .map_err(|_| format!("path contains NUL byte: {}", path.display()))?;
    // SAFETY: `c_path` is a valid NUL-terminated path; `O_PATH | O_CLOEXEC` does not read data.
    let fd = unsafe { libc::open(c_path.as_ptr(), libc::O_PATH | libc::O_CLOEXEC) };
    if fd < 0 {
        let error = io::Error::last_os_error();
        if !required && error.kind() == io::ErrorKind::NotFound {
            return Ok(());
        }
        return Err(format!("Landlock open({}) failed: {error}", path.display()));
    }

    let is_dir = path.is_dir();
    let allowed = if is_dir {
        dir_access
    } else {
        // Landlock returns EINVAL if directory-only flags are set on a non-directory path.
        dir_access & !ACCESS_FS_READ_DIR
    };

    let rule = LandlockPathBeneathAttr {
        allowed_access: allowed,
        parent_fd: fd,
    };
    // SAFETY: `ruleset_fd` and `fd` are open; `rule` is packed as Linux UAPI requires.
    let rc = unsafe {
        libc::syscall(
            SYS_LANDLOCK_ADD_RULE,
            ruleset_fd,
            LANDLOCK_RULE_PATH_BENEATH,
            &rule,
            0u32,
        )
    };
    let error = io::Error::last_os_error();
    // SAFETY: `fd` was opened above.
    unsafe { libc::close(fd) };

    if rc != 0 {
        return Err(format!(
            "landlock_add_rule({}) failed: {error}",
            path.display()
        ));
    }
    Ok(())
}

// --- seccomp-bpf ---

const BPF_LD: u16 = 0x00;
const BPF_W: u16 = 0x00;
const BPF_ABS: u16 = 0x20;
const BPF_JMP: u16 = 0x05;
const BPF_JEQ: u16 = 0x10;
const BPF_K: u16 = 0x00;
const BPF_RET: u16 = 0x06;

const SECCOMP_RET_KILL_PROCESS: u32 = 0x8000_0000;
const SECCOMP_RET_ERRNO: u32 = 0x0005_0000;
const SECCOMP_RET_ALLOW: u32 = 0x7fff_0000;

const OFFSET_NR: u32 = 0;
const OFFSET_ARCH: u32 = 4;

#[cfg(target_arch = "x86_64")]
const EXPECTED_AUDIT_ARCH: u32 = 0xc000_003e;
#[cfg(target_arch = "aarch64")]
const EXPECTED_AUDIT_ARCH: u32 = 0xc000_00b7;

#[repr(C)]
#[derive(Clone, Copy)]
struct SockFilter {
    code: u16,
    jt: u8,
    jf: u8,
    k: u32,
}

#[repr(C)]
struct SockFprog {
    len: u16,
    filter: *const SockFilter,
}

const fn bpf_stmt(code: u16, k: u32) -> SockFilter {
    SockFilter {
        code,
        jt: 0,
        jf: 0,
        k,
    }
}

const fn bpf_jump(code: u16, k: u32, jt: u8, jf: u8) -> SockFilter {
    SockFilter { code, jt, jf, k }
}

fn denied_syscalls() -> Vec<u32> {
    #[cfg(target_arch = "x86_64")]
    const EXTRA: &[u32] = &[libc::SYS_fork as u32, libc::SYS_vfork as u32];
    #[cfg(not(target_arch = "x86_64"))]
    const EXTRA: &[u32] = &[];

    [
        &[
            libc::SYS_socket as u32,
            libc::SYS_socketpair as u32,
            libc::SYS_connect as u32,
            libc::SYS_bind as u32,
            libc::SYS_listen as u32,
            libc::SYS_accept as u32,
            libc::SYS_accept4 as u32,
            libc::SYS_sendto as u32,
            libc::SYS_setsockopt as u32,
            libc::SYS_getsockopt as u32,
            libc::SYS_execve as u32,
            libc::SYS_execveat as u32,
            libc::SYS_ptrace as u32,
            libc::SYS_mount as u32,
            libc::SYS_umount2 as u32,
            libc::SYS_bpf as u32,
            libc::SYS_io_uring_setup as u32,
            libc::SYS_userfaultfd as u32,
        ][..],
        EXTRA,
    ]
    .concat()
}

fn apply_seccomp() -> Result<(), String> {
    #[cfg(not(any(target_arch = "x86_64", target_arch = "aarch64")))]
    {
        return Err("seccomp-bpf filter is only defined for x86_64 and aarch64".into());
    }

    #[cfg(any(target_arch = "x86_64", target_arch = "aarch64"))]
    {
        let denied = denied_syscalls();
        let mut filter = Vec::with_capacity(denied.len() + 6);
        // Check architecture first; kill process on mismatch.
        filter.push(bpf_stmt(BPF_LD | BPF_W | BPF_ABS, OFFSET_ARCH));
        filter.push(bpf_jump(
            BPF_JMP | BPF_JEQ | BPF_K,
            EXPECTED_AUDIT_ARCH,
            1,
            0,
        ));
        filter.push(bpf_stmt(BPF_RET | BPF_K, SECCOMP_RET_KILL_PROCESS));
        // Load syscall number.
        filter.push(bpf_stmt(BPF_LD | BPF_W | BPF_ABS, OFFSET_NR));
        // Compare against each denied syscall; on match jump to the EPERM return at the end.
        let count = denied.len();
        for (idx, nr) in denied.into_iter().enumerate() {
            let remaining = (count - 1 - idx) as u8;
            // jt = skip remaining checks + ALLOW instruction to reach EPERM return.
            filter.push(bpf_jump(BPF_JMP | BPF_JEQ | BPF_K, nr, remaining + 1, 0));
        }
        filter.push(bpf_stmt(BPF_RET | BPF_K, SECCOMP_RET_ALLOW));
        filter.push(bpf_stmt(
            BPF_RET | BPF_K,
            SECCOMP_RET_ERRNO | (libc::EPERM as u32),
        ));

        let prog = SockFprog {
            len: u16::try_from(filter.len()).map_err(|_| "seccomp filter too long".to_owned())?,
            filter: filter.as_ptr(),
        };
        // SAFETY: `prog` points to the live `filter` buffer for the duration of `prctl`.
        if unsafe {
            libc::prctl(
                libc::PR_SET_SECCOMP,
                libc::SECCOMP_MODE_FILTER,
                std::ptr::from_ref(&prog),
            )
        } != 0
        {
            return Err(format!(
                "prctl(PR_SET_SECCOMP) failed: {}",
                io::Error::last_os_error()
            ));
        }
        Ok(())
    }
}

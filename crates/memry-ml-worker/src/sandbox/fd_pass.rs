//! Read-only file descriptor / handle transfer from the supervisor to a confined PDF worker.
//!
//! - Unix (macOS & Linux): inherited `AF_UNIX` `socketpair` + `SCM_RIGHTS` ancillary data.
//! - Windows: `DuplicateHandle` with `FILE_GENERIC_READ` into the child process handle.

#[cfg(unix)]
mod unix {
    use std::fs::File;
    use std::io;
    use std::os::fd::{AsRawFd, BorrowedFd, FromRawFd, OwnedFd, RawFd};

    /// Creates a connected `AF_UNIX` `SOCK_STREAM` pair with `FD_CLOEXEC` set on both ends.
    /// The supervisor keeps `parent` and clears `FD_CLOEXEC` on `child` inside `pre_exec`.
    pub fn socketpair() -> io::Result<(OwnedFd, OwnedFd)> {
        let mut fds = [-1 as libc::c_int; 2];
        // SAFETY: `fds` is a valid 2-element array for `socketpair`.
        if unsafe { libc::socketpair(libc::AF_UNIX, libc::SOCK_STREAM, 0, fds.as_mut_ptr()) } != 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: both descriptors were just created by `socketpair`.
        let parent = unsafe { OwnedFd::from_raw_fd(fds[0]) };
        // SAFETY: both descriptors were just created by `socketpair`.
        let child = unsafe { OwnedFd::from_raw_fd(fds[1]) };
        set_cloexec(parent.as_raw_fd())?;
        set_cloexec(child.as_raw_fd())?;
        Ok((parent, child))
    }

    /// Validates an inherited raw fd passed via `--fd-channel` and takes ownership of it with
    /// `FD_CLOEXEC` set. Fail-closed if the fd is negative or not open.
    pub fn adopt_child_fd(raw: RawFd) -> Result<OwnedFd, String> {
        if raw < 0 {
            return Err(format!("invalid --fd-channel fd {raw}"));
        }
        // SAFETY: `F_GETFD` probes whether `raw` is an open descriptor.
        if unsafe { libc::fcntl(raw, libc::F_GETFD) } == -1 {
            return Err(format!(
                "--fd-channel fd {raw} is not open: {}",
                io::Error::last_os_error()
            ));
        }
        set_cloexec(raw).map_err(|error| format!("could not set FD_CLOEXEC on {raw}: {error}"))?;
        // SAFETY: the supervisor created and inherited this fd exclusively for the child.
        Ok(unsafe { OwnedFd::from_raw_fd(raw) })
    }

    /// Clears `FD_CLOEXEC` on `fd`. Async-signal-safe for use in `CommandExt::pre_exec`.
    ///
    /// # Safety
    /// `fd` must be a valid open file descriptor owned by the caller across the `pre_exec` window.
    pub unsafe fn clear_cloexec(fd: RawFd) -> io::Result<()> {
        // SAFETY: caller ensures `fd` is a valid open descriptor in `pre_exec`.
        if unsafe { libc::fcntl(fd, libc::F_SETFD, 0) } == -1 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    fn set_cloexec(fd: RawFd) -> io::Result<()> {
        // SAFETY: `fd` is an open descriptor owned by this process.
        if unsafe { libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC) } == -1 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    /// Aligned control-message buffer large enough for one `c_int` file descriptor.
    #[repr(C)]
    struct CmsgBuf {
        _align: [usize; 8],
    }

    impl CmsgBuf {
        fn zeroed() -> Self {
            Self { _align: [0; 8] }
        }

        fn as_mut_ptr(&mut self) -> *mut libc::c_void {
            self._align.as_mut_ptr().cast()
        }
    }

    /// Sends `file`'s descriptor over `channel` using `SCM_RIGHTS`.
    pub fn send_file(channel: BorrowedFd<'_>, file: &File) -> io::Result<()> {
        let mut payload = [0x50u8; 1];
        let mut iov = libc::iovec {
            iov_base: payload.as_mut_ptr().cast(),
            iov_len: payload.len(),
        };
        let mut cmsg_buf = CmsgBuf::zeroed();
        // SAFETY: `CMSG_SPACE` is a pure size calculation.
        let space = unsafe { libc::CMSG_SPACE(std::mem::size_of::<RawFd>() as u32) } as usize;
        assert!(space <= std::mem::size_of::<CmsgBuf>());

        // SAFETY: zero-initialized `msghdr` is valid on both macOS and Linux.
        let mut msg: libc::msghdr = unsafe { std::mem::zeroed() };
        msg.msg_iov = &mut iov;
        msg.msg_iovlen = 1;
        msg.msg_control = cmsg_buf.as_mut_ptr();
        msg.msg_controllen = space as _;

        // SAFETY: `msg_control` is properly aligned and sized to `space`.
        unsafe {
            let cmsg = libc::CMSG_FIRSTHDR(&msg);
            if cmsg.is_null() {
                return Err(io::Error::other("CMSG_FIRSTHDR returned null"));
            }
            (*cmsg).cmsg_level = libc::SOL_SOCKET;
            (*cmsg).cmsg_type = libc::SCM_RIGHTS;
            (*cmsg).cmsg_len = libc::CMSG_LEN(std::mem::size_of::<RawFd>() as u32) as _;
            let raw_fd = file.as_raw_fd();
            std::ptr::copy_nonoverlapping(
                std::ptr::from_ref(&raw_fd).cast::<u8>(),
                libc::CMSG_DATA(cmsg),
                std::mem::size_of::<RawFd>(),
            );
        }

        loop {
            // SAFETY: `msg` references live stack buffers for the duration of `sendmsg`.
            let sent = unsafe { libc::sendmsg(channel.as_raw_fd(), &msg, 0) };
            if sent > 0 {
                return Ok(());
            }
            let error = io::Error::last_os_error();
            if error.kind() != io::ErrorKind::Interrupted {
                return Err(error);
            }
        }
    }

    /// Receives one `SCM_RIGHTS` file descriptor from `channel` and wraps it in a [`File`].
    pub fn recv_file(channel: BorrowedFd<'_>) -> io::Result<File> {
        let mut payload = [0u8; 1];
        let mut iov = libc::iovec {
            iov_base: payload.as_mut_ptr().cast(),
            iov_len: payload.len(),
        };
        let mut cmsg_buf = CmsgBuf::zeroed();
        // SAFETY: `CMSG_SPACE` is a pure size calculation.
        let space = unsafe { libc::CMSG_SPACE(std::mem::size_of::<RawFd>() as u32) } as usize;
        assert!(space <= std::mem::size_of::<CmsgBuf>());

        // SAFETY: zero-initialized `msghdr` is valid on both macOS and Linux.
        let mut msg: libc::msghdr = unsafe { std::mem::zeroed() };
        msg.msg_iov = &mut iov;
        msg.msg_iovlen = 1;
        msg.msg_control = cmsg_buf.as_mut_ptr();
        msg.msg_controllen = space as _;

        #[cfg(target_os = "linux")]
        let flags = libc::MSG_CMSG_CLOEXEC;
        #[cfg(not(target_os = "linux"))]
        let flags = 0;

        let received = loop {
            // SAFETY: `msg` references live stack buffers for the duration of `recvmsg`.
            let n = unsafe { libc::recvmsg(channel.as_raw_fd(), &mut msg, flags) };
            if n >= 0 {
                break n;
            }
            let error = io::Error::last_os_error();
            if error.kind() != io::ErrorKind::Interrupted {
                return Err(error);
            }
        };
        if received == 0 {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "fd channel closed",
            ));
        }

        // SAFETY: `CMSG_FIRSTHDR`/`CMSG_NXTHDR` walk the kernel-populated control buffer.
        unsafe {
            let mut cmsg = libc::CMSG_FIRSTHDR(&msg);
            while !cmsg.is_null() {
                if (*cmsg).cmsg_level == libc::SOL_SOCKET
                    && (*cmsg).cmsg_type == libc::SCM_RIGHTS
                    && ((*cmsg).cmsg_len as usize)
                        >= (libc::CMSG_LEN(std::mem::size_of::<RawFd>() as u32) as usize)
                {
                    let mut raw_fd: RawFd = -1;
                    std::ptr::copy_nonoverlapping(
                        libc::CMSG_DATA(cmsg),
                        std::ptr::from_mut(&mut raw_fd).cast::<u8>(),
                        std::mem::size_of::<RawFd>(),
                    );
                    if raw_fd >= 0 {
                        let _ = set_cloexec(raw_fd);
                        return Ok(File::from_raw_fd(raw_fd));
                    }
                }
                cmsg = libc::CMSG_NXTHDR(&msg, cmsg);
            }
        }
        Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "SCM_RIGHTS message carried no file descriptor",
        ))
    }
}

#[cfg(unix)]
pub use self::unix::{adopt_child_fd, clear_cloexec, recv_file, send_file, socketpair};

#[cfg(windows)]
mod win {
    use std::fs::File;
    use std::io;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, RawHandle};

    use windows::Win32::Foundation::{DUPLICATE_HANDLE_OPTIONS, DuplicateHandle, HANDLE};
    use windows::Win32::Storage::FileSystem::FILE_GENERIC_READ;
    use windows::Win32::System::Threading::GetCurrentProcess;

    /// Duplicates `file` into `target_process` with read-only access (`FILE_GENERIC_READ`).
    /// Returns the numeric handle value valid inside `target_process`.
    pub fn duplicate_read_only(
        file: &File,
        target_process: *mut std::ffi::c_void,
    ) -> io::Result<u64> {
        let mut dup = HANDLE::default();
        // SAFETY: `file` is open in this process and `target_process` is the live child handle.
        unsafe {
            DuplicateHandle(
                GetCurrentProcess(),
                HANDLE(file.as_raw_handle()),
                HANDLE(target_process),
                &mut dup,
                FILE_GENERIC_READ.0,
                false,
                DUPLICATE_HANDLE_OPTIONS(0),
            )
        }
        .map_err(io::Error::other)?;
        Ok(dup.0 as usize as u64)
    }

    /// Reconstructs an owned [`File`] from the duplicated handle value received by the child.
    pub fn adopt_handle(handle: u64) -> Result<File, String> {
        let raw = usize::try_from(handle)
            .map_err(|_| format!("invalid Windows handle value {handle}"))?;
        if raw == 0 || raw == usize::MAX {
            return Err(format!("invalid Windows handle value {handle}"));
        }
        // SAFETY: the supervisor duplicated this handle exclusively into this child process.
        Ok(unsafe { File::from_raw_handle(raw as RawHandle) })
    }
}

#[cfg(windows)]
pub use self::win::{adopt_handle, duplicate_read_only};

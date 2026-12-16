use super::*;

#[test]
fn a_create_falls_back_on_every_rename_error_but_a_file_there_or_a_signal() {
    let of = |errno| rename_failure(&io::Error::from_raw_os_error(errno));
    assert_eq!(of(libc::EEXIST), RenameFailure::Exists);
    assert_eq!(of(libc::EINTR), RenameFailure::Interrupted);
    for errno in [
        libc::EOPNOTSUPP,
        libc::ENOTSUP,
        libc::EINVAL,
        libc::ENOSYS,
        libc::EXDEV,
        libc::EACCES,
        libc::EPERM,
        libc::EBUSY,
    ] {
        assert_eq!(of(errno), RenameFailure::Fallback, "errno {errno}");
    }
}

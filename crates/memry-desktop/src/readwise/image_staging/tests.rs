use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Command, Stdio};

use super::*;

const CHILD: &str = "MEMRY_TEST_STAGING_CRASH_PROFILE";
const IMAGE: &str = "rw-0123456789abcdef.png";

#[test]
fn an_abandoned_job_is_swept_but_a_live_process_is_not() {
    if let Some(profile) = std::env::var_os(CHILD) {
        let stage = ImageStaging::new(Path::new(&profile));
        let dir = stage.start().unwrap();
        fs::write(dir.path().join(IMAGE), b"partial staged image").unwrap();
        writeln!(
            io::stderr(),
            "ready:{}",
            dir.path().file_name().unwrap().to_str().unwrap()
        )
        .unwrap();
        let _ = io::stdin().read(&mut [0_u8]).unwrap();
        std::process::exit(73); // Bypass Drop like an abruptly terminated app.
    }

    let profile = tempfile::tempdir().unwrap();
    let stage = ImageStaging::new(profile.path());
    assert_eq!(stage.sweep().unwrap(), 0);
    assert!(!stage.root().exists());
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "readwise::image_staging::tests::an_abandoned_job_is_swept_but_a_live_process_is_not",
            "--nocapture",
        ])
        .env(CHILD, profile.path())
        .stdin(Stdio::piped())
        .stderr(Stdio::piped())
        .stdout(Stdio::null())
        .spawn()
        .unwrap();
    let mut ready = String::new();
    BufReader::new(child.stderr.take().unwrap())
        .read_line(&mut ready)
        .unwrap();
    let name = ready
        .trim()
        .strip_prefix("ready:")
        .expect("child staged an image");
    let dir = stage.root().join(name);
    let skipped = stage.sweep().unwrap();
    let still_running_image = fs::read(dir.join(IMAGE)).unwrap();
    child.stdin.take().unwrap().write_all(b"x").unwrap();
    assert_eq!(child.wait().unwrap().code(), Some(73));

    assert_eq!(skipped, 0);
    assert_eq!(still_running_image, b"partial staged image");
    assert!(dir.join(IMAGE).exists(), "the crash did not run Drop");
    assert_eq!(stage.sweep().unwrap(), 1);
    assert!(!dir.exists());
    assert_eq!(stage.sweep().unwrap(), 0);
}

#[test]
fn a_stage_drops_its_files_normally_and_sweeps_do_not_guess() {
    let profile = tempfile::tempdir().unwrap();
    let stage = ImageStaging::new(profile.path());
    let job = stage.start().unwrap();
    let path = job.path().to_path_buf();
    fs::write(path.join(IMAGE), b"close").unwrap();
    drop(job);
    assert!(!path.exists());

    let unrelated = stage.root().join("unrelated-folder");
    let unmarked = abandoned(&stage);
    fs::remove_file(unmarked.join(MARKER)).unwrap();
    let empty = abandoned(&stage);
    fs::remove_file(empty.join(MARKER)).unwrap();
    let foreign_file = stage.root().join("job-Unrelated456");
    fs::create_dir(&unrelated).unwrap();
    for dir in [&unrelated, &unmarked] {
        fs::write(dir.join(IMAGE), b"keep").unwrap();
    }
    fs::write(&foreign_file, b"keep").unwrap();
    let marked = abandoned(&stage);
    fs::write(marked.join(IMAGE), b"keep").unwrap();
    fs::write(marked.join("not-an-image"), b"keep").unwrap();
    assert_eq!(stage.sweep().unwrap(), 0);
    assert!(empty.is_dir());
    for path in [
        unrelated.join(IMAGE),
        unmarked.join(IMAGE),
        foreign_file,
        marked.join(IMAGE),
        marked.join("not-an-image"),
    ] {
        assert_eq!(fs::read(path).unwrap(), b"keep");
    }
}

fn abandoned(stage: &ImageStaging) -> PathBuf {
    let job = stage.start().unwrap();
    let path = job.path().to_owned();
    // Withhold the marker during Drop, then restore the on-disk crash fixture.
    fs::remove_file(path.join(MARKER)).unwrap();
    drop(job);
    File::create_new(path.join(MARKER)).unwrap();
    path
}

#[cfg(unix)]
#[test]
fn a_linked_staging_root_or_job_is_not_followed() {
    use std::os::unix::fs::symlink;

    let profile = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let stage = ImageStaging::new(profile.path());
    symlink(outside.path(), stage.root()).unwrap();
    assert_eq!(
        stage.sweep().unwrap_err().kind(),
        io::ErrorKind::PermissionDenied
    );
    assert!(stage.start().is_err());
    assert!(outside.path().read_dir().unwrap().next().is_none());
    fs::remove_file(stage.root()).unwrap();

    let marked = abandoned(&stage);
    let outside_job = outside.path().join("job-Abc123Abc123");
    fs::create_dir(&outside_job).unwrap();
    fs::write(outside_job.join(MARKER), b"").unwrap();
    fs::write(outside_job.join(IMAGE), b"outside").unwrap();
    symlink(&outside_job, stage.root().join("job-Abc123Abc123")).unwrap();
    symlink(outside_job.join(IMAGE), marked.join(IMAGE)).unwrap();
    assert_eq!(stage.sweep().unwrap(), 0);
    assert_eq!(fs::read(outside_job.join(IMAGE)).unwrap(), b"outside");
    assert!(marked.join(IMAGE).is_symlink());
    fs::remove_file(stage.root().join(LEASE)).unwrap();
    symlink(outside_job.join(IMAGE), stage.root().join(LEASE)).unwrap();
    assert!(stage.sweep().is_err());
    assert!(stage.start().is_err());
    assert_eq!(fs::read(outside_job.join(IMAGE)).unwrap(), b"outside");
}

#[test]
fn a_sweep_never_initializes_an_unknown_root() {
    let profile = tempfile::tempdir().unwrap();
    let stage = ImageStaging::new(profile.path());
    let job = abandoned(&stage);
    fs::write(job.join(IMAGE), b"not ours without a lease").unwrap();
    // The root and job look just like one's own, but the producer's sentinel is absent.
    fs::remove_file(stage.root().join(LEASE)).unwrap();
    assert_eq!(stage.sweep().unwrap(), 0);
    let started = stage.start();
    let refused = started.is_err();
    drop(started);
    let removed = stage.sweep().unwrap();
    assert_eq!(
        fs::read(job.join(IMAGE)).expect("start must not authorize a future sweep"),
        b"not ours without a lease"
    );
    assert!(refused);
    assert_eq!(removed, 0);
    assert!(!stage.root().join(LEASE).exists());
    fs::write(stage.root().join(LEASE), b"an unrelated file").unwrap();
    assert_eq!(
        stage.sweep().unwrap_err().kind(),
        io::ErrorKind::PermissionDenied
    );
    assert!(job.join(IMAGE).exists());
    assert_eq!(
        fs::read(stage.root().join(LEASE)).unwrap(),
        b"an unrelated file"
    );
}

#[cfg(unix)]
#[test]
fn failed_first_lease_creation_does_not_strand_the_profile() {
    let profile = tempfile::tempdir().unwrap();
    let stage = ImageStaging::new(profile.path());
    // The same directory via a longer spelling: mkdir fits, but opening the
    // lease beneath it hits the OS path limit. Retry via the short spelling.
    let padding = (libc::PATH_MAX as usize - stage.root().as_os_str().len() - 8) / 2;
    let long = ImageStaging::new(&profile.path().join("./".repeat(padding)));
    let error = long.start().err().expect("lease path exceeds PATH_MAX");
    assert_eq!(error.raw_os_error(), Some(libc::ENAMETOOLONG));
    let job = stage
        .start()
        .expect("a transient failure must be retryable");
    assert!(job.path().join(MARKER).is_file());
}

#[test]
fn an_empty_existing_root_is_not_replaced_or_initialized() {
    let profile = tempfile::tempdir().unwrap();
    let stage = ImageStaging::new(profile.path());
    fs::create_dir(stage.root()).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(stage.root(), fs::Permissions::from_mode(0o700)).unwrap();
    }
    assert!(stage.start().is_err());
    assert!(fs::read_dir(stage.root()).unwrap().next().is_none());
}

#[test]
fn concurrent_first_jobs_share_the_winning_lease() {
    let profile = tempfile::tempdir().unwrap();
    let stage = ImageStaging::new(profile.path());
    let ready = std::sync::Barrier::new(2);
    let start = || {
        ready.wait();
        stage.start()
    };
    let (first, second) = std::thread::scope(|scope| {
        let other = scope.spawn(start);
        (start(), other.join().unwrap())
    });
    let winner = first.unwrap();
    let other = second.unwrap();
    let stale = abandoned(&stage);
    assert_eq!(stage.sweep().unwrap(), 0);
    drop(winner);
    assert_eq!(stage.sweep().unwrap(), 0);
    assert!(stale.exists());
    drop(other);
    assert_eq!(stage.sweep().unwrap(), 1);
    assert!(!stale.exists());
}

#[cfg(windows)]
#[test]
fn a_sharing_violation_leaves_the_marker_for_the_next_sweep() {
    use std::os::windows::fs::OpenOptionsExt;

    let profile = tempfile::tempdir().unwrap();
    let stage = ImageStaging::new(profile.path());
    let job = stage.start().unwrap();
    let path = job.path().to_owned();
    let held = File::options()
        .write(true)
        .create_new(true)
        .share_mode(0)
        .open(path.join(IMAGE))
        .unwrap();
    drop(job);
    assert!(path.join(MARKER).is_file());
    assert!(path.join(IMAGE).exists());
    drop(held);
    assert_eq!(stage.sweep().unwrap(), 1);
    assert!(!path.exists());
}

#[test]
fn normal_cleanup_preserves_unrecognized_entries_and_can_resume() {
    let profile = tempfile::tempdir().unwrap();
    let stage = ImageStaging::new(profile.path());
    let job = stage.start().unwrap();
    let path = job.path().to_owned();
    fs::write(path.join(IMAGE), b"partial").unwrap();
    let unknown = path.join("unrecognized");
    fs::write(&unknown, b"keep").unwrap();
    drop(job);

    assert_eq!(stage.sweep().unwrap(), 0);
    assert_eq!(fs::read(&unknown).unwrap(), b"keep");
    assert_eq!(fs::read(path.join(IMAGE)).unwrap(), b"partial");
    assert!(path.join(MARKER).is_file());
    fs::remove_file(unknown).unwrap();
    assert_eq!(stage.sweep().unwrap(), 1);
    assert!(!path.exists());
}

#[test]
fn two_jobs_and_two_profiles_have_independent_lifetimes() {
    let a = tempfile::tempdir().unwrap();
    let b = tempfile::tempdir().unwrap();
    let a = ImageStaging::new(a.path());
    let b = ImageStaging::new(b.path());

    let first = a.start().unwrap();
    let second = a.start().unwrap();
    let gone = abandoned(&b);
    assert_eq!(a.sweep().unwrap(), 0);
    assert_eq!(b.sweep().unwrap(), 1);
    assert!(!gone.exists());
    drop(first);
    assert_eq!(a.sweep().unwrap(), 0);
    assert!(second.path().exists());
    drop(second);
    let gone = abandoned(&a);
    assert_eq!(a.sweep().unwrap(), 1);
    assert!(!gone.exists());
}

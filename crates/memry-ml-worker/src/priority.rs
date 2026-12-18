//! The worker yields the CPU to everything else on the machine, as Electron's utility processes
//! do (`apps/desktop/src/main/lib/low-priority.ts:20-27`: Node's `PRIORITY_LOW`, which is nice 19
//! and, through libuv, `IDLE_PRIORITY_CLASS` on Windows). Best effort: the work still runs without
//! it.
//!
//! A worker of background work (embeddings, text extraction) also runs in macOS background QoS
//! (`moveToBackground`, low-priority.ts:29-40, what `taskpolicy -b` does): nice alone leaves it on
//! the performance cores at full clock whenever the machine is idle. Background QoS holds it back
//! entirely while other work fills the machine, so its timeouts read its state
//! ([`BackgroundDeadline`]).

#[cfg(test)]
use std::process::Child;
use std::time::Duration;

/// Periods a [`BackgroundDeadline`] moves out for a process that keeps using CPU, so a worker
/// spinning in a loop is still stopped (`MAX_DEADLINE_EXTENSIONS`, low-priority.ts:12).
const MAX_EXTENSIONS: u32 = 8;
/// CPU a process must use in one period to count as working (`MIN_PROGRESS_SECONDS`, :14).
const MIN_PROGRESS: Duration = Duration::from_millis(100);

/// Lowers the child's priority and, for `background`, puts it in macOS background QoS.
#[cfg(test)]
pub fn lower(child: &Child, background: bool) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        lower_raw(child.id(), child.as_raw_handle(), background)
    }
    #[cfg(not(windows))]
    {
        lower_raw(child.id(), background)
    }
}

/// Same as [`lower`] for any process id (and raw process handle on Windows).
pub(crate) fn lower_raw(
    pid: u32,
    #[cfg(windows)] handle: *mut std::ffi::c_void,
    background: bool,
) -> std::io::Result<()> {
    let qos = if background {
        set_background(pid, true)
    } else {
        Ok(())
    };
    #[cfg(windows)]
    let niced = nice_raw(handle);
    #[cfg(not(windows))]
    let niced = nice_raw(pid);
    niced.and(qos)
}

#[cfg(unix)]
fn nice_raw(pid: u32) -> std::io::Result<()> {
    // SAFETY: plain FFI call on a child process this process owns; it returns 0 or -1.
    let code = unsafe { libc::setpriority(libc::PRIO_PROCESS, pid as libc::id_t, NICE_LOW) };
    if code != 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(windows)]
fn nice_raw(handle: *mut std::ffi::c_void) -> std::io::Result<()> {
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::System::Threading::{IDLE_PRIORITY_CLASS, SetPriorityClass};
    // SAFETY: caller owns this process handle, which stays open for the call.
    unsafe { SetPriorityClass(HANDLE(handle), IDLE_PRIORITY_CLASS) }
        .map_err(std::io::Error::other)?;
    Ok(())
}

#[cfg(not(any(unix, windows)))]
fn nice_raw(_pid: u32) -> std::io::Result<()> {
    Ok(())
}

#[cfg(unix)]
pub const NICE_LOW: libc::c_int = 19;

/// Puts the process in macOS background QoS, or lifts it out while someone waits on it
/// (`setBackgroundQos`, low-priority.ts:42-57: `taskpolicy -b` and `-B`). The nice value stays.
/// No-op on other systems.
pub fn set_background(pid: u32, background: bool) -> std::io::Result<()> {
    #[cfg(target_os = "macos")]
    {
        let value = if background { libc::PRIO_DARWIN_BG } else { 0 };
        // SAFETY: plain FFI call; it returns 0 or -1.
        let code =
            unsafe { libc::setpriority(libc::PRIO_DARWIN_PROCESS, pid as libc::id_t, value) };
        if code != 0 {
            return Err(std::io::Error::last_os_error());
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (pid, background);
    Ok(())
}

/// CPU time and run state of a process (`ProcessSample`, `apps/desktop/src/main/lib/
/// process-sample.ts:3-8`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Sample {
    /// CPU time the process has used since it started.
    pub cpu: Duration,
    /// Running or waiting for a core, as opposed to sleeping on I/O, a lock or a message.
    pub runnable: bool,
}

/// `sampleProcess` (process-sample.ts:10-29), read from the kernel instead of `ps`: `None` for a
/// process that is gone, and on Windows.
#[cfg(target_os = "macos")]
pub fn sample(pid: u32) -> Option<Sample> {
    #[repr(C)]
    struct Timebase {
        numer: u32,
        denom: u32,
    }
    // libc marks its own binding deprecated in favour of the mach2 crate.
    unsafe extern "C" {
        fn mach_timebase_info(info: *mut Timebase) -> libc::c_int;
    }
    let size = std::mem::size_of::<libc::proc_taskinfo>() as libc::c_int;
    let mut info = std::mem::MaybeUninit::<libc::proc_taskinfo>::zeroed();
    // SAFETY: the buffer is one zeroed `proc_taskinfo` of `size` bytes.
    let read = unsafe {
        libc::proc_pidinfo(
            pid as libc::c_int,
            libc::PROC_PIDTASKINFO,
            0,
            info.as_mut_ptr().cast(),
            size,
        )
    };
    if read != size {
        return None;
    }
    // SAFETY: zeroed, then filled by the call above.
    let info = unsafe { info.assume_init() };
    let mut timebase = Timebase { numer: 0, denom: 0 };
    // SAFETY: plain FFI call that fills `timebase`.
    if unsafe { mach_timebase_info(&mut timebase) } != 0 || timebase.denom == 0 {
        return None;
    }
    // The task's times are in Mach ticks, which are not nanoseconds on Apple silicon.
    let ticks = u128::from(info.pti_total_user) + u128::from(info.pti_total_system);
    let nanos = ticks * u128::from(timebase.numer) / u128::from(timebase.denom);
    Some(Sample {
        cpu: Duration::from_nanos(u64::try_from(nanos).ok()?),
        runnable: info.pti_numrunning > 0,
    })
}

/// [`sample`] from `/proc/<pid>/stat`.
#[cfg(target_os = "linux")]
pub fn sample(pid: u32) -> Option<Sample> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    // `pid (comm) state ppid ...`: the name may hold spaces and parentheses.
    let fields: Vec<&str> = stat
        .get(stat.rfind(')')? + 1..)?
        .split_whitespace()
        .collect();
    let ticks = fields.get(11)?.parse::<u64>().ok()? + fields.get(12)?.parse::<u64>().ok()?;
    // SAFETY: plain FFI call.
    let hz = u64::try_from(unsafe { libc::sysconf(libc::_SC_CLK_TCK) })
        .ok()
        .filter(|hz| *hz > 0)?;
    Some(Sample {
        cpu: Duration::from_nanos(ticks.checked_mul(1_000_000_000)? / hz),
        runnable: *fields.first()? == "R",
    })
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
pub fn sample(_pid: u32) -> Option<Sample> {
    None
}

/// A timeout for a process in the background, checked at the end of each period
/// (`backgroundDeadline`, low-priority.ts:59-106). A process that used CPU in the period is
/// working: it gets another period, up to [`MAX_EXTENSIONS`] times. A runnable process that used
/// none is held back by a busy machine, not hung: it gets another period with no limit, since
/// waiting costs nothing. Any other process has run out of time, and so has one that cannot be
/// read (gone, or on Windows).
#[derive(Debug)]
pub struct BackgroundDeadline {
    cpu_before: Duration,
    extensions: u32,
}

impl BackgroundDeadline {
    /// Starts the first period of the process `pid` names. One that has not started yet has used
    /// no CPU.
    pub fn start(pid: Option<u32>) -> Self {
        Self::starting_at(pid.and_then(sample))
    }

    fn starting_at(first: Option<Sample>) -> Self {
        Self {
            cpu_before: first.map_or(Duration::ZERO, |first| first.cpu),
            extensions: 0,
        }
    }

    /// At the end of a period: whether the process `pid` names gets another.
    pub fn extend(&mut self, pid: Option<u32>) -> bool {
        self.ended(pid.and_then(sample))
    }

    fn ended(&mut self, now: Option<Sample>) -> bool {
        let Some(now) = now else {
            return false;
        };
        let progressed = now.cpu.saturating_sub(self.cpu_before) >= MIN_PROGRESS;
        let held_back = now.runnable && !progressed;
        if !held_back && !(progressed && self.extensions < MAX_EXTENSIONS) {
            return false;
        }
        if progressed {
            self.extensions += 1;
        }
        self.cpu_before = now.cpu;
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(cpu_ms: u64, runnable: bool) -> Option<Sample> {
        Some(Sample {
            cpu: Duration::from_millis(cpu_ms),
            runnable,
        })
    }

    #[test]
    fn a_runnable_process_with_no_cpu_is_held_back_and_waits_with_no_limit() {
        let mut deadline = BackgroundDeadline::starting_at(at(500, true));
        for _ in 0..100 {
            assert!(deadline.ended(at(500, true)));
        }
    }

    #[test]
    fn a_working_process_waits_eight_more_periods_then_times_out() {
        let mut deadline = BackgroundDeadline::starting_at(at(0, true));
        for period in 1..=MAX_EXTENSIONS as u64 {
            assert!(deadline.ended(at(period * 1000, true)), "period {period}");
        }
        assert!(!deadline.ended(at(100_000, true)));
    }

    #[test]
    fn a_working_process_that_sleeps_now_times_out_at_the_next_quiet_period() {
        let mut deadline = BackgroundDeadline::starting_at(at(0, false));
        assert!(deadline.ended(at(1000, false)));
        assert!(!deadline.ended(at(1050, false)));
    }

    #[test]
    fn a_sleeping_or_unreadable_process_times_out() {
        assert!(!BackgroundDeadline::starting_at(at(200, false)).ended(at(250, false)));
        assert!(!BackgroundDeadline::starting_at(at(200, true)).ended(None));
        // One that never started has used no CPU; a child that starts and works gets its period.
        assert!(BackgroundDeadline::starting_at(None).ended(at(300, false)));
    }

    /// Real processes, as `low-priority.test.ts` and `process-sample.test.ts` spawn them.
    #[cfg(unix)]
    mod processes {
        use std::process::{Command, Stdio};
        use std::time::Instant;

        use super::*;

        /// A hang guard, never a bound on how fast the code is.
        const HANG: Duration = Duration::from_secs(60);

        struct Killed(Child);

        impl Drop for Killed {
            fn drop(&mut self) {
                let _ = self.0.kill();
                let _ = self.0.wait();
            }
        }

        fn spawn(script: &str) -> Killed {
            Killed(
                Command::new("/bin/sh")
                    .args(["-c", script])
                    .stdin(Stdio::null())
                    .spawn()
                    .expect("sh"),
            )
        }

        /// A `sleep` that has started and gone to sleep. A shell still on its way to `exec` has a
        /// thread that is running or queued, and `ps` reports that thread's priority, which a QoS
        /// change has not reached yet.
        fn sleeper() -> Killed {
            let child = Killed(
                Command::new("sleep")
                    .arg("600")
                    .stdin(Stdio::null())
                    .spawn()
                    .expect("sleep"),
            );
            let pid = child.0.id();
            until("the sleeper sleeps", || {
                sample(pid).is_some_and(|s| !s.runnable)
            });
            child
        }

        fn until(what: &str, mut done: impl FnMut() -> bool) {
            let deadline = Instant::now() + HANG;
            while !done() {
                assert!(Instant::now() < deadline, "{what}");
                std::thread::sleep(Duration::from_millis(10));
            }
        }

        fn ps(pid: u32, field: &str) -> String {
            let out = Command::new("ps")
                .args(["-o", &format!("{field}="), "-p", &pid.to_string()])
                .output()
                .expect("ps");
            String::from_utf8(out.stdout).unwrap().trim().to_owned()
        }

        /// `ps` time, `[[dd-]hh:]mm:ss[.cc]` (`parseCpuTime`, process-sample.ts:31-37).
        fn ps_cpu(pid: u32) -> Duration {
            let time = ps(pid, "time");
            let (days, clock) = time.split_once('-').unwrap_or(("0", &time));
            let seconds = clock.split(':').fold(0.0, |total, part| {
                total * 60.0 + part.parse::<f64>().unwrap()
            });
            Duration::from_secs_f64(days.parse::<f64>().unwrap() * 86_400.0 + seconds)
        }

        #[test]
        fn the_sampler_reads_a_computing_a_sleeping_and_a_gone_process() {
            let busy = spawn("while :; do :; done");
            let pid = busy.0.id();
            until("the loop used CPU", || {
                sample(pid).is_some_and(|s| s.runnable && s.cpu >= MIN_PROGRESS * 3)
            });
            // The CPU time is the one `ps` reports, in seconds: Mach ticks are not nanoseconds
            // on Apple silicon. `ps` shows hundredths on macOS and whole seconds on Linux.
            let slack = if cfg!(target_os = "macos") {
                Duration::from_millis(10)
            } else {
                Duration::from_secs(1)
            };
            let before = sample(pid).unwrap().cpu;
            let reported = ps_cpu(pid);
            let after = sample(pid).unwrap().cpu;
            assert!(
                before.saturating_sub(slack) <= reported && reported <= after + slack,
                "{before:?} <= {reported:?} <= {after:?}"
            );

            let idle = spawn("exec sleep 600");
            until("the sleeper sleeps", || {
                sample(idle.0.id()).is_some_and(|s| !s.runnable)
            });

            let mut gone = spawn("exit 0");
            gone.0.wait().unwrap();
            assert_eq!(sample(gone.0.id()), None);
        }

        #[test]
        fn a_background_child_runs_at_nice_19_in_background_qos_until_lifted() {
            let child = sleeper();
            let pid = child.0.id();
            lower(&child.0, true).unwrap();
            assert_eq!(ps(pid, "ni"), "19");
            if cfg!(target_os = "macos") {
                assert_eq!(ps(pid, "pri"), "4");
                set_background(pid, false).unwrap();
                assert_ne!(ps(pid, "pri"), "4");
                assert_eq!(ps(pid, "ni"), "19");
                set_background(pid, true).unwrap();
                assert_eq!(ps(pid, "pri"), "4");
            }

            let foreground = sleeper();
            lower(&foreground.0, false).unwrap();
            assert_eq!(ps(foreground.0.id(), "ni"), "19");
            if cfg!(target_os = "macos") {
                assert_ne!(ps(foreground.0.id(), "pri"), "4");
            }
        }
    }
}

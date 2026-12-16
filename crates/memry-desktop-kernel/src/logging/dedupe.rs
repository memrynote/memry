//! Consecutive identical lines collapse into one: a port of the repeat hook of
//! `apps/desktop/src/main/lib/logger.ts`. Each `write` is one whole formatted line.

use std::io::{self, Write};

const TIMESTAMP_LEN: usize = 23;

pub struct Dedupe<W: Write> {
    inner: W,
    /// The line after its timestamp, and what the last repeat looked like.
    run: Option<Run>,
}

struct Run {
    key: String,
    repeats: u64,
    last: String,
}

/// Splits `ts [level] [scope] text` into the timestamp and the rest.
fn split(line: &str) -> Option<(&str, &str)> {
    let ts = line.get(..TIMESTAMP_LEN)?;
    Some((ts, line.get(TIMESTAMP_LEN + 1..)?.trim_end_matches('\n')))
}

/// `[level] [scope] ` of a formatted line.
fn prefix(rest: &str) -> &str {
    let mut end = 0;
    for _ in 0..2 {
        match rest[end..].find("] ") {
            Some(at) => end += at + 2,
            None => return "",
        }
    }
    &rest[..end]
}

impl<W: Write> Dedupe<W> {
    pub fn new(inner: W) -> Self {
        Self { inner, run: None }
    }

    fn close_run(&mut self) -> io::Result<()> {
        let Some(run) = self.run.take() else {
            return Ok(());
        };
        if run.repeats == 0 {
            return Ok(());
        }
        let Some((ts, rest)) = split(&run.last) else {
            return Ok(());
        };
        let line = format!(
            "{ts} {}Previous line repeated {} more times, the last at this time\n",
            prefix(rest),
            run.repeats
        );
        self.inner.write_all(line.as_bytes())
    }

    /// A failed count does not cost `buf`: on a failing log disk that line may
    /// be the one that explains the failure. The count's error goes to stderr,
    /// so `Err` means `buf` was not written.
    fn close_run_and_write(&mut self, buf: &[u8]) -> io::Result<usize> {
        if let Err(error) = self.close_run() {
            eprintln!("MemryNote could not write a log repeat count: {error}");
        }
        self.inner.write_all(buf)?;
        Ok(buf.len())
    }
}

impl<W: Write> Write for Dedupe<W> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let Ok(text) = std::str::from_utf8(buf) else {
            return self.close_run_and_write(buf);
        };
        let Some((_, rest)) = split(text) else {
            return self.close_run_and_write(buf);
        };
        if let Some(run) = self.run.as_mut().filter(|run| run.key == rest) {
            run.repeats += 1;
            run.last = text.to_owned();
            return Ok(buf.len());
        }
        let run = Run {
            key: rest.to_owned(),
            repeats: 0,
            last: text.to_owned(),
        };
        // A line that never reached the file starts no run: its retry is written, not counted.
        let written = self.close_run_and_write(buf)?;
        self.run = Some(run);
        Ok(written)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}

impl<W: Write> Drop for Dedupe<W> {
    fn drop(&mut self) {
        let _ = self.close_run();
        let _ = self.inner.flush();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(second: u32, level: &str, text: &str) -> String {
        format!("2026-01-02 03:04:{second:02}.000 [{level}] [Sync] {text}\n")
    }

    fn run(lines: &[String]) -> String {
        let mut out = Vec::new();
        {
            let mut dedupe = Dedupe::new(&mut out);
            for line in lines {
                dedupe.write_all(line.as_bytes()).expect("write");
            }
        }
        String::from_utf8(out).expect("utf8")
    }

    #[test]
    fn repeats_collapse_into_one_count_stamped_with_the_last_repeat() {
        let out = run(&[
            line(1, "warn", "a"),
            line(2, "warn", "a"),
            line(3, "warn", "a"),
            line(4, "info", "b"),
        ]);
        assert_eq!(
            out,
            format!(
                "{}{}{}",
                line(1, "warn", "a"),
                "2026-01-02 03:04:03.000 [warn] [Sync] Previous line repeated 2 more times, the last at this time\n",
                line(4, "info", "b")
            )
        );
    }

    #[test]
    fn a_pending_run_is_written_when_logging_stops() {
        let out = run(&[line(1, "info", "a"), line(2, "info", "a")]);
        assert!(out.ends_with(
            "[info] [Sync] Previous line repeated 1 more times, the last at this time\n"
        ));
    }

    /// Fails the write with index `fail_at`; every other write succeeds.
    struct FailOnce {
        out: Vec<u8>,
        writes: usize,
        fail_at: usize,
    }

    impl Write for FailOnce {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.writes += 1;
            if self.writes - 1 == self.fail_at {
                return Err(io::Error::other("disk full"));
            }
            self.out.extend_from_slice(buf);
            Ok(buf.len())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn a_failed_count_still_writes_the_next_line_and_reports_it_written() {
        let mut inner = FailOnce {
            out: Vec::new(),
            writes: 0,
            fail_at: 1,
        };
        let unsplittable = b"\xff not a formatted line\n";
        {
            let mut dedupe = Dedupe::new(&mut inner);
            let lines = [line(1, "warn", "a"), line(2, "warn", "a")];
            for line in &lines {
                dedupe.write_all(line.as_bytes()).expect("a");
            }
            let b = line(3, "error", "b");
            assert_eq!(dedupe.write(b.as_bytes()).expect("b"), b.len());
            dedupe
                .write_all(line(4, "error", "b").as_bytes())
                .expect("repeat");
            dedupe.inner.fail_at = 3;
            assert_eq!(
                dedupe.write(unsplittable).expect("unsplittable"),
                unsplittable.len()
            );
        }
        let out = String::from_utf8_lossy(&inner.out);
        assert_eq!(
            out,
            format!(
                "{}{}{}",
                line(1, "warn", "a"),
                line(3, "error", "b"),
                String::from_utf8_lossy(unsplittable)
            )
        );
    }

    #[test]
    fn a_line_that_failed_to_write_is_written_again_not_counted() {
        let mut inner = FailOnce {
            out: Vec::new(),
            writes: 0,
            fail_at: 0,
        };
        {
            let mut dedupe = Dedupe::new(&mut inner);
            let error = dedupe
                .write_all(line(1, "error", "x").as_bytes())
                .expect_err("the failed line is reported");
            assert_eq!(error.to_string(), "disk full");
            dedupe
                .write_all(line(2, "error", "x").as_bytes())
                .expect("retry");
        }
        let out = String::from_utf8_lossy(&inner.out);
        assert_eq!(out, line(2, "error", "x"));
    }

    #[test]
    fn a_different_level_or_text_is_not_a_repeat() {
        let out = run(&[
            line(1, "info", "a"),
            line(2, "warn", "a"),
            line(3, "warn", "b"),
        ]);
        assert_eq!(out.lines().count(), 3);
        assert!(!out.contains("Previous line"));
    }
}

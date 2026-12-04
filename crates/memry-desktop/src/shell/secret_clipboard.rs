//! The recovery phrase on the clipboard (`clipboard_write_sensitive`, `clipboard_clear_sensitive`).
//! Electron wrote it from the page and wiped the clipboard 30 s later
//! (`apps/desktop/src/renderer/src/components/sync/recovery-phrase-display.tsx:59-62`), when the
//! phrase screen closed (`:47`) and after the phrase was confirmed
//! (`apps/desktop/src/renderer/src/pages/settings/setup-wizard.tsx:214`). WebKit refuses a
//! clipboard write outside a user gesture, so the clear runs here: no gesture, focus or page is
//! needed. Unlike Electron it wipes only while the clipboard still holds the phrase. Each write
//! records the clipboard's change marker, and a clear compares the marker first.

use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

/// Electron's `CLIPBOARD_CLEAR_DELAY_MS` (`recovery-phrase-display.tsx:13`).
pub const CLEAR_AFTER: Duration = Duration::from_secs(30);

/// One state of the clipboard: macOS `changeCount`, Windows `GetClipboardSequenceNumber`, a digest
/// of the text on Linux. Any change to the clipboard changes it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Marker(pub u64);

/// The OS clipboard. Blocking: callers stay off the main thread. Errors never carry the text.
pub trait Pasteboard: Send + Sync {
    /// Puts `text` on the clipboard and returns the marker of that write.
    fn write_text(&self, text: &str) -> Result<Marker, String>;
    /// The marker of what the clipboard holds now.
    fn marker(&self) -> Result<Marker, String>;
    /// Empties the clipboard.
    fn clear(&self) -> Result<(), String>;
}

/// Runs `task` once, `delay` from now, off the main thread.
pub trait Timer: Send + Sync {
    fn after(&self, delay: Duration, task: Box<dyn FnOnce() + Send>);
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Cleared {
    /// The clipboard held the phrase, or could not be checked, and is empty now.
    Wiped,
    /// Something else was copied since; it stays.
    Replaced,
    /// No phrase is held: never copied, already cleared, or a newer copy owns the timer.
    Nothing,
}

#[derive(Default)]
struct Held {
    /// Counts writes, so a timer of an earlier copy does nothing.
    copy: u64,
    /// The marker of the phrase's write while it may still be on the clipboard.
    marker: Option<Marker>,
}

struct Inner {
    board: Box<dyn Pasteboard>,
    timer: Box<dyn Timer>,
    held: Mutex<Held>,
}

/// The one owner of the phrase's clipboard copy. Its lock orders a write against a clear.
#[derive(Clone)]
pub struct SecretClipboard {
    inner: Arc<Inner>,
}

impl SecretClipboard {
    pub fn new(board: impl Pasteboard + 'static, timer: impl Timer + 'static) -> Self {
        Self {
            inner: Arc::new(Inner {
                board: Box::new(board),
                timer: Box::new(timer),
                held: Mutex::new(Held::default()),
            }),
        }
    }

    /// Puts `text` on the clipboard and clears it after [`CLEAR_AFTER`] unless it was replaced.
    pub fn write(&self, text: &str) -> Result<(), String> {
        let mut held = self
            .inner
            .held
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let marker = self.inner.board.write_text(text)?;
        held.copy += 1;
        held.marker = Some(marker);
        let copy = held.copy;
        drop(held);
        let this = self.clone();
        self.inner.timer.after(
            CLEAR_AFTER,
            Box::new(move || {
                if let Err(error) = this.clear_copy(Some(copy)) {
                    tracing::warn!(
                        scope = "Clipboard",
                        "the recovery phrase was not cleared: {error}"
                    );
                }
            }),
        );
        Ok(())
    }

    /// Clears the phrase now if the clipboard still holds it.
    pub fn clear(&self) -> Result<Cleared, String> {
        self.clear_copy(None)
    }

    fn clear_copy(&self, copy: Option<u64>) -> Result<Cleared, String> {
        let mut held = self
            .inner
            .held
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let Some(recorded) = held.marker else {
            return Ok(Cleared::Nothing);
        };
        if copy.is_some_and(|copy| copy != held.copy) {
            return Ok(Cleared::Nothing);
        }
        match self.inner.board.marker() {
            Ok(now) if now != recorded => {
                held.marker = None;
                return Ok(Cleared::Replaced);
            }
            Ok(_) => {}
            // Unverifiable: wiping someone else's copy beats leaving the phrase behind.
            Err(error) => tracing::warn!(
                scope = "Clipboard",
                "the clipboard could not be checked, clearing it: {error}"
            ),
        }
        // A failed clear keeps the hold, so the next clear tries again.
        self.inner.board.clear()?;
        held.marker = None;
        Ok(Cleared::Wiped)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default)]
    struct Board {
        text: Option<String>,
        changes: u64,
        clears: u32,
        unreadable: bool,
        failing: bool,
    }

    #[derive(Clone, Default)]
    struct FakeBoard(Arc<Mutex<Board>>);

    impl FakeBoard {
        fn state(&self) -> std::sync::MutexGuard<'_, Board> {
            self.0.lock().unwrap()
        }

        /// Another app, or the user, copies `text`.
        fn copy_elsewhere(&self, text: &str) {
            let mut board = self.state();
            board.text = Some(text.to_owned());
            board.changes += 1;
        }

        fn text(&self) -> Option<String> {
            self.state().text.clone()
        }
    }

    impl Pasteboard for FakeBoard {
        fn write_text(&self, text: &str) -> Result<Marker, String> {
            let mut board = self.state();
            if board.failing {
                return Err("write refused".into());
            }
            board.text = Some(text.to_owned());
            board.changes += 1;
            Ok(Marker(board.changes))
        }

        fn marker(&self) -> Result<Marker, String> {
            let board = self.state();
            if board.unreadable {
                return Err("no access".into());
            }
            Ok(Marker(board.changes))
        }

        fn clear(&self) -> Result<(), String> {
            let mut board = self.state();
            if board.failing {
                return Err("clear refused".into());
            }
            board.text = None;
            board.changes += 1;
            board.clears += 1;
            Ok(())
        }
    }

    type Task = Box<dyn FnOnce() + Send>;
    type Scheduled = Vec<(Duration, Option<Task>)>;

    /// Records each scheduled task; a test fires it, so no test waits on the clock.
    #[derive(Clone, Default)]
    struct FakeTimer(Arc<Mutex<Scheduled>>);

    impl FakeTimer {
        fn delays(&self) -> Vec<Duration> {
            self.0
                .lock()
                .unwrap()
                .iter()
                .map(|(delay, _)| *delay)
                .collect()
        }

        fn fire(&self, index: usize) {
            let task = self.0.lock().unwrap()[index].1.take().expect("fired twice");
            task();
        }
    }

    impl Timer for FakeTimer {
        fn after(&self, delay: Duration, task: Task) {
            self.0.lock().unwrap().push((delay, Some(task)));
        }
    }

    const PHRASE: &str = "alpha beta gamma";

    fn setup() -> (SecretClipboard, FakeBoard, FakeTimer) {
        let board = FakeBoard::default();
        let timer = FakeTimer::default();
        (
            SecretClipboard::new(board.clone(), timer.clone()),
            board,
            timer,
        )
    }

    #[test]
    fn the_timer_clears_the_phrase_30_seconds_after_the_copy() {
        let (secret, board, timer) = setup();
        secret.write(PHRASE).unwrap();
        assert_eq!(board.text().as_deref(), Some(PHRASE));
        assert_eq!(timer.delays(), [Duration::from_secs(30)]);

        timer.fire(0);

        assert_eq!(board.text(), None);
    }

    #[test]
    fn text_copied_after_the_phrase_stays() {
        let (secret, board, timer) = setup();
        secret.write(PHRASE).unwrap();
        board.copy_elsewhere("grocery list");

        timer.fire(0);
        assert_eq!(secret.clear(), Ok(Cleared::Nothing));

        assert_eq!(board.text().as_deref(), Some("grocery list"));
        assert_eq!(board.state().clears, 0);
    }

    #[test]
    fn an_unreadable_marker_clears_the_clipboard() {
        let (secret, board, _timer) = setup();
        secret.write(PHRASE).unwrap();
        board.state().unreadable = true;

        assert_eq!(secret.clear(), Ok(Cleared::Wiped));
        assert_eq!(board.text(), None);
    }

    #[test]
    fn a_clear_now_leaves_nothing_for_the_timer() {
        let (secret, board, timer) = setup();
        secret.write(PHRASE).unwrap();
        assert_eq!(secret.clear(), Ok(Cleared::Wiped));
        board.copy_elsewhere("grocery list");

        timer.fire(0);

        assert_eq!(board.text().as_deref(), Some("grocery list"));
        assert_eq!(board.state().clears, 1);
    }

    #[test]
    fn a_newer_copy_owns_the_timer() {
        let (secret, board, timer) = setup();
        secret.write(PHRASE).unwrap();
        secret.write(PHRASE).unwrap();

        timer.fire(0);
        assert_eq!(board.text().as_deref(), Some(PHRASE));
        timer.fire(1);

        assert_eq!(board.text(), None);
    }

    #[test]
    fn a_failed_clear_is_returned_and_tried_again() {
        let (secret, board, _timer) = setup();
        secret.write(PHRASE).unwrap();
        board.state().failing = true;
        assert_eq!(secret.clear(), Err("clear refused".into()));

        board.state().failing = false;
        assert_eq!(secret.clear(), Ok(Cleared::Wiped));
        assert_eq!(board.text(), None);
    }

    #[test]
    fn nothing_is_cleared_when_the_phrase_was_never_copied() {
        let (secret, board, _timer) = setup();
        board.copy_elsewhere("grocery list");

        assert_eq!(secret.clear(), Ok(Cleared::Nothing));
        assert_eq!(board.text().as_deref(), Some("grocery list"));
    }

    #[test]
    fn a_refused_write_schedules_no_clear() {
        let (secret, board, timer) = setup();
        board.state().failing = true;

        assert_eq!(secret.write(PHRASE), Err("write refused".into()));
        assert!(timer.delays().is_empty());
    }
}

//! Which window has a canvas mounted in its editor: port of `canvas/live-registry.ts`, fed by
//! `canvas_live_opened` / `canvas_live_closed`. An agent write to a canvas the user has open must
//! reach that editor, or its next autosave overwrites the write. A stale entry is harmless: the
//! write falls back to the headless path, which is guarded by the read stamp.
//!
//! One canvas can be mounted several times at once: in two windows, or in one window as its tab
//! plus an editing board in a note or a split pane. Each window's mounts are counted, so closing
//! one mount leaves the canvas live while another is still open (#7399). Electron keeps one
//! owner per canvas and drops it on the first close (`live-registry.ts:16-37`).

use std::collections::HashMap;
use std::sync::Mutex;

#[derive(Default)]
pub struct LiveCanvases(Mutex<Registry>);

/// Per canvas, the windows that have it mounted with their mount counts, least recently opened
/// first. A count never reaches zero: the window leaves the list instead.
#[derive(Default)]
struct Registry {
    mounts: HashMap<String, Vec<(String, u32)>>,
}

impl LiveCanvases {
    /// `markCanvasOpen`: one more mount in `window`, which becomes the canvas's latest window.
    pub fn open(&self, canvas_id: &str, window: &str) {
        let mut registry = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let windows = registry.mounts.entry(canvas_id.to_owned()).or_default();
        let count = windows
            .iter()
            .position(|(label, _)| label == window)
            .map_or(0, |at| windows.remove(at).1);
        windows.push((window.to_owned(), count + 1));
    }

    /// `markCanvasClosed`: one mount fewer in `window`. The canvas stays live in `window` while it
    /// has another mount there, and in every other window that has it mounted.
    pub fn close(&self, canvas_id: &str, window: &str) {
        let mut registry = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let Some(windows) = registry.mounts.get_mut(canvas_id) else {
            return;
        };
        if let Some(at) = windows.iter().position(|(label, _)| label == window) {
            windows[at].1 -= 1;
            if windows[at].1 == 0 {
                windows.remove(at);
            }
        }
        if windows.is_empty() {
            registry.mounts.remove(canvas_id);
        }
    }

    /// `forgetWindow`: a closed or reloaded window has nothing mounted.
    pub fn forget_window(&self, window: &str) {
        let mut registry = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        registry.mounts.retain(|_, windows| {
            windows.retain(|(label, _)| label != window);
            !windows.is_empty()
        });
    }

    /// `getCanvasWindowId`: the window that most recently mounted the canvas and still has it.
    pub fn window_of(&self, canvas_id: &str) -> Option<String> {
        let registry = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        registry
            .mounts
            .get(canvas_id)
            .and_then(|windows| windows.last())
            .map(|(label, _)| label.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::LiveCanvases;

    #[test]
    fn the_latest_opener_owns_a_canvas_until_it_closes_it() {
        let live = LiveCanvases::default();
        assert_eq!(live.window_of("c1"), None);
        live.open("c1", "main");
        assert_eq!(live.window_of("c1").as_deref(), Some("main"));
        live.open("c1", "w2");
        live.close("c1", "main");
        assert_eq!(live.window_of("c1").as_deref(), Some("w2"));
        live.close("c1", "w2");
        assert_eq!(live.window_of("c1"), None);
    }

    #[test]
    fn closing_the_canvas_in_one_window_leaves_it_live_in_the_other() {
        let live = LiveCanvases::default();
        live.open("c1", "main");
        live.open("c1", "w2");
        live.close("c1", "w2");
        assert_eq!(live.window_of("c1").as_deref(), Some("main"));
        live.close("c1", "main");
        assert_eq!(live.window_of("c1"), None);
    }

    #[test]
    fn a_window_keeps_a_canvas_while_any_of_its_mounts_is_open() {
        // Its tab plus an editing board in a split pane; also a remount whose new open reached
        // main before the old mount's close.
        let live = LiveCanvases::default();
        live.open("c1", "main");
        live.open("c1", "main");
        live.close("c1", "main");
        assert_eq!(live.window_of("c1").as_deref(), Some("main"));
        live.close("c1", "main");
        assert_eq!(live.window_of("c1"), None);
        // A close with no mount left changes nothing.
        live.close("c1", "main");
        live.open("c1", "main");
        assert_eq!(live.window_of("c1").as_deref(), Some("main"));
    }

    #[test]
    fn a_closed_window_owns_nothing() {
        let live = LiveCanvases::default();
        live.open("c1", "main");
        live.open("c1", "main");
        live.open("c2", "main");
        live.open("c3", "w2");
        live.open("c1", "w2");
        live.open("c1", "main");
        live.forget_window("main");
        assert_eq!(live.window_of("c1").as_deref(), Some("w2"));
        assert_eq!(live.window_of("c2"), None);
        assert_eq!(live.window_of("c3").as_deref(), Some("w2"));
        live.open("c1", "main");
        assert_eq!(live.window_of("c1").as_deref(), Some("main"));
        live.close("c1", "main");
        assert_eq!(live.window_of("c1").as_deref(), Some("w2"));
    }
}

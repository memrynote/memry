//! Remembering the main window's size and position: port of
//! `apps/desktop/src/main/window-bounds.ts`. All values are logical (DIP) units, as Electron
//! stores them, so a file written by one build opens correctly in the other.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// Sizes below these are corrupt or stale and would give an unusable window.
const MIN_WIDTH: i32 = 400;
const MIN_HEIGHT: i32 = 300;
/// A saved position is reused only when this much of the window lands on a display's work area.
const MIN_VISIBLE_X: i64 = 100;
const MIN_VISIBLE_Y: i64 = 50;

/// The trailing debounce of the noisy resize and move streams. A drag settles into one write.
pub const PERSIST_DELAY_MS: u64 = 1500;

/// `windowBounds` in `memry-config.json`. Unknown keys of other builds round-trip through
/// `extra`; `isFullScreen` is written by Electron although its TypeScript type omits it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct StoredWindowBounds {
    pub width: i32,
    pub height: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub x: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub y: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_maximized: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_full_screen: Option<bool>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl Default for StoredWindowBounds {
    fn default() -> Self {
        Self {
            width: 0,
            height: 0,
            x: None,
            y: None,
            is_maximized: None,
            is_full_screen: None,
            extra: Map::new(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

/// A display's usable area.
pub type WorkArea = Rect;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Fallback {
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedBounds {
    pub width: i32,
    pub height: i32,
    pub position: Option<(i32, i32)>,
    pub maximize: bool,
    pub full_screen: bool,
}

/// Widened before the add: a hand-edited `x` near `i32::MAX` must not overflow.
fn end(start: i32, len: i32) -> i64 {
    i64::from(start) + i64::from(len)
}

fn position_visible(rect: Rect, displays: &[WorkArea]) -> bool {
    displays.iter().any(|area| {
        let overlap_x = end(rect.x, rect.width).min(end(area.x, area.width))
            - i64::from(rect.x).max(i64::from(area.x));
        let overlap_y = end(rect.y, rect.height).min(end(area.y, area.height))
            - i64::from(rect.y).max(i64::from(area.y));
        overlap_x >= MIN_VISIBLE_X && overlap_y >= MIN_VISIBLE_Y
    })
}

/// `(width, height)` capped to the work area with the largest area (never below the minimum
/// size); unchanged with no display. Capping each side to the widest and the tallest display
/// separately gave a wide-short plus narrow-tall pair a size that fit neither.
fn fit((width, height): (i32, i32), areas: &[WorkArea]) -> (i32, i32) {
    let Some(largest) = areas
        .iter()
        .max_by_key(|a| i64::from(a.width) * i64::from(a.height))
    else {
        return (width, height);
    };
    (
        width.min(largest.width.max(MIN_WIDTH)),
        height.min(largest.height.max(MIN_HEIGHT)),
    )
}

/// How to open the main window given the saved bounds. No usable size gives the fallback,
/// centered by the OS. The size returned is the normal (restored) size. A window the OS centres
/// is capped to the largest work area: Electron keeps the saved size whatever the displays are
/// (`apps/desktop/src/main/window-bounds.ts:91-96`), so a size saved on an unplugged 4K monitor
/// opened larger than the laptop screen with its title bar above the top edge.
pub fn resolve_startup_bounds(
    saved: Option<&StoredWindowBounds>,
    displays: &[WorkArea],
    fallback: Fallback,
) -> ResolvedBounds {
    let Some(saved) = saved.filter(|s| s.width >= MIN_WIDTH && s.height >= MIN_HEIGHT) else {
        return ResolvedBounds {
            width: fallback.width,
            height: fallback.height,
            position: None,
            maximize: false,
            full_screen: false,
        };
    };
    let position = match (saved.x, saved.y) {
        (Some(x), Some(y))
            if position_visible(
                Rect {
                    x,
                    y,
                    width: saved.width,
                    height: saved.height,
                },
                displays,
            ) =>
        {
            Some((x, y))
        }
        _ => None,
    };
    let (width, height) = match position {
        Some(_) => (saved.width, saved.height),
        None => fit((saved.width, saved.height), displays),
    };
    ResolvedBounds {
        width,
        height,
        position,
        maximize: saved.is_maximized == Some(true),
        full_screen: saved.is_full_screen == Some(true),
    }
}

/// What the window reports right now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WindowState {
    pub minimized: bool,
    pub visible: bool,
    pub maximized: bool,
    pub full_screen: bool,
    pub bounds: Rect,
}

/// What to remember: the normal rectangle plus the mode flags.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Capture {
    pub rect: Rect,
    pub maximized: bool,
    pub full_screen: bool,
}

impl StoredWindowBounds {
    /// Replaces the known fields with `capture` and keeps every unknown key.
    pub fn apply(&mut self, capture: Capture) {
        self.width = capture.rect.width;
        self.height = capture.rect.height;
        self.x = Some(capture.rect.x);
        self.y = Some(capture.rect.y);
        self.is_maximized = Some(capture.maximized);
        self.is_full_screen = Some(capture.full_screen);
    }
}

/// Tauri has no `getNormalBounds`, so the last rectangle seen while the window was neither
/// maximized nor fullscreen stands in for it. Also drops writes that repeat the last one.
#[derive(Debug, Default)]
pub struct BoundsTracker {
    last_normal: Option<Rect>,
    last_written: Option<Capture>,
}

impl BoundsTracker {
    /// Feeds a resize or move. Only a trustworthy normal state updates the remembered rect.
    pub fn observe(&mut self, state: WindowState) {
        if state.visible && !state.minimized && !state.maximized && !state.full_screen {
            self.last_normal = Some(state.bounds);
        }
    }

    /// The state to persist, or `None` when the snapshot cannot be trusted (minimized and
    /// hidden windows report a restored, non-maximized rectangle on Windows, which would
    /// downgrade a maximized window) or repeats the last write.
    pub fn capture(&mut self, state: WindowState) -> Option<Capture> {
        if state.minimized || !state.visible {
            return None;
        }
        self.observe(state);
        let rect = if state.maximized || state.full_screen {
            self.last_normal.unwrap_or(state.bounds)
        } else {
            state.bounds
        };
        let capture = Capture {
            rect,
            maximized: state.maximized,
            full_screen: state.full_screen,
        };
        if self.last_written == Some(capture) {
            return None;
        }
        self.last_written = Some(capture);
        Some(capture)
    }

    /// Forgets that `capture` was written, after its write failed, so the next one retries.
    pub fn write_failed(&mut self) {
        self.last_written = None;
    }
}

/// The compact window the vault picker uses, and the app window's default size.
pub const PICKER_SIZE: Fallback = Fallback {
    width: 900,
    height: 720,
};
pub const DEFAULT_MAIN_SIZE: Fallback = Fallback {
    width: 1550,
    height: 900,
};

/// What the window does when the vault opens or closes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PickerTransition {
    None,
    /// Grow from the picker to the app window, then maximize when the saved state says so.
    Grow {
        size: Fallback,
        maximize: bool,
    },
    ShrinkToPicker,
}

/// The picker size, or smaller: the OS shrinks a window that does not fit its screen (a 768 px
/// laptop cannot hold 720 px under a taskbar), and such a window is still the picker.
fn is_picker_size((width, height): (i32, i32)) -> bool {
    width <= PICKER_SIZE.width && height <= PICKER_SIZE.height
}

/// Port of the `onVaultStatusChanged` handler of `apps/desktop/src/main/index.ts`. A window the
/// user already sized or maximized is left alone: only the genuine picker to app transition
/// acts. A vault switch closes one vault before it opens the next, and shrinking in that gap
/// would make the window jump. The grown size is capped to the largest work area: Electron
/// grows to the saved size whatever the displays are (`apps/desktop/src/main/index.ts:865-869`),
/// so a size saved on an unplugged 4K monitor grew past the laptop screen.
pub fn picker_transition(
    vault_open: bool,
    switching: bool,
    maximized: bool,
    size: (i32, i32),
    saved: Option<&StoredWindowBounds>,
    displays: &[WorkArea],
) -> PickerTransition {
    if !vault_open {
        return if switching || is_picker_size(size) {
            PickerTransition::None
        } else {
            PickerTransition::ShrinkToPicker
        };
    }
    if maximized || !is_picker_size(size) {
        return PickerTransition::None;
    }
    let (width, height) = fit(
        saved.map_or((DEFAULT_MAIN_SIZE.width, DEFAULT_MAIN_SIZE.height), |s| {
            (s.width, s.height)
        }),
        displays,
    );
    PickerTransition::Grow {
        size: Fallback { width, height },
        maximize: saved.is_some_and(|s| s.is_maximized == Some(true)),
    }
}

#[cfg(test)]
mod tests;

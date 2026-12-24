use super::*;
use serde_json::json;

const FALLBACK: Fallback = Fallback {
    width: 1550,
    height: 900,
};
const PRIMARY: WorkArea = Rect {
    x: 0,
    y: 0,
    width: 1440,
    height: 900,
};
const LARGE: WorkArea = Rect {
    x: 0,
    y: 0,
    width: 2560,
    height: 1440,
};

fn saved(width: i32, height: i32, x: Option<i32>, y: Option<i32>) -> StoredWindowBounds {
    StoredWindowBounds {
        width,
        height,
        x,
        y,
        ..StoredWindowBounds::default()
    }
}

#[test]
fn no_saved_bounds_gives_the_fallback() {
    let r = resolve_startup_bounds(None, &[PRIMARY], FALLBACK);
    assert_eq!((r.width, r.height, r.position), (1550, 900, None));
    assert!(!r.maximize && !r.full_screen);
}

#[test]
fn corrupt_size_gives_the_fallback() {
    let s = saved(399, 800, Some(0), Some(0));
    assert_eq!(
        resolve_startup_bounds(Some(&s), &[PRIMARY], FALLBACK).width,
        1550
    );
    let s = saved(800, 299, Some(0), Some(0));
    assert_eq!(
        resolve_startup_bounds(Some(&s), &[PRIMARY], FALLBACK).height,
        900
    );
}

#[test]
fn restores_a_visible_position() {
    let s = saved(1200, 800, Some(100), Some(60));
    let r = resolve_startup_bounds(Some(&s), &[PRIMARY], FALLBACK);
    assert_eq!(r.position, Some((100, 60)));
    assert_eq!((r.width, r.height), (1200, 800));
}

#[test]
fn drops_an_off_screen_position_and_keeps_the_size() {
    let s = saved(1200, 800, Some(5000), Some(60));
    let r = resolve_startup_bounds(Some(&s), &[PRIMARY], FALLBACK);
    assert_eq!(r.position, None);
    assert_eq!((r.width, r.height), (1200, 800));
}

fn open(s: &StoredWindowBounds, displays: &[WorkArea]) -> (i32, i32, Option<(i32, i32)>) {
    let r = resolve_startup_bounds(Some(s), displays, FALLBACK);
    (r.width, r.height, r.position)
}

#[test]
fn a_centred_window_is_capped_to_the_largest_work_area() {
    let s = saved(3600, 2000, Some(5000), Some(0));
    assert_eq!(open(&s, &[PRIMARY]), (1440, 900, None));
    let big = Rect {
        x: 1440,
        y: 0,
        width: 2560,
        height: 1400,
    };
    let s = saved(3600, 2000, Some(9000), Some(0));
    assert_eq!(open(&s, &[PRIMARY, big]), (2560, 1400, None));
    let tiny = Rect {
        width: 320,
        height: 240,
        ..PRIMARY
    };
    assert_eq!(open(&s, &[tiny]), (MIN_WIDTH, MIN_HEIGHT, None));
    assert_eq!(open(&s, &[]), (3600, 2000, None));
}

#[test]
fn a_visible_position_keeps_the_saved_size() {
    let s = saved(3600, 2000, Some(0), Some(0));
    assert_eq!(open(&s, &[PRIMARY]), (3600, 2000, Some((0, 0))));
}

#[test]
fn a_position_near_i32_max_is_dropped_without_overflow() {
    let s = saved(1200, 800, Some(i32::MAX), Some(0));
    assert_eq!(open(&s, &[PRIMARY]), (1200, 800, None));
    let s = saved(1200, 800, Some(0), Some(i32::MAX));
    assert_eq!(open(&s, &[PRIMARY]), (1200, 800, None));
}

#[test]
fn needs_a_100_by_50_overlap() {
    // 99 px of overlap in x: not visible. 100: visible.
    let s = saved(1200, 800, Some(1341), Some(0));
    assert_eq!(
        resolve_startup_bounds(Some(&s), &[PRIMARY], FALLBACK).position,
        None
    );
    let s = saved(1200, 800, Some(1340), Some(0));
    assert_eq!(
        resolve_startup_bounds(Some(&s), &[PRIMARY], FALLBACK).position,
        Some((1340, 0))
    );
    let s = saved(1200, 800, Some(0), Some(851));
    assert_eq!(
        resolve_startup_bounds(Some(&s), &[PRIMARY], FALLBACK).position,
        None
    );
}

#[test]
fn a_second_display_counts() {
    let second = Rect {
        x: 1440,
        y: 0,
        width: 1920,
        height: 1080,
    };
    let s = saved(1200, 800, Some(1500), Some(10));
    assert_eq!(
        resolve_startup_bounds(Some(&s), &[PRIMARY, second], FALLBACK).position,
        Some((1500, 10))
    );
    assert_eq!(
        resolve_startup_bounds(Some(&s), &[PRIMARY], FALLBACK).position,
        None
    );
}

#[test]
fn mode_flags_pass_through() {
    let mut s = saved(1200, 800, Some(100), Some(60));
    s.is_maximized = Some(true);
    let r = resolve_startup_bounds(Some(&s), &[PRIMARY], FALLBACK);
    assert!(r.maximize && !r.full_screen);
    s.is_maximized = None;
    s.is_full_screen = Some(true);
    let r = resolve_startup_bounds(Some(&s), &[PRIMARY], FALLBACK);
    assert!(!r.maximize && r.full_screen);
}

fn state(bounds: Rect) -> WindowState {
    WindowState {
        minimized: false,
        visible: true,
        maximized: false,
        full_screen: false,
        bounds,
    }
}

const A: Rect = Rect {
    x: 10,
    y: 20,
    width: 1000,
    height: 700,
};
const SCREEN: Rect = Rect {
    x: 0,
    y: 0,
    width: 1440,
    height: 900,
};

#[test]
fn captures_the_current_bounds_when_normal() {
    let mut t = BoundsTracker::default();
    let c = t.capture(state(A)).unwrap();
    assert_eq!((c.rect, c.maximized, c.full_screen), (A, false, false));
}

#[test]
fn maximized_keeps_the_last_normal_rect() {
    let mut t = BoundsTracker::default();
    t.observe(state(A));
    let c = t
        .capture(WindowState {
            maximized: true,
            ..state(SCREEN)
        })
        .unwrap();
    assert_eq!((c.rect, c.maximized), (A, true));
    let c = t
        .capture(WindowState {
            full_screen: true,
            ..state(SCREEN)
        })
        .unwrap();
    assert_eq!((c.rect, c.full_screen), (A, true));
}

#[test]
fn untrusted_states_are_skipped() {
    let mut t = BoundsTracker::default();
    assert!(
        t.capture(WindowState {
            minimized: true,
            ..state(A)
        })
        .is_none()
    );
    assert!(
        t.capture(WindowState {
            visible: false,
            ..state(A)
        })
        .is_none()
    );
}

#[test]
fn identical_captures_are_dropped_until_a_write_fails() {
    let mut t = BoundsTracker::default();
    assert!(t.capture(state(A)).is_some());
    assert!(t.capture(state(A)).is_none());
    t.write_failed();
    assert!(t.capture(state(A)).is_some());
}

#[test]
fn an_electron_file_round_trips_with_unknown_keys() {
    let text = r#"{"width":1200,"height":800,"x":100,"y":60,"isMaximized":true,"isFullScreen":false,"displayId":3}"#;
    let mut stored: StoredWindowBounds = serde_json::from_str(text).unwrap();
    assert_eq!(serde_json::to_string(&stored).unwrap(), text);
    stored.apply(Capture {
        rect: A,
        maximized: false,
        full_screen: false,
    });
    let value = serde_json::to_value(&stored).unwrap();
    assert_eq!(
        value,
        json!({"width":1000,"height":700,"x":10,"y":20,"isMaximized":false,"isFullScreen":false,"displayId":3})
    );
}

#[test]
fn a_file_without_optional_keys_stays_without_them() {
    let text = r#"{"width":1200,"height":800}"#;
    let stored: StoredWindowBounds = serde_json::from_str(text).unwrap();
    assert_eq!(serde_json::to_string(&stored).unwrap(), text);
}

#[test]
fn picker_grows_only_from_the_picker_size() {
    let picker = (900, 720);
    let mut s = saved(1200, 800, None, None);
    s.is_maximized = Some(true);
    assert_eq!(
        picker_transition(true, false, false, picker, Some(&s), &[LARGE]),
        PickerTransition::Grow {
            size: Fallback {
                width: 1200,
                height: 800
            },
            maximize: true
        }
    );
    assert_eq!(
        picker_transition(true, false, false, picker, None, &[LARGE]),
        PickerTransition::Grow {
            size: DEFAULT_MAIN_SIZE,
            maximize: false
        }
    );
    assert_eq!(
        picker_transition(true, false, false, (1000, 700), Some(&s), &[LARGE]),
        PickerTransition::None
    );
    // A picker the OS shrank to fit a small screen still grows.
    assert_eq!(
        picker_transition(true, false, false, (900, 686), None, &[LARGE]),
        PickerTransition::Grow {
            size: DEFAULT_MAIN_SIZE,
            maximize: false
        }
    );
    assert_eq!(
        picker_transition(true, false, true, picker, Some(&s), &[LARGE]),
        PickerTransition::None
    );
}

#[test]
fn picker_shrinks_unless_a_switch_is_running() {
    assert_eq!(
        picker_transition(false, false, false, (1550, 900), None, &[LARGE]),
        PickerTransition::ShrinkToPicker
    );
    assert_eq!(
        picker_transition(false, true, false, (1550, 900), None, &[LARGE]),
        PickerTransition::None
    );
    assert_eq!(
        picker_transition(false, false, false, (900, 720), None, &[LARGE]),
        PickerTransition::None
    );
}

#[test]
fn picker_grows_to_a_size_capped_to_the_work_area() {
    let s = saved(3600, 2000, Some(0), Some(0));
    assert_eq!(
        picker_transition(true, false, false, (900, 720), Some(&s), &[PRIMARY]),
        PickerTransition::Grow {
            size: Fallback {
                width: 1440,
                height: 900
            },
            maximize: false
        }
    );
    // The default size is capped too.
    let small = Rect {
        width: 1366,
        height: 728,
        ..PRIMARY
    };
    assert_eq!(
        picker_transition(true, false, false, (900, 686), None, &[small]),
        PickerTransition::Grow {
            size: Fallback {
                width: 1366,
                height: 728
            },
            maximize: false
        }
    );
    // No display reported: the saved size is kept.
    assert_eq!(
        picker_transition(true, false, false, (900, 720), Some(&s), &[]),
        PickerTransition::Grow {
            size: Fallback {
                width: 3600,
                height: 2000
            },
            maximize: false
        }
    );
}

#[test]
fn the_cap_fits_one_display_not_the_widest_and_the_tallest() {
    let wide_short = Rect {
        x: 0,
        y: 0,
        width: 2560,
        height: 600,
    };
    let narrow_tall = Rect {
        x: 2560,
        y: 0,
        width: 800,
        height: 1600,
    };
    let displays = [wide_short, narrow_tall];
    let fits_one = |(width, height): (i32, i32)| {
        displays
            .iter()
            .any(|a| width <= a.width && height <= a.height)
    };
    let s = saved(3600, 2000, Some(9000), Some(0));
    let (width, height, _) = open(&s, &displays);
    assert!(fits_one((width, height)), "{width}x{height}");
    let grown = match picker_transition(true, false, false, (900, 720), Some(&s), &displays) {
        PickerTransition::Grow { size, .. } => (size.width, size.height),
        other => panic!("{other:?}"),
    };
    assert!(fits_one(grown), "{grown:?}");
}

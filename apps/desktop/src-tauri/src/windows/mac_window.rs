//! AppKit calls tao has no API for: the edge tab floats on every Space, full-screen ones included,
//! comes to the front without activating the app, and hears the pointer while it is not the key
//! window; the sticky and quick capture take the keyboard on any display, whatever app was in
//! front.

use std::cell::RefCell;
use std::ptr::NonNull;
use std::sync::OnceLock;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use block2::RcBlock;
use objc2::ffi::{class_addMethod, method_getTypeEncoding};
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, Imp, NSObjectProtocol, Sel};
use objc2::{
    AnyThread, ClassType, DefinedClass, MainThreadMarker, MainThreadOnly, Message, define_class,
    msg_send, sel,
};
use objc2_app_kit::{
    NSApplication, NSApplicationDidBecomeActiveNotification, NSEvent, NSFloatingWindowLevel,
    NSTrackingArea, NSTrackingAreaOptions, NSWindow, NSWindowCollectionBehavior,
    NSWindowOcclusionState, NSWindowStyleMask,
};
use objc2_foundation::{NSNotification, NSNotificationCenter, NSObject, NSOperationQueue, NSRect};
use tauri::{AppHandle, WebviewWindow, Wry};

fn ns_window(window: &WebviewWindow<Wry>) -> Option<&NSWindow> {
    let pointer = window
        .ns_window()
        .map_err(|error| {
            let label = window.label();
            tracing::warn!(scope = "MacWindow", "no NSWindow for {label}: {error}");
        })
        .ok()?;
    // SAFETY: tao's NSWindow, alive while `window` is; used on the main thread only.
    unsafe { pointer.cast::<NSWindow>().as_ref() }
}

/// AppKit can suspend a covered WKWebView even when its window is not minimized.
pub(super) fn is_on_screen(window: &WebviewWindow<Wry>) -> bool {
    ns_window(window).is_none_or(|window| {
        window
            .occlusionState()
            .contains(NSWindowOcclusionState::Visible)
    })
}

/// The edge tab's NSWindow, which [`panel_style_mask`] reports as a non-activating panel.
static PANEL_WINDOW: AtomicUsize = AtomicUsize::new(0);

/// `styleMask` added to tao's window class: NSWindow's mask, plus `NonactivatingPanel` for the
/// edge tab. AppKit reserves that bit for NSPanel; it lets a window of a regular app float over
/// another app's full-screen Space.
unsafe extern "C-unwind" fn panel_style_mask(this: &NSWindow, _cmd: Sel) -> NSWindowStyleMask {
    // SAFETY: `this` is a TaoWindow, an NSWindow subclass, and NSWindow implements `styleMask`.
    let own: NSWindowStyleMask = unsafe { msg_send![super(this, NSWindow::class()), styleMask] };
    if std::ptr::from_ref(this) as usize == PANEL_WINDOW.load(Ordering::Relaxed) {
        own | NSWindowStyleMask::NonactivatingPanel
    } else {
        own
    }
}

/// Electron's `type: 'panel'` (`shell/browser/ui/cocoa/electron_ns_panel.mm`): the window's
/// `styleMask` also reports `NonactivatingPanel`. Electron builds its panel from a subclass; here
/// the window already exists and WebKit observes it through a KVO subclass, which a class swap
/// would break (its frame went to zero), so tao's `TaoWindow` gains the getter and it answers for
/// the tab's window only. `false` when the window is not a TaoWindow or the getter could not be
/// added.
fn report_panel(ns_window: &NSWindow) -> bool {
    static ADDED: OnceLock<bool> = OnceLock::new();
    let Some(tao) = AnyClass::get(c"TaoWindow") else {
        return false;
    };
    let added = *ADDED.get_or_init(|| {
        let Some(method) = NSWindow::class().instance_method(sel!(styleMask)) else {
            return false;
        };
        let getter: unsafe extern "C-unwind" fn(&NSWindow, Sel) -> NSWindowStyleMask =
            panel_style_mask;
        // SAFETY: an IMP is any method function pointer; the runtime calls it with the
        // signature of NSWindow's `styleMask`, whose type encoding it is registered under.
        // TaoWindow does not implement `styleMask` itself, so this adds an override and replaces
        // nothing.
        unsafe {
            let imp: Imp = std::mem::transmute(getter);
            class_addMethod(
                std::ptr::from_ref(tao).cast_mut(),
                sel!(styleMask),
                imp,
                method_getTypeEncoding(method),
            )
            .as_bool()
        }
    });
    if !added || !ns_window.isKindOfClass(tao) {
        return false;
    }
    PANEL_WINDOW.store(std::ptr::from_ref(ns_window) as usize, Ordering::Relaxed);
    true
}

/// Electron's `setAlwaysOnTop(true, 'floating')` and `setVisibleOnAllWorkspaces(true,
/// {visibleOnFullScreen: true, skipTransformProcessType: true})` (`edge-tab.ts:91-97`). AppKit
/// keeps a regular app's window off another app's full-screen Space, whatever its collection
/// behaviour (`native_window_mac.mm` `SetVisibleOnAllWorkspaces`): the tab reports the
/// non-activating panel style, so it joins that Space and the Dock icon never goes.
pub fn float_on_every_space(window: &WebviewWindow<Wry>) {
    if MainThreadMarker::new().is_none() {
        tracing::warn!(
            scope = "StickyEdgeTab",
            "edge tab set up off the main thread: it stays off full-screen Spaces"
        );
        return;
    }
    let Some(ns_window) = ns_window(window) else {
        return;
    };
    if !report_panel(ns_window) {
        tracing::warn!(
            scope = "StickyEdgeTab",
            "the edge tab's window cannot report the panel style: it stays off full-screen Spaces"
        );
    }
    ns_window.setLevel(NSFloatingWindowLevel);
    ns_window.setCollectionBehavior(
        NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::FullScreenAuxiliary,
    );
}

/// `showInactive`: in front of every window, the app left inactive.
pub fn show_inactive(window: &WebviewWindow<Wry>) {
    if MainThreadMarker::new().is_none() {
        tracing::warn!(
            scope = "StickyEdgeTab",
            "edge tab shown off the main thread"
        );
        return;
    }
    if let Some(ns_window) = ns_window(window) {
        ns_window.orderFrontRegardless();
    }
}

define_class!(
    // SAFETY: NSObject has no subclassing requirements, and the class implements no `Drop`.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "MemryEdgeTabHover"]
    #[ivars = AppHandle<Wry>]
    struct Hover;

    impl Hover {
        #[unsafe(method(mouseEntered:))]
        fn mouse_entered(&self, _event: &NSEvent) {
            super::edge_tab::hovered(self.ivars(), true);
        }

        #[unsafe(method(mouseExited:))]
        fn mouse_exited(&self, _event: &NSEvent) {
            super::edge_tab::hovered(self.ivars(), false);
        }
    }
);

/// WebKit runs a page's mouse-move handlers only while its window is key or a button is held
/// (`WebFrame::handleMouseEvent`, `WebFrame.cpp:1750`), and the tab is never key: its page never
/// sees the pointer arrive. A tracking area on the window, active in any app state, tells
/// [`super::edge_tab::hovered`] instead, as Chromium's hover reaches Electron's tab page.
pub fn track_hover(app: &AppHandle<Wry>, window: &WebviewWindow<Wry>) {
    let (Some(mtm), Some(view)) = (
        MainThreadMarker::new(),
        ns_window(window).and_then(NSWindow::contentView),
    ) else {
        tracing::warn!(
            scope = "StickyEdgeTab",
            "edge tab hover not tracked: it fans out only on a click"
        );
        return;
    };
    let hover = Hover::alloc(mtm).set_ivars(app.clone());
    // SAFETY: NSObject's `init` on a freshly allocated instance.
    let hover: Retained<Hover> = unsafe { msg_send![super(hover), init] };
    // SAFETY: `hover` answers `mouseEntered:` and `mouseExited:`, the messages these options send.
    let area = unsafe {
        NSTrackingArea::initWithRect_options_owner_userInfo(
            NSTrackingArea::alloc(),
            NSRect::ZERO,
            NSTrackingAreaOptions::MouseEnteredAndExited
                | NSTrackingAreaOptions::ActiveAlways
                | NSTrackingAreaOptions::InVisibleRect,
            Some(&hover),
            None,
        )
    };
    view.addTrackingArea(&area);
    // A tracking area does not retain its owner. The tab window is built once per launch on macOS,
    // where it is hidden, never destroyed.
    std::mem::forget(hover);
}

/// How long after `show_focused` asked for it an activation still counts as the one it asked for.
/// Since macOS 14 the system may decline an activation; a later one is the user's, onto whatever
/// window they clicked.
const ACTIVATION_GRACE: Duration = Duration::from_secs(1);

/// The claim of the window `show_focused` last showed on the key window once the activation it
/// asked for lands.
struct KeyOnActivation<W> {
    pending: Option<(W, Instant)>,
}

impl<W: PartialEq> KeyOnActivation<W> {
    /// `window` was shown: it is owed the key window only when the app was not active yet.
    fn shown(&mut self, window: W, app_active: bool, now: Instant) {
        self.pending = (!app_active).then(|| (window, now + ACTIVATION_GRACE));
    }

    /// `window` went away: nothing is owed to it. A claim another window made since stays.
    fn forget(&mut self, window: &W) {
        if self
            .pending
            .as_ref()
            .is_some_and(|(owed, _)| owed == window)
        {
            self.pending = None;
        }
    }

    /// The app became active: the window to make key, if this is the activation it asked for.
    fn activated(&mut self, now: Instant) -> Option<W> {
        self.pending
            .take()
            .and_then(|(window, deadline)| (now <= deadline).then_some(window))
    }
}

thread_local! {
    static KEY_ON_ACTIVATION: RefCell<KeyOnActivation<Retained<NSWindow>>> =
        const { RefCell::new(KeyOnActivation { pending: None }) };
    static OBSERVING_ACTIVATION: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// Electron's `show` then `focus` (`sticky-window.ts:106-107`, `index.ts:1889-1890` for quick
/// capture; `native_window_mac.mm` `Show`: activate, then `makeKeyAndOrderFront`). The activation
/// lands later ("you shouldn't assume the app will be active immediately",
/// `NSApplication.activate`), and on another display than the main window's, macOS then made the
/// main window key: typed text went there. A window shown while another app was active is made
/// key again when that activation lands, within [`ACTIVATION_GRACE`].
pub fn show_focused(window: &WebviewWindow<Wry>) -> tauri::Result<()> {
    let (Some(mtm), Some(ns_window)) = (MainThreadMarker::new(), ns_window(window)) else {
        window.show()?;
        return window.set_focus();
    };
    let app = NSApplication::sharedApplication(mtm);
    let active = app.isActive();
    if !active {
        observe_activation();
    }
    KEY_ON_ACTIVATION.with_borrow_mut(|key| {
        key.shown(ns_window.retain(), active, Instant::now());
    });
    // `activate` yields to the active app, and the global shortcuts are pressed in another app.
    #[expect(deprecated)]
    app.activateIgnoringOtherApps(true);
    ns_window.makeKeyAndOrderFront(None);
    Ok(())
}

/// `window` was tucked or closed: a later activation leaves the key window to the user.
pub fn window_gone(window: &WebviewWindow<Wry>) {
    let Some(ns_window) = ns_window(window) else {
        return;
    };
    KEY_ON_ACTIVATION.with_borrow_mut(|key| key.forget(&ns_window.retain()));
}

fn observe_activation() {
    if OBSERVING_ACTIVATION.replace(true) {
        return;
    }
    let block = RcBlock::new(|_: NonNull<NSNotification>| {
        let owed = KEY_ON_ACTIVATION.with_borrow_mut(|key| key.activated(Instant::now()));
        if let Some(window) = owed
            && window.isVisible()
        {
            window.makeKeyAndOrderFront(None);
        }
    });
    // SAFETY: AppKit's notification name; the block runs on the main queue, where the
    // thread-local lives.
    let observer = unsafe {
        NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
            Some(NSApplicationDidBecomeActiveNotification),
            None,
            Some(&NSOperationQueue::mainQueue()),
            &block,
        )
    };
    // Observed for the life of the process.
    std::mem::forget(observer);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shown(app_active: bool, at: Instant) -> KeyOnActivation<&'static str> {
        let mut key = KeyOnActivation { pending: None };
        key.shown("sticky", app_active, at);
        key
    }

    #[test]
    fn the_activation_the_sticky_asked_for_makes_it_key_once() {
        let at = Instant::now();
        let mut key = shown(false, at);
        assert_eq!(key.activated(at + ACTIVATION_GRACE), Some("sticky"));
        assert_eq!(key.activated(at + ACTIVATION_GRACE), None);
    }

    #[test]
    fn a_later_activation_is_the_users() {
        let at = Instant::now();
        let mut key = shown(false, at);
        assert_eq!(
            key.activated(at + ACTIVATION_GRACE + Duration::from_millis(1)),
            None
        );
        assert_eq!(key.activated(at), None);
    }

    #[test]
    fn a_sticky_shown_in_the_active_app_is_owed_nothing() {
        let at = Instant::now();
        let mut key = shown(false, at);
        key.shown("sticky", true, at);
        assert_eq!(key.activated(at), None);
    }

    #[test]
    fn a_tucked_sticky_is_owed_nothing() {
        let at = Instant::now();
        let mut key = shown(false, at);
        key.forget(&"sticky");
        assert_eq!(key.activated(at), None);
    }

    #[test]
    fn a_tucked_sticky_leaves_the_claim_quick_capture_made_since() {
        let at = Instant::now();
        let mut key = shown(false, at);
        key.shown("quick-capture", false, at);
        key.forget(&"sticky");
        assert_eq!(key.activated(at), Some("quick-capture"));
    }
}

//! AppKit calls tao has no API for: the edge tab floats on every Space, full-screen ones included,
//! comes to the front without activating the app, and hears the pointer while it is not the key
//! window; the sticky takes the keyboard on any display, whatever app was in front.

use std::cell::RefCell;
use std::ptr::NonNull;
use std::sync::OnceLock;

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, ClassBuilder, Sel};
use objc2::{
    AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly, Message, define_class, msg_send, sel,
};
use objc2_app_kit::{
    NSApplication, NSApplicationDidBecomeActiveNotification, NSEvent, NSFloatingWindowLevel,
    NSTrackingArea, NSTrackingAreaOptions, NSWindow, NSWindowCollectionBehavior, NSWindowStyleMask,
};
use objc2_foundation::{NSNotification, NSNotificationCenter, NSObject, NSOperationQueue, NSRect};
use tauri::{AppHandle, WebviewWindow, Wry};

fn ns_window(window: &WebviewWindow<Wry>) -> Option<&NSWindow> {
    let pointer = window
        .ns_window()
        .map_err(|error| tracing::warn!(scope = "StickyEdgeTab", "no NSWindow: {error}"))
        .ok()?;
    // SAFETY: tao's NSWindow, alive while `window` is; used on the main thread only.
    unsafe { pointer.cast::<NSWindow>().as_ref() }
}

/// The class the edge tab's window takes: tao's window class, reporting the non-activating panel
/// style as well.
static PANEL: OnceLock<Option<&'static AnyClass>> = OnceLock::new();

/// `styleMask` of [`PANEL`]: tao's mask plus `NonactivatingPanel`, which AppKit reserves for
/// NSPanel and which lets a window of a regular app float over another app's full-screen Space.
unsafe extern "C-unwind" fn panel_style_mask(this: &NSWindow, _cmd: Sel) -> NSWindowStyleMask {
    let Some(tao) = PANEL
        .get()
        .copied()
        .flatten()
        .and_then(AnyClass::superclass)
    else {
        return NSWindowStyleMask::NonactivatingPanel;
    };
    // SAFETY: `this` is an instance of PANEL, whose superclass implements `styleMask`.
    let own: NSWindowStyleMask = unsafe { msg_send![super(this, tao), styleMask] };
    own | NSWindowStyleMask::NonactivatingPanel
}

/// Electron's `type: 'panel'` (`shell/browser/ui/cocoa/electron_ns_panel.mm`): the window class
/// gains a `styleMask` that also reports `NonactivatingPanel`. The class adds no ivars, so tao's
/// window state stays where tao reads it. `false` when the window is not tao's plain window class
/// (a KVO subclass, say), which a subclass swap would break.
fn report_panel(ns_window: &NSWindow) -> bool {
    let current = ns_window.class();
    let panel = *PANEL.get_or_init(|| {
        let mut builder = ClassBuilder::new(c"MemryEdgeTabPanel", current)?;
        // SAFETY: same selector and signature as NSWindow's `styleMask`.
        unsafe {
            builder.add_method(
                sel!(styleMask),
                panel_style_mask as unsafe extern "C-unwind" fn(_, _) -> _,
            );
        }
        Some(builder.register())
    });
    let Some(panel) = panel.filter(|panel| panel.superclass() == Some(current)) else {
        return false;
    };
    // SAFETY: PANEL subclasses the window's current class, adds no ivars, and overrides one method
    // with the same signature; done on the main thread before the window is first shown.
    unsafe { AnyObject::set_class(ns_window, panel) };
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
            "the edge tab's window is not tao's window class: it stays off full-screen Spaces"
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

thread_local! {
    /// The sticky shown while another app was active, made key once the app is.
    static KEY_ON_ACTIVATION: RefCell<Option<Retained<NSWindow>>> = const { RefCell::new(None) };
    static OBSERVING_ACTIVATION: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// Electron's `show` then `focus` (`sticky-window.ts:106-107`; `native_window_mac.mm` `Show`:
/// activate, then `makeKeyAndOrderFront`). The activation lands later ("you shouldn't assume the
/// app will be active immediately", `NSApplication.activate`), and on another display than the
/// main window's, macOS then made the main window key: typed text went there. A sticky shown
/// while another app was active is made key again when the activation lands.
pub fn show_focused(window: &WebviewWindow<Wry>) -> tauri::Result<()> {
    let (Some(mtm), Some(ns_window)) = (MainThreadMarker::new(), ns_window(window)) else {
        window.show()?;
        return window.set_focus();
    };
    let app = NSApplication::sharedApplication(mtm);
    if !app.isActive() {
        observe_activation();
        KEY_ON_ACTIVATION.with_borrow_mut(|pending| *pending = Some(ns_window.retain()));
    }
    // `activate` yields to the active app, and the sticky's shortcut is pressed in another app.
    #[expect(deprecated)]
    app.activateIgnoringOtherApps(true);
    ns_window.makeKeyAndOrderFront(None);
    Ok(())
}

fn observe_activation() {
    if OBSERVING_ACTIVATION.replace(true) {
        return;
    }
    let block = RcBlock::new(|_: NonNull<NSNotification>| {
        if let Some(window) = KEY_ON_ACTIVATION.take()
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

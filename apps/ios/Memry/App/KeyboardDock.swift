import SwiftUI
import UIKit

// #7371. iPad's floating keyboard sits over the window, not along its bottom
// edge, and UIKit treats it as hidden. SwiftUI still gave each column it
// crossed a bottom keyboard inset as tall as the floating keys: the Inbox
// composer, the detail's action bar, the Tasks composer and every "+" hung in
// the middle of their column, and a list's background ended above the inset.
// Every column, pushed page and sheet is its own hosting controller that works
// out its own inset, so no modifier on a shared ancestor reaches them all.
// Here the app's hosting controllers leave the keyboard out of their safe
// area while the keys float, and take it back as the keys dock.

/// Whether the keyboard floats, and the keyboard part of every hosting
/// controller's safe area that follows from it.
@MainActor
final class KeyboardDock {
    static let shared = KeyboardDock()

    private var floats = false

    private init() {
        // Every show, hide and move of the keys, docked or floating, comes
        // with a frame change carrying where they end. Before SwiftUI lays the
        // move out, and once more after it, for a sheet or a page that came
        // up with the caret. A show comes only with keys that dock: the
        // floating keyboard and the editor's toolbar over it change frames
        // without one.
        let names = [
            UIResponder.keyboardWillShowNotification,
            UIResponder.keyboardWillChangeFrameNotification,
            UIResponder.keyboardDidChangeFrameNotification
        ]
        for name in names {
            _ = NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { note in
                let end = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect
                let screen = note.object as? UIScreen
                let shows = name == UIResponder.keyboardWillShowNotification
                MainActor.assumeIsolated {
                    let dock = KeyboardDock.shared
                    if let end, let screen, let floats = Self.floats(end, on: screen.bounds, shows: shows) {
                        dock.floats = floats
                    }
                    dock.applyRegions()
                }
            }
        }
    }

    /// Whether `keys`, the frame the keys end at, float, or `nil` when the
    /// frame says nothing about it. Keys that end above the screen's bottom
    /// edge float: the floating keyboard, or a split one. Keys that `shows`
    /// at that edge or past it dock: the docked keyboard, or a hardware
    /// keyboard's bar. Anything else says nothing: a hide, as undocking ends
    /// with one to the bottom edge after the frame that floats; and the
    /// editor's toolbar alone at the edge over floating keys, however tall a
    /// suggestion menu makes it.
    private nonisolated static func floats(_ keys: CGRect, on screen: CGRect, shows: Bool) -> Bool? {
        guard keys.height > 0 else { return nil }
        if keys.maxY < screen.maxY - 0.5 { return true }
        return shows ? false : nil
    }

    private func applyRegions() {
        let regions: SafeAreaRegions = floats ? .container : .all
        for case let scene as UIWindowScene in UIApplication.shared.connectedScenes {
            for window in scene.windows {
                if let root = window.rootViewController { Self.set(regions, from: root) }
            }
        }
    }

    private static func set(_ regions: SafeAreaRegions, from controller: UIViewController) {
        if let host = controller as? SafeAreaRegionsHost, host.safeAreaRegions != regions {
            host.safeAreaRegions = regions
        }
        for child in controller.children { set(regions, from: child) }
        if let presented = controller.presentedViewController, presented.presentingViewController === controller {
            set(regions, from: presented)
        }
    }
}

/// Reaches `safeAreaRegions` on the hosting controllers SwiftUI makes for
/// tabs, columns, pages and sheets, whatever their root view's type.
@MainActor
private protocol SafeAreaRegionsHost: AnyObject {
    var safeAreaRegions: SafeAreaRegions { get set }
}

extension UIHostingController: SafeAreaRegionsHost {}

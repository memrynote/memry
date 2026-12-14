import SwiftUI
import UIKit

// The Menu tab opens a sheet, so a tap must never select it. SwiftUI's
// `TabView` cannot refuse a selection: its binding hears the tap after UIKit
// has switched to the Menu tab, and UIKit keeps that tab on screen until the
// sheet finishes presenting. The page under Menu (Settings, or a blank page)
// flashed behind the sheet on every tap. This gate stands in front of
// SwiftUI's own tab bar delegate, refuses the Menu tab's selection and opens
// the sheet instead, and forwards every other call to SwiftUI.

struct MenuTabGate: UIViewRepresentable {
    /// Compact width only: at regular width the last tab is Settings, a page.
    let isActive: Bool
    let open: () -> Void

    func makeCoordinator() -> Gate { Gate() }

    func makeUIView(context: Context) -> UIView {
        let view = UIView()
        view.isUserInteractionEnabled = false
        return view
    }

    func updateUIView(_ view: UIView, context: Context) {
        let gate = context.coordinator
        gate.isActive = isActive
        gate.open = open
        // The first pass runs before the view is in a window, and SwiftUI may
        // set its delegate again after a layout change.
        DispatchQueue.main.async { gate.install(in: view.window) }
    }

    final class Gate: NSObject, UITabBarControllerDelegate {
        var isActive = false
        var open: () -> Void = {}
        /// SwiftUI's delegate, which owns the selection binding.
        private weak var inner: (any UITabBarControllerDelegate)?

        func install(in window: UIWindow?) {
            guard let tabs = window?.rootViewController.flatMap(Self.tabBarController), tabs.delegate !== self
            else { return }
            inner = tabs.delegate
            tabs.delegate = self
        }

        private static func tabBarController(in controller: UIViewController) -> UITabBarController? {
            if let tabs = controller as? UITabBarController { return tabs }
            return controller.children.lazy.compactMap(tabBarController).first
        }

        /// SwiftUI's `Tab` builds `UITab`s, and for those UIKit asks this,
        /// never the view-controller `shouldSelect`.
        func tabBarController(_ tabs: UITabBarController, shouldSelectTab tab: UITab) -> Bool {
            if isActive, tab === tabs.tabs.last {
                open()
                return false
            }
            return inner?.tabBarController?(tabs, shouldSelectTab: tab) ?? true
        }

        override func responds(to selector: Selector!) -> Bool {
            super.responds(to: selector) || inner?.responds(to: selector) == true
        }

        override func forwardingTarget(for selector: Selector!) -> Any? {
            inner?.responds(to: selector) == true ? inner : nil
        }
    }
}

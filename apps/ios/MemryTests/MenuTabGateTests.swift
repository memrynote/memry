import Testing
import UIKit

@testable import Memry

// A tap on Menu opens its sheet and never selects the Menu tab, so the page
// under it never flashes. Every other tab still reaches SwiftUI's delegate.

@MainActor
@Suite("Menu tab gate")
struct MenuTabGateTests {
    private final class SwiftUIDelegate: NSObject, UITabBarControllerDelegate {
        var asked: [UIViewController] = []
        var selected: [UIViewController] = []

        func tabBarController(_: UITabBarController, shouldSelect controller: UIViewController) -> Bool {
            asked.append(controller)
            return true
        }

        func tabBarController(_: UITabBarController, didSelect controller: UIViewController) {
            selected.append(controller)
        }
    }

    private func shell(active: Bool) -> (UITabBarController, SwiftUIDelegate, MenuTabGate.Gate, () -> Int) {
        let tabs = UITabBarController()
        tabs.viewControllers = [UIViewController(), UIViewController(), UIViewController()]
        let swiftUI = SwiftUIDelegate()
        tabs.delegate = swiftUI
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        window.rootViewController = UIViewController()
        window.rootViewController?.addChild(tabs)
        var opened = 0
        let gate = MenuTabGate.Gate()
        gate.isActive = active
        gate.open = { opened += 1 }
        gate.install(in: window)
        return (tabs, swiftUI, gate, { opened })
    }

    @Test func menu_opens_its_sheet_instead_of_becoming_the_selection() throws {
        let (tabs, swiftUI, gate, opened) = shell(active: true)
        let menu = try #require(tabs.viewControllers?.last)

        #expect(tabs.delegate === gate)
        #expect(tabs.delegate?.tabBarController?(tabs, shouldSelect: menu) == false)
        #expect(opened() == 1)
        #expect(swiftUI.asked.isEmpty)
    }

    @Test func other_tabs_and_other_calls_reach_swiftui() throws {
        let (tabs, swiftUI, gate, opened) = shell(active: true)
        let notes = try #require(tabs.viewControllers?.first)
        defer { withExtendedLifetime(gate) {} }

        #expect(tabs.delegate?.tabBarController?(tabs, shouldSelect: notes) == true)
        tabs.delegate?.tabBarController?(tabs, didSelect: notes)
        #expect(swiftUI.asked == [notes])
        #expect(swiftUI.selected == [notes])
        #expect(opened() == 0)
    }

    @Test func at_regular_width_the_last_tab_is_settings_and_selects() throws {
        let (tabs, swiftUI, gate, opened) = shell(active: false)
        let settings = try #require(tabs.viewControllers?.last)
        defer { withExtendedLifetime(gate) {} }

        #expect(tabs.delegate?.tabBarController?(tabs, shouldSelect: settings) == true)
        #expect(swiftUI.asked == [settings])
        #expect(opened() == 0)
    }
}

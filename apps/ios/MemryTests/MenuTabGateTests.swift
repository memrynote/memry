import Testing
import UIKit

@testable import Memry

// A tap on Menu opens its sheet and never selects the Menu tab, so the page
// under it never flashes. Every other tab still reaches SwiftUI's delegate.

@MainActor
@Suite("Menu tab gate")
struct MenuTabGateTests {
    private final class SwiftUIDelegate: NSObject, UITabBarControllerDelegate {
        var asked: [UITab] = []
        var selected: [UITab] = []

        func tabBarController(_: UITabBarController, shouldSelectTab tab: UITab) -> Bool {
            asked.append(tab)
            return true
        }

        func tabBarController(_: UITabBarController, didSelectTab tab: UITab, previousTab _: UITab?) {
            selected.append(tab)
        }
    }

    private func shell(active: Bool) -> (UITabBarController, SwiftUIDelegate, MenuTabGate.Gate, () -> Int) {
        let tabs = UITabBarController()
        // SwiftUI's `Tab` builds `UITab`s; UIKit asks the tab delegate calls for them.
        tabs.tabs = ["notes", "tasks", "menu"].map { id in
            UITab(title: id, image: nil, identifier: id) { _ in UIViewController() }
        }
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
        let menu = try #require(tabs.tabs.last)

        #expect(tabs.delegate === gate)
        #expect(tabs.delegate?.tabBarController?(tabs, shouldSelectTab: menu) == false)
        #expect(opened() == 1)
        #expect(swiftUI.asked.isEmpty)
    }

    @Test func other_tabs_and_other_calls_reach_swiftui() throws {
        let (tabs, swiftUI, gate, opened) = shell(active: true)
        let notes = try #require(tabs.tabs.first)
        defer { withExtendedLifetime(gate) {} }

        #expect(tabs.delegate?.tabBarController?(tabs, shouldSelectTab: notes) == true)
        tabs.delegate?.tabBarController?(tabs, didSelectTab: notes, previousTab: nil)
        #expect(swiftUI.asked == [notes])
        #expect(swiftUI.selected == [notes])
        #expect(opened() == 0)
    }

    @Test func at_regular_width_the_last_tab_is_settings_and_selects() throws {
        let (tabs, swiftUI, gate, opened) = shell(active: false)
        let settings = try #require(tabs.tabs.last)
        defer { withExtendedLifetime(gate) {} }

        #expect(tabs.delegate?.tabBarController?(tabs, shouldSelectTab: settings) == true)
        #expect(swiftUI.asked == [settings])
        #expect(opened() == 0)
    }
}

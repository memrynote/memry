import Foundation
import Observation
import SwiftUI

// Which page of the vault shell gets a tab, and which sits behind Menu.
//
// **Compact width: five slots, two of them fixed.** iPhone shows five tabs
// before the system adds its own More, and a search tab counts as one of them.
// Notes is pinned first, Menu is pinned last, so three slots follow the user's
// order and every other shown page goes behind Menu. Home is hidden for now
// (`VaultTab.isShown`); showing it again means pinning it before Notes and
// one ordered slot fewer.
//
// **Regular width: every page is a sidebar row** (`DESIGN.md` › Tablet, D1):
// desktop's rail pages in the rail order, then Notes, then Settings last (the
// shell appends Settings in Menu's place). Nothing is behind a menu.
//
// **The order is desktop's.** `sidebar.railOrder` is the desktop rail the user
// drags (home, inbox, journal, calendar, tasks, graph). Notes is not in it:
// desktop shows notes as the sidebar tree, not a rail page, which is why it is
// pinned here. Ids this app has no page for (graph, anything newer) are
// skipped.
//
// **The phone writes the same order.** Features drags the phone's pages, and
// `reordering(_:to:)` writes them back into their slots of the full rail, as
// desktop's `handleRailReorder` does, so Home, Graph and ids this build does
// not know keep their places on desktop.
//
// **The compact default is mobile's own.** Desktop's default order puts Inbox
// and Journal first, which would hide Tasks behind Menu for everyone who never
// dragged the rail. An empty saved order uses `defaultOrder` instead. The
// sidebar hides nothing, so it keeps desktop's default (`railDefault`).

struct VaultTabLayout: Equatable {
    /// Where a regular window puts its pages. Landscape pins the sidebar. A
    /// portrait sidebar is an overlay over the page, and SwiftUI cannot close
    /// it, so a link that routes (`memry://calendar`) would select a page
    /// under it; portrait starts on the tab bar with the sidebar a tap away.
    static func placement(for size: CGSize) -> AdaptableTabBarPlacement {
        size.width > size.height ? .sidebar : .automatic
    }

    static let pinned: [VaultTab] = [.notes]
    static let orderedSlots = 3
    static let defaultOrder: [VaultTab] = [.tasks, .journal, .inbox, .calendar]
    /// Desktop's rail without Graph, which iOS does not have
    /// (`app-sidebar.tsx` `mainNav`).
    static let railDefault: [VaultTab] = [.home, .inbox, .journal, .calendar, .tasks]
    /// Desktop's whole rail (`app-sidebar.tsx` `mainNav`), Graph included.
    private static let desktopRail = ["home", "inbox", "journal", "calendar", "tasks", "graph"]

    /// The tabs before Menu (compact) or Settings (regular), in order.
    let bar: [VaultTab]
    /// The shown pages behind Menu, in order. Empty at regular width.
    let menu: [VaultTab]

    init(savedOrder: [String], width: LayoutWidth = .compact, isShown: (VaultTab) -> Bool) {
        switch width {
        case .compact:
            let shown = Self.compactOrder(savedOrder).filter(isShown)
            bar = Self.pinned + shown.prefix(Self.orderedSlots)
            menu = Array(shown.dropFirst(Self.orderedSlots))
        case .regular:
            bar = Self.railOrder(savedOrder).filter(isShown) + [.notes]
            menu = []
        }
    }

    /// Every page with a compact slot, shown or not, in the bar's order. A
    /// page the saved order misses (written before the page existed) keeps
    /// its default rank after the ones the user placed.
    static func compactOrder(_ savedOrder: [String]) -> [VaultTab] {
        var ordered: [VaultTab] = []
        for id in savedOrder {
            guard let page = VaultTab(rawValue: id), defaultOrder.contains(page), !ordered.contains(page) else { continue }
            ordered.append(page)
        }
        return ordered + defaultOrder.filter { !ordered.contains($0) }
    }

    /// The rail to save after the phone's pages were dragged into `pages`:
    /// they take their own slots in the new order, every other id stays put.
    static func reordering(_ savedOrder: [String], to pages: [VaultTab]) -> [String] {
        let moving = Set(pages.map(\.rawValue))
        var queue = pages.map(\.rawValue)[...]
        return resolvedRail(savedOrder).map { moving.contains($0) ? queue.popFirst() ?? $0 : $0 }
    }

    private static func railOrder(_ savedOrder: [String]) -> [VaultTab] {
        resolvedRail(savedOrder).compactMap(VaultTab.init(rawValue:)).filter(railDefault.contains)
    }

    /// Desktop's `resolveSidebarSectionOrder` over the rail: the saved ids
    /// first, then each missing rail page right after the nearest default page
    /// before it, so a page an older order lacks lands in its default slot.
    /// Ids this build does not know stay, so a write keeps a newer desktop's.
    private static func resolvedRail(_ savedOrder: [String]) -> [String] {
        var result: [String] = []
        for id in savedOrder where !result.contains(id) {
            result.append(id)
        }
        for (index, id) in desktopRail.enumerated() where !result.contains(id) {
            let anchor = desktopRail[..<index].reversed().lazy.compactMap { result.firstIndex(of: $0) }.first
            result.insert(id, at: anchor.map { $0 + 1 } ?? 0)
        }
        return result
    }

    /// A bar tab's identity. Keyed by page alone, a page that moved between
    /// two others kept its old slot's icon under its new title; a new key
    /// makes SwiftUI remove and insert the tab, which draws both. Notes never
    /// leaves slot 0, and the other pages keep their stacks on routers.
    struct Slot: Hashable {
        let index: Int
        let page: VaultTab
    }

    var slots: [Slot] { bar.indices.map { Slot(index: $0, page: bar[$0]) } }

    /// The tab the bar highlights for a page: its own, or Menu for a page
    /// behind it, for Settings, and for a page no longer shown.
    func barSelection(for page: VaultTab) -> VaultTab {
        bar.contains(page) ? page : .more
    }

    /// What the Menu tab shows: the selected page when it lives behind Menu,
    /// otherwise Settings.
    func menuContent(for page: VaultTab) -> VaultTab {
        menu.contains(page) ? page : .more
    }
}

extension VaultTab {
    var title: String {
        switch self {
        case .home: String(localized: "Home")
        case .notes: String(localized: "Notes")
        case .inbox: InboxCopy.title
        case .tasks: String(localized: "Tasks")
        case .journal: String(localized: "Journal")
        case .calendar: CalendarCopy.title
        case .more: String(localized: "Menu", comment: "Tab title: the menu of other pages and Settings")
        }
    }

    var symbol: String {
        switch self {
        case .home: "house"
        case .notes: "doc.text"
        case .inbox: "tray"
        case .tasks: "checkmark.circle"
        case .journal: "book"
        case .calendar: "calendar"
        case .more: "line.3.horizontal"
        }
    }
}

/// The desktop rail order this phone last read, kept across launches so the
/// bar does not rearrange itself while the synced settings load.
@MainActor
@Observable
final class VaultTabOrder {
    static let shared = VaultTabOrder()
    private static let key = "shell.railOrder"

    private let defaults: UserDefaults
    private(set) var saved: [String]

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        saved = defaults.stringArray(forKey: Self.key) ?? []
    }

    func update(_ order: [String]) {
        guard order != saved else { return }
        saved = order
        defaults.set(order, forKey: Self.key)
    }
}

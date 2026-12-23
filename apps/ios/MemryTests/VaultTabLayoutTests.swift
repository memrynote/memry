import Foundation
import SwiftUI
import Testing

@testable import Memry

// Compact: Notes pinned, three slots in desktop's rail order, the rest behind
// Menu. Home is hidden for now. Regular: every page in desktop's rail order, then Notes.

@MainActor
@Suite("Vault tab layout")
struct VaultTabLayoutTests {
    private let all: (VaultTab) -> Bool = { _ in true }

    @Test func a_never_dragged_rail_uses_the_mobile_default() {
        let layout = VaultTabLayout(savedOrder: [], isShown: all)
        #expect(layout.bar == [.notes, .tasks, .journal, .inbox])
        #expect(layout.menu == [.calendar])
    }

    @Test func desktop_order_places_the_slots_and_skips_pages_the_phone_lacks() {
        let saved = ["graph", "home", "calendar", "inbox", "canvas", "tasks", "journal"]
        let layout = VaultTabLayout(savedOrder: saved, isShown: all)
        #expect(layout.bar == [.notes, .calendar, .inbox, .tasks])
        #expect(layout.menu == [.journal])
    }

    @Test func a_page_missing_from_an_older_order_keeps_its_default_rank() {
        let layout = VaultTabLayout(savedOrder: ["journal", "inbox"], isShown: all)
        #expect(layout.bar == [.notes, .journal, .inbox, .tasks])
        #expect(layout.menu == [.calendar])
    }

    @Test func a_module_turned_off_gives_its_slot_to_the_next_page() {
        let layout = VaultTabLayout(savedOrder: [], isShown: { $0 != .journal })
        #expect(layout.bar == [.notes, .tasks, .inbox, .calendar])
        #expect(layout.menu.isEmpty)
    }

    // MARK: Reordering on the phone (Features)

    @Test func a_phone_drag_on_a_never_dragged_rail_writes_desktops_full_rail() {
        let rail = VaultTabLayout.reordering([], to: [.calendar, .tasks, .journal, .inbox])
        #expect(rail == ["home", "calendar", "tasks", "journal", "inbox", "graph"])
        let layout = VaultTabLayout(savedOrder: rail, isShown: all)
        #expect(layout.bar.prefix(2) == [.notes, .calendar])
        #expect(VaultTabLayout.compactOrder(rail) == [.calendar, .tasks, .journal, .inbox])
    }

    @Test func a_phone_drag_keeps_home_graph_and_unknown_ids_in_their_slots() {
        let saved = ["graph", "canvas", "inbox", "home", "journal", "calendar", "tasks"]
        let rail = VaultTabLayout.reordering(saved, to: [.tasks, .calendar, .inbox, .journal])
        #expect(rail == ["graph", "canvas", "tasks", "home", "calendar", "inbox", "journal"])
    }

    /// A tab that moves gets a new identity, so the bar redraws its icon;
    /// Notes keeps its own, so its stack survives every reorder.
    @Test func a_moved_page_gets_a_new_tab_identity_and_notes_keeps_its_own() {
        let before = VaultTabLayout(savedOrder: ["calendar", "tasks", "inbox", "journal"], isShown: all).slots
        let after = VaultTabLayout(savedOrder: ["inbox", "calendar", "tasks", "journal"], isShown: all).slots
        #expect(before.first == after.first)
        #expect(Set(before).intersection(after).map(\.page) == [.notes])
    }

    @Test func a_page_behind_menu_selects_menu_and_shows_under_it() {
        let layout = VaultTabLayout(savedOrder: [], isShown: all)
        #expect(layout.barSelection(for: .calendar) == .more)
        #expect(layout.menuContent(for: .calendar) == .calendar)
        #expect(layout.barSelection(for: .tasks) == .tasks)
        #expect(layout.menuContent(for: .tasks) == .more, "Menu falls back to Settings")
    }

    @Test func home_is_hidden_at_every_width() {
        for width in [LayoutWidth.compact, .regular] {
            let layout = VaultTabLayout(savedOrder: ["home"], width: width) { $0.isShown }
            #expect(!layout.commandPages.contains(.home), "\(width)")
        }
    }

    // MARK: Regular width (the iPad sidebar)

    @Test func the_sidebar_lists_every_page_in_desktops_default_rail_then_notes() {
        let layout = VaultTabLayout(savedOrder: [], width: .regular, isShown: all)
        #expect(layout.bar == [.home, .inbox, .journal, .calendar, .tasks, .notes])
        #expect(layout.menu.isEmpty)
    }

    @Test func the_sidebar_follows_the_dragged_rail_and_skips_pages_ios_lacks() {
        let saved = ["graph", "tasks", "calendar", "canvas", "home", "inbox", "journal"]
        let layout = VaultTabLayout(savedOrder: saved, width: .regular, isShown: all)
        #expect(layout.bar == [.tasks, .calendar, .home, .inbox, .journal, .notes])
    }

    @Test func a_page_an_older_rail_lacks_lands_after_its_default_neighbour() {
        // Desktop's `resolveSidebarSectionOrder`: Calendar follows Journal.
        let layout = VaultTabLayout(savedOrder: ["tasks", "journal", "home", "inbox"], width: .regular, isShown: all)
        #expect(layout.bar == [.tasks, .journal, .calendar, .home, .inbox, .notes])
    }

    @Test func a_page_turned_off_leaves_the_sidebar() {
        let layout = VaultTabLayout(savedOrder: [], width: .regular, isShown: { $0 != .inbox && $0 != .calendar })
        #expect(layout.bar == [.home, .journal, .tasks, .notes])
    }

    @Test func every_shown_page_selects_its_own_row_and_settings_selects_settings() {
        let layout = VaultTabLayout(savedOrder: [], width: .regular, isShown: all)
        for page in layout.bar {
            #expect(layout.barSelection(for: page) == page)
        }
        #expect(layout.barSelection(for: .more) == .more)
        #expect(layout.menuContent(for: .more) == .more)
    }

    @Test func the_sidebar_needs_regular_width_and_regular_height() {
        #expect(LayoutWidth(horizontal: .regular, vertical: .regular) == .regular)
        #expect(LayoutWidth(horizontal: .compact, vertical: .regular) == .compact, "iPad Split View")
        #expect(LayoutWidth(horizontal: .regular, vertical: .compact) == .compact, "large iPhone in landscape")
        #expect(LayoutWidth(horizontal: nil, vertical: nil) == .compact)
    }

    /// A portrait window would open with the sidebar over the page, and a
    /// link that routes there (`memry://calendar`) cannot close it.
    @Test func the_sidebar_is_pinned_only_in_a_landscape_window() {
        #expect(VaultTabLayout.placement(for: CGSize(width: 1376, height: 1032)) == .sidebar)
        #expect(VaultTabLayout.placement(for: CGSize(width: 1032, height: 1376)) == .automatic)
    }
}

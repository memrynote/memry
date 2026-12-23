import AppIntents
import Foundation
import Testing
import UIKit

@testable import Memry

// The Spotlight shortcuts and the Home Screen quick actions. iOS stores a
// saved shortcut's intent type name and a quick action's type, so these
// tests pin them as literals. The shortcuts are read from the metadata the
// build wrote into the app, which is what Spotlight and Siri read.

@MainActor
@Suite("App shortcuts", .serialized)
struct AppShortcutsTests {
    private let intents: [any QuickActionShortcut.Type] = [
        QuickCaptureIntent.self, NewNoteIntent.self, TodayJournalIntent.self,
        NewTaskIntent.self, SearchVaultIntent.self, OpenInboxIntent.self
    ]

    @Test("Spotlight lists each action in order, under its title and symbol")
    func shortcutsMetadata() throws {
        let shortcuts = try Self.autoShortcuts()
        #expect(shortcuts.map(\.intent) == [
            "QuickCaptureIntent", "NewNoteIntent", "TodayJournalIntent",
            "NewTaskIntent", "SearchVaultIntent", "OpenInboxIntent"
        ])
        #expect(intents.map { String(describing: $0) } == shortcuts.map(\.intent))
        #expect(intents.map { $0.action } == [.capture, .newNote, .journalToday, .newTask, .search, .inbox])
        for (intent, shortcut) in zip(intents, shortcuts) {
            #expect(shortcut.title == intent.action.title)
            #expect(String(localized: intent.title) == intent.action.title)
            #expect(shortcut.symbol == intent.action.symbol)
            #expect(shortcut.phrases.allSatisfy { $0.contains("${applicationName}") })
        }
    }

    @Test("each shortcut opens its action's link through the app's link path")
    func performOpensLink() async throws {
        defer { _ = AppLinks.shared.take() }
        _ = AppLinks.shared.take()
        for intent in intents {
            _ = try await intent.init().perform()
            #expect(AppLinks.shared.take() == intent.action.link)
        }
    }

    @Test("the Home Screen menu is Spotlight's first four, by raw value")
    func homeScreenItems() throws {
        let items = HomeScreenQuickActions.items
        #expect(items.map(\.type) == ["capture", "newNote", "journalToday", "newTask"])
        #expect(Array(intents.prefix(4).map { $0.action }) == HomeScreenQuickActions.actions)
        for (item, action) in zip(items, HomeScreenQuickActions.actions) {
            #expect(item.localizedTitle == action.title)
            #expect(item.icon != nil)
        }
    }

    @Test("a tapped item opens its action's link; an unknown type opens nothing")
    func homeScreenOpen() {
        defer { _ = AppLinks.shared.take() }
        _ = AppLinks.shared.take()
        for item in HomeScreenQuickActions.items {
            #expect(HomeScreenQuickActions.open(item))
            #expect(AppLinks.shared.take() == QuickAction(rawValue: item.type)?.link)
        }
        #expect(!HomeScreenQuickActions.open(UIApplicationShortcutItem(type: "retired", localizedTitle: "Retired")))
        #expect(AppLinks.shared.take() == nil)
    }
}

private extension AppShortcutsTests {
    struct Shortcut {
        let intent: String
        let title: String
        let symbol: String
        let phrases: [String]
    }

    static func autoShortcuts() throws -> [Shortcut] {
        let url = try #require(Bundle.main.url(
            forResource: "extract", withExtension: "actionsdata", subdirectory: "Metadata.appintents"
        ))
        let json = try #require(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let rows = try #require(json["autoShortcuts"] as? [[String: Any]])
        return rows.map { row in
            Shortcut(
                intent: row["actionIdentifier"] as? String ?? "",
                title: (row["shortTitle"] as? [String: Any])?["key"] as? String ?? "",
                symbol: row["systemImageName"] as? String ?? "",
                phrases: (row["phraseTemplates"] as? [[String: Any]] ?? []).compactMap { $0["key"] as? String }
            )
        }
    }
}

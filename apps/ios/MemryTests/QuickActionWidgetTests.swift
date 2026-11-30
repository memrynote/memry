import AppIntents
import Foundation
import Testing
import WidgetKit

@testable import Memry

// #4920. The Quick Actions and Quick Action widgets. Kinds, the intents' type
// and parameter names, and the stored `QuickAction` raw values are kept by iOS
// for every placed widget, so these tests pin them as literals.

@Suite("Quick action widgets")
struct QuickActionWidgetTests {
    @Test("each action opens the URL AppLink parses back to its destination")
    func actionLinksRoundTrip() throws {
        let expected: [QuickAction: (url: String, destination: AppLink.Destination)] = [
            .newTask: ("memry://new/task", .newTask),
            .newNote: ("memry://new/note", .newNote),
            .capture: ("memry://capture", .capture(kind: nil)),
            .journalToday: ("memry://journal/today", .journalToday),
            .search: ("memry://search", .search),
            .inbox: ("memry://inbox", .inbox)
        ]
        #expect(Set(expected.keys) == Set(QuickAction.allCases))
        for action in QuickAction.allCases {
            let want = try #require(expected[action])
            #expect(action.link.url.absoluteString == want.url)
            let parsed = try #require(AppLink(url: action.link.url))
            #expect(parsed.destination == want.destination)
            #expect(parsed.vaultId == nil)
        }
    }

    @Test("persisted names never change")
    func persistedNames() {
        let rawValues = ["newTask", "newNote", "capture", "journalToday", "search", "inbox"]
        #expect(QuickAction.allCases.map(\.rawValue) == rawValues)
        #expect(WidgetKind.quickActions == "memry.quick-actions")
        #expect(WidgetKind.quickAction == "memry.quick-action")
        #expect(String(describing: QuickActionsConfigurationIntent.self) == "QuickActionsConfigurationIntent")
        #expect(String(describing: QuickActionConfigurationIntent.self) == "QuickActionConfigurationIntent")
    }

    @Test("a new widget stores no choice and opens each slot's default action")
    func defaults() {
        let many = QuickActionsConfigurationIntent()
        #expect([many.first, many.second, many.third, many.fourth] == [nil, nil, nil, nil])
        #expect(many.actions == [.newTask, .newNote, .capture, .search])
        let single = QuickActionConfigurationIntent()
        #expect(single.action == nil)
        #expect(single.quickAction == .capture)
    }

    @Test("an edited value comes back as its action, and one no case matches as the slot's default")
    func storedValues() {
        var many = QuickActionsConfigurationIntent()
        many.first = "journalToday"
        many.second = "inbox"
        many.fourth = "retired"
        #expect(many.actions == [.journalToday, .inbox, .capture, .search])

        var single = QuickActionConfigurationIntent()
        single.action = "search"
        #expect(single.quickAction == .search)
        single.action = ""
        #expect(single.quickAction == .capture)
        single.action = nil
        #expect(single.quickAction == .capture)
    }

    @Test("titles are the app's names, in the widget and in the edit sheet's picker")
    func titlesMatchAppCopy() async throws {
        let appNames: [QuickAction: String] = [
            .newTask: CommandCopy.newTask,
            .newNote: CommandCopy.newNote,
            .capture: QuickCaptureCopy.commandTitle,
            .search: CommandCopy.search,
            .inbox: InboxCopy.title
        ]
        // `journalToday` is widget-owned copy: the app has no name for it.
        for (action, name) in appNames {
            #expect(action.title == name)
        }
        let items = try await QuickActionOptions().results().sections.flatMap(\.items)
        #expect(items.map(\.value) == QuickAction.allCases.map(\.rawValue))
        #expect(items.map { String(localized: $0.description.title) } == QuickAction.allCases.map(\.title))
    }

    @Test("the timeline is the configured actions in order, and never reloads on its own")
    func timelines() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        var configuration = QuickActionsConfigurationIntent()
        configuration.first = "inbox"
        configuration.fourth = "journalToday"
        let many = QuickActionTimeline.quickActions(configuration, meta: .missing, now: now)
        #expect(many.entries == [QuickActionsEntry(date: now, actions: [.inbox, .newNote, .capture, .journalToday])])
        #expect(many.policy == .never)

        var single = QuickActionConfigurationIntent()
        single.action = "search"
        let one = QuickActionTimeline.quickAction(single, meta: .missing, now: now)
        #expect(one.entries == [QuickActionEntry(date: now, action: .search)])
        #expect(one.policy == .never)
    }
}

import AppIntents
import Foundation
import Testing
import WidgetKit

@testable import Memry

// #4920. The Quick Actions and Quick Action widgets. Kinds, the intents' type
// and parameter names, and `QuickAction` raw values are stored by iOS for
// every placed widget, so these tests pin them as literals.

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
            .inbox: ("memry://inbox", .inbox),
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
        #expect(QuickAction.allCases.map(\.rawValue) == ["newTask", "newNote", "capture", "journalToday", "search", "inbox"])
        #expect(WidgetKind.quickActions == "memry.quick-actions")
        #expect(WidgetKind.quickAction == "memry.quick-action")
        #expect(String(describing: QuickActionsConfigurationIntent.self) == "QuickActionsConfigurationIntent")
        #expect(String(describing: QuickActionConfigurationIntent.self) == "QuickActionConfigurationIntent")
    }

    @Test("a new widget starts on New Task, New Note, Quick Capture and Search, and the Lock Screen one on Quick Capture")
    func defaults() {
        #expect(QuickActionsConfigurationIntent().actions == [.newTask, .newNote, .capture, .search])
        #expect(QuickActionConfigurationIntent().action == .capture)
    }

    @Test("titles are the app's names, in the widget and in the edit sheet")
    func titlesMatchAppCopy() {
        let appNames: [QuickAction: String] = [
            .newTask: CommandCopy.newTask,
            .newNote: CommandCopy.newNote,
            .capture: QuickCaptureCopy.commandTitle,
            .journalToday: "Today's Journal",
            .search: CommandCopy.search,
            .inbox: InboxCopy.title,
        ]
        for action in QuickAction.allCases {
            #expect(action.title == appNames[action])
            let picker = QuickAction.caseDisplayRepresentations[action].map { String(localized: $0.title) }
            #expect(picker == action.title)
        }
    }

    @Test("the timeline is the configured actions in order, and never reloads on its own")
    func timelines() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        var configuration = QuickActionsConfigurationIntent()
        configuration.first = .inbox
        configuration.fourth = .journalToday
        let many = QuickActionTimeline.quickActions(configuration, now: now)
        #expect(many.entries == [QuickActionsEntry(date: now, actions: [.inbox, .newNote, .capture, .journalToday])])
        #expect(many.policy == .never)

        var single = QuickActionConfigurationIntent()
        single.action = .search
        let one = QuickActionTimeline.quickAction(single, now: now)
        #expect(one.entries == [QuickActionEntry(date: now, action: .search)])
        #expect(one.policy == .never)
    }
}
